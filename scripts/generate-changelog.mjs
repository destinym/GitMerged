#!/usr/bin/env bun
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const REPO_URL = "https://github.com/destinym/GitMerged";

const CATEGORIES = [
  { key: "feat", title: "### ✨ 新功能 (Features)", types: ["feat"] },
  { key: "fix", title: "### 🐛 问题修复 (Bug Fixes)", types: ["fix"] },
  {
    key: "improve",
    title: "### ⚡ 优化与重构 (Improvements)",
    types: ["perf", "refactor", "style"],
  },
  {
    key: "chore",
    title: "### 🔧 构建与文档 (Maintenance)",
    types: ["ci", "build", "chore", "docs", "test"],
  },
  { key: "other", title: "### 📝 其他变更 (Other Changes)", types: [] },
];

function git(cmd) {
  return execSync(`git ${cmd}`, { encoding: "utf8" }).trim();
}

function listVersionTags() {
  const out = git("tag --list 'v*' --sort=-v:refname");
  return out ? out.split("\n").filter(Boolean) : [];
}

function getTagDate(tag) {
  try {
    return git(`log -1 --format=%cs ${tag}`);
  } catch {
    return "";
  }
}

function getCommits(fromRef, toRef) {
  const range = fromRef ? `${fromRef}..${toRef}` : toRef;
  const raw = git(`log --no-merges --pretty=format:%h%x09%s ${range}`);
  if (!raw) return [];
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash, ...rest] = line.split("\t");
      return { hash, subject: rest.join("\t").trim() };
    });
}

function parseCommit(commit) {
  const m = commit.subject.match(/^([a-zA-Z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/);
  if (!m) {
    return {
      type: "other",
      scope: null,
      breaking: false,
      description: commit.subject,
      hash: commit.hash,
    };
  }
  return {
    type: m[1].toLowerCase(),
    scope: m[2]?.trim() || null,
    breaking: Boolean(m[3]),
    description: m[4].trim(),
    hash: commit.hash,
  };
}

function formatSection(commits, fromRef, toRef, { includeLinks = true } = {}) {
  const buckets = new Map(CATEGORIES.map((c) => [c.key, []]));

  for (const commit of commits) {
    const parsed = parseCommit(commit);
    const cat =
      CATEGORIES.find((c) => c.types.includes(parsed.type)) ??
      CATEGORIES[CATEGORIES.length - 1];
    buckets.get(cat.key).push(parsed);
  }

  const lines = [];
  for (const cat of CATEGORIES) {
    const items = buckets.get(cat.key);
    if (!items || items.length === 0) continue;
    lines.push(cat.title);
    for (const item of items) {
      const scope = item.scope ? `**${item.scope}**: ` : "";
      const breaking = item.breaking ? "⚠️ " : "";
      const hashPart = includeLinks
        ? `([\`${item.hash}\`](${REPO_URL}/commit/${item.hash}))`
        : `(${item.hash})`;
      lines.push(`- ${breaking}${scope}${item.description} ${hashPart}`);
    }
    lines.push("");
  }

  if (lines.length === 0) {
    lines.push("- 常规维护与更新", "");
  }

  if (fromRef && toRef && includeLinks) {
    lines.push(
      `**Full Changelog**: ${REPO_URL}/compare/${fromRef}...${toRef}`,
      ""
    );
  }

  return lines.join("\n").trim();
}

function buildReleaseNotes(targetTag) {
  const tags = listVersionTags();
  const toRef = targetTag || tags[0] || "HEAD";
  const idx = tags.indexOf(toRef);
  const prevTag = idx >= 0 ? tags[idx + 1] : tags[0];
  const commits = getCommits(prevTag, toRef);
  const changelog = formatSection(commits, prevTag, toRef, {
    includeLinks: true,
  });

  const downloads = [
    "### Downloads",
    "- **macOS (Apple Silicon / M1-M4)**: `*_aarch64.dmg` (Signed & Notarized)",
    "- **macOS (Intel)**: `*_x64.dmg` (Signed & Notarized)",
    "- **Windows (x64)**: `*_x64-setup.exe` / `*_x64_en-US.msi`",
  ].join("\n");

  return `${changelog}\n\n${downloads}\n`;
}

function buildFullChangelog() {
  const tags = listVersionTags();
  const parts = ["# Changelog", ""];

  if (tags.length > 0) {
    const unreleased = getCommits(tags[0], "HEAD");
    if (unreleased.length > 0) {
      parts.push("## Unreleased", "");
      parts.push(formatSection(unreleased, tags[0], "HEAD"), "");
    }
  }

  for (let i = 0; i < tags.length; i++) {
    const tag = tags[i];
    const prev = tags[i + 1];
    const date = getTagDate(tag);
    const commits = getCommits(prev, tag);
    const header = date ? `## [${tag}](${REPO_URL}/releases/tag/${tag}) (${date})` : `## ${tag}`;
    parts.push(header, "");
    parts.push(formatSection(commits, prev, tag), "");
  }

  return parts.join("\n").trim() + "\n";
}

const args = process.argv.slice(2);
const isReleaseNotes = args.includes("--release-notes");
const isWrite = args.includes("--write");
const toIdx = args.indexOf("--to");
const toTag = toIdx >= 0 ? args[toIdx + 1] : process.env.GITHUB_REF_NAME || "";

if (isReleaseNotes) {
  process.stdout.write(buildReleaseNotes(toTag));
} else {
  const md = buildFullChangelog();
  if (isWrite) {
    writeFileSync("CHANGELOG.md", md, "utf8");
    console.log("Updated CHANGELOG.md");
  } else {
    process.stdout.write(md);
  }
}
