use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::time::Instant;

use crate::diff3::{compute_two_way_diff, TwoWayDiffData};
use crate::logger;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub path: String,
    pub branch: String,
    pub is_merging: bool,
    pub is_rebasing: bool,
    pub changes_count: usize,
    pub ahead_count: usize,
    pub behind_count: usize,
    pub stashes_count: usize,
    pub tags_count: usize,
    pub conflicts: Vec<ConflictFileEntry>,
    pub branches: Vec<BranchEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StashEntry {
    pub index: usize,
    pub reference: String,
    pub message: String,
    pub date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagEntry {
    pub name: String,
    pub commit_hash: String,
    pub date: String,
    pub subject: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebasePlanItem {
    pub hash: String,
    pub action: String, // "pick" | "reword" | "squash" | "fixup" | "drop"
    pub new_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkingChangeEntry {
    pub path: String,
    pub status: String,
    pub staged: bool,
    pub unstaged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub message: String,
    pub repo: RepoInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictFileEntry {
    pub path: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchEntry {
    pub name: String,
    pub is_remote: bool,
    pub is_current: bool,
    pub commit_hash: String,
    pub commit_date: String,
    pub subject: String,
    pub ahead_count: usize,
    pub behind_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitEntry {
    pub hash: String,
    pub short_hash: String,
    pub parents: Vec<String>,
    pub refs: Vec<String>,
    pub subject: String,
    pub author: String,
    pub date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchCompareData {
    pub current_branch: String,
    pub target_branch: String,
    pub incoming_commits: Vec<CommitEntry>,
    pub outgoing_commits: Vec<CommitEntry>,
    pub changed_files: Vec<ChangedFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeResult {
    pub status: String,
    pub message: String,
    pub repo: RepoInfo,
}

fn git_command(repo_path: &str) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(repo_path)
        .stdin(Stdio::null())
        .env("GIT_TERMINAL_PROMPT", "0")
        .arg("-c")
        .arg("core.quotepath=false");
    cmd
}

fn summarize_git_output(default_msg: &str, stdout: &str) -> String {
    if stdout.contains("Already up to date") {
        return "Already up to date".to_string();
    }
    if let Some(stat_line) = stdout
        .lines()
        .rev()
        .map(|l| l.trim())
        .find(|l| l.contains("file changed") || l.contains("files changed"))
    {
        return format!("{default_msg} ({stat_line})");
    }
    default_msg.to_string()
}

fn is_network_git_cmd(args: &[&str]) -> bool {
    matches!(
        args.first().copied(),
        Some("fetch" | "pull" | "push" | "ls-remote" | "clone")
    )
}

fn truncate_for_log(text: &str, max_chars: usize) -> String {
    let total = text.chars().count();
    if total <= max_chars {
        text.to_string()
    } else {
        let head: String = text.chars().take(max_chars).collect();
        format!("{head}... [truncated, total {total} chars]")
    }
}

fn exec_git(repo_path: &str, args: &[&str], extra_envs: &[(&str, &str)]) -> Result<Output, String> {
    let is_network = is_network_git_cmd(args);
    let cmd_display = format!("git {}", args.join(" "));

    if is_network {
        if let Ok(remotes_out) = git_command(repo_path).args(["remote", "-v"]).output() {
            let remotes = String::from_utf8_lossy(&remotes_out.stdout)
                .trim()
                .replace('\n', " | ");
            logger::info(
                "git-net",
                format!("START cwd={repo_path} cmd=\"{cmd_display}\" remotes=[{remotes}]"),
            );
        } else {
            logger::info(
                "git-net",
                format!("START cwd={repo_path} cmd=\"{cmd_display}\""),
            );
        }
    } else {
        logger::info("git", format!("START cwd={repo_path} cmd=\"{cmd_display}\""));
    }

    let mut cmd = git_command(repo_path);
    let mut has_custom_ssh = std::env::var_os("GIT_SSH_COMMAND").is_some();
    for (k, v) in extra_envs {
        if *k == "GIT_SSH_COMMAND" {
            has_custom_ssh = true;
        }
        cmd.env(k, v);
    }

    // Optional verbose SSH diagnostics when GITMERGED_SSH_DEBUG=1
    if is_network && !has_custom_ssh && std::env::var("GITMERGED_SSH_DEBUG").ok().as_deref() == Some("1") {
        cmd.env("GIT_SSH_COMMAND", "ssh -v");
        logger::info("git-net", "Injected GIT_SSH_COMMAND=\"ssh -v\" (GITMERGED_SSH_DEBUG=1)");
    }

    let started = Instant::now();
    let output = cmd.args(args).output().map_err(|e| {
        let err_msg = format!("Failed to run {cmd_display}: {e}");
        logger::error("git", &err_msg);
        err_msg
    })?;
    let elapsed_ms = started.elapsed().as_millis();

    let stdout_raw = String::from_utf8_lossy(&output.stdout);
    let stderr_raw = String::from_utf8_lossy(&output.stderr);
    let tag = if is_network { "git-net" } else { "git" };

    if output.status.success() {
        logger::info(
            tag,
            format!(
                "OK ({elapsed_ms}ms, status={}) cmd=\"{cmd_display}\"",
                output.status
            ),
        );
        if is_network {
            let stdout_trimmed = stdout_raw.trim();
            let stderr_trimmed = stderr_raw.trim();
            if !stdout_trimmed.is_empty() {
                logger::info(tag, format!("stdout:\n{stdout_trimmed}"));
            }
            if !stderr_trimmed.is_empty() {
                logger::info(tag, format!("stderr:\n{stderr_trimmed}"));
            }
        }
    } else {
        logger::error(
            tag,
            format!(
                "FAIL ({elapsed_ms}ms, status={}) cwd={repo_path} cmd=\"{cmd_display}\"",
                output.status
            ),
        );
        let stdout_trimmed = stdout_raw.trim();
        let stderr_trimmed = stderr_raw.trim();
        if !stdout_trimmed.is_empty() {
            let text = if is_network {
                stdout_trimmed.to_string()
            } else {
                truncate_for_log(stdout_trimmed, 1500)
            };
            logger::error(tag, format!("stdout:\n{text}"));
        }
        if !stderr_trimmed.is_empty() {
            let text = if is_network {
                stderr_trimmed.to_string()
            } else {
                truncate_for_log(stderr_trimmed, 3000)
            };
            logger::error(tag, format!("stderr:\n{text}"));
        }
    }

    Ok(output)
}

fn run_git(repo_path: &str, args: &[&str]) -> Result<String, String> {
    let output = exec_git(repo_path, args, &[])?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git {:?} exited with {}", args, output.status)
        } else {
            stderr
        });
    }

    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn run_git_optional(repo_path: &str, args: &[&str]) -> String {
    run_git(repo_path, args).unwrap_or_default()
}

fn normalize_newlines(s: &str) -> String {
    s.replace("\r\n", "\n")
}

pub fn inspect_repo(repo_path: &str) -> Result<RepoInfo, String> {
    let root = run_git(repo_path, &["rev-parse", "--show-toplevel"])?
        .trim()
        .to_string();

    let branch = run_git(&root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());

    let is_merging = run_git(&root, &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).is_ok();
    let is_rebasing = check_is_rebasing(&root);
    let conflicts = list_conflict_files(&root)?;
    let changes_count = list_working_changes(&root).map(|v| v.len()).unwrap_or(0);
    let stashes_count = list_stashes(&root).map(|v| v.len()).unwrap_or(0);
    let tags_count = list_tags(&root).map(|v| v.len()).unwrap_or(0);
    let ahead_count = run_git(&root, &["rev-list", "--count", "@{upstream}..HEAD"])
        .ok()
        .and_then(|s| s.trim().parse::<usize>().ok())
        .unwrap_or(0);
    let behind_count = run_git(&root, &["rev-list", "--count", "HEAD..@{upstream}"])
        .ok()
        .and_then(|s| s.trim().parse::<usize>().ok())
        .unwrap_or(0);
    let branches = list_branches(&root)?;

    Ok(RepoInfo {
        path: root,
        branch,
        is_merging,
        is_rebasing,
        changes_count,
        ahead_count,
        behind_count,
        stashes_count,
        tags_count,
        conflicts,
        branches,
    })
}

fn check_is_rebasing(repo_path: &str) -> bool {
    for marker in ["rebase-merge", "rebase-apply"] {
        if let Ok(rel) = run_git(repo_path, &["rev-parse", "--git-path", marker]) {
            let p = Path::new(repo_path).join(rel.trim());
            if p.exists() {
                return true;
            }
        }
    }
    false
}

fn parse_upstream_track(track: &str) -> (usize, usize) {
    let trimmed = track.trim();
    if trimmed.is_empty() {
        return (0, 0);
    }
    let inner = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);

    let mut ahead = 0usize;
    let mut behind = 0usize;
    for part in inner.split(',') {
        let p = part.trim();
        if let Some(n) = p.strip_prefix("ahead ") {
            if let Ok(v) = n.trim().parse::<usize>() {
                ahead = v;
            }
        } else if let Some(n) = p.strip_prefix("behind ") {
            if let Ok(v) = n.trim().parse::<usize>() {
                behind = v;
            }
        }
    }
    (ahead, behind)
}

pub fn list_branches(repo_path: &str) -> Result<Vec<BranchEntry>, String> {
    let format = "%(refname)\t%(refname:short)\t%(HEAD)\t%(objectname:short)\t%(committerdate:relative)\t%(upstream:track)\t%(contents:subject)";
    let format_arg = format!("--format={format}");
    let out = exec_git(
        repo_path,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            &format_arg,
            "refs/heads",
            "refs/remotes",
        ],
        &[("LC_ALL", "C")],
    )?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git for-each-ref exited with {}", out.status)
        } else {
            stderr
        });
    }
    let output = String::from_utf8_lossy(&out.stdout);

    let mut branches = Vec::new();
    for line in output.lines() {
        let parts: Vec<&str> = line.splitn(7, '\t').collect();
        if parts.len() < 7 {
            continue;
        }
        let full_ref = parts[0];
        if full_ref.ends_with("/HEAD") {
            continue;
        }
        let is_remote = full_ref.starts_with("refs/remotes/");
        let (ahead_count, behind_count) = if is_remote {
            (0, 0)
        } else {
            parse_upstream_track(parts[5])
        };
        branches.push(BranchEntry {
            name: parts[1].to_string(),
            is_remote,
            is_current: parts[2].trim() == "*",
            commit_hash: parts[3].to_string(),
            commit_date: parts[4].to_string(),
            subject: parts[6].to_string(),
            ahead_count,
            behind_count,
        });
    }

    Ok(branches)
}

struct PorcelainEntry {
    x: char,
    y: char,
    path: String,
    old_path: Option<String>,
}

fn parse_porcelain_status(output: &str) -> Vec<PorcelainEntry> {
    let mut entries = Vec::new();

    for line in output.lines() {
        if line.len() < 4 {
            continue;
        }
        let xy = &line[0..2];
        let is_unmerged = matches!(xy, "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU");
        if is_unmerged {
            continue;
        }

        let mut chars = xy.chars();
        let x = chars.next().unwrap_or(' ');
        let y = chars.next().unwrap_or(' ');

        let raw_path = line[3..].trim();
        let (old_path, path) = if let Some((old_part, new_part)) = raw_path.split_once(" -> ") {
            (
                Some(old_part.trim().trim_matches('"').to_string()),
                new_part.trim().trim_matches('"').to_string(),
            )
        } else {
            (None, raw_path.trim_matches('"').to_string())
        };

        entries.push(PorcelainEntry {
            x,
            y,
            path,
            old_path,
        });
    }

    entries
}

pub fn list_working_changes(repo_path: &str) -> Result<Vec<WorkingChangeEntry>, String> {
    let output = run_git(repo_path, &["status", "--porcelain=v1", "-uall"])?;
    let mut changes = Vec::new();

    for entry in parse_porcelain_status(&output) {
        if entry.x == '?' && entry.y == '?' {
            changes.push(WorkingChangeEntry {
                path: entry.path,
                status: "U".to_string(),
                staged: false,
                unstaged: true,
            });
            continue;
        }

        let status = if entry.x != ' ' {
            entry.x.to_string()
        } else {
            entry.y.to_string()
        };

        changes.push(WorkingChangeEntry {
            path: entry.path,
            status,
            staged: entry.x != ' ',
            unstaged: entry.y != ' ',
        });
    }

    Ok(changes)
}

pub fn get_working_file_diff(repo_path: &str, file_path: &str) -> Result<TwoWayDiffData, String> {
    let left_content = normalize_newlines(&run_git_optional(
        repo_path,
        &["show", &format!("HEAD:{file_path}")],
    ));

    let full_path = Path::new(repo_path).join(file_path);
    let right_content = match fs::read_to_string(&full_path) {
        Ok(content) => normalize_newlines(&content),
        Err(_) => String::new(),
    };

    Ok(compute_two_way_diff(
        file_path.to_string(),
        "HEAD".to_string(),
        "Working Tree".to_string(),
        left_content,
        right_content,
    ))
}

pub fn commit_changes(
    repo_path: &str,
    files: &[String],
    message: &str,
    push: bool,
    amend: bool,
) -> Result<CommitResult, String> {
    let trimmed_msg = message.trim();
    if trimmed_msg.is_empty() {
        return Err("Commit message cannot be empty".to_string());
    }
    if !amend && files.is_empty() {
        return Err("No files selected to commit".to_string());
    }

    let mut has_unselected_staged = false;
    let mut commit_paths: Vec<String> = Vec::new();

    if !files.is_empty() {
        let status_out = run_git(repo_path, &["status", "--porcelain=v1", "-uall"])?;
        let porcelain = parse_porcelain_status(&status_out);
        let selected_set: HashSet<&str> = files.iter().map(|s| s.as_str()).collect();

        has_unselected_staged = porcelain.iter().any(|entry| {
            entry.x != ' ' && entry.x != '?' && !selected_set.contains(entry.path.as_str())
        });

        let mut files_to_stage: Vec<&str> = Vec::new();
        for f in files {
            let matching: Vec<&PorcelainEntry> =
                porcelain.iter().filter(|e| e.path == *f).collect();

            // Only run `git add` when the file actually has unstaged/untracked changes.
            // Already-staged deletions (`D `), whether from `git rm` or `git rm --cached`,
            // fail or get re-added if passed to `git add -- <file>`.
            let needs_stage = if matching.is_empty() {
                Path::new(repo_path).join(f).exists()
            } else {
                matching.iter().any(|e| (e.x == '?' && e.y == '?') || e.y != ' ')
            };

            if needs_stage {
                files_to_stage.push(f.as_str());
            }

            if has_unselected_staged {
                for e in &matching {
                    if let Some(old) = &e.old_path {
                        if !commit_paths.contains(old) {
                            commit_paths.push(old.clone());
                        }
                    }
                }
                if !commit_paths.contains(f) {
                    commit_paths.push(f.clone());
                }
            }
        }

        if !files_to_stage.is_empty() {
            let mut add_args: Vec<&str> = vec!["add", "--"];
            add_args.extend(files_to_stage);
            run_git(repo_path, &add_args)?;
        }
    }

    let mut commit_args: Vec<&str> = vec!["commit"];
    if amend {
        commit_args.push("--amend");
    }
    commit_args.push("-m");
    commit_args.push(trimmed_msg);
    if has_unselected_staged && !commit_paths.is_empty() {
        commit_args.push("--");
        for p in &commit_paths {
            commit_args.push(p.as_str());
        }
    }
    run_git(repo_path, &commit_args)?;

    let mut summary = if amend {
        "Amended last commit".to_string()
    } else {
        format!("Committed {} file(s)", files.len())
    };

    if push {
        let push_res = run_git(repo_path, &["push"]);
        if let Err(err) = push_res {
            if err.contains("has no upstream branch") || err.contains("set-upstream") {
                let branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])?
                    .trim()
                    .to_string();
                run_git(repo_path, &["push", "-u", "origin", &branch])?;
                summary = format!("Committed & pushed '{branch}'");
            } else {
                return Err(format!("Committed locally, but push failed: {err}"));
            }
        } else {
            summary = if amend {
                "Amended & pushed commit".to_string()
            } else {
                format!("Committed & pushed {} file(s)", files.len())
            };
        }
    }

    let repo = inspect_repo(repo_path)?;
    Ok(CommitResult {
        message: summary,
        repo,
    })
}

pub fn get_last_commit_message(repo_path: &str) -> Result<String, String> {
    let out = run_git(repo_path, &["log", "-1", "--pretty=%B"])?;
    Ok(out.trim().to_string())
}

pub fn push_current_branch(repo_path: &str) -> Result<CommitResult, String> {
    let branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());

    let push_res = run_git(repo_path, &["push"]);
    if let Err(err) = push_res {
        if err.contains("has no upstream branch") || err.contains("set-upstream") {
            run_git(repo_path, &["push", "-u", "origin", &branch])?;
        } else {
            return Err(err);
        }
    }

    let repo = inspect_repo(repo_path)?;
    Ok(CommitResult {
        message: format!("Pushed '{branch}' to remote"),
        repo,
    })
}

pub fn create_branch(
    repo_path: &str,
    name: &str,
    base_ref: Option<&str>,
    checkout: bool,
) -> Result<RepoInfo, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Branch name cannot be empty".to_string());
    }

    let base = base_ref.map(|s| s.trim()).filter(|s| !s.is_empty());
    if checkout {
        match base {
            Some(b) => run_git(repo_path, &["checkout", "-b", trimmed, b])?,
            None => run_git(repo_path, &["checkout", "-b", trimmed])?,
        };
    } else {
        match base {
            Some(b) => run_git(repo_path, &["branch", trimmed, b])?,
            None => run_git(repo_path, &["branch", trimmed])?,
        };
    }

    inspect_repo(repo_path)
}

pub fn checkout_branch(
    repo_path: &str,
    branch: &str,
    is_remote: bool,
) -> Result<RepoInfo, String> {
    if is_remote {
        if let Some((_, local_name)) = branch.split_once('/') {
            // If local branch already exists, switch to it; otherwise track remote
            let local_ref = format!("refs/heads/{local_name}");
            if run_git(repo_path, &["show-ref", "--verify", "--quiet", &local_ref]).is_ok() {
                run_git(repo_path, &["checkout", local_name])?;
            } else {
                run_git(repo_path, &["checkout", "--track", branch])?;
            }
        } else {
            run_git(repo_path, &["checkout", branch])?;
        }
    } else {
        run_git(repo_path, &["checkout", branch])?;
    }

    inspect_repo(repo_path)
}

pub fn discard_file_changes(
    repo_path: &str,
    file_path: &str,
    is_untracked: bool,
) -> Result<RepoInfo, String> {
    if is_untracked {
        let full_path = Path::new(repo_path).join(file_path);
        if full_path.exists() {
            fs::remove_file(&full_path)
                .map_err(|e| format!("Failed to remove {}: {e}", full_path.display()))?;
        }
    } else if run_git(repo_path, &["cat-file", "-e", &format!("HEAD:{file_path}")]).is_ok() {
        run_git(repo_path, &["checkout", "HEAD", "--", file_path])?;
    } else {
        // Staged new file not present in HEAD: unstage and remove from working tree
        run_git(repo_path, &["rm", "--cached", "-f", "--", file_path])?;
        let full_path = Path::new(repo_path).join(file_path);
        if full_path.exists() {
            fs::remove_file(&full_path)
                .map_err(|e| format!("Failed to remove {}: {e}", full_path.display()))?;
        }
    }
    inspect_repo(repo_path)
}

pub fn list_conflict_files(repo_path: &str) -> Result<Vec<ConflictFileEntry>, String> {
    let output = run_git(repo_path, &["status", "--porcelain=v1"])?;
    let mut conflicts = Vec::new();

    for line in output.lines() {
        if line.len() < 4 {
            continue;
        }
        let xy = &line[0..2];
        let is_unmerged = matches!(xy, "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU");
        if is_unmerged {
            let file_path = line[3..].trim().trim_matches('"').to_string();
            conflicts.push(ConflictFileEntry {
                path: file_path,
                status: xy.to_string(),
            });
        }
    }

    Ok(conflicts)
}

fn parse_commit_lines(output: &str) -> Vec<CommitEntry> {
    let mut commits = Vec::new();
    for line in output.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\x1f').collect();
        if parts.len() < 7 {
            continue;
        }
        let parents = parts[2]
            .split_whitespace()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .collect();
        let refs = parts[3]
            .split(", ")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .collect();

        commits.push(CommitEntry {
            hash: parts[0].to_string(),
            short_hash: parts[1].to_string(),
            parents,
            refs,
            subject: parts[4].to_string(),
            author: parts[5].to_string(),
            date: parts[6].to_string(),
        });
    }
    commits
}

pub fn get_git_log(
    repo_path: &str,
    branch: Option<&str>,
    limit: usize,
) -> Result<Vec<CommitEntry>, String> {
    let limit_str = limit.clamp(1, 500).to_string();
    let format = "--format=%H%x1f%h%x1f%P%x1f%D%x1f%s%x1f%an%x1f%cr";
    let mut args = vec!["log", "--topo-order", "-n", &limit_str, format];
    match branch {
        Some(b) if !b.trim().is_empty() => args.push(b),
        _ => args.push("--all"),
    }

    let output = run_git(repo_path, &args)?;
    Ok(parse_commit_lines(&output))
}

fn parse_name_status(output: &str) -> Vec<ChangedFile> {
    let mut files = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.split('\t').collect();
        if parts.len() < 2 {
            continue;
        }
        let raw_status = parts[0];
        let code = raw_status.chars().next().unwrap_or('M').to_string();
        if (code == "R" || code == "C") && parts.len() >= 3 {
            files.push(ChangedFile {
                old_path: Some(parts[1].to_string()),
                path: parts[2].to_string(),
                status: code,
            });
        } else {
            files.push(ChangedFile {
                old_path: None,
                path: parts[1].to_string(),
                status: code,
            });
        }
    }
    files
}

pub fn get_commit_files(repo_path: &str, commit_hash: &str) -> Result<Vec<ChangedFile>, String> {
    let output = run_git(
        repo_path,
        &[
            "show",
            "--name-status",
            "--pretty=format:",
            "--first-parent",
            "-m",
            commit_hash,
        ],
    )?;
    Ok(parse_name_status(&output))
}

pub fn compare_commits(
    repo_path: &str,
    base_hash: &str,
    target_hash: &str,
) -> Result<Vec<ChangedFile>, String> {
    let output = run_git(repo_path, &["diff", "--name-status", base_hash, target_hash])?;
    Ok(parse_name_status(&output))
}

pub fn get_commits_file_diff(
    repo_path: &str,
    base_hash: &str,
    target_hash: &str,
    file_path: &str,
    old_path: Option<&str>,
) -> Result<TwoWayDiffData, String> {
    let left_path = old_path.unwrap_or(file_path);
    let left_content = normalize_newlines(&run_git_optional(
        repo_path,
        &["show", &format!("{base_hash}:{left_path}")],
    ));
    let right_content = normalize_newlines(&run_git_optional(
        repo_path,
        &["show", &format!("{target_hash}:{file_path}")],
    ));
    let s1 = &base_hash[..base_hash.len().min(7)];
    let s2 = &target_hash[..target_hash.len().min(7)];

    Ok(compute_two_way_diff(
        file_path.to_string(),
        s1.to_string(),
        s2.to_string(),
        left_content,
        right_content,
    ))
}

pub fn get_commit_file_diff(
    repo_path: &str,
    commit_hash: &str,
    file_path: &str,
    old_path: Option<&str>,
) -> Result<TwoWayDiffData, String> {
    let left_path = old_path.unwrap_or(file_path);
    let parent_ref = format!("{commit_hash}~1");
    let has_parent = run_git(repo_path, &["rev-parse", "--verify", "--quiet", &parent_ref]).is_ok();

    let left_content = if has_parent {
        normalize_newlines(&run_git_optional(
            repo_path,
            &["show", &format!("{parent_ref}:{left_path}")],
        ))
    } else {
        String::new()
    };

    let right_content = normalize_newlines(&run_git_optional(
        repo_path,
        &["show", &format!("{commit_hash}:{file_path}")],
    ));

    let short = &commit_hash[..commit_hash.len().min(7)];
    let left_label = if has_parent {
        format!("{short}~1 (Parent)")
    } else {
        "Empty (Root)".to_string()
    };
    let right_label = format!("{short} (Commit)");

    Ok(compute_two_way_diff(
        file_path.to_string(),
        left_label,
        right_label,
        left_content,
        right_content,
    ))
}

pub fn compare_branches(repo_path: &str, target_branch: &str) -> Result<BranchCompareData, String> {
    let current_branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());

    let format = "--format=%H%x1f%h%x1f%P%x1f%D%x1f%s%x1f%an%x1f%cr";
    let incoming_range = format!("HEAD..{target_branch}");
    let outgoing_range = format!("{target_branch}..HEAD");

    let incoming_out = run_git(
        repo_path,
        &["log", "--topo-order", "-n", "100", format, &incoming_range],
    )?;
    let outgoing_out = run_git(
        repo_path,
        &["log", "--topo-order", "-n", "100", format, &outgoing_range],
    )?;

    let diff_out = run_git(repo_path, &["diff", "--name-status", "HEAD", target_branch])?;

    Ok(BranchCompareData {
        current_branch,
        target_branch: target_branch.to_string(),
        incoming_commits: parse_commit_lines(&incoming_out),
        outgoing_commits: parse_commit_lines(&outgoing_out),
        changed_files: parse_name_status(&diff_out),
    })
}

pub fn get_branch_file_diff(
    repo_path: &str,
    target_branch: &str,
    file_path: &str,
    old_path: Option<&str>,
) -> Result<TwoWayDiffData, String> {
    let current_branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());

    let left_path = old_path.unwrap_or(file_path);
    let left_content = normalize_newlines(&run_git_optional(
        repo_path,
        &["show", &format!("HEAD:{left_path}")],
    ));
    let right_content = normalize_newlines(&run_git_optional(
        repo_path,
        &["show", &format!("{target_branch}:{file_path}")],
    ));

    Ok(compute_two_way_diff(
        file_path.to_string(),
        format!("{current_branch} (Current)"),
        target_branch.to_string(),
        left_content,
        right_content,
    ))
}

pub fn fetch_repo(repo_path: &str) -> Result<RepoInfo, String> {
    run_git(repo_path, &["fetch", "--all", "--prune"])?;
    inspect_repo(repo_path)
}

pub fn pull_branch(repo_path: &str, branch: Option<&str>) -> Result<MergeResult, String> {
    let current_branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());

    let target = branch
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(&current_branch);

    if target == current_branch {
        // If user hasn't configured pull.rebase or pull.ff, default to --no-rebase (merge)
        // so diverged branches reconcile cleanly (or enter the 3-way conflict resolver)
        // instead of failing with Git 2.27+'s "Need to specify how to reconcile divergent branches".
        let has_pull_strategy = run_git(repo_path, &["config", "--get", "pull.rebase"]).is_ok()
            || run_git(repo_path, &["config", "--get", "pull.ff"]).is_ok();
        let pull_args: &[&str] = if has_pull_strategy {
            &["pull", "--no-edit"]
        } else {
            &["pull", "--no-rebase", "--no-edit"]
        };
        let output = exec_git(repo_path, pull_args, &[])?;

        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let combined = match (stdout.is_empty(), stderr.is_empty()) {
            (false, false) => format!("{stdout}\n{stderr}"),
            (false, true) => stdout.clone(),
            (true, false) => stderr.clone(),
            (true, true) => String::new(),
        };

        let repo = inspect_repo(repo_path)?;

        if output.status.success() {
            let status = if stdout.contains("Already up to date") {
                "up_to_date"
            } else {
                "merged"
            };
            return Ok(MergeResult {
                status: status.to_string(),
                message: summarize_git_output(&format!("Pulled '{target}'"), &stdout),
                repo,
            });
        }

        if !repo.conflicts.is_empty() || repo.is_merging {
            return Ok(MergeResult {
                status: "conflicts".to_string(),
                message: format!(
                    "Pull on '{target}' produced {} conflict(s)",
                    repo.conflicts.len()
                ),
                repo,
            });
        }

        return Err(if combined.is_empty() {
            format!("git pull failed on '{target}'")
        } else {
            combined
        });
    }

    // Update a non-current local branch via fast-forward fetch without switching HEAD
    let upstream_arg = format!("{target}@{{upstream}}");
    let (remote, remote_branch) = match run_git(
        repo_path,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", &upstream_arg],
    ) {
        Ok(up) => {
            let trimmed = up.trim();
            if let Some((r, b)) = trimmed.split_once('/') {
                (r.to_string(), b.to_string())
            } else {
                ("origin".to_string(), target.to_string())
            }
        }
        Err(_) => ("origin".to_string(), target.to_string()),
    };

    let refspec = format!("{remote_branch}:{target}");
    run_git(repo_path, &["fetch", &remote, &refspec])?;
    let repo = inspect_repo(repo_path)?;

    Ok(MergeResult {
        status: "merged".to_string(),
        message: format!("Updated local '{target}' from '{remote}/{remote_branch}'"),
        repo,
    })
}

pub fn merge_branch(repo_path: &str, target_branch: &str) -> Result<MergeResult, String> {
    let output = exec_git(repo_path, &["merge", "--no-edit", target_branch], &[])?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let combined = match (stdout.is_empty(), stderr.is_empty()) {
        (false, false) => format!("{stdout}\n{stderr}"),
        (false, true) => stdout.clone(),
        (true, false) => stderr.clone(),
        (true, true) => String::new(),
    };

    let repo = inspect_repo(repo_path)?;

    if output.status.success() {
        let status = if stdout.contains("Already up to date") {
            "up_to_date"
        } else {
            "merged"
        };
        return Ok(MergeResult {
            status: status.to_string(),
            message: summarize_git_output(&format!("Merged '{target_branch}'"), &stdout),
            repo,
        });
    }

    if !repo.conflicts.is_empty() || repo.is_merging {
        return Ok(MergeResult {
            status: "conflicts".to_string(),
            message: format!(
                "Merge from {target_branch} produced {} conflict(s)",
                repo.conflicts.len()
            ),
            repo,
        });
    }

    Err(if combined.is_empty() {
        format!("git merge {target_branch} failed")
    } else {
        combined
    })
}

pub fn complete_merge(repo_path: &str, message: Option<&str>) -> Result<RepoInfo, String> {
    let conflicts = list_conflict_files(repo_path)?;
    if !conflicts.is_empty() {
        return Err(format!(
            "There are still {} unresolved conflict(s)",
            conflicts.len()
        ));
    }

    match message.map(|m| m.trim()).filter(|m| !m.is_empty()) {
        Some(msg) => {
            run_git(repo_path, &["commit", "-m", msg])?;
        }
        None => {
            run_git(repo_path, &["commit", "--no-edit"])?;
        }
    }

    inspect_repo(repo_path)
}

pub fn abort_merge(repo_path: &str) -> Result<RepoInfo, String> {
    run_git(repo_path, &["merge", "--abort"])?;
    inspect_repo(repo_path)
}

pub fn delete_branch(repo_path: &str, branch: &str, force: bool) -> Result<RepoInfo, String> {
    let flag = if force { "-D" } else { "-d" };
    run_git(repo_path, &["branch", flag, branch])?;
    inspect_repo(repo_path)
}

pub fn rename_branch(repo_path: &str, old_name: &str, new_name: &str) -> Result<RepoInfo, String> {
    let trimmed = new_name.trim();
    if trimmed.is_empty() {
        return Err("New branch name cannot be empty".to_string());
    }
    run_git(repo_path, &["branch", "-m", old_name, trimmed])?;
    inspect_repo(repo_path)
}

pub fn list_stashes(repo_path: &str) -> Result<Vec<StashEntry>, String> {
    let output = run_git(
        repo_path,
        &["stash", "list", "--format=%gd%x1f%gs%x1f%cr"],
    )?;
    let mut entries = Vec::new();
    for (idx, line) in output.lines().enumerate() {
        let parts: Vec<&str> = line.split('\x1f').collect();
        if parts.len() < 3 {
            continue;
        }
        entries.push(StashEntry {
            index: idx,
            reference: parts[0].to_string(),
            message: parts[1].to_string(),
            date: parts[2].to_string(),
        });
    }
    Ok(entries)
}

pub fn stash_save(
    repo_path: &str,
    message: Option<&str>,
    include_untracked: bool,
) -> Result<RepoInfo, String> {
    let mut args = vec!["stash", "push"];
    if include_untracked {
        args.push("-u");
    }
    let trimmed = message.map(|m| m.trim()).filter(|m| !m.is_empty());
    if let Some(m) = trimmed {
        args.push("-m");
        args.push(m);
    }
    run_git(repo_path, &args)?;
    inspect_repo(repo_path)
}

pub fn stash_apply(repo_path: &str, reference: &str, pop: bool) -> Result<MergeResult, String> {
    let sub = if pop { "pop" } else { "apply" };
    let output = exec_git(repo_path, &["stash", sub, reference], &[])?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let combined = match (stdout.is_empty(), stderr.is_empty()) {
        (false, false) => format!("{stdout}\n{stderr}"),
        (false, true) => stdout,
        (true, false) => stderr,
        (true, true) => String::new(),
    };
    let repo = inspect_repo(repo_path)?;

    if output.status.success() {
        return Ok(MergeResult {
            status: "merged".to_string(),
            message: format!("Stash {sub} succeeded ({reference})"),
            repo,
        });
    }
    if !repo.conflicts.is_empty() {
        return Ok(MergeResult {
            status: "conflicts".to_string(),
            message: format!("Stash {sub} produced {} conflict(s)", repo.conflicts.len()),
            repo,
        });
    }
    Err(if combined.is_empty() {
        format!("git stash {sub} failed")
    } else {
        combined
    })
}

pub fn stash_drop(repo_path: &str, reference: &str) -> Result<RepoInfo, String> {
    run_git(repo_path, &["stash", "drop", reference])?;
    inspect_repo(repo_path)
}

pub fn list_tags(repo_path: &str) -> Result<Vec<TagEntry>, String> {
    let format = "%(refname:short)\t%(objectname:short)\t%(creatordate:relative)\t%(contents:subject)";
    let output = run_git(
        repo_path,
        &[
            "for-each-ref",
            "--sort=-creatordate",
            &format!("--format={format}"),
            "refs/tags",
        ],
    )?;
    let mut tags = Vec::new();
    for line in output.lines() {
        let parts: Vec<&str> = line.splitn(4, '\t').collect();
        if parts.len() < 4 {
            continue;
        }
        tags.push(TagEntry {
            name: parts[0].to_string(),
            commit_hash: parts[1].to_string(),
            date: parts[2].to_string(),
            subject: parts[3].to_string(),
        });
    }
    Ok(tags)
}

pub fn create_tag(
    repo_path: &str,
    name: &str,
    target: Option<&str>,
    message: Option<&str>,
) -> Result<RepoInfo, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Tag name cannot be empty".to_string());
    }
    let msg = message.map(|m| m.trim()).filter(|m| !m.is_empty());
    let tgt = target.map(|t| t.trim()).filter(|t| !t.is_empty());

    let mut args = vec!["tag"];
    if let Some(m) = msg {
        args.push("-a");
        args.push(trimmed);
        args.push("-m");
        args.push(m);
    } else {
        args.push(trimmed);
    }
    if let Some(t) = tgt {
        args.push(t);
    }
    run_git(repo_path, &args)?;
    inspect_repo(repo_path)
}

pub fn delete_tag(repo_path: &str, name: &str) -> Result<RepoInfo, String> {
    run_git(repo_path, &["tag", "-d", name])?;
    inspect_repo(repo_path)
}

fn run_conflict_capable_git(
    repo_path: &str,
    args: &[&str],
    extra_envs: &[(&str, &str)],
    ok_msg: String,
    conflict_prefix: &str,
) -> Result<MergeResult, String> {
    let output = exec_git(repo_path, args, extra_envs)?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let combined = match (stdout.is_empty(), stderr.is_empty()) {
        (false, false) => format!("{stdout}\n{stderr}"),
        (false, true) => stdout,
        (true, false) => stderr,
        (true, true) => String::new(),
    };

    let repo = inspect_repo(repo_path)?;
    if output.status.success() {
        return Ok(MergeResult {
            status: "merged".to_string(),
            message: ok_msg,
            repo,
        });
    }
    if !repo.conflicts.is_empty() || repo.is_merging || repo.is_rebasing {
        return Ok(MergeResult {
            status: "conflicts".to_string(),
            message: format!("{conflict_prefix} ({} conflict(s))", repo.conflicts.len()),
            repo,
        });
    }
    Err(if combined.is_empty() {
        format!("git {:?} failed", args)
    } else {
        combined
    })
}

pub fn cherry_pick_commit(repo_path: &str, commit_hash: &str) -> Result<MergeResult, String> {
    let short = &commit_hash[..commit_hash.len().min(7)];
    run_conflict_capable_git(
        repo_path,
        &["cherry-pick", commit_hash],
        &[],
        format!("Cherry-picked {short}"),
        &format!("Cherry-pick {short} produced conflicts"),
    )
}

pub fn revert_commit(repo_path: &str, commit_hash: &str) -> Result<MergeResult, String> {
    let short = &commit_hash[..commit_hash.len().min(7)];
    run_conflict_capable_git(
        repo_path,
        &["revert", "--no-edit", commit_hash],
        &[],
        format!("Reverted {short}"),
        &format!("Revert {short} produced conflicts"),
    )
}

pub fn reset_to_commit(
    repo_path: &str,
    commit_hash: &str,
    mode: &str,
) -> Result<RepoInfo, String> {
    let flag = match mode {
        "soft" => "--soft",
        "mixed" => "--mixed",
        "hard" => "--hard",
        other => return Err(format!("Unsupported reset mode: {other}")),
    };
    run_git(repo_path, &["reset", flag, commit_hash])?;
    inspect_repo(repo_path)
}

pub fn rebase_branch(repo_path: &str, onto_ref: &str) -> Result<MergeResult, String> {
    run_conflict_capable_git(
        repo_path,
        &["rebase", onto_ref],
        &[("GIT_EDITOR", "true")],
        format!("Rebased current branch onto '{onto_ref}'"),
        &format!("Rebase onto '{onto_ref}' paused on conflicts"),
    )
}

pub fn continue_rebase(repo_path: &str) -> Result<MergeResult, String> {
    let conflicts = list_conflict_files(repo_path)?;
    if !conflicts.is_empty() {
        return Err(format!(
            "There are still {} unresolved conflict(s)",
            conflicts.len()
        ));
    }
    run_conflict_capable_git(
        repo_path,
        &["rebase", "--continue"],
        &[("GIT_EDITOR", "true")],
        "Rebase completed".to_string(),
        "Rebase paused on next conflict",
    )
}

pub fn abort_rebase(repo_path: &str) -> Result<RepoInfo, String> {
    run_git(repo_path, &["rebase", "--abort"])?;
    inspect_repo(repo_path)
}

fn shell_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

pub fn run_interactive_rebase(
    repo_path: &str,
    base_hash: &str,
    items: &[RebasePlanItem],
) -> Result<MergeResult, String> {
    if items.is_empty() {
        return Err("Rebase plan is empty".to_string());
    }

    let mut todo_lines = Vec::new();
    for item in items {
        match item.action.as_str() {
            "drop" => {
                todo_lines.push(format!("drop {}", item.hash));
            }
            "reword" => {
                todo_lines.push(format!("pick {}", item.hash));
                if let Some(msg) = item.new_message.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                    todo_lines.push(format!("exec git commit --amend -m {}", shell_single_quote(msg)));
                }
            }
            "squash" => {
                todo_lines.push(format!("squash {}", item.hash));
            }
            "fixup" => {
                todo_lines.push(format!("fixup {}", item.hash));
            }
            _ => {
                todo_lines.push(format!("pick {}", item.hash));
            }
        }
    }

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let todo_path = std::env::temp_dir().join(format!("gitmerged-rebase-todo-{stamp}.txt"));
    fs::write(&todo_path, format!("{}\n", todo_lines.join("\n")))
        .map_err(|e| format!("Failed to write rebase plan: {e}"))?;

    let seq_editor = format!("cp {}", shell_single_quote(&todo_path.to_string_lossy()));
    let res = run_conflict_capable_git(
        repo_path,
        &["rebase", "-i", base_hash],
        &[("GIT_SEQUENCE_EDITOR", &seq_editor), ("GIT_EDITOR", "true")],
        "Interactive rebase completed".to_string(),
        "Interactive rebase paused on conflicts",
    );

    let _ = fs::remove_file(&todo_path);
    res
}

pub fn read_three_stages(
    repo_path: &str,
    file_path: &str,
) -> Result<(String, String, String), String> {
    // Stage 1 = base (common ancestor), Stage 2 = ours (local), Stage 3 = theirs (remote)
    let base = run_git_optional(repo_path, &["show", &format!(":1:{file_path}")]);
    let ours = run_git_optional(repo_path, &["show", &format!(":2:{file_path}")]);
    let theirs = run_git_optional(repo_path, &["show", &format!(":3:{file_path}")]);

    Ok((
        normalize_newlines(&base),
        normalize_newlines(&ours),
        normalize_newlines(&theirs),
    ))
}

pub fn save_and_stage(
    repo_path: &str,
    file_path: &str,
    content: &str,
    stage: bool,
) -> Result<(), String> {
    let full_path = Path::new(repo_path).join(file_path);
    fs::write(&full_path, content)
        .map_err(|e| format!("Failed to write {}: {e}", full_path.display()))?;

    if stage {
        run_git(repo_path, &["add", "--", file_path])?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_commit_log_lines() {
        let raw = "abcdef1234567890\x1fabcdef1\x1f1111111 2222222\x1fHEAD -> feature/x, origin/master\x1fMerge branch 'master'\x1fAlice\x1f2 hours ago\n";
        let commits = parse_commit_lines(raw);
        assert_eq!(commits.len(), 1);
        assert_eq!(commits[0].short_hash, "abcdef1");
        assert_eq!(commits[0].parents, vec!["1111111", "2222222"]);
        assert_eq!(commits[0].refs, vec!["HEAD -> feature/x", "origin/master"]);
        assert_eq!(commits[0].subject, "Merge branch 'master'");
        assert_eq!(commits[0].author, "Alice");
    }

    #[test]
    fn parses_name_status_with_renames() {
        let raw = "M\tsrc/main.rs\nA\tsrc/new.rs\nR100\tsrc/old.rs\tsrc/renamed.rs\n";
        let files = parse_name_status(raw);
        assert_eq!(files.len(), 3);
        assert_eq!(files[0].status, "M");
        assert_eq!(files[0].path, "src/main.rs");
        assert_eq!(files[2].status, "R");
        assert_eq!(files[2].old_path.as_deref(), Some("src/old.rs"));
        assert_eq!(files[2].path, "src/renamed.rs");
    }

    fn init_temp_repo(name: &str) -> std::path::PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("gitmerged-test-{name}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        let p = dir.to_string_lossy().to_string();
        run_git(&p, &["init"]).unwrap();
        run_git(&p, &["config", "user.email", "test@example.com"]).unwrap();
        run_git(&p, &["config", "user.name", "Test User"]).unwrap();
        dir
    }

    #[test]
    fn commit_handles_staged_unstaged_and_cached_deletions() {
        let dir = init_temp_repo("deletions");
        let p = dir.to_string_lossy().to_string();

        // Initial commit with 4 files
        fs::create_dir_all(dir.join(".datus/skills")).unwrap();
        fs::write(dir.join(".datus/skills/.install-meta.json"), "{}\n").unwrap();
        fs::write(dir.join("unstaged-del.txt"), "bye\n").unwrap();
        fs::write(dir.join("cached-del.txt"), "keep-local\n").unwrap();
        fs::write(dir.join("keep.txt"), "v1\n").unwrap();
        run_git(&p, &["add", "."]).unwrap();
        run_git(&p, &["commit", "-m", "init"]).unwrap();

        // 1) Staged deletion (git rm) + unstaged modification + unchecked unstaged file
        run_git(&p, &["rm", ".datus/skills/.install-meta.json"]).unwrap();
        fs::write(dir.join("keep.txt"), "v2\n").unwrap();
        fs::write(dir.join("unselected.txt"), "ignore me\n").unwrap();

        commit_changes(
            &p,
            &[
                ".datus/skills/.install-meta.json".to_string(),
                "keep.txt".to_string(),
            ],
            "delete meta and update keep",
            false,
            false,
        )
        .expect("staged deletion commit should succeed");

        assert!(run_git(&p, &["cat-file", "-e", "HEAD:.datus/skills/.install-meta.json"]).is_err());
        let remaining = list_working_changes(&p).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].path, "unselected.txt");

        // 2) Unstaged deletion (fs::remove_file)
        fs::remove_file(dir.join("unstaged-del.txt")).unwrap();
        commit_changes(
            &p,
            &["unstaged-del.txt".to_string()],
            "delete unstaged file",
            false,
            false,
        )
        .expect("unstaged deletion commit should succeed");
        assert!(run_git(&p, &["cat-file", "-e", "HEAD:unstaged-del.txt"]).is_err());

        // 3) Cached deletion (git rm --cached) + .gitignore while file remains on disk
        fs::write(dir.join(".gitignore"), "cached-del.txt\n").unwrap();
        run_git(&p, &["rm", "--cached", "cached-del.txt"]).unwrap();
        commit_changes(
            &p,
            &["cached-del.txt".to_string(), ".gitignore".to_string()],
            "untrack cached-del",
            false,
            false,
        )
        .expect("git rm --cached commit should succeed");
        assert!(run_git(&p, &["cat-file", "-e", "HEAD:cached-del.txt"]).is_err());
        assert!(dir.join("cached-del.txt").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn commit_preserves_unselected_staged_file_alongside_staged_deletion() {
        let dir = init_temp_repo("unselected-staged");
        let p = dir.to_string_lossy().to_string();

        fs::write(dir.join("del.txt"), "gone\n").unwrap();
        fs::write(dir.join("other.txt"), "v1\n").unwrap();
        run_git(&p, &["add", "."]).unwrap();
        run_git(&p, &["commit", "-m", "init"]).unwrap();

        run_git(&p, &["rm", "del.txt"]).unwrap();
        fs::write(dir.join("other.txt"), "v2\n").unwrap();
        run_git(&p, &["add", "other.txt"]).unwrap();

        commit_changes(&p, &["del.txt".to_string()], "only delete del.txt", false, false)
            .expect("commit with unselected staged file should succeed");

        assert!(run_git(&p, &["cat-file", "-e", "HEAD:del.txt"]).is_err());
        let remaining = list_working_changes(&p).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].path, "other.txt");
        assert!(remaining[0].staged);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn discard_handles_staged_deletion_and_staged_new_file() {
        let dir = init_temp_repo("discard");
        let p = dir.to_string_lossy().to_string();

        fs::write(dir.join("tracked.txt"), "hello\n").unwrap();
        run_git(&p, &["add", "."]).unwrap();
        run_git(&p, &["commit", "-m", "init"]).unwrap();

        // Discard staged deletion restores the file
        run_git(&p, &["rm", "tracked.txt"]).unwrap();
        discard_file_changes(&p, "tracked.txt", false).unwrap();
        assert!(dir.join("tracked.txt").exists());
        assert!(list_working_changes(&p).unwrap().is_empty());

        // Discard staged new file removes it from index and disk
        fs::write(dir.join("brand-new.txt"), "new\n").unwrap();
        run_git(&p, &["add", "brand-new.txt"]).unwrap();
        discard_file_changes(&p, "brand-new.txt", false).unwrap();
        assert!(!dir.join("brand-new.txt").exists());
        assert!(list_working_changes(&p).unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_upstream_track_handles_all_formats() {
        assert_eq!(parse_upstream_track(""), (0, 0));
        assert_eq!(parse_upstream_track("[gone]"), (0, 0));
        assert_eq!(parse_upstream_track("[ahead 3]"), (3, 0));
        assert_eq!(parse_upstream_track("[behind 5]"), (0, 5));
        assert_eq!(parse_upstream_track("[ahead 2, behind 7]"), (2, 7));
        assert_eq!(parse_upstream_track("  [ahead 1, behind 4]  "), (1, 4));
    }

    #[test]
    fn fetch_updates_behind_count_on_repo_and_branches() {
        let base = std::env::temp_dir().join(format!(
            "gitmerged-test-behind-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let remote_dir = base.join("remote.git");
        let work_a = base.join("work_a");
        let work_b = base.join("work_b");
        fs::create_dir_all(&remote_dir).unwrap();
        fs::create_dir_all(&work_a).unwrap();

        let remote_p = remote_dir.to_string_lossy().to_string();
        let a_p = work_a.to_string_lossy().to_string();
        let b_p = work_b.to_string_lossy().to_string();

        run_git(&remote_p, &["init", "--bare"]).unwrap();
        run_git(&a_p, &["init"]).unwrap();
        run_git(&a_p, &["config", "user.email", "test@example.com"]).unwrap();
        run_git(&a_p, &["config", "user.name", "Test User"]).unwrap();
        fs::write(work_a.join("f.txt"), "v1\n").unwrap();
        run_git(&a_p, &["add", "."]).unwrap();
        run_git(&a_p, &["commit", "-m", "init"]).unwrap();
        run_git(&a_p, &["remote", "add", "origin", &remote_p]).unwrap();
        let default_branch = run_git(&a_p, &["rev-parse", "--abbrev-ref", "HEAD"])
            .unwrap()
            .trim()
            .to_string();
        run_git(&a_p, &["push", "-u", "origin", &default_branch]).unwrap();

        // Clone into work_b and push two commits to remote
        run_git(
            &base.to_string_lossy(),
            &["clone", &remote_p, &b_p],
        )
        .unwrap();
        run_git(&b_p, &["config", "user.email", "test@example.com"]).unwrap();
        run_git(&b_p, &["config", "user.name", "Test User"]).unwrap();
        fs::write(work_b.join("f.txt"), "v2\n").unwrap();
        run_git(&b_p, &["add", "."]).unwrap();
        run_git(&b_p, &["commit", "-m", "remote commit 1"]).unwrap();
        fs::write(work_b.join("f.txt"), "v3\n").unwrap();
        run_git(&b_p, &["add", "."]).unwrap();
        run_git(&b_p, &["commit", "-m", "remote commit 2"]).unwrap();
        run_git(&b_p, &["push", "origin", &default_branch]).unwrap();

        // Add one local commit on work_a so it is both ahead 1 and behind 2
        fs::write(work_a.join("local.txt"), "local\n").unwrap();
        run_git(&a_p, &["add", "."]).unwrap();
        run_git(&a_p, &["commit", "-m", "local commit"]).unwrap();

        let info = fetch_repo(&a_p).unwrap();
        assert_eq!(info.ahead_count, 1);
        assert_eq!(info.behind_count, 2);
        let cur = info
            .branches
            .iter()
            .find(|b| !b.is_remote && b.name == default_branch)
            .expect("current local branch should exist");
        assert_eq!(cur.ahead_count, 1);
        assert_eq!(cur.behind_count, 2);

        let _ = fs::remove_dir_all(&base);
    }
}
