use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::time::Instant;

use crate::diff3::{
    compute_binary_diff, compute_large_diff_from_strings, compute_two_way_diff,
    parse_unified_diff_to_large_diff, LargeDiffHunk, LargeDiffLine, TwoWayDiffData,
    MAX_LARGE_LINE_CHARS,
};
use crate::logger;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub path: String,
    pub branch: String,
    pub head_hash: String,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub push_error: Option<String>,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameLine {
    pub line: usize, // 1-based
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub date: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReflogEntry {
    pub hash: String,
    pub short_hash: String,
    pub selector: String,
    pub subject: String,
    pub date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntry {
    pub path: String,
    pub branch: String,
    pub head: String,
    pub is_main: bool,
    pub is_current: bool,
    pub prunable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCommitConfig {
    pub provider: String, // "openai" | "anthropic" | "cli"
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub cli_command: String,
    pub language: String, // "zh" | "en"
    pub custom_prompt: String,
    #[serde(default)]
    pub cli_timeout_secs: Option<u64>,
    /// Reasoning effort for OpenAI-compatible reasoning models:
    /// "none" | "minimal" | "low" | "medium" | "high" | "default" (omit param).
    /// When unset, defaults to "low" (with automatic fallback if rejected by provider).
    #[serde(default)]
    pub reasoning_effort: Option<String>,
}

pub const DEFAULT_CLI_TIMEOUT_SECS: u64 = 600;
const MIN_CLI_TIMEOUT_SECS: u64 = 10;
const MAX_CLI_TIMEOUT_SECS: u64 = 1800;

impl AiCommitConfig {
    pub fn cli_timeout_secs(&self) -> u64 {
        self.cli_timeout_secs
            .unwrap_or(DEFAULT_CLI_TIMEOUT_SECS)
            .clamp(MIN_CLI_TIMEOUT_SECS, MAX_CLI_TIMEOUT_SECS)
    }

    pub fn effective_reasoning_effort(&self) -> Option<&str> {
        match self.reasoning_effort.as_deref().map(str::trim) {
            Some("default") => None,
            Some(v @ ("none" | "minimal" | "low" | "medium" | "high")) => Some(v),
            _ => Some("low"),
        }
    }
}

/// Streaming progress for AI generation, forwarded to the frontend via a Tauri channel.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProgress {
    pub elapsed_secs: u64,
    pub output_bytes: usize,
    pub chunk: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillEntry {
    pub name: String,
    pub description: String,
    pub path: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConflictResolution {
    pub resolved_code: String,
    pub explanation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConflictHunkInput {
    pub id: usize,
    pub base_text: String,
    pub ours_text: String,
    pub theirs_text: String,
    #[serde(default)]
    pub context_before: String,
    #[serde(default)]
    pub context_after: String,
    #[serde(default)]
    pub start_line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiBatchConflictItem {
    pub id: usize,
    pub resolved_code: String,
    pub explanation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCommitGenResult {
    /// "ready" | "needs_input"
    pub status: String,
    pub message: String,
    pub question: String,
    pub options: Vec<String>,
    #[serde(default)]
    pub link_format: String,
    #[serde(default)]
    pub close_format: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedCli {
    pub id: String,
    pub label: String,
    pub command: String,
    pub available: bool,
}

fn hide_windows_console(_cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        _cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

fn run_python_script(
    script_path: &Path,
    args: &[&str],
    cwd: &str,
) -> std::io::Result<std::process::Output> {
    #[cfg(target_os = "windows")]
    let candidates: &[(&str, &[&str])] = &[
        ("python", &[]),
        ("py", &["-3"]),
        ("python3", &[]),
    ];
    #[cfg(not(target_os = "windows"))]
    let candidates: &[(&str, &[&str])] = &[("python3", &[]), ("python", &[])];

    let mut last_err = None;
    for (bin, prefix) in candidates {
        let mut cmd = Command::new(bin);
        hide_windows_console(&mut cmd);
        cmd.args(*prefix)
            .arg(script_path)
            .args(args)
            .current_dir(cwd)
            .stdin(Stdio::null());
        match cmd.output() {
            Ok(out) => return Ok(out),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::NotFound, "Python executable not found")
    }))
}

fn git_command(repo_path: &str) -> Command {
    let mut cmd = Command::new("git");
    hide_windows_console(&mut cmd);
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

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn image_mime_for_path(path: &str) -> Option<&'static str> {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())?;
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        _ => None,
    }
}

fn is_binary_bytes(bytes: &[u8]) -> bool {
    if bytes.len() > 1_500_000 {
        return true;
    }
    let check_len = bytes.len().min(8192);
    bytes[..check_len].contains(&0)
}

fn read_git_blob_bytes(repo_path: &str, spec: &str) -> Option<Vec<u8>> {
    let out = git_command(repo_path)
        .args(["show", spec])
        .output()
        .ok()?;
    if out.status.success() {
        Some(out.stdout)
    } else {
        None
    }
}

const LARGE_FILE_BYTES: usize = 600_000;
const LOCK_FILE_FAST_BYTES: usize = 80_000;
const LARGE_FILE_LINES: usize = 6_000;
const MAX_SINGLE_LINE_BYTES: usize = 4_000;

fn is_lock_or_generated_file(file_path: &str) -> bool {
    let lower = file_path.to_ascii_lowercase();
    let base = lower.rsplit('/').next().unwrap_or(&lower);
    matches!(
        base,
        "package-lock.json"
            | "pnpm-lock.yaml"
            | "yarn.lock"
            | "cargo.lock"
            | "composer.lock"
            | "gemfile.lock"
            | "poetry.lock"
            | "bun.lock"
            | "bun.lockb"
            | "uv.lock"
            | "go.sum"
            | "podfile.lock"
    ) || lower.ends_with(".min.js")
        || lower.ends_with(".min.css")
        || lower.ends_with(".js.map")
        || lower.ends_with(".css.map")
}

fn read_git_blob_size(repo_path: &str, spec: &str) -> Option<usize> {
    let out = run_git(repo_path, &["cat-file", "-s", spec]).ok()?;
    out.trim().parse::<usize>().ok()
}

fn read_file_head_bytes(path: &Path, max_bytes: usize) -> Option<Vec<u8>> {
    let mut f = fs::File::open(path).ok()?;
    let mut buf = Vec::with_capacity(max_bytes.min(65536));
    f.by_ref().take(max_bytes as u64).read_to_end(&mut buf).ok()?;
    Some(buf)
}

fn is_content_too_large_for_full_diff(content: &str) -> bool {
    if content.len() > LARGE_FILE_BYTES {
        return true;
    }
    let mut lines = 0usize;
    for line in content.lines() {
        lines += 1;
        if lines > LARGE_FILE_LINES || line.len() > MAX_SINGLE_LINE_BYTES {
            return true;
        }
    }
    false
}

fn clip_str_chars(raw: &str, max_chars: usize) -> (String, bool) {
    let trimmed = raw.strip_suffix('\r').unwrap_or(raw);
    let mut iter = trimmed.char_indices();
    if let Some((idx, _)) = iter.nth(max_chars) {
        (trimmed[..idx].to_string(), true)
    } else {
        (trimmed.to_string(), false)
    }
}

#[allow(clippy::too_many_arguments)]
fn try_fast_large_git_diff(
    repo_path: &str,
    left_ref: Option<&str>,
    right_ref: Option<&str>,
    file_path: &str,
    old_path: Option<&str>,
    left_label: &str,
    right_label: &str,
    left_size: usize,
    right_size: usize,
) -> Option<TwoWayDiffData> {
    if image_mime_for_path(file_path).is_some() {
        return None;
    }
    let is_lock = is_lock_or_generated_file(file_path);
    let max_size = left_size.max(right_size);
    if max_size <= LARGE_FILE_BYTES && !(is_lock && max_size > LOCK_FILE_FAST_BYTES) {
        return None;
    }

    // Working Tree untracked large file (not in HEAD)
    if right_ref.is_none() && left_size == 0 && right_size > 0 {
        let full_path = Path::new(repo_path).join(file_path);
        let sample = read_file_head_bytes(&full_path, 262_144)?;
        if is_binary_bytes(&sample) {
            return Some(compute_binary_diff(
                file_path.to_string(),
                left_label.to_string(),
                right_label.to_string(),
                false,
                None,
                None,
            ));
        }
        let text = normalize_newlines(&String::from_utf8_lossy(&sample));
        let mut lines = Vec::new();
        let mut added = 0usize;
        let max_preview_lines = 400usize;
        let mut hit_limit = right_size > sample.len();
        for (idx, raw) in text.lines().enumerate() {
            added += 1;
            if idx < max_preview_lines {
                let (clipped, trunc) = clip_str_chars(raw, MAX_LARGE_LINE_CHARS);
                lines.push(LargeDiffLine {
                    kind: "added".to_string(),
                    left_line: None,
                    right_line: Some(idx + 1),
                    text: clipped,
                    truncated: trunc,
                });
            } else {
                hit_limit = true;
            }
        }
        let hunk = LargeDiffHunk {
            header: format!("@@ -0,0 +1,{} @@ (New large file preview)", lines.len()),
            left_start: 0,
            right_start: 1,
            lines,
        };
        return Some(TwoWayDiffData {
            file_path: file_path.to_string(),
            left_label: left_label.to_string(),
            right_label: right_label.to_string(),
            left_content: String::new(),
            right_content: String::new(),
            left_ranges: Vec::new(),
            right_ranges: Vec::new(),
            left_inline: Vec::new(),
            right_inline: Vec::new(),
            changes: Vec::new(),
            is_binary: false,
            is_image: false,
            left_image_data_url: None,
            right_image_data_url: None,
            is_large_file: true,
            is_lock_file: is_lock,
            left_size,
            right_size,
            added_lines: added,
            deleted_lines: 0,
            total_hunks: 1,
            hunks_truncated: hit_limit,
            large_hunks: vec![hunk],
        });
    }

    // Run native `git diff --histogram -U3 --no-color --no-ext-diff`
    let mut args: Vec<&str> = vec![
        "diff",
        "--histogram",
        "-U3",
        "--no-color",
        "--no-ext-diff",
    ];
    if let Some(l) = left_ref {
        args.push(l);
    }
    if let Some(r) = right_ref {
        args.push(r);
    }
    args.push("--");
    if let Some(op) = old_path {
        if op != file_path {
            args.push(op);
        }
    }
    args.push(file_path);

    let unified = run_git_optional(repo_path, &args);
    if unified.contains("Binary files ") && !unified.contains("@@ ") {
        return Some(compute_binary_diff(
            file_path.to_string(),
            left_label.to_string(),
            right_label.to_string(),
            false,
            None,
            None,
        ));
    }

    Some(parse_unified_diff_to_large_diff(
        file_path.to_string(),
        left_label.to_string(),
        right_label.to_string(),
        is_lock,
        left_size,
        right_size,
        &unified,
    ))
}

fn build_two_way_diff_from_bytes(
    file_path: String,
    left_label: String,
    right_label: String,
    left_bytes: Option<Vec<u8>>,
    right_bytes: Option<Vec<u8>>,
) -> TwoWayDiffData {
    if let Some(mime) = image_mime_for_path(&file_path) {
        let to_url = |opt: Option<Vec<u8>>| -> Option<String> {
            opt.filter(|b| !b.is_empty() && b.len() <= 5_000_000)
                .map(|b| format!("data:{mime};base64,{}", base64_encode(&b)))
        };
        return compute_binary_diff(
            file_path,
            left_label,
            right_label,
            true,
            to_url(left_bytes),
            to_url(right_bytes),
        );
    }

    let left_size = left_bytes.as_ref().map(|b| b.len()).unwrap_or(0);
    let right_size = right_bytes.as_ref().map(|b| b.len()).unwrap_or(0);

    let left_bin = left_bytes.as_deref().map(is_binary_bytes).unwrap_or(false);
    let right_bin = right_bytes.as_deref().map(is_binary_bytes).unwrap_or(false);
    if left_bin || right_bin {
        return compute_binary_diff(file_path, left_label, right_label, false, None, None);
    }

    let left_content = left_bytes
        .map(|b| normalize_newlines(&String::from_utf8_lossy(&b)))
        .unwrap_or_default();
    let right_content = right_bytes
        .map(|b| normalize_newlines(&String::from_utf8_lossy(&b)))
        .unwrap_or_default();

    let is_lock = is_lock_or_generated_file(&file_path);
    if is_content_too_large_for_full_diff(&left_content)
        || is_content_too_large_for_full_diff(&right_content)
        || (is_lock && left_size.max(right_size) > LOCK_FILE_FAST_BYTES)
    {
        return compute_large_diff_from_strings(
            file_path,
            left_label,
            right_label,
            is_lock,
            left_size,
            right_size,
            &left_content,
            &right_content,
        );
    }

    compute_two_way_diff(file_path, left_label, right_label, left_content, right_content)
}

pub fn inspect_repo(repo_path: &str) -> Result<RepoInfo, String> {
    let root = run_git(repo_path, &["rev-parse", "--show-toplevel"])?
        .trim()
        .to_string();

    let branch = run_git(&root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());
    let head_hash = run_git(&root, &["rev-parse", "--verify", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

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
        head_hash,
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

pub fn get_repo_changes_counts(paths: &[String]) -> std::collections::HashMap<String, usize> {
    let mut map = std::collections::HashMap::with_capacity(paths.len());
    for p in paths {
        let count = list_working_changes(p).map(|v| v.len()).unwrap_or(0);
        map.insert(p.clone(), count);
    }
    map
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
    let full_path = Path::new(repo_path).join(file_path);
    let left_size = read_git_blob_size(repo_path, &format!("HEAD:{file_path}")).unwrap_or(0);
    let right_size = fs::metadata(&full_path)
        .map(|m| m.len() as usize)
        .unwrap_or(0);

    if let Some(fast) = try_fast_large_git_diff(
        repo_path,
        Some("HEAD"),
        None,
        file_path,
        None,
        "HEAD",
        "Working Tree",
        left_size,
        right_size,
    ) {
        return Ok(fast);
    }

    let left_bytes = read_git_blob_bytes(repo_path, &format!("HEAD:{file_path}"));
    let right_bytes = fs::read(&full_path).ok();

    Ok(build_two_way_diff_from_bytes(
        file_path.to_string(),
        "HEAD".to_string(),
        "Working Tree".to_string(),
        left_bytes,
        right_bytes,
    ))
}

pub fn revert_working_hunk(
    repo_path: &str,
    file_path: &str,
    left_start: usize,
    left_end: usize,
    right_start: usize,
    right_end: usize,
) -> Result<TwoWayDiffData, String> {
    let left_raw = normalize_newlines(&run_git_optional(
        repo_path,
        &["show", &format!("HEAD:{file_path}")],
    ));
    let full_path = Path::new(repo_path).join(file_path);
    let right_raw = fs::read_to_string(&full_path)
        .map(|s| normalize_newlines(&s))
        .unwrap_or_default();

    let had_trailing_nl = right_raw.ends_with('\n') || left_raw.ends_with('\n');
    let left_lines: Vec<&str> = if left_raw.is_empty() {
        Vec::new()
    } else {
        left_raw.split('\n').collect()
    };
    let right_lines: Vec<&str> = if right_raw.is_empty() {
        Vec::new()
    } else {
        right_raw.split('\n').collect()
    };

    let l_start = left_start.min(left_lines.len());
    let l_end = left_end.min(left_lines.len()).max(l_start);
    let r_start = right_start.min(right_lines.len());
    let r_end = right_end.min(right_lines.len()).max(r_start);

    let mut next_lines: Vec<&str> = Vec::with_capacity(right_lines.len() + (l_end - l_start));
    next_lines.extend_from_slice(&right_lines[..r_start]);
    next_lines.extend_from_slice(&left_lines[l_start..l_end]);
    next_lines.extend_from_slice(&right_lines[r_end..]);

    let mut out = next_lines.join("\n");
    if had_trailing_nl && !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }

    if let Some(parent) = full_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent dir: {e}"))?;
    }
    fs::write(&full_path, out).map_err(|e| format!("Failed to write reverted hunk: {e}"))?;

    get_working_file_diff(repo_path, file_path)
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

    let mut push_error: Option<String> = None;
    if push {
        let push_res = run_git(repo_path, &["push"]);
        if let Err(err) = push_res {
            if err.contains("has no upstream branch") || err.contains("set-upstream") {
                match run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"]) {
                    Ok(branch_out) => {
                        let branch = branch_out.trim().to_string();
                        match run_git(repo_path, &["push", "-u", "origin", &branch]) {
                            Ok(_) => {
                                summary = format!("Committed & pushed '{branch}'");
                            }
                            Err(push_err) => {
                                push_error = Some(format!(
                                    "Committed locally, but push failed: {push_err}"
                                ));
                            }
                        }
                    }
                    Err(branch_err) => {
                        push_error = Some(format!(
                            "Committed locally, but push failed: {branch_err}"
                        ));
                    }
                }
            } else {
                push_error = Some(format!("Committed locally, but push failed: {err}"));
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
        push_error,
    })
}

pub fn get_last_commit_message(repo_path: &str) -> Result<String, String> {
    let out = run_git(repo_path, &["log", "-1", "--pretty=%B"])?;
    Ok(out.trim().to_string())
}

pub fn push_current_branch(repo_path: &str, force_with_lease: bool) -> Result<CommitResult, String> {
    let branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());

    let push_args: &[&str] = if force_with_lease {
        &["push", "--force-with-lease"]
    } else {
        &["push"]
    };
    let push_res = run_git(repo_path, push_args);
    if let Err(err) = push_res {
        if err.contains("has no upstream branch") || err.contains("set-upstream") {
            if force_with_lease {
                run_git(repo_path, &["push", "-u", "--force-with-lease", "origin", &branch])?;
            } else {
                run_git(repo_path, &["push", "-u", "origin", &branch])?;
            }
        } else {
            return Err(err);
        }
    }

    let repo = inspect_repo(repo_path)?;
    Ok(CommitResult {
        message: if force_with_lease {
            format!("Force-pushed '{branch}' (--force-with-lease)")
        } else {
            format!("Pushed '{branch}' to remote")
        },
        repo,
        push_error: None,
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
    match branch.map(str::trim) {
        Some("__head__") => args.push("HEAD"),
        Some("__local__") => args.push("--branches"),
        Some("__all__") | Some("") | None => args.push("--all"),
        Some(b) => args.push(b),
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
    let s1 = &base_hash[..base_hash.len().min(7)];
    let s2 = &target_hash[..target_hash.len().min(7)];
    let left_size = read_git_blob_size(repo_path, &format!("{base_hash}:{left_path}")).unwrap_or(0);
    let right_size = read_git_blob_size(repo_path, &format!("{target_hash}:{file_path}")).unwrap_or(0);

    if let Some(fast) = try_fast_large_git_diff(
        repo_path,
        Some(base_hash),
        Some(target_hash),
        file_path,
        old_path,
        s1,
        s2,
        left_size,
        right_size,
    ) {
        return Ok(fast);
    }

    let left_bytes = read_git_blob_bytes(repo_path, &format!("{base_hash}:{left_path}"));
    let right_bytes = read_git_blob_bytes(repo_path, &format!("{target_hash}:{file_path}"));

    Ok(build_two_way_diff_from_bytes(
        file_path.to_string(),
        s1.to_string(),
        s2.to_string(),
        left_bytes,
        right_bytes,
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

    let short = &commit_hash[..commit_hash.len().min(7)];
    let left_label = if has_parent {
        format!("{short}~1 (Parent)")
    } else {
        "Empty (Root)".to_string()
    };
    let right_label = format!("{short} (Commit)");

    let left_size = if has_parent {
        read_git_blob_size(repo_path, &format!("{parent_ref}:{left_path}")).unwrap_or(0)
    } else {
        0
    };
    let right_size = read_git_blob_size(repo_path, &format!("{commit_hash}:{file_path}")).unwrap_or(0);

    if has_parent {
        if let Some(fast) = try_fast_large_git_diff(
            repo_path,
            Some(&parent_ref),
            Some(commit_hash),
            file_path,
            old_path,
            &left_label,
            &right_label,
            left_size,
            right_size,
        ) {
            return Ok(fast);
        }
    }

    let left_bytes = if has_parent {
        read_git_blob_bytes(repo_path, &format!("{parent_ref}:{left_path}"))
    } else {
        None
    };

    let right_bytes = read_git_blob_bytes(repo_path, &format!("{commit_hash}:{file_path}"));

    Ok(build_two_way_diff_from_bytes(
        file_path.to_string(),
        left_label,
        right_label,
        left_bytes,
        right_bytes,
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
    let left_label = format!("{current_branch} (Current)");
    let left_size = read_git_blob_size(repo_path, &format!("HEAD:{left_path}")).unwrap_or(0);
    let right_size = read_git_blob_size(repo_path, &format!("{target_branch}:{file_path}")).unwrap_or(0);

    if let Some(fast) = try_fast_large_git_diff(
        repo_path,
        Some("HEAD"),
        Some(target_branch),
        file_path,
        old_path,
        &left_label,
        target_branch,
        left_size,
        right_size,
    ) {
        return Ok(fast);
    }

    let left_bytes = read_git_blob_bytes(repo_path, &format!("HEAD:{left_path}"));
    let right_bytes = read_git_blob_bytes(repo_path, &format!("{target_branch}:{file_path}"));

    Ok(build_two_way_diff_from_bytes(
        file_path.to_string(),
        left_label,
        target_branch.to_string(),
        left_bytes,
        right_bytes,
    ))
}

pub fn get_file_history(
    repo_path: &str,
    file_path: &str,
    limit: usize,
) -> Result<Vec<CommitEntry>, String> {
    let limit_str = limit.clamp(1, 300).to_string();
    let format = "--format=%H%x1f%h%x1f%P%x1f%D%x1f%s%x1f%an%x1f%cr";
    let out = run_git(
        repo_path,
        &["log", "--follow", "-n", &limit_str, format, "--", file_path],
    )?;
    Ok(parse_commit_lines(&out))
}

pub fn get_file_blame(
    repo_path: &str,
    file_path: &str,
    rev: Option<&str>,
) -> Result<Vec<BlameLine>, String> {
    let mut args = vec!["blame", "--line-porcelain"];
    if let Some(r) = rev.filter(|s| !s.trim().is_empty()) {
        args.push(r);
    }
    args.push("--");
    args.push(file_path);

    let out = run_git(repo_path, &args)?;
    let mut lines = Vec::new();
    let mut cur_hash = String::new();
    let mut cur_line = 0usize;
    let mut cur_author = String::new();
    let mut cur_time: i64 = 0;
    let mut cur_summary = String::new();

    for raw in out.lines() {
        if raw.starts_with('\t') {
            if cur_line > 0 {
                let short_hash = if cur_hash.starts_with("0000000") {
                    "Uncommitted".to_string()
                } else {
                    cur_hash[..cur_hash.len().min(7)].to_string()
                };
                let date = format_unix_date(cur_time);
                lines.push(BlameLine {
                    line: cur_line,
                    hash: cur_hash.clone(),
                    short_hash,
                    author: cur_author.clone(),
                    date,
                    summary: cur_summary.clone(),
                });
            }
            continue;
        }
        if let Some(val) = raw.strip_prefix("author ") {
            cur_author = val.to_string();
        } else if let Some(val) = raw.strip_prefix("author-time ") {
            cur_time = val.trim().parse::<i64>().unwrap_or(0);
        } else if let Some(val) = raw.strip_prefix("summary ") {
            cur_summary = val.to_string();
        } else {
            let parts: Vec<&str> = raw.split_whitespace().collect();
            if parts.len() >= 3
                && parts[0].len() == 40
                && parts[0].chars().all(|c| c.is_ascii_hexdigit())
            {
                cur_hash = parts[0].to_string();
                cur_line = parts[2].parse::<usize>().unwrap_or(0);
            }
        }
    }

    Ok(lines)
}

fn format_unix_date(ts: i64) -> String {
    if ts <= 0 {
        return String::new();
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(ts);
    let diff = (now - ts).max(0);
    if diff < 60 {
        "just now".to_string()
    } else if diff < 3600 {
        format!("{}m ago", diff / 60)
    } else if diff < 86400 {
        format!("{}h ago", diff / 3600)
    } else if diff < 86400 * 30 {
        format!("{}d ago", diff / 86400)
    } else if diff < 86400 * 365 {
        format!("{}mo ago", diff / (86400 * 30))
    } else {
        format!("{}y ago", diff / (86400 * 365))
    }
}

pub fn list_reflog(repo_path: &str, limit: usize) -> Result<Vec<ReflogEntry>, String> {
    let limit_str = limit.clamp(1, 200).to_string();
    let out = run_git(
        repo_path,
        &["reflog", "-n", &limit_str, "--format=%H%x1f%h%x1f%gd%x1f%gs%x1f%cr"],
    )?;
    let mut entries = Vec::new();
    for line in out.lines() {
        let parts: Vec<&str> = line.split('\x1f').collect();
        if parts.len() < 5 {
            continue;
        }
        entries.push(ReflogEntry {
            hash: parts[0].to_string(),
            short_hash: parts[1].to_string(),
            selector: parts[2].to_string(),
            subject: parts[3].to_string(),
            date: parts[4].to_string(),
        });
    }
    Ok(entries)
}

pub fn list_worktrees(repo_path: &str) -> Result<Vec<WorktreeEntry>, String> {
    let current_root = run_git(repo_path, &["rev-parse", "--show-toplevel"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| repo_path.to_string());
    let out = run_git(repo_path, &["worktree", "list", "--porcelain"])?;
    let mut entries = Vec::new();
    let mut cur_path = String::new();
    let mut cur_head = String::new();
    let mut cur_branch = String::new();
    let mut cur_prunable = false;

    let flush = |entries: &mut Vec<WorktreeEntry>,
                 path: &mut String,
                 head: &mut String,
                 branch: &mut String,
                 prunable: &mut bool| {
        if path.is_empty() {
            return;
        }
        let is_main = entries.is_empty();
        let is_current = path.as_str() == current_root.as_str();
        let short_head = head[..head.len().min(7)].to_string();
        let b = if branch.is_empty() {
            format!("detached@{short_head}")
        } else {
            branch.clone()
        };
        entries.push(WorktreeEntry {
            path: std::mem::take(path),
            branch: b,
            head: short_head,
            is_main,
            is_current,
            prunable: *prunable,
        });
        head.clear();
        branch.clear();
        *prunable = false;
    };

    for line in out.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            flush(
                &mut entries,
                &mut cur_path,
                &mut cur_head,
                &mut cur_branch,
                &mut cur_prunable,
            );
        } else if let Some(p) = trimmed.strip_prefix("worktree ") {
            flush(
                &mut entries,
                &mut cur_path,
                &mut cur_head,
                &mut cur_branch,
                &mut cur_prunable,
            );
            cur_path = p.trim().to_string();
        } else if let Some(h) = trimmed.strip_prefix("HEAD ") {
            cur_head = h.trim().to_string();
        } else if let Some(b) = trimmed.strip_prefix("branch ") {
            cur_branch = b.trim().strip_prefix("refs/heads/").unwrap_or(b.trim()).to_string();
        } else if trimmed == "prunable" || trimmed.starts_with("prunable ") {
            cur_prunable = true;
        }
    }
    flush(
        &mut entries,
        &mut cur_path,
        &mut cur_head,
        &mut cur_branch,
        &mut cur_prunable,
    );

    Ok(entries)
}

pub fn remove_worktree(
    repo_path: &str,
    worktree_path: &str,
    force: bool,
) -> Result<RepoInfo, String> {
    let trimmed = worktree_path.trim();
    if trimmed.is_empty() {
        return Err("Worktree path cannot be empty".to_string());
    }
    if !std::path::Path::new(trimmed).exists() {
        run_git(repo_path, &["worktree", "prune"])?;
        return inspect_repo(repo_path);
    }
    if force {
        run_git(repo_path, &["worktree", "remove", "--force", trimmed])?;
    } else {
        run_git(repo_path, &["worktree", "remove", trimmed])?;
    }
    inspect_repo(repo_path)
}

pub fn prune_worktrees(repo_path: &str) -> Result<RepoInfo, String> {
    run_git(repo_path, &["worktree", "prune"])?;
    inspect_repo(repo_path)
}

fn is_ai_noise_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/");
    let lower = normalized.to_lowercase();
    let file_name = lower.rsplit('/').next().unwrap_or(&lower);

    const LOCK_FILES: &[&str] = &[
        "cargo.lock",
        "package-lock.json",
        "pnpm-lock.yaml",
        "yarn.lock",
        "bun.lock",
        "bun.lockb",
        "poetry.lock",
        "pipfile.lock",
        "composer.lock",
        "gemfile.lock",
        "go.sum",
        "flake.lock",
        "podfile.lock",
        "uv.lock",
        "pubspec.lock",
        "shrinkwrap.json",
    ];
    if LOCK_FILES.contains(&file_name) {
        return true;
    }

    const NOISE_DIRS: &[&str] = &[
        "/dist/",
        "/build/",
        "/out/",
        "/target/",
        "/node_modules/",
        "/.next/",
        "/__snapshots__/",
        "/vendor/",
        "/gen/schemas/",
    ];
    let padded = format!("/{lower}");
    if NOISE_DIRS.iter().any(|d| padded.contains(d)) {
        return true;
    }

    const NOISE_EXTS: &[&str] = &[
        ".min.js",
        ".min.css",
        ".map",
        ".snap",
        ".pb.go",
        ".pb.rs",
        ".generated.ts",
        ".generated.js",
        ".svg",
        ".woff",
        ".woff2",
        ".ttf",
        ".eot",
        ".ico",
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
        ".pdf",
        ".zip",
        ".gz",
        ".wasm",
    ];
    NOISE_EXTS.iter().any(|ext| lower.ends_with(ext))
}

fn ai_file_priority(path: &str) -> u8 {
    let lower = path.to_lowercase();
    let file_name = lower.rsplit('/').next().unwrap_or(&lower);
    const CODE_EXTS: &[&str] = &[
        ".rs", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".java", ".kt", ".kts",
        ".swift", ".c", ".cc", ".cpp", ".cxx", ".h", ".hpp", ".cs", ".rb", ".php", ".vue",
        ".svelte", ".sql", ".sh", ".bash", ".zsh", ".ps1",
    ];
    if CODE_EXTS.iter().any(|ext| lower.ends_with(ext)) {
        return 0;
    }
    const CONFIG_DOC_EXTS: &[&str] = &[
        ".json", ".toml", ".yaml", ".yml", ".md", ".css", ".scss", ".less", ".html", ".xml",
        ".gradle", ".cmake",
    ];
    if CONFIG_DOC_EXTS.iter().any(|ext| lower.ends_with(ext))
        || matches!(file_name, "dockerfile" | "makefile" | "cmakelists.txt")
    {
        return 1;
    }
    2
}

fn truncate_long_diff_line(line: &str, max_chars: usize) -> String {
    let char_count = line.chars().count();
    if char_count <= max_chars {
        return line.to_string();
    }
    let prefix: String = line.chars().take(max_chars).collect();
    format!("{prefix}… (+{} chars)", char_count - max_chars)
}

fn extract_diff_file_path(section: &str) -> String {
    let first_line = section.lines().next().unwrap_or("");
    if let Some(rest) = first_line.strip_prefix("diff --git ") {
        if let Some(idx) = rest.rfind(" b/") {
            return rest[idx + 3..].trim().trim_matches('"').to_string();
        }
    }
    for line in section.lines().take(6) {
        if let Some(p) = line.strip_prefix("+++ b/") {
            return p.trim().trim_matches('"').to_string();
        }
        if let Some(p) = line.strip_prefix("--- a/") {
            return p.trim().trim_matches('"').to_string();
        }
    }
    "unknown".to_string()
}

fn split_git_diff_by_file(raw_patch: &str) -> Vec<(String, String)> {
    let mut sections = Vec::new();
    let mut current = String::new();
    for line in raw_patch.lines() {
        if line.starts_with("diff --git ") && !current.is_empty() {
            let path = extract_diff_file_path(&current);
            sections.push((path, std::mem::take(&mut current)));
        }
        if !current.is_empty() {
            current.push('\n');
        }
        current.push_str(line);
    }
    if !current.trim().is_empty() {
        let path = extract_diff_file_path(&current);
        sections.push((path, current));
    }
    sections
}

fn clean_file_patch_lines(raw: &str) -> Vec<String> {
    const MAX_LINE_CHARS: usize = 240;
    let mut out = Vec::new();
    for line in raw.lines() {
        // Drop verbose git metadata lines that add tokens without semantic value
        if line.starts_with("index ")
            || line.starts_with("old mode ")
            || line.starts_with("new mode ")
        {
            continue;
        }
        out.push(truncate_long_diff_line(line, MAX_LINE_CHARS));
    }
    out
}

fn compress_diff_stat(stat: &str, max_lines: usize) -> String {
    let lines: Vec<&str> = stat.trim().lines().collect();
    if lines.len() <= max_lines + 1 {
        return stat.trim().to_string();
    }
    let summary = lines.last().copied().unwrap_or("");
    let body_count = lines.len().saturating_sub(1);
    let kept = &lines[..max_lines.min(body_count)];
    let omitted = body_count.saturating_sub(kept.len());
    format!(
        "{}\n... ({} more files omitted from stat)\n{}",
        kept.join("\n"),
        omitted,
        summary
    )
}

struct CompressedPatch {
    text: String,
    #[allow(dead_code)]
    raw_chars: usize,
    effective_code_chars: usize,
    code_file_sections: Vec<(String, String)>,
    omitted_noise_files: Vec<String>,
}

fn compress_git_patch(raw_patch: &str, max_total_chars: usize) -> CompressedPatch {
    let raw_chars = raw_patch.chars().count();
    let file_sections = split_git_diff_by_file(raw_patch);

    let mut omitted_noise_files = Vec::new();
    let mut code_files: Vec<(u8, usize, String, Vec<String>)> = Vec::new();

    for (idx, (path, section)) in file_sections.into_iter().enumerate() {
        if is_ai_noise_path(&path) {
            omitted_noise_files.push(path);
            continue;
        }
        let cleaned = clean_file_patch_lines(&section);
        code_files.push((ai_file_priority(&path), idx, path, cleaned));
    }

    // Priority sort: source code first, then config/docs, then others; preserve original order within tie
    code_files.sort_by_key(|(prio, idx, _, _)| (*prio, *idx));

    let code_file_sections: Vec<(String, String)> = code_files
        .iter()
        .map(|(_, _, path, lines)| (path.clone(), lines.join("\n")))
        .collect();
    let effective_code_chars: usize = code_file_sections
        .iter()
        .map(|(_, body)| body.chars().count())
        .sum();

    let mut out_parts: Vec<String> = Vec::new();
    if !omitted_noise_files.is_empty() {
        let preview = if omitted_noise_files.len() <= 12 {
            omitted_noise_files.join(", ")
        } else {
            format!(
                "{}, ... (+{} more)",
                omitted_noise_files[..12].join(", "),
                omitted_noise_files.len() - 12
            )
        };
        out_parts.push(format!(
            "[Compressed: omitted {} lock/generated/binary file(s) from patch: {}]",
            omitted_noise_files.len(),
            preview
        ));
    }

    let header_chars: usize = out_parts.iter().map(|s| s.chars().count() + 2).sum();
    let mut remaining_budget = max_total_chars.saturating_sub(header_chars);
    let total_files = code_files.len();
    let mut omitted_code_files: Vec<String> = Vec::new();

    for (pos, (_, _, path, lines)) in code_files.iter().enumerate() {
        if remaining_budget < 200 {
            omitted_code_files.push(path.clone());
            continue;
        }
        let files_left = (total_files - pos).max(1);
        // Fair share per remaining file (unused budget from small files rolls over naturally)
        let fair_cap = (remaining_budget / files_left).clamp(500, 3_500);
        let file_budget = fair_cap.min(remaining_budget);

        let mut buf = String::new();
        let mut used_chars = 0usize;
        let mut included_lines = 0usize;
        for line in lines {
            let line_chars = line.chars().count() + 1;
            if included_lines > 0 && used_chars + line_chars > file_budget {
                break;
            }
            if !buf.is_empty() {
                buf.push('\n');
            }
            buf.push_str(line);
            used_chars += line_chars;
            included_lines += 1;
        }
        let omitted_lines = lines.len().saturating_sub(included_lines);
        if omitted_lines > 0 {
            let marker = format!("\n... ({omitted_lines} more lines omitted in {path})");
            used_chars += marker.chars().count();
            buf.push_str(&marker);
        }
        remaining_budget = remaining_budget.saturating_sub(used_chars + 2);
        out_parts.push(buf);
    }

    if !omitted_code_files.is_empty() {
        out_parts.push(format!(
            "[Compressed: {} additional file(s) omitted due to token budget (see Diff Stat): {}]",
            omitted_code_files.len(),
            omitted_code_files.iter().take(15).cloned().collect::<Vec<_>>().join(", ")
        ));
    }

    let text = out_parts.join("\n\n");
    logger::info(
        "ai-ctx",
        format!(
            "compress_git_patch raw_chars={} effective_code_chars={} out_chars={} code_files={} noise_omitted={} budget_omitted={}",
            raw_chars,
            effective_code_chars,
            text.chars().count(),
            total_files,
            omitted_noise_files.len(),
            omitted_code_files.len()
        ),
    );

    CompressedPatch {
        text,
        raw_chars,
        effective_code_chars,
        code_file_sections,
        omitted_noise_files,
    }
}

fn collect_diff_for_ai(repo_path: &str, files: &[String]) -> Result<String, String> {
    const MAX_PATCH_CHARS: usize = 10_000;
    const MAX_TOTAL_CHARS: usize = 12_500;
    let mut sections = Vec::new();

    // 1. Stat summary (wide width to prevent `...` path truncation that confuses reasoning models)
    let mut stat_args: Vec<&str> = vec!["diff", "HEAD", "--stat=1000,1000"];
    if !files.is_empty() {
        stat_args.push("--");
        for f in files {
            stat_args.push(f.as_str());
        }
    }
    let stat_out = run_git_optional(repo_path, &stat_args);
    if !stat_out.trim().is_empty() {
        sections.push(format!(
            "=== Diff Stat ===\n{}",
            compress_diff_stat(&stat_out, 80)
        ));
    }

    // 2. Patch diff against HEAD (tracked files, compressed with noise filtering & fair per-file budget)
    let mut diff_args: Vec<&str> = vec!["diff", "HEAD", "--unified=1"];
    if !files.is_empty() {
        diff_args.push("--");
        for f in files {
            diff_args.push(f.as_str());
        }
    }
    let diff_out = run_git_optional(repo_path, &diff_args);
    if !diff_out.trim().is_empty() {
        let compressed = compress_git_patch(&diff_out, MAX_PATCH_CHARS);
        if !compressed.text.trim().is_empty() {
            sections.push(format!("=== Patch ===\n{}", compressed.text.trim()));
        }
    }

    // 3. Untracked files among selected files (or all untracked if none specified)
    let untracked_raw = run_git_optional(
        repo_path,
        &["ls-files", "--others", "--exclude-standard"],
    );
    let selected_set: HashSet<&str> = files.iter().map(|s| s.as_str()).collect();
    let mut untracked_parts = Vec::new();
    for path in untracked_raw.lines().map(|l| l.trim()).filter(|l| !l.is_empty()) {
        if !selected_set.is_empty() && !selected_set.contains(path) {
            continue;
        }
        if is_ai_noise_path(path) {
            untracked_parts.push(format!("New lock/generated file (omitted): {path}"));
            continue;
        }
        let full = Path::new(repo_path).join(path);
        let preview = match fs::read(&full) {
            Ok(bytes) if !is_binary_bytes(&bytes) => {
                let text = normalize_newlines(&String::from_utf8_lossy(&bytes));
                let snippet: String = text.chars().take(1200).collect();
                format!("--- /dev/null\n+++ b/{path}\n{snippet}")
            }
            _ => format!("New binary file: {path}"),
        };
        untracked_parts.push(preview);
        if untracked_parts.len() >= 10 {
            break;
        }
    }
    if !untracked_parts.is_empty() {
        sections.push(format!("=== New Untracked Files ===\n{}", untracked_parts.join("\n\n")));
    }

    let combined = sections.join("\n\n");
    if combined.trim().is_empty() {
        return Err("No diff content found for selected files.".to_string());
    }

    if combined.chars().count() > MAX_TOTAL_CHARS {
        let mut truncated: String = combined.chars().take(MAX_TOTAL_CHARS).collect();
        truncated.push_str("\n\n...[diff truncated for token limit]");
        Ok(truncated)
    } else {
        Ok(combined)
    }
}

fn clean_ai_commit_output(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = match rest.find('\n') {
            Some(idx) => &rest[idx + 1..],
            None => rest,
        };
        let without_end = after_lang.trim_end().strip_suffix("```").unwrap_or(after_lang);
        return without_end.trim().to_string();
    }
    trimmed.to_string()
}

fn invoke_ai_model(
    config: &AiCommitConfig,
    cwd: Option<&str>,
    system_prompt: &str,
    user_prompt: &str,
    progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    match config.provider.as_str() {
        "cli" => call_ai_cli_in_dir(
            &config.cli_command,
            cwd.unwrap_or(""),
            &format!("{system_prompt}\n\n{user_prompt}"),
            config.cli_timeout_secs(),
            progress,
        ),
        "anthropic" => call_anthropic_api(config, system_prompt, user_prompt, progress),
        _ => call_openai_compatible_api(config, system_prompt, user_prompt, progress),
    }
}

pub fn test_ai_connection(config: &AiCommitConfig) -> Result<String, String> {
    let started = Instant::now();
    let reply = invoke_ai_model(
        config,
        None,
        "You are a connectivity test. Reply briefly with OK.",
        "Ping. Reply OK.",
        None,
    )?;
    let elapsed_ms = started.elapsed().as_millis();
    let snippet: String = clean_ai_commit_output(&reply).chars().take(120).collect();
    Ok(format!("({elapsed_ms}ms) {snippet}"))
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

fn remote_to_web_base(remote: &str) -> Option<String> {
    let trimmed = remote.trim().trim_end_matches(".git").trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        // Strip optional credentials (https://user:pass@host/...)
        if let Some(scheme_end) = trimmed.find("://") {
            let scheme = &trimmed[..scheme_end + 3];
            let rest = &trimmed[scheme_end + 3..];
            let cleaned = match rest.find('@') {
                Some(at) if rest[..at].find('/').is_none() => &rest[at + 1..],
                _ => rest,
            };
            return Some(format!("{scheme}{cleaned}"));
        }
        return Some(trimmed.to_string());
    }
    if let Some(rest) = trimmed.strip_prefix("ssh://") {
        let host_path = match rest.find('@') {
            Some(at) => &rest[at + 1..],
            None => rest,
        };
        // Remove optional :port after host
        let normalized = if let Some(slash) = host_path.find('/') {
            let host_part = &host_path[..slash];
            let path_part = &host_path[slash..];
            let host_only = host_part.split(':').next().unwrap_or(host_part);
            format!("{host_only}{path_part}")
        } else {
            host_path.to_string()
        };
        return Some(format!("https://{normalized}"));
    }
    // SCP-like SSH: git@github.com:owner/repo
    if let Some(colon) = trimmed.find(':') {
        let left = &trimmed[..colon];
        let path = &trimmed[colon + 1..];
        let host = match left.find('@') {
            Some(at) => &left[at + 1..],
            None => left,
        };
        if !host.is_empty() && !path.is_empty() {
            return Some(format!("https://{host}/{}", path.trim_start_matches('/')));
        }
    }
    None
}

pub fn build_create_pr_url(
    repo_path: &str,
    target_branch: &str,
    title: Option<&str>,
    body: Option<&str>,
) -> Result<String, String> {
    let remote = run_git(repo_path, &["remote", "get-url", "origin"])
        .map_err(|_| "No 'origin' remote configured for this repository.".to_string())?;
    let base = remote_to_web_base(&remote)
        .ok_or_else(|| format!("Unsupported remote URL format: {}", remote.trim()))?;

    let current = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());
    let target = target_branch
        .trim()
        .strip_prefix("origin/")
        .unwrap_or(target_branch.trim());

    let title_str = title.map(|s| s.trim()).unwrap_or("");
    // Keep URL under browser length limits (~4KB)
    let body_str: String = body.unwrap_or("").trim().chars().take(2500).collect();

    let lower = base.to_lowercase();
    let url = if lower.contains("github.com") {
        let mut u = format!(
            "{base}/compare/{}...{}?expand=1",
            percent_encode(target),
            percent_encode(&current)
        );
        if !title_str.is_empty() {
            u.push_str(&format!("&title={}", percent_encode(title_str)));
        }
        if !body_str.is_empty() {
            u.push_str(&format!("&body={}", percent_encode(&body_str)));
        }
        u
    } else if lower.contains("gitee.com") {
        format!(
            "{base}/pull/new?base={}&head={}",
            percent_encode(target),
            percent_encode(&current)
        )
    } else {
        // GitLab & self-hosted GitLab default
        let mut u = format!(
            "{base}/-/merge_requests/new?merge_request[source_branch]={}&merge_request[target_branch]={}",
            percent_encode(&current),
            percent_encode(target)
        );
        if !title_str.is_empty() {
            u.push_str(&format!("&merge_request[title]={}", percent_encode(title_str)));
        }
        if !body_str.is_empty() {
            u.push_str(&format!(
                "&merge_request[description]={}",
                percent_encode(&body_str)
            ));
        }
        u
    };

    Ok(url)
}

fn parse_commit_gen_json(raw: &str) -> Option<AiCommitGenResult> {
    let cleaned = clean_ai_commit_output(raw);
    let try_parse = |s: &str| -> Option<serde_json::Value> {
        let v: serde_json::Value = serde_json::from_str(s).ok()?;
        if v.is_object() && v.get("status").and_then(|x| x.as_str()).is_some() {
            Some(v)
        } else {
            None
        }
    };

    let val = try_parse(&cleaned).or_else(|| {
        let start = raw.find('{')?;
        let end = raw.rfind('}')?;
        if end > start {
            try_parse(&raw[start..=end])
        } else {
            None
        }
    })?;

    let status = val.get("status")?.as_str()?.trim();
    if status != "needs_input" && status != "ready" {
        return None;
    }
    let message = val
        .get("message")
        .and_then(|v| v.as_str())
        .map(clean_ai_commit_output)
        .unwrap_or_default();
    let question = val
        .get("question")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let options = val
        .get("options")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let link_format = val
        .get("linkFormat")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let close_format = val
        .get("closeFormat")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    Some(AiCommitGenResult {
        status: status.to_string(),
        message,
        question,
        options,
        link_format,
        close_format,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SkillTaskKind {
    Commit,
    Review,
    PrGenerate,
    PrSubmit,
}

impl SkillTaskKind {
    fn label(self) -> &'static str {
        match self {
            SkillTaskKind::Commit => "Commit",
            SkillTaskKind::Review => "Review",
            SkillTaskKind::PrGenerate => "PrGenerate",
            SkillTaskKind::PrSubmit => "PrSubmit",
        }
    }

    fn l2_char_budget(self) -> usize {
        match self {
            SkillTaskKind::Commit => 2200,
            SkillTaskKind::Review => 3000,
            SkillTaskKind::PrGenerate => 3500,
            SkillTaskKind::PrSubmit => 6000,
        }
    }
}

struct SkillL1Meta {
    path: std::path::PathBuf,
    name: String,
    description: String,
    file_name_lower: String,
}

/// Level 1 (Metadata): read only the leading ~2KB of a skill file to extract frontmatter
/// (`name` + `description`) without loading the full skill body.
fn read_skill_metadata_l1(path: &Path) -> Option<SkillL1Meta> {
    use std::io::Read;
    let mut file = fs::File::open(path).ok()?;
    let mut buf = vec![0u8; 2048];
    let n = file.read(&mut buf).ok()?;
    buf.truncate(n);
    let head = String::from_utf8_lossy(&buf);

    let file_name_lower = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    let fallback_name = if file_name_lower == "skill.md" {
        path.parent()
            .and_then(|d| d.file_name())
            .and_then(|s| s.to_str())
            .unwrap_or("skill")
    } else {
        path.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("skill")
    };
    let (name, description) = parse_skill_frontmatter(&head, fallback_name);
    Some(SkillL1Meta {
        path: path.to_path_buf(),
        name,
        description,
        file_name_lower,
    })
}

fn is_rdm_skills_bundle(dir_path: Option<&Path>, fallback_name: &str) -> bool {
    if fallback_name.to_lowercase().contains("rdm-skills") {
        return true;
    }
    dir_path
        .map(|d| d.join("scripts").join("rdm_api.py").is_file())
        .unwrap_or(false)
}

/// Level 1 routing: decide whether a skill (or sub-skill) is relevant to `task`
/// based solely on its L1 metadata (`name`, `description`, filename).
fn skill_matches_task(task: SkillTaskKind, meta: &SkillL1Meta) -> bool {
    let hay = format!(
        "{} {} {}",
        meta.file_name_lower,
        meta.name.to_lowercase(),
        meta.description.to_lowercase()
    );
    match task {
        SkillTaskKind::Commit => {
            const KWS: &[&str] = &[
                "commit",
                "提交代码",
                "生成commit",
                "生成 commit",
                "conventional",
                "changelog",
            ];
            KWS.iter().any(|k| hay.contains(k))
        }
        SkillTaskKind::Review => {
            const KWS: &[&str] = &[
                "review",
                "审查",
                "代码检查",
                "lint",
                "audit",
                "security",
                "安全",
                "规范",
                "style",
                "quality",
                "best-practice",
                "best practice",
                "coding",
                "check",
            ];
            KWS.iter().any(|k| hay.contains(k))
        }
        SkillTaskKind::PrGenerate | SkillTaskKind::PrSubmit => {
            const KWS: &[&str] = &[
                "create-pr",
                "pull-request",
                "pull request",
                "-pr.md",
                "pr.md",
                "merge request",
                "创建pr",
                "提交pr",
                "发pr",
                "open pr",
                " pr ",
            ];
            KWS.iter().any(|k| hay.contains(k))
        }
    }
}

fn strip_yaml_frontmatter(content: &str) -> &str {
    let trimmed = content.trim_start();
    if let Some(rest) = trimmed.strip_prefix("---") {
        if let Some(end_idx) = rest.find("\n---") {
            let after = &rest[end_idx + 4..];
            return after.trim_start_matches(['\r', '\n']);
        }
    }
    content
}

fn is_terminal_execution_heading(heading_lower: &str) -> bool {
    const PRUNE_KWS: &[&str] = &[
        "自动更新检查",
        "auto-update",
        "供确认",
        "确认后执行",
        "执行提交",
        "异步刷新缓存",
        "refresh-cache",
        "临时文件",
        "步骤 1：",
        "步骤 1:",
        "步骤 3：",
        "步骤 3:",
        "步骤 4：",
        "步骤 4:",
        "步骤 5：",
        "步骤 5:",
        "步骤 13",
        "步骤 14",
        "步骤 15",
        "完成",
    ];
    PRUNE_KWS.iter().any(|k| heading_lower.contains(k))
}

/// Level 2 host-aware pruning: for pure text-generation tasks (`Commit`, `Review`, `PrGenerate`),
/// strip YAML frontmatter, prune terminal-agent execution sections (interactive menus, push/cache
/// scripts), and drop verbose shell code blocks so reasoning models don't burn tokens reconciling
/// conflicting CLI workflows.
fn prune_skill_markdown_for_host(content: &str, task: SkillTaskKind) -> String {
    let body = strip_yaml_frontmatter(content).trim();
    if task == SkillTaskKind::PrSubmit {
        return truncate_str_chars(body, task.l2_char_budget());
    }

    let mut kept_lines: Vec<&str> = Vec::new();
    let mut skip_section_level: Option<usize> = None;
    let mut in_fence = false;
    let mut skip_shell_fence = false;

    for line in body.lines() {
        let trimmed = line.trim_start();

        if trimmed.starts_with("```") {
            if !in_fence {
                in_fence = true;
                let lang = trimmed.trim_start_matches('`').trim().to_lowercase();
                skip_shell_fence = matches!(lang.as_str(), "bash" | "sh" | "zsh" | "powershell" | "ps1" | "cmd");
            } else {
                in_fence = false;
                if skip_shell_fence {
                    skip_shell_fence = false;
                    continue;
                }
            }
            if skip_section_level.is_none() && !skip_shell_fence {
                kept_lines.push(line);
            }
            continue;
        }

        if in_fence {
            if skip_section_level.is_none() && !skip_shell_fence {
                kept_lines.push(line);
            }
            continue;
        }

        // Check Markdown heading level (## or ###)
        if trimmed.starts_with('#') {
            let level = trimmed.chars().take_while(|&c| c == '#').count();
            if level >= 2 && trimmed[level..].starts_with(' ') {
                let heading_lower = trimmed[level..].trim().to_lowercase();
                if is_terminal_execution_heading(&heading_lower) {
                    skip_section_level = Some(level);
                    continue;
                } else if let Some(skip_lvl) = skip_section_level {
                    if level <= skip_lvl {
                        skip_section_level = None;
                    }
                }
            }
        }

        if skip_section_level.is_none() {
            kept_lines.push(line);
        }
    }

    // Collapse consecutive blank lines
    let mut compact: Vec<&str> = Vec::with_capacity(kept_lines.len());
    let mut prev_blank = false;
    for l in kept_lines {
        let is_blank = l.trim().is_empty();
        if is_blank && prev_blank {
            continue;
        }
        compact.push(l);
        prev_blank = is_blank;
    }

    truncate_str_chars(compact.join("\n").trim(), task.l2_char_budget())
}

/// 3-Level Progressive Disclosure Skill Loader:
/// - **L1 (Metadata & Routing)**: Reads only frontmatter (`name`, `description`) of each skill and
///   any `skills/*.md` sub-skills; skips skills irrelevant to `task` (0 body bytes loaded).
/// - **L2 (Task-Scoped Distillation)**: Loads only matched skill/sub-skill bodies, prunes terminal
///   execution boilerplate for text-generation tasks, and enforces per-task token budgets.
/// - **L3 (On-Demand Resource Pointers)**: Only exposes `Skill Directory` / `Skill File` paths when
///   `include_l3_paths` is true (CLI agent or `PrSubmit`), never inlining `scripts/` or `references/`.
fn load_skills_progressive(
    task: SkillTaskKind,
    skill_paths: &[String],
    include_l3_paths: bool,
) -> String {
    let mut seen = HashSet::new();
    let mut blocks: Vec<String> = Vec::new();
    let mut loaded_count = 0usize;
    let mut skipped_count = 0usize;
    let mut raw_bytes_total = 0usize;

    for raw in skill_paths {
        let p = raw.trim();
        if p.is_empty() || !seen.insert(p.to_string()) {
            continue;
        }
        let path_obj = Path::new(p);
        let dir_path = path_obj.parent();
        let skill_dir = dir_path
            .map(|d| d.to_string_lossy().to_string())
            .unwrap_or_default();

        // L1: read root skill metadata first
        let Some(root_meta) = read_skill_metadata_l1(path_obj) else {
            continue;
        };

        // L1: check if this is a multi-skill bundle with `skills/*.md`
        let mut sub_metas: Vec<SkillL1Meta> = Vec::new();
        if let Some(d) = dir_path {
            if let Ok(entries) = fs::read_dir(d.join("skills")) {
                let mut sub_paths: Vec<std::path::PathBuf> = entries
                    .filter_map(|e| e.ok().map(|x| x.path()))
                    .filter(|fp| {
                        fp.is_file()
                            && fp
                                .extension()
                                .and_then(|e| e.to_str())
                                .map(|e| e.eq_ignore_ascii_case("md"))
                                .unwrap_or(false)
                    })
                    .collect();
                sub_paths.sort();
                for sp in sub_paths {
                    if let Some(m) = read_skill_metadata_l1(&sp) {
                        sub_metas.push(m);
                    }
                }
            }
        }

        // L1 routing: pick matching sub-skill(s) for bundles, or match root skill directly
        let matched_target: Option<SkillL1Meta> = if !sub_metas.is_empty() {
            sub_metas
                .into_iter()
                .find(|m| skill_matches_task(task, m))
        } else if skill_matches_task(task, &root_meta) || task == SkillTaskKind::PrSubmit {
            Some(root_meta)
        } else {
            None
        };

        let Some(target) = matched_target else {
            skipped_count += 1;
            continue;
        };

        // L2: Fast distilled path for rdm-skills-plus Commit (GitMerged prefetches tasks & runs git)
        if task == SkillTaskKind::Commit && is_rdm_skills_bundle(dir_path, &target.name) {
            if let Ok(meta) = fs::metadata(&target.path) {
                raw_bytes_total += meta.len() as usize;
            }
            blocks.push(
                "=== Agent Skill: rdm-commit-code (Progressive L2 Compact Spec) ===\n\
                 - Commit types: feat, fix, refactor, perf, docs, chore, test.\n\
                 - Subject format: `<type>: <concise action + target>` (no extra `(scope)` unless needed); optional short bullet body for multi-part changes.\n\
                 - Task association is REQUIRED: match the best task from `Pre-fetched RDM Tasks` (or `Last Commit Task ID` if present); if none clearly matches or multiple candidates are ambiguous, return the `needs_input` JSON so the user can choose.\n\
                 - Trailer format:\n\
                   - `RELEVANTS: #<identifier>` (required, space after colon; comma-separated for multiple).\n\
                   - `CLOSES: #<identifier>` (ONLY when the user explicitly asks to close the task; do NOT add by default; never modify RDM status)."
                    .to_string(),
            );
            loaded_count += 1;
            continue;
        }

        // L2: Load & prune matched skill body
        let Ok(content) = fs::read_to_string(&target.path) else {
            continue;
        };
        raw_bytes_total += content.len();
        let distilled = prune_skill_markdown_for_host(&content, task);
        if distilled.is_empty() {
            skipped_count += 1;
            continue;
        }

        // L3: Only attach filesystem/script pointers when running a CLI agent or executing PR submission
        let block = if include_l3_paths || task == SkillTaskKind::PrSubmit {
            format!(
                "=== Agent Skill: {} ===\n\
                 Skill Directory: {skill_dir}\n\
                 Skill File: {}\n\n\
                 {distilled}",
                target.name,
                target.path.to_string_lossy()
            )
        } else {
            format!(
                "=== Agent Skill: {} ===\n\n{distilled}",
                target.name
            )
        };
        blocks.push(block);
        loaded_count += 1;
    }

    let joined = blocks.join("\n\n");
    if !skill_paths.is_empty() {
        logger::info(
            "skill-pd",
            format!(
                "task={} loaded={} skipped={} raw_bytes={} out_bytes={}",
                task.label(),
                loaded_count,
                skipped_count,
                raw_bytes_total,
                joined.len()
            ),
        );
    }
    joined
}

fn prefetch_rdm_commit_context(repo_path: &str, skill_paths: &[String]) -> Option<String> {
    let script_path = skill_paths.iter().find_map(|raw| {
        let p = Path::new(raw.trim()).parent()?.join("scripts").join("rdm_api.py");
        p.is_file().then_some(p)
    })?;

    let out = run_python_script(&script_path, &["prepare-commit", "--cwd", repo_path], repo_path)
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let val: serde_json::Value = serde_json::from_str(stdout.trim()).ok()?;

    let mut lines = Vec::new();
    if let Some(last) = val.get("last_task_id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        lines.push(format!("Last Commit Task ID: #{last}"));
    }
    if let Some(tasks) = val.get("tasks").and_then(|v| v.as_array()) {
        if tasks.is_empty() {
            lines.push("Active RDM Tasks: (none found)".to_string());
        } else {
            lines.push("Active RDM Tasks:".to_string());
            for t in tasks.iter().take(25) {
                let id = t.get("identifier").and_then(|v| v.as_str()).unwrap_or("");
                let title = t.get("title").and_then(|v| v.as_str()).unwrap_or("");
                let state = t.get("state").and_then(|v| v.as_str()).unwrap_or("");
                if !id.is_empty() {
                    if state.is_empty() {
                        lines.push(format!("- #{id}: {title}"));
                    } else {
                        lines.push(format!("- #{id}: {title} [{state}]"));
                    }
                }
            }
        }
    }
    if lines.is_empty() {
        None
    } else {
        Some(format!(
            "=== Pre-fetched RDM Tasks (already fetched by GitMerged; do NOT re-run prepare-commit) ===\n{}",
            lines.join("\n")
        ))
    }
}

pub fn generate_ai_commit_message(
    repo_path: &str,
    files: &[String],
    template: Option<&str>,
    skill_paths: &[String],
    user_answer: Option<&str>,
    config: &AiCommitConfig,
    progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<AiCommitGenResult, String> {
    let diff_text = collect_diff_for_ai(repo_path, files)?;
    let is_cli = config.provider == "cli";
    let skill_block = if !skill_paths.is_empty() {
        load_skills_progressive(SkillTaskKind::Commit, skill_paths, is_cli)
    } else {
        String::new()
    };
    let rdm_context = if !skill_block.is_empty() {
        prefetch_rdm_commit_context(repo_path, skill_paths).unwrap_or_default()
    } else {
        String::new()
    };

    let lang_rule = if config.language == "en" {
        "Write the commit message in concise English."
    } else {
        "请使用简洁、专业的中文撰写提交信息（保留 Conventional Commits 英文前缀如 feat:/fix:/refactor:）。"
    };

    let template_rule = if !skill_block.is_empty() {
        "\nStrictly follow the commit message format defined in the attached Agent Skill (e.g. `<type>: <subject>` without adding extra `(scope)` unless the skill explicitly requires it, plus any required `RELEVANTS:` / `CLOSES:` task lines).\n".to_string()
    } else {
        match template.map(|s| s.trim()).filter(|s| !s.is_empty()) {
            Some(tpl) => format!(
                "\nYou MUST strictly follow this commit template structure:\n---\n{tpl}\n---\n"
            ),
            None => "\nUse Conventional Commits format (e.g. `feat: ...`, `fix: ...`). Keep the subject line <= 72 chars. Add brief bullet points in body only if changes are multi-part.\n".to_string(),
        }
    };

    let custom_rule = if config.custom_prompt.trim().is_empty() {
        String::new()
    } else {
        format!("\nAdditional user instructions:\n{}\n", config.custom_prompt.trim())
    };

    let answer_trimmed = user_answer.map(str::trim).filter(|s| !s.is_empty());

    let (system_prompt, user_prompt) = if skill_block.is_empty() {
        let sys = format!(
            "You are an expert software engineer writing git commit messages. \
             Output ONLY the final commit message text, with no markdown code fences, no explanations, and no preamble. \
             Do NOT call any tools, do NOT run shell commands, and do NOT ask follow-up questions. \
             {lang_rule}{template_rule}{custom_rule}"
        );
        let usr = format!("Generate a git commit message for the following code changes:\n\n{diff_text}");
        (sys, usr)
    } else {
        let interactive_rule = if answer_trimmed.is_some() {
            "The user has already answered your clarification question (see `User Clarification` below). \
             Use their choice and any `[Task Action: ...]` instruction directly (if asked to close the task, append the skill's close marker such as `CLOSES: #<id>`; if asked to link only, do NOT add a close marker; if they chose not to link a task, omit task lines). \
             Do NOT ask again, do NOT output any CLI confirmation menu (such as `y/yc/n/c`), and output ONLY the final commit message text (no markdown fences, no preamble)."
        } else {
            "Follow the attached Agent Skill instructions for commit formatting and task/ticket association. \
             You MAY use pre-fetched task data or run read-only lookup tools/scripts defined by the skill to find candidate tasks, \
             but do NOT run `git commit`, `git push`, modify repository files, or output any CLI confirmation menu (such as `是否确认提交？(y/yc/n/c)`).\n\
             IMPORTANT — Interactive Task Confirmation:\n\
             - If the skill requires associating a task/ticket AND you either find NO matching task, OR find MULTIPLE candidate tasks and cannot be 100% certain which one to link, do NOT guess. \
               Instead, output ONLY a single valid JSON object (no markdown fences) with this exact schema:\n\
               {\"status\":\"needs_input\",\"question\":\"<concise question asking user to choose or enter a task ID>\",\"options\":[\"<candidate 1>\",\"<candidate 2>\",\"不关联任务\"],\"message\":\"<COMPLETE ready-to-use commit message WITHOUT task trailer lines so the app can append the chosen task locally without calling AI again>\",\"linkFormat\":\"<skill link trailer template with {id}, e.g. RELEVANTS: {id} or Refs {id}>\",\"closeFormat\":\"<skill close trailer template with {id}, e.g. CLOSES: {id} or Closes {id}>\"}\n\
             - Otherwise (task is uniquely certain or no task association is needed), output ONLY the final commit message text (or {\"status\":\"ready\",\"message\":\"...\"}) with no preamble or confirmation prompt."
        };
        let sys = format!(
            "You are an expert software engineer writing git commit messages. \
             {interactive_rule} \
             {lang_rule}{template_rule}{custom_rule}"
        );
        let clarification_block = match answer_trimmed {
            Some(ans) => format!("\n\n=== User Clarification ===\n{ans}"),
            None => String::new(),
        };
        let rdm_block = if rdm_context.is_empty() {
            String::new()
        } else {
            format!("\n\n{rdm_context}")
        };
        let usr = format!(
            "{skill_block}{rdm_block}\n\n=== Code Changes (Repo: {repo_path}) ===\n\
             Generate a git commit message for the following code changes:\n\n{diff_text}{clarification_block}"
        );
        (sys, usr)
    };

    let effective_config = if !skill_block.is_empty() && config.provider == "cli" {
        let mut cloned = config.clone();
        cloned.cli_command = ensure_noninteractive_skill_permissions(&config.cli_command);
        cloned
    } else {
        config.clone()
    };

    let raw_reply = invoke_ai_model(
        &effective_config,
        Some(repo_path),
        &system_prompt,
        &user_prompt,
        progress,
    )?;

    if !skill_block.is_empty() {
        if let Some(mut parsed) = parse_commit_gen_json(&raw_reply) {
            if parsed.status == "needs_input" && !parsed.question.is_empty() {
                if parsed.link_format.is_empty() {
                    if skill_block.contains("RELEVANTS:") {
                        parsed.link_format = "RELEVANTS: {id}".to_string();
                    } else {
                        parsed.link_format = "Refs {id}".to_string();
                    }
                }
                if parsed.close_format.is_empty() {
                    if skill_block.contains("CLOSES:") {
                        parsed.close_format = "CLOSES: {id}".to_string();
                    } else {
                        parsed.close_format = "Closes {id}".to_string();
                    }
                }
                return Ok(parsed);
            }
            if parsed.status == "ready" && !parsed.message.is_empty() {
                return Ok(parsed);
            }
        }
    }

    let cleaned = clean_ai_commit_output(&raw_reply);
    if cleaned.is_empty() {
        return Err("AI returned an empty commit message.".to_string());
    }
    Ok(AiCommitGenResult {
        status: "ready".to_string(),
        message: cleaned,
        question: String::new(),
        options: Vec::new(),
        link_format: String::new(),
        close_format: String::new(),
    })
}

fn valid_repo_cwd(repo_path: Option<&str>) -> Option<&str> {
    repo_path
        .map(str::trim)
        .filter(|p| !p.is_empty() && Path::new(p).is_dir())
}

fn truncate_str_chars(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let collected: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{collected}\n...(truncated)")
    } else {
        collected
    }
}

fn collect_merge_intent_context(repo_path: &str, file_path: &str) -> String {
    let mut parts: Vec<String> = Vec::new();

    let head_branch = run_git_optional(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .trim()
        .to_string();
    if !head_branch.is_empty() {
        parts.push(format!("Current branch (OURS): {head_branch}"));
    }

    let has_merge_head = run_git(repo_path, &["rev-parse", "--verify", "MERGE_HEAD"]).is_ok();
    let has_rebase_head = run_git(repo_path, &["rev-parse", "--verify", "REBASE_HEAD"]).is_ok();
    let has_cherry_head = run_git(repo_path, &["rev-parse", "--verify", "CHERRY_PICK_HEAD"]).is_ok();

    if has_merge_head {
        let merge_msg_path = run_git_optional(repo_path, &["rev-parse", "--git-path", "MERGE_MSG"])
            .trim()
            .to_string();
        if !merge_msg_path.is_empty() {
            let full_path = if Path::new(&merge_msg_path).is_absolute() {
                std::path::PathBuf::from(&merge_msg_path)
            } else {
                Path::new(repo_path).join(&merge_msg_path)
            };
            if let Ok(content) = fs::read_to_string(&full_path) {
                if let Some(first_line) = content.lines().find(|l| !l.trim().is_empty()) {
                    parts.push(format!("Merge operation: {}", first_line.trim()));
                }
            }
        }

        let mut ours_commits = run_git_optional(
            repo_path,
            &["log", "--oneline", "-n", "5", "MERGE_HEAD..HEAD", "--", file_path],
        )
        .trim()
        .to_string();
        if ours_commits.is_empty() {
            ours_commits = run_git_optional(
                repo_path,
                &["log", "--oneline", "-n", "5", "MERGE_HEAD..HEAD"],
            )
            .trim()
            .to_string();
        }
        if !ours_commits.is_empty() {
            parts.push(format!("Recent OURS commits:\n{ours_commits}"));
        }

        let mut theirs_commits = run_git_optional(
            repo_path,
            &["log", "--oneline", "-n", "5", "HEAD..MERGE_HEAD", "--", file_path],
        )
        .trim()
        .to_string();
        if theirs_commits.is_empty() {
            theirs_commits = run_git_optional(
                repo_path,
                &["log", "--oneline", "-n", "5", "HEAD..MERGE_HEAD"],
            )
            .trim()
            .to_string();
        }
        if !theirs_commits.is_empty() {
            parts.push(format!("Recent THEIRS commits:\n{theirs_commits}"));
        }
    } else if has_rebase_head || has_cherry_head {
        let incoming_ref = if has_rebase_head { "REBASE_HEAD" } else { "CHERRY_PICK_HEAD" };
        let op_label = if has_rebase_head { "Rebase" } else { "Cherry-pick" };
        let incoming_commit = run_git_optional(repo_path, &["log", "-1", "--oneline", incoming_ref])
            .trim()
            .to_string();
        if !incoming_commit.is_empty() {
            parts.push(format!("{op_label} incoming commit (THEIRS): {incoming_commit}"));
        }
        let ours_commits = run_git_optional(
            repo_path,
            &["log", "--oneline", "-n", "4", "HEAD", "--", file_path],
        )
        .trim()
        .to_string();
        if !ours_commits.is_empty() {
            parts.push(format!("Recent HEAD commits touching this file:\n{ours_commits}"));
        }
    } else {
        let recent = run_git_optional(
            repo_path,
            &["log", "--oneline", "-n", "4", "HEAD", "--", file_path],
        )
        .trim()
        .to_string();
        if !recent.is_empty() {
            parts.push(format!("Recent commits touching this file:\n{recent}"));
        }
    }

    if parts.is_empty() {
        String::new()
    } else {
        truncate_str_chars(&parts.join("\n\n"), 1400)
    }
}

fn extract_balanced_json_slice(text: &str, open_ch: char, close_ch: char) -> Option<&str> {
    let bytes = text.as_bytes();
    let mut start_idx: Option<usize> = None;
    let mut depth: i32 = 0;
    let mut in_string = false;
    let mut escaped = false;

    for (idx, ch) in text.char_indices() {
        if start_idx.is_none() {
            if ch == open_ch {
                start_idx = Some(idx);
                depth = 1;
            }
            continue;
        }

        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }

        match ch {
            '"' => in_string = true,
            c if c == open_ch => depth += 1,
            c if c == close_ch => {
                depth -= 1;
                if depth == 0 {
                    let end = idx + ch.len_utf8();
                    if end <= bytes.len() {
                        return Some(&text[start_idx.unwrap()..end]);
                    }
                }
            }
            _ => {}
        }
    }
    None
}

fn extract_json_value(raw: &str) -> Option<serde_json::Value> {
    let trimmed = raw.trim();
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
        return Some(v);
    }

    let cleaned = clean_ai_commit_output(trimmed);
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&cleaned) {
        return Some(v);
    }

    // Try fenced code blocks (```json ... ``` or ``` ... ```)
    let mut rest = trimmed;
    while let Some(fence_start) = rest.find("```") {
        let after_ticks = &rest[fence_start + 3..];
        let after_lang = match after_ticks.find('\n') {
            Some(nl) => &after_ticks[nl + 1..],
            None => break,
        };
        if let Some(fence_end) = after_lang.find("```") {
            let candidate = after_lang[..fence_end].trim();
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(candidate) {
                return Some(v);
            }
            rest = &after_lang[fence_end + 3..];
        } else {
            break;
        }
    }

    // Try balanced outermost JSON array or object (prefer whichever appears earlier)
    let first_obj = trimmed.find('{');
    let first_arr = trimmed.find('[');
    let order: [(char, char); 2] = match (first_arr, first_obj) {
        (Some(a), Some(o)) if a < o => [('[', ']'), ('{', '}')],
        (Some(_), None) => [('[', ']'), ('{', '}')],
        _ => [('{', '}'), ('[', ']')],
    };

    for (open_ch, close_ch) in order {
        let mut search_from = 0;
        while let Some(rel) = trimmed[search_from..].find(open_ch) {
            let abs = search_from + rel;
            if let Some(slice) = extract_balanced_json_slice(&trimmed[abs..], open_ch, close_ch) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(slice) {
                    return Some(v);
                }
            }
            search_from = abs + 1;
        }
    }

    None
}

fn format_hunk_context_block(hunk: &AiConflictHunkInput) -> String {
    let mut sections: Vec<String> = Vec::new();
    let header = if hunk.start_line > 0 {
        format!("### Conflict Hunk #{} (around line {})", hunk.id, hunk.start_line)
    } else {
        format!("### Conflict Hunk #{}", hunk.id)
    };
    sections.push(header);

    if !hunk.context_before.trim().is_empty() {
        sections.push(format!(
            "--- CONTEXT BEFORE (read-only, do NOT repeat in resolvedCode) ---\n{}",
            truncate_str_chars(&hunk.context_before, 1400)
        ));
    }

    sections.push(format!("=== BASE (Common Ancestor) ===\n{}", hunk.base_text));
    sections.push(format!("=== OURS (Local) ===\n{}", hunk.ours_text));
    sections.push(format!("=== THEIRS (Remote) ===\n{}", hunk.theirs_text));

    if !hunk.context_after.trim().is_empty() {
        sections.push(format!(
            "--- CONTEXT AFTER (read-only, do NOT repeat in resolvedCode) ---\n{}",
            truncate_str_chars(&hunk.context_after, 1400)
        ));
    }

    sections.join("\n\n")
}

fn collect_batch_conflict_item(
    item: &serde_json::Value,
    expected_set: &HashSet<usize>,
    seen: &mut HashSet<usize>,
    results: &mut Vec<AiBatchConflictItem>,
) {
    let id = item
        .get("id")
        .and_then(|v| v.as_u64())
        .or_else(|| {
            item.get("id")
                .and_then(|v| v.as_str())
                .and_then(|s| s.trim().trim_start_matches('#').parse::<u64>().ok())
        })
        .map(|n| n as usize);
    let code = item
        .get("resolvedCode")
        .or_else(|| item.get("resolved_code"))
        .and_then(|v| v.as_str());
    if let (Some(id), Some(code)) = (id, code) {
        if (!expected_set.is_empty() && !expected_set.contains(&id)) || !seen.insert(id) {
            return;
        }
        let explanation = item
            .get("explanation")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        results.push(AiBatchConflictItem {
            id,
            resolved_code: normalize_newlines(code),
            explanation,
        });
    }
}

fn parse_batch_conflict_resolutions(
    raw: &str,
    expected_ids: &[usize],
) -> Result<Vec<AiBatchConflictItem>, String> {
    let expected_set: HashSet<usize> = expected_ids.iter().copied().collect();
    let mut results: Vec<AiBatchConflictItem> = Vec::new();
    let mut seen: HashSet<usize> = HashSet::new();

    if let Some(val) = extract_json_value(raw) {
        if let Some(arr) = val.as_array().map(|a| a.as_slice()).or_else(|| {
            val.get("resolutions")
                .or_else(|| val.get("hunks"))
                .or_else(|| val.get("items"))
                .and_then(|v| v.as_array())
                .map(|a| a.as_slice())
        }) {
            for item in arr {
                collect_batch_conflict_item(item, &expected_set, &mut seen, &mut results);
            }
            if !results.is_empty() {
                return Ok(results);
            }
        }
    }

    // Fallback salvage for truncated JSON arrays or single-object replies:
    // scan for every complete balanced `{...}` object emitted so far.
    let mut search_from = 0usize;
    while let Some(rel) = raw[search_from..].find('{') {
        let abs = search_from + rel;
        if let Some(slice) = extract_balanced_json_slice(&raw[abs..], '{', '}') {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(slice) {
                collect_batch_conflict_item(&val, &expected_set, &mut seen, &mut results);
                search_from = abs + slice.len();
                continue;
            }
        }
        search_from = abs + 1;
    }

    if results.is_empty() {
        return Err("AI response did not contain valid JSON for batch conflict resolution.".to_string());
    }

    Ok(results)
}

fn execute_readonly_repo_tool(repo_path: &str, name: &str, args: &serde_json::Value) -> String {
    match name {
        "read_file_lines" => {
            let rel_path = args
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if rel_path.is_empty() {
                return "Error: `path` is required.".to_string();
            }
            let repo_canon = match fs::canonicalize(repo_path) {
                Ok(p) => p,
                Err(e) => return format!("Error resolving repository root: {e}"),
            };
            let candidate = Path::new(repo_path).join(rel_path);
            let target_canon = match fs::canonicalize(&candidate) {
                Ok(p) => p,
                Err(e) => return format!("Error opening `{rel_path}`: {e}"),
            };
            if !target_canon.starts_with(&repo_canon) || !target_canon.is_file() {
                return format!("Error: `{rel_path}` is outside the repository or not a file.");
            }
            let content = match fs::read_to_string(&target_canon) {
                Ok(c) => c,
                Err(e) => return format!("Error reading `{rel_path}`: {e}"),
            };
            let lines: Vec<&str> = content.lines().collect();
            let start = args
                .get("start_line")
                .and_then(|v| v.as_u64())
                .unwrap_or(1)
                .max(1) as usize;
            let requested_end = args
                .get("end_line")
                .and_then(|v| v.as_u64())
                .unwrap_or((start + 80) as u64) as usize;
            let end = requested_end.min(start + 120).min(lines.len());
            if start > lines.len() {
                return format!("File `{rel_path}` has {} lines (requested start_line={start}).", lines.len());
            }
            let mut out = String::new();
            for (idx, line) in lines[start - 1..end].iter().enumerate() {
                out.push_str(&format!("{}: {}\n", start + idx, line));
            }
            truncate_str_chars(&out, 6000)
        }
        "search_symbol" => {
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if query.is_empty() {
                return "Error: `query` is required.".to_string();
            }
            let path_glob = args
                .get("path_glob")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let mut git_args: Vec<&str> = vec!["grep", "-n", "-I", "-F", "--max-count", "8", query];
            if let Some(glob) = path_glob {
                git_args.push("--");
                git_args.push(glob);
            }
            let raw = run_git_optional(repo_path, &git_args);
            let lines: Vec<&str> = raw.lines().take(30).collect();
            if lines.is_empty() {
                format!("No matches found for `{query}`.")
            } else {
                truncate_str_chars(&lines.join("\n"), 4000)
            }
        }
        "git_log_file" => {
            let rel_path = args
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if rel_path.is_empty() {
                return "Error: `path` is required.".to_string();
            }
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(5)
                .clamp(1, 10)
                .to_string();
            let raw = run_git_optional(repo_path, &["log", "--oneline", "-n", &limit, "--", rel_path]);
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                format!("No git history found for `{rel_path}`.")
            } else {
                truncate_str_chars(trimmed, 2000)
            }
        }
        _ => format!("Unknown tool `{name}`."),
    }
}

fn post_json_with_curl(
    endpoint: &str,
    headers: &[String],
    body_str: &str,
    timeout_secs: u64,
) -> Result<String, String> {
    use std::io::Write;

    let timeout_str = timeout_secs.to_string();
    let mut cmd = Command::new("curl");
    hide_windows_console(&mut cmd);
    cmd.args([
        "-sS",
        "--connect-timeout",
        "30",
        "--max-time",
        &timeout_str,
        "-X",
        "POST",
        endpoint,
        "-H",
        "Content-Type: application/json",
    ]);
    for h in headers {
        cmd.args(["-H", h]);
    }
    cmd.args(["--data-binary", "@-"]);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let cancel_guard = AiCancelGuard::register();
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to invoke curl: {e}"))?;
    cancel_guard.attach_pid(child.id());
    if cancel_guard.is_cancelled() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("AI request cancelled by user.".to_string());
    }
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(body_str.as_bytes());
    }
    let output = child
        .wait_with_output()
        .map_err(|e| format!("Failed to read AI response: {e}"))?;
    if cancel_guard.is_cancelled() {
        return Err("AI request cancelled by user.".to_string());
    }
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("curl exited with {}", output.status)
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn call_openai_with_readonly_tools(
    config: &AiCommitConfig,
    repo_path: &str,
    system_prompt: &str,
    user_prompt: &str,
    mut progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    const MAX_ROUNDS: usize = 3;

    let base = config.base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("AI Base URL is not configured.".to_string());
    }
    if config.model.trim().is_empty() {
        return Err("AI Model is not configured.".to_string());
    }
    let endpoint = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    };
    let mut headers: Vec<String> = Vec::new();
    if !config.api_key.trim().is_empty() {
        headers.push(format!("Authorization: Bearer {}", config.api_key.trim()));
    }

    let tools = serde_json::json!([
        {
            "type": "function",
            "function": {
                "name": "read_file_lines",
                "description": "Read a line range (max 120 lines) from a file inside the repository.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Repository-relative file path" },
                        "start_line": { "type": "integer", "description": "1-based start line" },
                        "end_line": { "type": "integer", "description": "1-based end line (inclusive)" }
                    },
                    "required": ["path"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "search_symbol",
                "description": "Search for a symbol, function, type, or literal string across the repository using git grep.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Exact symbol or string to search" },
                        "path_glob": { "type": "string", "description": "Optional path/glob filter" }
                    },
                    "required": ["query"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "git_log_file",
                "description": "Show recent commit subjects touching a repository file.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Repository-relative file path" },
                        "limit": { "type": "integer", "description": "Number of commits (1-10)" }
                    },
                    "required": ["path"]
                }
            }
        }
    ]);

    let mut messages: Vec<serde_json::Value> = vec![
        serde_json::json!({ "role": "system", "content": system_prompt }),
        serde_json::json!({ "role": "user", "content": user_prompt }),
    ];

    let started = Instant::now();
    let mut emitted_bytes = 0usize;
    let mut emit = |msg: &str| {
        emitted_bytes += msg.len();
        if let Some(cb) = progress.as_deref_mut() {
            cb(&AiProgress {
                elapsed_secs: started.elapsed().as_secs(),
                output_bytes: emitted_bytes,
                chunk: msg.to_string(),
            });
        }
    };

    emit("[Deep] Analyzing conflict with read-only repo tools...\n");

    let mut use_reasoning_effort = config.effective_reasoning_effort();
    for round in 0..=MAX_ROUNDS {
        let mut body = serde_json::json!({
            "model": config.model.trim(),
            "temperature": 0.2,
            "messages": messages,
        });
        if let Some(effort) = use_reasoning_effort {
            body["reasoning_effort"] = serde_json::Value::String(effort.to_string());
        }
        if round < MAX_ROUNDS {
            body["tools"] = tools.clone();
            body["tool_choice"] = serde_json::Value::String("auto".to_string());
        }
        let body_str = serde_json::to_string(&body).map_err(|e| e.to_string())?;
        let raw_resp = match post_json_with_curl(&endpoint, &headers, &body_str, config.cli_timeout_secs()) {
            Ok(resp) => resp,
            Err(err) if use_reasoning_effort.is_some() && should_retry_without_reasoning_effort(&err) => {
                use_reasoning_effort = None;
                body.as_object_mut().map(|m| m.remove("reasoning_effort"));
                let retry_body = serde_json::to_string(&body).map_err(|e| e.to_string())?;
                post_json_with_curl(&endpoint, &headers, &retry_body, config.cli_timeout_secs())?
            }
            Err(err) => return Err(err),
        };
        let parsed: serde_json::Value = serde_json::from_str(&raw_resp)
            .map_err(|e| format!("Invalid OpenAI JSON response: {e}"))?;

        if let Some(err) = parsed.get("error") {
            let msg = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("API error");
            if use_reasoning_effort.is_some() && should_retry_without_reasoning_effort(msg) {
                use_reasoning_effort = None;
                body.as_object_mut().map(|m| m.remove("reasoning_effort"));
                let retry_body = serde_json::to_string(&body).map_err(|e| e.to_string())?;
                let retry_resp = post_json_with_curl(&endpoint, &headers, &retry_body, config.cli_timeout_secs())?;
                let retry_parsed: serde_json::Value = serde_json::from_str(&retry_resp)
                    .map_err(|e| format!("Invalid OpenAI JSON response: {e}"))?;
                if let Some(rerr) = retry_parsed.get("error") {
                    let rmsg = rerr.get("message").and_then(|m| m.as_str()).unwrap_or("API error");
                    return Err(format!("AI API error: {rmsg}"));
                }
                let message = retry_parsed
                    .get("choices")
                    .and_then(|c| c.get(0))
                    .and_then(|c| c.get("message"))
                    .ok_or_else(|| "AI response missing choices[0].message".to_string())?;
                let tool_calls = message
                    .get("tool_calls")
                    .and_then(|t| t.as_array())
                    .cloned()
                    .unwrap_or_default();
                if tool_calls.is_empty() || round == MAX_ROUNDS {
                    let content = message
                        .get("content")
                        .and_then(|c| c.as_str())
                        .unwrap_or("")
                        .to_string();
                    emit(&content);
                    return Ok(content);
                }
                messages.push(message.clone());
                for tc in &tool_calls {
                    let call_id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("call");
                    let fn_name = tc.get("function").and_then(|f| f.get("name")).and_then(|v| v.as_str()).unwrap_or("");
                    let args_raw = tc.get("function").and_then(|f| f.get("arguments")).and_then(|v| v.as_str()).unwrap_or("{}");
                    let args_val: serde_json::Value = serde_json::from_str(args_raw).unwrap_or_else(|_| serde_json::json!({}));
                    emit(&format!("[Deep] {fn_name}({args_raw})\n"));
                    let tool_out = execute_readonly_repo_tool(repo_path, fn_name, &args_val);
                    messages.push(serde_json::json!({
                        "role": "tool",
                        "tool_call_id": call_id,
                        "content": tool_out,
                    }));
                }
                continue;
            }
            return Err(format!("AI API error: {msg}"));
        }

        let message = parsed
            .get("choices")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("message"))
            .ok_or_else(|| "AI response missing choices[0].message".to_string())?;

        let tool_calls = message
            .get("tool_calls")
            .and_then(|t| t.as_array())
            .cloned()
            .unwrap_or_default();

        if tool_calls.is_empty() || round == MAX_ROUNDS {
            let content = message
                .get("content")
                .and_then(|c| c.as_str())
                .unwrap_or("")
                .to_string();
            emit(&content);
            return Ok(content);
        }

        messages.push(message.clone());

        for tc in &tool_calls {
            let call_id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("call");
            let fn_name = tc
                .get("function")
                .and_then(|f| f.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args_raw = tc
                .get("function")
                .and_then(|f| f.get("arguments"))
                .and_then(|v| v.as_str())
                .unwrap_or("{}");
            let args_val: serde_json::Value =
                serde_json::from_str(args_raw).unwrap_or_else(|_| serde_json::json!({}));

            emit(&format!("[Deep] {fn_name}({args_raw})\n"));
            let tool_out = execute_readonly_repo_tool(repo_path, fn_name, &args_val);
            messages.push(serde_json::json!({
                "role": "tool",
                "tool_call_id": call_id,
                "content": tool_out,
            }));
        }
    }

    Err("Deep analysis exceeded maximum tool rounds without a final response.".to_string())
}

fn call_anthropic_with_readonly_tools(
    config: &AiCommitConfig,
    repo_path: &str,
    system_prompt: &str,
    user_prompt: &str,
    mut progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    const MAX_ROUNDS: usize = 3;

    let base = config.base_url.trim().trim_end_matches('/');
    let base = if base.is_empty() {
        "https://api.anthropic.com"
    } else {
        base
    };
    if config.api_key.trim().is_empty() {
        return Err("Anthropic API Key is required.".to_string());
    }
    if config.model.trim().is_empty() {
        return Err("Anthropic Model is not configured.".to_string());
    }
    let endpoint = if base.ends_with("/v1/messages") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/messages")
    } else {
        format!("{base}/v1/messages")
    };
    let headers = vec![
        format!("x-api-key: {}", config.api_key.trim()),
        "anthropic-version: 2023-06-01".to_string(),
    ];

    let tools = serde_json::json!([
        {
            "name": "read_file_lines",
            "description": "Read a line range (max 120 lines) from a file inside the repository.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Repository-relative file path" },
                    "start_line": { "type": "integer", "description": "1-based start line" },
                    "end_line": { "type": "integer", "description": "1-based end line (inclusive)" }
                },
                "required": ["path"]
            }
        },
        {
            "name": "search_symbol",
            "description": "Search for a symbol, function, type, or literal string across the repository using git grep.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Exact symbol or string to search" },
                    "path_glob": { "type": "string", "description": "Optional path/glob filter" }
                },
                "required": ["query"]
            }
        },
        {
            "name": "git_log_file",
            "description": "Show recent commit subjects touching a repository file.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Repository-relative file path" },
                    "limit": { "type": "integer", "description": "Number of commits (1-10)" }
                },
                "required": ["path"]
            }
        }
    ]);

    let mut messages: Vec<serde_json::Value> = vec![serde_json::json!({
        "role": "user",
        "content": user_prompt,
    })];

    let started = Instant::now();
    let mut emitted_bytes = 0usize;
    let mut emit = |msg: &str| {
        emitted_bytes += msg.len();
        if let Some(cb) = progress.as_deref_mut() {
            cb(&AiProgress {
                elapsed_secs: started.elapsed().as_secs(),
                output_bytes: emitted_bytes,
                chunk: msg.to_string(),
            });
        }
    };

    emit("[Deep] Analyzing conflict with read-only repo tools...\n");

    for round in 0..=MAX_ROUNDS {
        let mut body = serde_json::json!({
            "model": config.model.trim(),
            "max_tokens": 8192,
            "system": system_prompt,
            "messages": messages,
        });
        if round < MAX_ROUNDS {
            body["tools"] = tools.clone();
        }
        let body_str = serde_json::to_string(&body).map_err(|e| e.to_string())?;
        let raw_resp = post_json_with_curl(&endpoint, &headers, &body_str, config.cli_timeout_secs())?;
        let parsed: serde_json::Value = serde_json::from_str(&raw_resp)
            .map_err(|e| format!("Invalid Anthropic JSON response: {e}"))?;

        if let Some(err) = parsed.get("error") {
            let msg = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("Anthropic API error");
            return Err(format!("Anthropic API error: {msg}"));
        }

        let content_blocks = parsed
            .get("content")
            .and_then(|c| c.as_array())
            .cloned()
            .unwrap_or_default();

        let mut text_parts: Vec<String> = Vec::new();
        let mut tool_uses: Vec<(String, String, serde_json::Value)> = Vec::new();
        for block in &content_blocks {
            match block.get("type").and_then(|t| t.as_str()) {
                Some("text") => {
                    if let Some(t) = block.get("text").and_then(|v| v.as_str()) {
                        text_parts.push(t.to_string());
                    }
                }
                Some("tool_use") => {
                    let id = block.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let name = block.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let input = block.get("input").cloned().unwrap_or_else(|| serde_json::json!({}));
                    tool_uses.push((id, name, input));
                }
                _ => {}
            }
        }

        if tool_uses.is_empty() || round == MAX_ROUNDS {
            let combined = text_parts.join("\n");
            emit(&combined);
            return Ok(combined);
        }

        messages.push(serde_json::json!({
            "role": "assistant",
            "content": content_blocks,
        }));

        let mut tool_results: Vec<serde_json::Value> = Vec::new();
        for (id, name, input) in tool_uses {
            emit(&format!("[Deep] {name}({input})\n"));
            let out = execute_readonly_repo_tool(repo_path, &name, &input);
            tool_results.push(serde_json::json!({
                "type": "tool_result",
                "tool_use_id": id,
                "content": out,
            }));
        }
        messages.push(serde_json::json!({
            "role": "user",
            "content": tool_results,
        }));
    }

    Err("Deep analysis exceeded maximum tool rounds without a final response.".to_string())
}

fn optimize_cli_for_direct_conflict(cli_command: &str) -> String {
    let trimmed = cli_command.trim();
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    if tokens.is_empty() {
        return trimmed.to_string();
    }
    let bin = Path::new(tokens[0])
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(tokens[0])
        .to_lowercase();

    // In standard (non-deep) conflict mode, all hunk context is already in the prompt.
    // Disable built-in tools for `claude` so it responds in a single fast LLM turn instead
    // of scanning files or loading heavy tool loops.
    if bin == "claude" {
        let has_tool_flag = tokens.iter().any(|t| {
            matches!(
                *t,
                "--tools" | "--allowedTools" | "--allowed-tools" | "--disallowedTools" | "--disallowed-tools"
            )
        });
        if !has_tool_flag {
            return if tokens.len() == 1 {
                format!("{} --tools \"\"", tokens[0])
            } else {
                format!("{} --tools \"\" {}", tokens[0], tokens[1..].join(" "))
            };
        }
    }
    trimmed.to_string()
}

fn invoke_ai_for_conflict(
    config: &AiCommitConfig,
    cwd: Option<&str>,
    deep_mode: bool,
    system_prompt: &str,
    user_prompt: &str,
    mut progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    if !deep_mode && config.provider == "cli" {
        let fast_cmd = optimize_cli_for_direct_conflict(&config.cli_command);
        let temp_cwd = std::env::temp_dir();
        let temp_cwd_str = temp_cwd.to_string_lossy();
        return call_ai_cli_in_dir(
            &fast_cmd,
            &temp_cwd_str,
            &format!("{system_prompt}\n\n{user_prompt}"),
            config.cli_timeout_secs(),
            progress,
        );
    }

    if deep_mode {
        if let Some(repo_path) = cwd {
            match config.provider.as_str() {
                "anthropic" => {
                    let res = call_anthropic_with_readonly_tools(
                        config,
                        repo_path,
                        system_prompt,
                        user_prompt,
                        progress.as_mut().map(|cb| &mut **cb as &mut dyn FnMut(&AiProgress)),
                    );
                    if res.is_ok() {
                        return res;
                    }
                    // Fallback to standard call if endpoint doesn't support tool calling
                    logger::info("ai-conflict", format!("Deep Anthropic tool loop failed, falling back: {:?}", res.err()));
                }
                "cli" => {
                    // CLI already has native repo access via `cwd`
                }
                _ => {
                    let res = call_openai_with_readonly_tools(
                        config,
                        repo_path,
                        system_prompt,
                        user_prompt,
                        progress.as_mut().map(|cb| &mut **cb as &mut dyn FnMut(&AiProgress)),
                    );
                    if res.is_ok() {
                        return res;
                    }
                    logger::info("ai-conflict", format!("Deep OpenAI tool loop failed, falling back: {:?}", res.err()));
                }
            }
        }
    }
    invoke_ai_model(config, cwd, system_prompt, user_prompt, progress)
}

pub fn ai_resolve_conflict(
    repo_path: Option<&str>,
    file_path: &str,
    file_header: Option<&str>,
    hunk: &AiConflictHunkInput,
    user_instruction: Option<&str>,
    previous_ai_code: Option<&str>,
    deep_mode: bool,
    config: &AiCommitConfig,
    progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<AiConflictResolution, String> {
    let lang_rule = if config.language == "en" {
        "Write `explanation` in concise English (1-2 sentences)."
    } else {
        "请用简洁中文在 `explanation` 中写 1-2 句话解释合并理由。"
    };
    let cli_rule = if config.provider == "cli" {
        if deep_mode {
            " Do NOT modify any files on disk. You may read up to 3 related repository files ONLY if needed to verify cross-file types/signatures, then return the final JSON."
        } else {
            " Do NOT modify any files on disk. Answer directly using the provided context without unnecessary tool calls."
        }
    } else if deep_mode {
        " You may call the provided read-only repository tools if cross-file definitions or callers are needed, then return the final JSON."
    } else {
        ""
    };

    let system_prompt = format!(
        "You are a senior software engineer resolving a 3-way Git merge conflict in `{file_path}`.\n\
         Rules:\n\
         1. Compare BASE -> OURS and BASE -> THEIRS separately to understand each branch's intent.\n\
         2. Preserve non-conflicting additions, bug fixes, error handling, and logging from BOTH sides whenever semantically compatible.\n\
         3. If a USER INSTRUCTION is provided, follow it with highest priority while keeping syntax valid.\n\
         4. Return ONLY the replacement lines for the conflict hunk itself — do NOT repeat lines from CONTEXT BEFORE or CONTEXT AFTER, and preserve exact indentation and syntax.\n\
         5. Return a valid JSON object ONLY (no markdown fences, no extra prose) with exactly two string fields: `resolvedCode` and `explanation`. {lang_rule}{cli_rule}"
    );

    let cwd = valid_repo_cwd(repo_path);
    let mut user_sections: Vec<String> = Vec::new();
    if let Some(rp) = cwd {
        let intent = collect_merge_intent_context(rp, file_path);
        if !intent.is_empty() {
            user_sections.push(format!("=== GIT MERGE INTENT ===\n{intent}"));
        }
    }
    if let Some(hdr) = file_header.map(str::trim).filter(|s| !s.is_empty()) {
        user_sections.push(format!(
            "=== FILE HEADER / IMPORTS (read-only) ===\n{}",
            truncate_str_chars(hdr, 1500)
        ));
    }
    user_sections.push(format_hunk_context_block(hunk));
    if let Some(prev) = previous_ai_code.filter(|s| !s.trim().is_empty()) {
        user_sections.push(format!(
            "=== PREVIOUS AI ATTEMPT (for refinement reference) ===\n{}",
            truncate_str_chars(prev, 3000)
        ));
    }
    if let Some(inst) = user_instruction.map(str::trim).filter(|s| !s.is_empty()) {
        user_sections.push(format!(
            "=== USER INSTRUCTION (HIGHEST PRIORITY) ===\n{inst}"
        ));
    }
    let user_prompt = user_sections.join("\n\n");

    let raw = invoke_ai_for_conflict(config, cwd, deep_mode, &system_prompt, &user_prompt, progress)?;

    if let Some(val) = extract_json_value(&raw) {
        if let Some(code) = val
            .get("resolvedCode")
            .or_else(|| val.get("resolved_code"))
            .and_then(|v| v.as_str())
        {
            let explanation = val
                .get("explanation")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            return Ok(AiConflictResolution {
                resolved_code: normalize_newlines(code),
                explanation,
            });
        }
    }

    // Fallback: if model returned raw code without JSON wrapper, still usable
    let cleaned = clean_ai_commit_output(&raw);
    Ok(AiConflictResolution {
        resolved_code: normalize_newlines(&cleaned),
        explanation: String::new(),
    })
}

pub fn ai_resolve_conflicts_batch(
    repo_path: Option<&str>,
    file_path: &str,
    file_header: Option<&str>,
    hunks: &[AiConflictHunkInput],
    user_instruction: Option<&str>,
    deep_mode: bool,
    config: &AiCommitConfig,
    progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<Vec<AiBatchConflictItem>, String> {
    if hunks.is_empty() {
        return Ok(Vec::new());
    }

    let lang_rule = if config.language == "en" {
        "Write each `explanation` in concise English (1-2 sentences)."
    } else {
        "请用简洁中文在每条 `explanation` 中写 1-2 句话解释合并理由。"
    };
    let cli_rule = if config.provider == "cli" {
        if deep_mode {
            " Do NOT modify any files on disk. You may read up to 3 related repository files ONLY if needed to verify cross-file types/signatures, then return the final JSON."
        } else {
            " Do NOT modify any files on disk. Answer directly using the provided context without unnecessary tool calls."
        }
    } else if deep_mode {
        " You may call the provided read-only repository tools if cross-file definitions or callers are needed, then return the final JSON."
    } else {
        ""
    };

    let expected_ids: Vec<usize> = hunks.iter().map(|h| h.id).collect();
    let ids_list = expected_ids
        .iter()
        .map(|id| id.to_string())
        .collect::<Vec<_>>()
        .join(", ");

    let system_prompt = format!(
        "You are a senior software engineer resolving ALL {} 3-way Git merge conflicts in `{file_path}` in a single pass.\n\
         Rules:\n\
         1. Compare BASE -> OURS and BASE -> THEIRS for each hunk and ensure all resolved hunks in this file are mutually consistent (signatures, variables, error handling, control flow).\n\
         2. Preserve non-conflicting additions, bug fixes, and logging from BOTH sides whenever semantically compatible.\n\
         3. If a USER INSTRUCTION is provided, follow it with highest priority while keeping syntax valid.\n\
         4. For each hunk, `resolvedCode` must contain ONLY the replacement lines for that hunk — do NOT repeat lines from CONTEXT BEFORE or CONTEXT AFTER, and preserve exact indentation.\n\
         5. Return a valid JSON array ONLY (no markdown fences, no extra prose) containing one object per conflict hunk ID ({ids_list}), each with exact fields: `id` (number), `resolvedCode` (string), and `explanation` (string). {lang_rule}{cli_rule}",
        hunks.len()
    );

    let cwd = valid_repo_cwd(repo_path);
    let mut user_sections: Vec<String> = Vec::new();
    if let Some(rp) = cwd {
        let intent = collect_merge_intent_context(rp, file_path);
        if !intent.is_empty() {
            user_sections.push(format!("=== GIT MERGE INTENT ===\n{intent}"));
        }
    }
    if let Some(hdr) = file_header.map(str::trim).filter(|s| !s.is_empty()) {
        user_sections.push(format!(
            "=== FILE HEADER / IMPORTS (read-only) ===\n{}",
            truncate_str_chars(hdr, 1500)
        ));
    }
    for h in hunks {
        user_sections.push(format_hunk_context_block(h));
    }
    if let Some(inst) = user_instruction.map(str::trim).filter(|s| !s.is_empty()) {
        user_sections.push(format!(
            "=== USER INSTRUCTION (HIGHEST PRIORITY) ===\n{inst}"
        ));
    }
    let user_prompt = user_sections.join("\n\n");

    if config.provider == "cli" {
        let cli_cmd = if deep_mode {
            config.cli_command.clone()
        } else {
            optimize_cli_for_direct_conflict(&config.cli_command)
        };
        let temp_cwd = std::env::temp_dir();
        let effective_cwd = if deep_mode {
            cwd.unwrap_or("")
        } else {
            temp_cwd.to_str().unwrap_or("")
        };
        let full_prompt = format!("{system_prompt}\n\n{user_prompt}");
        match call_ai_cli_in_dir_outcome(
            &cli_cmd,
            effective_cwd,
            &full_prompt,
            config.cli_timeout_secs(),
            progress,
        ) {
            CliCallOutcome::Ok(raw) => return parse_batch_conflict_resolutions(&raw, &expected_ids),
            CliCallOutcome::TimedOut {
                error,
                partial_stdout,
            } => {
                if !partial_stdout.trim().is_empty() {
                    if let Ok(salvaged) =
                        parse_batch_conflict_resolutions(&partial_stdout, &expected_ids)
                    {
                        logger::warn(
                            "ai-conflict",
                            format!(
                                "CLI timed out during batch conflict resolution, salvaged {}/{} hunk(s) from partial output",
                                salvaged.len(),
                                expected_ids.len()
                            ),
                        );
                        return Ok(salvaged);
                    }
                }
                return Err(error);
            }
            CliCallOutcome::Err(err) => return Err(err),
        }
    }

    let raw = invoke_ai_for_conflict(config, cwd, deep_mode, &system_prompt, &user_prompt, progress)?;
    parse_batch_conflict_resolutions(&raw, &expected_ids)
}

pub fn ai_review_changes(
    repo_path: &str,
    files: &[String],
    skill_paths: &[String],
    config: &AiCommitConfig,
    progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    let diff_text = collect_diff_for_ai(repo_path, files)?;
    let is_cli = config.provider == "cli";
    let skill_block = if !skill_paths.is_empty() {
        load_skills_progressive(SkillTaskKind::Review, skill_paths, is_cli)
    } else {
        String::new()
    };
    let lang_rule = if config.language == "en" {
        "Respond in clear, structured English Markdown."
    } else {
        "请使用清晰、结构化的中文 Markdown 输出审查结果。"
    };
    let skill_rule = if skill_block.is_empty() {
        ""
    } else {
        " Also apply any relevant conventions or checks from the attached Agent Skill (read-only; do not modify files)."
    };

    let system_prompt = format!(
        "You are a senior code reviewer performing a pre-commit review. Focus on real issues: \
         1) Potential bugs, edge cases, race conditions, unhandled errors; \
         2) Leftover debug logs/comments or unintended changes; \
         3) Security / hardcoded secrets / credentials. \
         Group findings by severity (High / Medium / Suggestion) with file names and concise actionable fixes. \
         If everything looks clean, clearly say so.{skill_rule} {lang_rule}"
    );
    let user_prompt = if skill_block.is_empty() {
        format!("Review the following pre-commit diff:\n\n{diff_text}")
    } else {
        format!("{skill_block}\n\n=== Pre-Commit Diff (Repo: {repo_path}) ===\n{diff_text}")
    };

    let effective_config = if !skill_block.is_empty() && config.provider == "cli" {
        let mut cloned = config.clone();
        cloned.cli_command = ensure_noninteractive_skill_permissions(&config.cli_command);
        cloned
    } else {
        config.clone()
    };

    let raw = invoke_ai_model(
        &effective_config,
        Some(repo_path),
        &system_prompt,
        &user_prompt,
        progress,
    )?;
    Ok(raw.trim().to_string())
}

fn clean_ai_pr_output(raw: &str) -> String {
    let mut text = raw.trim().to_string();
    // Strip wrapping markdown code fence if the entire reply was fenced
    if text.starts_with("```") {
        if let Some(first_nl) = text.find('\n') {
            let inner = &text[first_nl + 1..];
            if let Some(stripped) = inner.trim_end().strip_suffix("```") {
                text = stripped.trim().to_string();
            }
        }
    }
    // Strip any leading narration/preamble lines before the first `# ` PR title heading
    let lines: Vec<&str> = text.lines().collect();
    if let Some(first_non_empty) = lines.iter().position(|l| !l.trim().is_empty()) {
        if !lines[first_non_empty].trim_start().starts_with('#') {
            if let Some(h1_idx) = lines
                .iter()
                .enumerate()
                .skip(first_non_empty + 1)
                .take(12)
                .find(|(_, l)| l.trim_start().starts_with("# "))
                .map(|(i, _)| i)
            {
                return lines[h1_idx..].join("\n").trim().to_string();
            }
        }
    }
    text
}

fn pack_diff_batches(
    sections: &[(String, String)],
    batch_char_limit: usize,
    max_batches: usize,
) -> Vec<String> {
    let mut batches: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_chars = 0usize;

    for (path, body) in sections {
        // Keep individual file slices bounded so one giant file doesn't overflow a batch
        let per_file_limit = (batch_char_limit / 2).max(2_500);
        let body_chars = body.chars().count();
        let piece = if body_chars > per_file_limit {
            let mut acc = String::new();
            let mut used = 0usize;
            let mut omitted = 0usize;
            for line in body.lines() {
                let lc = line.chars().count() + 1;
                if used > 0 && used + lc > per_file_limit {
                    omitted += 1;
                    continue;
                }
                if !acc.is_empty() {
                    acc.push('\n');
                }
                acc.push_str(line);
                used += lc;
            }
            if omitted > 0 {
                acc.push_str(&format!("\n... ({omitted} more lines omitted in {path})"));
            }
            acc
        } else {
            body.clone()
        };
        let piece_chars = piece.chars().count();

        if current_chars > 0 && current_chars + piece_chars + 2 > batch_char_limit {
            batches.push(std::mem::take(&mut current));
            current_chars = 0;
            if batches.len() >= max_batches {
                break;
            }
        }
        if !current.is_empty() {
            current.push_str("\n\n");
            current_chars += 2;
        }
        current.push_str(&piece);
        current_chars += piece_chars;
    }

    if !current.is_empty() && batches.len() < max_batches {
        batches.push(current);
    }
    batches
}

fn summarize_large_pr_diff(
    repo_path: &str,
    compressed: &CompressedPatch,
    config: &AiCommitConfig,
    mut progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<Option<String>, String> {
    const HIERARCHICAL_THRESHOLD_CHARS: usize = 30_000;
    const BATCH_CHAR_LIMIT: usize = 12_000;
    const MAX_BATCHES: usize = 4;

    if compressed.effective_code_chars < HIERARCHICAL_THRESHOLD_CHARS
        || compressed.code_file_sections.len() < 3
    {
        return Ok(None);
    }

    let batches = pack_diff_batches(
        &compressed.code_file_sections,
        BATCH_CHAR_LIMIT,
        MAX_BATCHES,
    );
    if batches.len() < 2 {
        return Ok(None);
    }

    logger::info(
        "ai-ctx",
        format!(
            "large PR hierarchical compression triggered: effective_code_chars={} batches={}",
            compressed.effective_code_chars,
            batches.len()
        ),
    );

    let lang_rule = if config.language == "en" {
        "Respond in concise English bullet points."
    } else {
        "请用简洁中文要点输出。"
    };
    let stage1_sys = format!(
        "You are a senior engineer compressing a large Git diff into a dense technical summary for PR authoring. \
         For each file in this batch, list concrete behavior changes, key symbols/APIs modified, and potential risks. \
         Do NOT call tools, do NOT write preamble, keep output under 400 words. {lang_rule}"
    );

    let total = batches.len();
    let started = Instant::now();

    // Stage 1 only compresses a diff batch into bullet points; cap reasoning effort so it stays fast.
    let mut stage1_config = config.clone();
    if stage1_config.reasoning_effort.as_deref() != Some("none")
        && stage1_config.reasoning_effort.as_deref() != Some("default")
    {
        stage1_config.reasoning_effort = Some("low".to_string());
    }

    let mut summaries = Vec::with_capacity(total);

    if config.provider != "cli" {
        // HTTP providers: run all batch summaries concurrently to cut latency from N*T to ~1*T.
        if let Some(cb) = progress.as_deref_mut() {
            let banner = if config.language == "en" {
                format!(
                    "[Context Compression] Large diff ({} KB), summarizing {total} batches in parallel...\n",
                    compressed.effective_code_chars / 1024
                )
            } else {
                format!(
                    "[上下文压缩] 变更较大（{} KB），正在并行分段摘要（共 {total} 段）...\n",
                    compressed.effective_code_chars / 1024
                )
            };
            cb(&AiProgress {
                elapsed_secs: started.elapsed().as_secs(),
                output_bytes: 0,
                chunk: banner,
            });
        }

        let (tx, rx) = std::sync::mpsc::channel::<(usize, Result<String, String>)>();
        let results: Vec<Option<Result<String, String>>> = std::thread::scope(|s| {
            for (idx, batch) in batches.iter().enumerate() {
                let tx_i = tx.clone();
                let cfg_ref = &stage1_config;
                let sys_ref = &stage1_sys;
                let user_prompt = format!("=== Diff Batch {}/{total} ===\n{batch}", idx + 1);
                s.spawn(move || {
                    let res = invoke_ai_model(cfg_ref, Some(repo_path), sys_ref, &user_prompt, None);
                    let _ = tx_i.send((idx, res));
                });
            }
            drop(tx);

            let mut collected: Vec<Option<Result<String, String>>> = (0..total).map(|_| None).collect();
            let mut completed = 0usize;
            for (idx, res) in rx {
                completed += 1;
                if let Some(cb) = progress.as_deref_mut() {
                    let step_msg = if config.language == "en" {
                        format!("[Context Compression] Completed batch {completed}/{total}.\n")
                    } else {
                        format!("[上下文压缩] 已完成分段摘要 {completed}/{total}。\n")
                    };
                    cb(&AiProgress {
                        elapsed_secs: started.elapsed().as_secs(),
                        output_bytes: 0,
                        chunk: step_msg,
                    });
                }
                collected[idx] = Some(res);
            }
            collected
        });

        for (idx, item) in results.into_iter().enumerate() {
            match item.unwrap_or_else(|| Err("Batch worker terminated unexpectedly".to_string())) {
                Ok(summary) => {
                    summaries.push(format!("### Batch {}/{total}\n{}", idx + 1, summary.trim()));
                }
                Err(e) if e.contains("cancelled by user") => {
                    return Err(e);
                }
                Err(e) => {
                    logger::warn(
                        "ai-ctx",
                        format!(
                            "batch {}/{total} summary failed ({e}), falling back to single-pass compressed diff",
                            idx + 1
                        ),
                    );
                    return Ok(None);
                }
            }
        }
    } else {
        // Local CLI provider: keep batches sequential to avoid workspace/CLI contention.
        for (idx, batch) in batches.iter().enumerate() {
            let banner = if config.language == "en" {
                format!(
                    "[Context Compression] Large diff ({} KB), summarizing batch {}/{}...\n",
                    compressed.effective_code_chars / 1024,
                    idx + 1,
                    total
                )
            } else {
                format!(
                    "[上下文压缩] 变更较大（{} KB），正在分段摘要（{}/{}）...\n",
                    compressed.effective_code_chars / 1024,
                    idx + 1,
                    total
                )
            };
            if let Some(cb) = progress.as_deref_mut() {
                cb(&AiProgress {
                    elapsed_secs: started.elapsed().as_secs(),
                    output_bytes: 0,
                    chunk: banner,
                });
            }

            let user_prompt = format!("=== Diff Batch {}/{total} ===\n{batch}", idx + 1);
            let has_progress = progress.is_some();
            let mut forward = |p: &AiProgress| {
                if let Some(cb) = progress.as_deref_mut() {
                    cb(p);
                }
            };
            let batch_progress: Option<&mut dyn FnMut(&AiProgress)> = if has_progress {
                Some(&mut forward)
            } else {
                None
            };
            match invoke_ai_model(
                &stage1_config,
                Some(repo_path),
                &stage1_sys,
                &user_prompt,
                batch_progress,
            ) {
                Ok(summary) => {
                    summaries.push(format!("### Batch {}/{total}\n{}", idx + 1, summary.trim()));
                }
                Err(e) if e.contains("cancelled by user") => {
                    return Err(e);
                }
                Err(e) => {
                    logger::warn(
                        "ai-ctx",
                        format!(
                            "batch {}/{total} summary failed ({e}), falling back to single-pass compressed diff",
                            idx + 1
                        ),
                    );
                    return Ok(None);
                }
            }
        }
    }

    if let Some(cb) = progress.as_deref_mut() {
        let done_msg = if config.language == "en" {
            "[Context Compression] Batch summaries complete. Generating final PR description...\n"
        } else {
            "[上下文压缩] 分段摘要完成，正在汇总生成最终 PR 描述...\n"
        };
        cb(&AiProgress {
            elapsed_secs: started.elapsed().as_secs(),
            output_bytes: 0,
            chunk: done_msg.to_string(),
        });
    }

    let mut combined = String::new();
    if !compressed.omitted_noise_files.is_empty() {
        combined.push_str(&format!(
            "[Compressed: omitted {} lock/generated/binary file(s) from patch]\n\n",
            compressed.omitted_noise_files.len()
        ));
    }
    combined.push_str(&summaries.join("\n\n"));
    Ok(Some(combined))
}

/// Split a remote-tracking ref like `origin/master` or `origin/feat/foo` into `(remote, branch)`.
fn split_remote_tracking_ref(repo_path: &str, remote_ref: &str) -> Option<(String, String)> {
    let remotes_raw = run_git_optional(repo_path, &["remote"]);
    let mut remotes: Vec<&str> = remotes_raw
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    // Longest remote name first in case one remote name is a prefix of another
    remotes.sort_by(|a, b| b.len().cmp(&a.len()));
    for remote in remotes {
        if let Some(branch) = remote_ref.strip_prefix(&format!("{remote}/")) {
            if !branch.is_empty() {
                return Some((remote.to_string(), branch.to_string()));
            }
        }
    }
    remote_ref
        .split_once('/')
        .map(|(r, b)| (r.to_string(), b.to_string()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrSyncStatus {
    pub current_branch: String,
    pub target_branch: String,
    pub current_behind_upstream: usize,
    pub current_remote_has_newer: bool,
    pub target_behind_remote: usize,
    pub target_remote_has_newer: bool,
    pub current_behind_target: usize,
    pub needs_update: bool,
    pub remote_name: Option<String>,
    pub target_remote_branch: Option<String>,
}

fn resolve_target_remote_ref(repo_path: &str, target_branch: &str) -> Option<String> {
    if run_git(
        repo_path,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/remotes/{target_branch}"),
        ],
    )
    .is_ok()
    {
        return Some(target_branch.to_string());
    }
    if run_git(
        repo_path,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/heads/{target_branch}"),
        ],
    )
    .is_ok()
    {
        return run_git(
            repo_path,
            &[
                "rev-parse",
                "--abbrev-ref",
                "--symbolic-full-name",
                &format!("{target_branch}@{{u}}"),
            ],
        )
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let candidate = format!("origin/{target_branch}");
            let full = format!("refs/remotes/{candidate}");
            if run_git(repo_path, &["rev-parse", "--verify", "--quiet", &full]).is_ok() {
                Some(candidate)
            } else {
                None
            }
        });
    }
    None
}

fn resolve_current_upstream_ref(repo_path: &str, current_branch: &str) -> Option<String> {
    if current_branch == "HEAD" || current_branch.is_empty() {
        return None;
    }
    run_git(
        repo_path,
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{u}",
        ],
    )
    .ok()
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty())
    .or_else(|| {
        let candidate = format!("origin/{current_branch}");
        let full = format!("refs/remotes/{candidate}");
        if run_git(repo_path, &["rev-parse", "--verify", "--quiet", &full]).is_ok() {
            Some(candidate)
        } else {
            None
        }
    })
}

fn ls_remote_head_shas(
    repo_path: &str,
    remote: &str,
    branches: &[&str],
) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    if branches.is_empty() {
        return map;
    }
    let mut args: Vec<String> = vec![
        "ls-remote".to_string(),
        "--heads".to_string(),
        remote.to_string(),
    ];
    for b in branches {
        let ref_name = format!("refs/heads/{b}");
        if !args.contains(&ref_name) {
            args.push(ref_name);
        }
    }
    let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    if let Ok(out) = run_git(repo_path, &arg_refs) {
        for line in out.lines() {
            let mut parts = line.split_whitespace();
            if let (Some(sha), Some(full_ref)) = (parts.next(), parts.next()) {
                if let Some(branch) = full_ref.strip_prefix("refs/heads/") {
                    map.insert(branch.to_string(), sha.to_string());
                }
            }
        }
    }
    map
}

fn is_commit_ancestor(repo_path: &str, ancestor_sha: &str, descendant_ref: &str) -> bool {
    run_git(
        repo_path,
        &["merge-base", "--is-ancestor", ancestor_sha, descendant_ref],
    )
    .is_ok()
}

/// Lightweight pre-flight check before generating a PR.
/// Uses local refs + a tiny `git ls-remote --heads` (no object download, no ref mutation)
/// to detect whether the current branch or target branch is out of date.
pub fn check_pr_sync_status(repo_path: &str, target_branch: &str) -> Result<PrSyncStatus, String> {
    let current_branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());

    let current_upstream = resolve_current_upstream_ref(repo_path, &current_branch);
    let target_remote_ref = resolve_target_remote_ref(repo_path, target_branch);

    let current_behind_upstream = current_upstream
        .as_deref()
        .and_then(|up| {
            run_git(repo_path, &["rev-list", "--count", &format!("HEAD..{up}")])
                .ok()
                .and_then(|s| s.trim().parse::<usize>().ok())
        })
        .unwrap_or(0);

    let target_is_local = run_git(
        repo_path,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/heads/{target_branch}"),
        ],
    )
    .is_ok();

    let target_behind_remote = if target_is_local {
        target_remote_ref
            .as_deref()
            .and_then(|rem| {
                run_git(
                    repo_path,
                    &["rev-list", "--count", &format!("{target_branch}..{rem}")],
                )
                .ok()
                .and_then(|s| s.trim().parse::<usize>().ok())
            })
            .unwrap_or(0)
    } else {
        0
    };

    let current_behind_target = run_git(
        repo_path,
        &[
            "rev-list",
            "--count",
            &format!("HEAD..{target_branch}"),
        ],
    )
    .ok()
    .and_then(|s| s.trim().parse::<usize>().ok())
    .unwrap_or(0);

    let cur_remote_pair = current_upstream
        .as_deref()
        .and_then(|r| split_remote_tracking_ref(repo_path, r));
    let tgt_remote_pair = target_remote_ref
        .as_deref()
        .and_then(|r| split_remote_tracking_ref(repo_path, r));

    // Group remote head checks by remote name to avoid redundant handshakes.
    let mut remote_queries: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    if let Some((ref r, ref b)) = cur_remote_pair {
        remote_queries.entry(r.clone()).or_default().push(b.clone());
    }
    if let Some((ref r, ref b)) = tgt_remote_pair {
        remote_queries.entry(r.clone()).or_default().push(b.clone());
    }

    let mut remote_shas: std::collections::HashMap<(String, String), String> =
        std::collections::HashMap::new();
    for (remote, branches) in &remote_queries {
        let b_refs: Vec<&str> = branches.iter().map(|s| s.as_str()).collect();
        let fetched = ls_remote_head_shas(repo_path, remote, &b_refs);
        for (b, sha) in fetched {
            remote_shas.insert((remote.clone(), b), sha);
        }
    }

    let current_remote_has_newer = cur_remote_pair
        .as_ref()
        .and_then(|pair| remote_shas.get(pair))
        .map(|sha| !is_commit_ancestor(repo_path, sha, "HEAD"))
        .unwrap_or(false);

    let target_remote_has_newer = tgt_remote_pair
        .as_ref()
        .and_then(|pair| remote_shas.get(pair))
        .map(|sha| !is_commit_ancestor(repo_path, sha, target_branch))
        .unwrap_or(false);

    let needs_update = current_behind_upstream > 0
        || current_remote_has_newer
        || target_behind_remote > 0
        || target_remote_has_newer
        || current_behind_target > 0;

    let (remote_name, target_remote_branch) = match tgt_remote_pair {
        Some((r, b)) => (Some(r), Some(b)),
        None => (None, None),
    };

    logger::info(
        "ai-pr",
        format!(
            "check_pr_sync_status current={current_branch} target={target_branch} cur_behind_up={current_behind_upstream} cur_remote_newer={current_remote_has_newer} tgt_behind_rem={target_behind_remote} tgt_remote_newer={target_remote_has_newer} cur_behind_tgt={current_behind_target} needs_update={needs_update}"
        ),
    );

    Ok(PrSyncStatus {
        current_branch,
        target_branch: target_branch.to_string(),
        current_behind_upstream,
        current_remote_has_newer,
        target_behind_remote,
        target_remote_has_newer,
        current_behind_target,
        needs_update,
        remote_name,
        target_remote_branch,
    })
}

/// Update local code before generating a PR:
/// 1) Pull current branch from its upstream if behind.
/// 2) Fetch latest target branch (and fast-forward local target branch if applicable).
/// 3) Merge latest target branch into current branch if current branch is behind target.
pub fn sync_pr_branch(repo_path: &str, target_branch: &str) -> Result<MergeResult, String> {
    let status = check_pr_sync_status(repo_path, target_branch)?;
    let mut actions: Vec<String> = Vec::new();

    // Step 1: Pull current branch from upstream if behind
    if status.current_behind_upstream > 0 || status.current_remote_has_newer {
        let pull_res = pull_branch(repo_path, None)?;
        if pull_res.status == "conflicts" {
            return Ok(pull_res);
        }
        if pull_res.status != "up_to_date" {
            actions.push(pull_res.message);
        }
    }

    // Step 2: Refresh target branch from remote if remote exists and is ahead
    let mut merge_source = target_branch.to_string();
    if let (Some(ref remote), Some(ref remote_branch)) =
        (&status.remote_name, &status.target_remote_branch)
    {
        if status.target_behind_remote > 0 || status.target_remote_has_newer {
            let refspec =
                format!("+refs/heads/{remote_branch}:refs/remotes/{remote}/{remote_branch}");
            run_git(repo_path, &["fetch", "--no-tags", remote, &refspec])?;

            let target_is_local = run_git(
                repo_path,
                &[
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    &format!("refs/heads/{target_branch}"),
                ],
            )
            .is_ok();
            let remote_ref = format!("{remote}/{remote_branch}");
            if target_is_local && target_branch != status.current_branch {
                let ff_refspec = format!("{remote_branch}:{target_branch}");
                if run_git(repo_path, &["fetch", "--no-tags", remote, &ff_refspec]).is_err() {
                    // Local target branch cannot be fast-forwarded; merge from remote tracking ref
                    merge_source = remote_ref;
                }
            } else if !target_is_local {
                merge_source = remote_ref;
            }
            actions.push(format!("Fetched '{remote}/{remote_branch}'"));
        }
    }

    // Step 3: Merge target into current branch if current branch is behind target
    let behind_target_now = run_git(
        repo_path,
        &["rev-list", "--count", &format!("HEAD..{merge_source}")],
    )
    .ok()
    .and_then(|s| s.trim().parse::<usize>().ok())
    .unwrap_or(0);

    if behind_target_now > 0 {
        let merge_res = merge_branch(repo_path, &merge_source)?;
        if merge_res.status == "conflicts" {
            return Ok(merge_res);
        }
        if merge_res.status != "up_to_date" {
            actions.push(merge_res.message.clone());
        }
        return Ok(MergeResult {
            status: "merged".to_string(),
            message: if actions.is_empty() {
                merge_res.message
            } else {
                actions.join(" · ")
            },
            repo: merge_res.repo,
        });
    }

    let repo = inspect_repo(repo_path)?;
    let (final_status, final_msg) = if actions.is_empty() {
        ("up_to_date".to_string(), "Already up to date".to_string())
    } else {
        ("merged".to_string(), actions.join(" · "))
    };
    Ok(MergeResult {
        status: final_status,
        message: final_msg,
        repo,
    })
}

struct PrDiffContext {
    commits_out: String,
    stat_raw: String,
    patch_raw: String,
    /// Number of files present in 3-dot diff (`target...HEAD`) that are already identical in `target`
    /// (typically from previous Squash Merge / Rebase Merge of a long-lived dev branch).
    filtered_already_merged_files: usize,
}

fn collect_pr_changes(repo_path: &str, diff_target: &str) -> PrDiffContext {
    // Use `git merge-tree --write-tree <target> HEAD` (Git 2.38+) to compute the exact virtual 3-way
    // merge result onto `<target>` without touching the working tree or index.
    // This gives the true net PR diff: it excludes both unrelated commits on `<target>` AND
    // earlier commits on `HEAD` that were already squash-merged / cherry-picked into `<target>`.
    if let Ok(tree_out) = run_git(repo_path, &["merge-tree", "--write-tree", diff_target, "HEAD"]) {
        if let Some(merged_tree) = tree_out.lines().next().map(str::trim).filter(|s| !s.is_empty()) {
            let stat_raw =
                run_git_optional(repo_path, &["diff", "--stat=1000,1000", diff_target, merged_tree]);
            let patch_raw =
                run_git_optional(repo_path, &["diff", "--unified=1", diff_target, merged_tree]);

            let net_files: Vec<String> = run_git_optional(
                repo_path,
                &["diff", "--name-only", diff_target, merged_tree],
            )
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .collect();

            let three_dot_count = run_git_optional(
                repo_path,
                &["diff", "--name-only", &format!("{diff_target}...HEAD")],
            )
            .lines()
            .filter(|s| !s.trim().is_empty())
            .count();

            let filtered = three_dot_count.saturating_sub(net_files.len());
            let commits_out = if filtered > 0 && !net_files.is_empty() && net_files.len() <= 200 {
                // Scope commit history to only commits touching the net changed files so already
                // squash-merged history does not pollute the PR summary.
                let range = format!("{diff_target}...HEAD");
                let mut args: Vec<&str> = vec![
                    "log",
                    "--no-merges",
                    "--cherry-pick",
                    "--right-only",
                    "-n",
                    "30",
                    "--format=- %h %s (%an)",
                    &range,
                    "--",
                ];
                for f in &net_files {
                    args.push(f.as_str());
                }
                run_git_optional(repo_path, &args)
            } else if filtered > 0 && net_files.is_empty() {
                String::new()
            } else {
                run_git_optional(
                    repo_path,
                    &[
                        "log",
                        "--no-merges",
                        "--cherry-pick",
                        "--right-only",
                        "-n",
                        "60",
                        "--format=- %h %s (%an)",
                        &format!("{diff_target}...HEAD"),
                    ],
                )
            };

            if filtered > 0 {
                logger::info(
                    "ai-pr",
                    format!(
                        "merge-tree net diff excluded {filtered} already-merged file(s) (three_dot={three_dot_count}, net={})",
                        net_files.len()
                    ),
                );
            }

            return PrDiffContext {
                commits_out,
                stat_raw,
                patch_raw,
                filtered_already_merged_files: filtered,
            };
        }
    }

    // Fallback when merge-tree hits a conflict or Git < 2.38: classic 3-dot diff.
    let range = format!("{diff_target}..HEAD");
    let commits_out = run_git_optional(
        repo_path,
        &["log", "--no-merges", "-n", "60", "--format=- %h %s (%an)", &range],
    );
    let stat_raw = run_git_optional(
        repo_path,
        &["diff", "--stat=1000,1000", &format!("{diff_target}...HEAD")],
    );
    let patch_raw = run_git_optional(
        repo_path,
        &["diff", "--unified=1", &format!("{diff_target}...HEAD")],
    );
    PrDiffContext {
        commits_out,
        stat_raw,
        patch_raw,
        filtered_already_merged_files: 0,
    }
}

pub fn ai_generate_pr(
    repo_path: &str,
    target_branch: &str,
    pr_template_override: Option<&str>,
    skill_paths: &[String],
    config: &AiCommitConfig,
    mut progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    let current_branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());
    // Always compute PR diff strictly against the local target ref instead of silently fetching
    // from remote (staleness is guarded upfront by `check_pr_sync_status`).
    let diff_target = target_branch.to_string();
    let is_cli = config.provider == "cli";
    let skill_block = if !skill_paths.is_empty() {
        load_skills_progressive(SkillTaskKind::PrGenerate, skill_paths, is_cli)
    } else {
        String::new()
    };

    let pr_diff = collect_pr_changes(repo_path, &diff_target);
    if pr_diff.filtered_already_merged_files > 0 {
        if let Some(cb) = progress.as_deref_mut() {
            let msg = if config.language == "en" {
                format!(
                    "[PR] Excluded {} file(s) already merged into `{diff_target}` (e.g. via squash/rebase merge).\n",
                    pr_diff.filtered_already_merged_files
                )
            } else {
                format!(
                    "[PR] 已自动排除 {} 个已合入 `{diff_target}` 的历史文件（如 Squash/Rebase 合并残留）。\n",
                    pr_diff.filtered_already_merged_files
                )
            };
            cb(&AiProgress {
                elapsed_secs: 0,
                output_bytes: 0,
                chunk: msg,
            });
        }
    }
    let commits_out = pr_diff.commits_out;
    let stat_out = compress_diff_stat(&pr_diff.stat_raw, 80);
    let patch_raw = pr_diff.patch_raw;
    let compressed = compress_git_patch(&patch_raw, 14_000);
    let (patch_heading, patch_body) = {
        let has_progress = progress.is_some();
        let mut forward = |p: &AiProgress| {
            if let Some(cb) = progress.as_deref_mut() {
                cb(p);
            }
        };
        let stage1_progress: Option<&mut dyn FnMut(&AiProgress)> = if has_progress {
            Some(&mut forward)
        } else {
            None
        };
        match summarize_large_pr_diff(repo_path, &compressed, config, stage1_progress)? {
            Some(hierarchical) => ("=== Hierarchical Diff Summary (Compressed) ===", hierarchical),
            None => ("=== Diff Patch (Compressed) ===", compressed.text),
        }
    };

    // Priority:
    // 1) User-configured PR template (explicitly set in AI Settings)
    // 2) Attached Agent PR Skill template (e.g. rdm-skills-plus/skills/rdm-create-pr.md)
    // 3) Repository's .github/PULL_REQUEST_TEMPLATE.md (only when no Skill is attached)
    // 4) Built-in default structure
    let user_tpl = pr_template_override
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|raw| {
            let p = Path::new(raw);
            if !raw.contains('\n') {
                if p.is_file() {
                    if let Ok(content) = fs::read_to_string(p) {
                        return content;
                    }
                }
                let rel = Path::new(repo_path).join(raw);
                if rel.is_file() {
                    if let Ok(content) = fs::read_to_string(&rel) {
                        return content;
                    }
                }
            }
            raw.to_string()
        });

    let repo_tpl = if user_tpl.is_none() && skill_block.is_empty() {
        [
            ".github/PULL_REQUEST_TEMPLATE.md",
            ".github/pull_request_template.md",
            "docs/PULL_REQUEST_TEMPLATE.md",
        ]
        .iter()
        .find_map(|rel| fs::read_to_string(Path::new(repo_path).join(rel)).ok())
    } else {
        None
    };

    let lang_rule = if config.language == "en" {
        "Write the Pull Request title and description in concise English Markdown."
    } else {
        "请使用简洁、结构化的中文 Markdown 撰写 PR 标题与正文。"
    };
    let tpl_rule = match (user_tpl, !skill_block.is_empty(), repo_tpl) {
        (Some(tpl), _, _) => format!("\nFollow this PR template:\n---\n{tpl}\n---\n"),
        (None, true, _) => "\nStrictly follow the PR Markdown template and section headings defined in the attached Agent PR Skill below (starting with `# <PR Title>` on the very first line, followed by the exact sections from the skill template such as `## PR摘要`, `## 背景`, `## 方案`, `## 实现要点`, `## 改动文件`, `## 测试方案`, etc.). Ignore any `.github/pull_request_template.md` in the repository.\n".to_string(),
        (None, false, Some(tpl)) => format!("\nFollow this repository's PR template:\n---\n{tpl}\n---\n"),
        (None, false, None) => "\nInclude: `# PR 标题`, `## 变更背景与摘要`, `## 主要改动`, `## 测试验证`, `## 风险与注意事项`.\n".to_string(),
    };
    let skill_rule = if skill_block.is_empty() {
        " Do NOT call any tools or run shell commands. Output ONLY the final PR Markdown starting with `# <PR Title>` on the first line."
    } else {
        " The PR skill template AND all git commits/diff/stat are ALREADY provided below. \
         Do NOT call any tools, do NOT read files, do NOT run shell commands (`prepare-pr`, `git fetch`, `git push`, `create-pr`, etc.), and do NOT ask for y/n confirmation or write any preamble/narration. \
         Respond in a single turn with ONLY the final PR Markdown, starting immediately with `# <PR Title>` on line 1."
    };
    let system_prompt = format!(
        "You are an expert engineer authoring a Pull Request description from `{current_branch}` into `{target_branch}`.{skill_rule} {lang_rule}{tpl_rule}"
    );
    let pr_context = format!(
        "=== Commits ({current_branch} vs {target_branch}) ===\n{commits_out}\n\n=== Diff Stat ===\n{stat_out}\n\n{patch_heading}\n{patch_body}"
    );
    let user_prompt = if skill_block.is_empty() {
        pr_context
    } else {
        format!("{skill_block}\n\n{pr_context}")
    };

    let raw = invoke_ai_model(config, Some(repo_path), &system_prompt, &user_prompt, progress)?;
    Ok(clean_ai_pr_output(&raw))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillPrSubmitResult {
    pub output: String,
    pub pr_url: Option<String>,
}

fn extract_pr_url(text: &str) -> Option<String> {
    let mut first_url: Option<String> = None;
    for token in text.split_whitespace() {
        let cleaned = token.trim_matches(|c: char| {
            matches!(
                c,
                '"' | '\'' | '`' | '(' | ')' | '[' | ']' | '<' | '>' | ',' | ';' | '.' | '。' | '，' | '）' | '】'
            )
        });
        // Handle markdown link syntax like [title](https://...)
        let candidate = if let Some(idx) = cleaned.find("http://").or_else(|| cleaned.find("https://")) {
            let slice = &cleaned[idx..];
            slice
                .split(|c: char| matches!(c, ')' | ']' | '>' | '"' | '\'' | '`'))
                .next()
                .unwrap_or(slice)
        } else {
            continue;
        };
        if !(candidate.starts_with("https://") || candidate.starts_with("http://")) {
            continue;
        }
        let lower = candidate.to_lowercase();
        if lower.contains("/merge_requests/")
            || lower.contains("/pull/")
            || lower.contains("/pulls/")
            || lower.contains("/pr/")
        {
            return Some(candidate.to_string());
        }
        if first_url.is_none() {
            first_url = Some(candidate.to_string());
        }
    }
    first_url
}

pub fn ai_submit_pr_via_skill(
    repo_path: &str,
    target_branch: &str,
    pr_title: &str,
    pr_body: &str,
    skill_path: &str,
    config: &AiCommitConfig,
    mut progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<SkillPrSubmitResult, String> {
    let current_branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());
    let target = target_branch
        .trim()
        .strip_prefix("origin/")
        .unwrap_or(target_branch.trim());
    let title = pr_title.trim();
    if title.is_empty() {
        return Err("PR title cannot be empty.".to_string());
    }

    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let desc_path = std::env::temp_dir().join(format!("gitmerged-pr-desc-{ts}.md"));
    fs::write(&desc_path, pr_body)
        .map_err(|e| format!("Failed to write temporary PR description file: {e}"))?;
    let desc_path_str = desc_path.to_string_lossy().to_string();

    // Fast deterministic path for skills bundling `scripts/rdm_api.py` (e.g. rdm-skills-plus):
    // avoids 20-40s of LLM tool-call round trips by running `git push` + `rdm_api.py create-pr` directly.
    let rdm_script = Path::new(skill_path)
        .parent()
        .map(|d| d.join("scripts").join("rdm_api.py"))
        .filter(|p| p.is_file());
    if let Some(script_path) = rdm_script {
        let supports_create_pr = fs::read_to_string(&script_path)
            .map(|s| s.contains("create-pr"))
            .unwrap_or(false);
        if supports_create_pr {
            let started = std::time::Instant::now();
            let mut emit = |msg: &str| {
                if let Some(cb) = progress.as_deref_mut() {
                    cb(&AiProgress {
                        elapsed_secs: started.elapsed().as_secs(),
                        output_bytes: msg.len(),
                        chunk: format!("{msg}\n"),
                    });
                }
            };

            emit(&format!("Pushing branch `{current_branch}` to origin..."));
            if let Err(e) = run_git(repo_path, &["push", "-u", "origin", &current_branch]) {
                let _ = fs::remove_file(&desc_path);
                return Err(format!("git push origin {current_branch} failed: {e}"));
            }

            emit(&format!(
                "Creating PR ({current_branch} -> {target}) via {}...",
                script_path.display()
            ));
            let py_out = run_python_script(
                &script_path,
                &[
                    "create-pr",
                    "--source",
                    &current_branch,
                    "--target",
                    target,
                    "--title",
                    title,
                    "--desc-file",
                    &desc_path_str,
                ],
                repo_path,
            );

            let _ = fs::remove_file(&desc_path);

            let out = py_out.map_err(|e| format!("Failed to execute python rdm_api.py: {e}"))?;
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();

            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&stdout) {
                if let Some(err_msg) = val.get("error").and_then(|v| v.as_str()) {
                    let detail = val
                        .get("detail")
                        .and_then(|v| v.as_str())
                        .map(|d| format!("\n{d}"))
                        .unwrap_or_default();
                    return Err(format!("{err_msg}{detail}"));
                }
                let pr_url = val
                    .get("web_url")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let iid = val
                    .get("iid")
                    .map(|v| v.to_string())
                    .unwrap_or_default();
                let created_title = val
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or(title);
                let mut lines = vec![format!("PR 创建成功：{created_title}")];
                if !iid.is_empty() {
                    lines.push(format!("编号：!{iid} ({current_branch} → {target})"));
                }
                if let Some(ref u) = pr_url {
                    lines.push(format!("链接：{u}"));
                }
                return Ok(SkillPrSubmitResult {
                    output: lines.join("\n"),
                    pr_url,
                });
            }

            if !out.status.success() {
                let msg = if !stderr.is_empty() { stderr } else { stdout };
                return Err(format!("rdm_api.py create-pr failed: {msg}"));
            }
            let combined = if stdout.is_empty() { stderr } else { stdout };
            let pr_url = extract_pr_url(&combined);
            return Ok(SkillPrSubmitResult {
                output: combined,
                pr_url,
            });
        }
    }

    if config.provider != "cli" {
        let _ = fs::remove_file(&desc_path);
        return Err(
            "Submitting PR via Skill requires a local system CLI provider (e.g. claude, agy, codex, opencode)."
                .to_string(),
        );
    }

    let skill_block = load_skills_progressive(SkillTaskKind::PrSubmit, &[skill_path.to_string()], true);
    if skill_block.is_empty() {
        let _ = fs::remove_file(&desc_path);
        return Err(format!("Failed to load Agent Skill at `{skill_path}`."));
    }

    let lang_rule = if config.language == "en" {
        "Respond concisely in English with the submission result and PR URL."
    } else {
        "请用简洁中文汇报提交结果，并明确给出创建成功的 PR 链接。"
    };

    let system_prompt = format!(
        "You are an expert engineer executing Pull Request creation via the attached Agent Skill. \
         The user has ALREADY reviewed and explicitly confirmed the PR title, description, source branch, and target branch below. \
         Do NOT stop to ask for y/n/e confirmation. \
         Follow the skill's PR creation workflow (pushing `{current_branch}` to origin if needed, and calling the skill's PR creation script with `--desc-file \"{desc_path_str}\"`). \
         Use the exact title, source branch, target branch, and description file provided. \
         If creation succeeds, include the full PR URL in your final response. If it fails, report the exact error clearly. {lang_rule}"
    );

    let user_prompt = format!(
        "{skill_block}\n\n\
         === Confirmed Pull Request Parameters ===\n\
         Repo Path: {repo_path}\n\
         Source Branch: {current_branch}\n\
         Target Branch: {target}\n\
         PR Title: {title}\n\
         PR Description File: {desc_path_str}\n\n\
         === PR Description Preview ===\n\
         {pr_body}"
    );

    let mut effective_config = config.clone();
    effective_config.cli_command = ensure_noninteractive_skill_permissions(&config.cli_command);

    let raw_result = invoke_ai_model(
        &effective_config,
        Some(repo_path),
        &system_prompt,
        &user_prompt,
        progress,
    );

    let _ = fs::remove_file(&desc_path);

    let raw = raw_result?;
    let output = raw.trim().to_string();
    let pr_url = extract_pr_url(&output);
    Ok(SkillPrSubmitResult { output, pr_url })
}

fn parse_skill_frontmatter(content: &str, fallback_name: &str) -> (String, String) {
    let mut name = fallback_name.to_string();
    let mut description = String::new();
    let trimmed = content.trim_start();
    if let Some(rest) = trimmed.strip_prefix("---") {
        if let Some(end_idx) = rest.find("\n---") {
            let yaml = &rest[..end_idx];
            let mut in_desc_block = false;
            let mut desc_lines: Vec<String> = Vec::new();
            for line in yaml.lines() {
                if in_desc_block {
                    if line.starts_with(' ') || line.starts_with('\t') || line.trim().is_empty() {
                        let t = line.trim();
                        if !t.is_empty() {
                            desc_lines.push(t.to_string());
                        }
                        continue;
                    } else {
                        in_desc_block = false;
                    }
                }
                let l = line.trim();
                if let Some(val) = l.strip_prefix("name:") {
                    let v = val.trim().trim_matches('"').trim_matches('\'');
                    if !v.is_empty() {
                        name = v.to_string();
                    }
                } else if let Some(val) = l.strip_prefix("description:") {
                    let v = val.trim().trim_matches('"').trim_matches('\'');
                    if matches!(v, "|" | ">" | "|-" | ">-" | "|+" | ">+") {
                        in_desc_block = true;
                        desc_lines.clear();
                    } else if !v.is_empty() {
                        description = v.to_string();
                    }
                }
            }
            if !desc_lines.is_empty() {
                description = desc_lines.join(" ");
            }
        }
    }
    (name, description)
}

pub fn discover_skills(repo_path: Option<&str>, extra_dirs: &[String]) -> Vec<SkillEntry> {
    let mut roots: Vec<(std::path::PathBuf, String)> = Vec::new();

    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let h = std::path::PathBuf::from(home);
        roots.push((h.join(".gemini/config/skills"), "~/.gemini".to_string()));
        roots.push((h.join(".claude/skills"), "~/.claude".to_string()));
        roots.push((h.join(".config/opencode/skills"), "~/.config/opencode".to_string()));
        roots.push((h.join(".opencode/skills"), "~/.opencode".to_string()));
        roots.push((h.join(".agents/skills"), "~/.agents".to_string()));
    }
    if let Some(rp) = repo_path.filter(|s| !s.trim().is_empty()) {
        let r = Path::new(rp);
        roots.push((r.join(".claude/skills"), "repo/.claude".to_string()));
        roots.push((r.join(".opencode/skills"), "repo/.opencode".to_string()));
        roots.push((r.join(".agents/skills"), "repo/.agents".to_string()));
    }
    for dir in extra_dirs {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            roots.push((std::path::PathBuf::from(trimmed), "custom".to_string()));
        }
    }

    let mut seen_paths = HashSet::new();
    let mut entries = Vec::new();

    for (root, source) in roots {
        let Ok(read_dir) = fs::read_dir(&root) else {
            continue;
        };
        for item in read_dir.flatten() {
            let dir_path = item.path();
            if !dir_path.is_dir() {
                continue;
            }
            let skill_file = dir_path.join("SKILL.md");
            if !skill_file.is_file() {
                continue;
            }
            let canonical = skill_file.to_string_lossy().to_string();
            if !seen_paths.insert(canonical.clone()) {
                continue;
            }
            let fallback = dir_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("skill");
            let content = fs::read_to_string(&skill_file).unwrap_or_default();
            let (name, description) = parse_skill_frontmatter(&content, fallback);
            entries.push(SkillEntry {
                name,
                description,
                path: canonical,
                source: source.clone(),
            });
        }
    }

    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    entries
}

#[cfg(not(target_os = "windows"))]
fn user_shell_command(script: &str) -> Command {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| {
        if cfg!(target_os = "macos") {
            "/bin/zsh".to_string()
        } else {
            "/bin/sh".to_string()
        }
    });
    // GUI apps launched from macOS Dock/Finder don't inherit ~/.zshrc env vars via plain `sh -lc`.
    // Loading the user's rc file ensures PATH and API key env vars (ANTHROPIC_API_KEY, OPENAI_API_KEY, etc.) are available.
    let wrapped = if shell.ends_with("zsh") {
        format!("[ -f \"$HOME/.zshrc\" ] && source \"$HOME/.zshrc\" >/dev/null 2>&1; {script}")
    } else if shell.ends_with("bash") {
        format!("[ -f \"$HOME/.bashrc\" ] && source \"$HOME/.bashrc\" >/dev/null 2>&1; {script}")
    } else {
        script.to_string()
    };
    let mut cmd = Command::new(&shell);
    cmd.args(["-lc", &wrapped]);
    cmd
}

fn cli_binary_exists(bin: &str) -> bool {
    #[cfg(target_os = "windows")]
    let status = {
        let mut cmd = Command::new("where");
        hide_windows_console(&mut cmd);
        cmd.arg(bin)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
    };

    #[cfg(not(target_os = "windows"))]
    let status = user_shell_command(&format!("command -v {bin} >/dev/null 2>&1"))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();

    status.map(|s| s.success()).unwrap_or(false)
}

pub fn detect_local_ai_clis() -> Vec<DetectedCli> {
    let candidates = [
        ("agy", "Antigravity CLI", "agy -p {prompt}", "agy"),
        ("claude", "Claude Code CLI", "claude -p", "claude"),
        ("opencode", "OpenCode CLI", "opencode run --pure", "opencode"),
        ("codex", "Codex CLI", "codex exec -", "codex"),
        ("ollama", "Ollama CLI", "ollama run qwen2.5-coder:7b", "ollama"),
    ];
    candidates
        .iter()
        .map(|(id, label, command, bin)| DetectedCli {
            id: (*id).to_string(),
            label: (*label).to_string(),
            command: (*command).to_string(),
            available: cli_binary_exists(bin),
        })
        .collect()
}

pub const DEFAULT_SKILL_PROMPT_TEMPLATE: &str = "\
You must follow the Agent Skill instructions below to complete the user's request.
Skill Name: {skill_name}
Skill Directory: {skill_dir} (resolve any relative script/reference paths in the skill from this directory)

=== Skill Instructions ({skill_path}) ===
{skill_content}

=== Git Context ===
{git_context}

=== User Instruction ===
{instruction}";

fn render_skill_prompt_template(template: &str, vars: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len() + 256);
    let mut rest = template;
    while !rest.is_empty() {
        let mut matched = false;
        for (key, val) in vars {
            if let Some(after) = rest.strip_prefix(key) {
                out.push_str(val);
                rest = after;
                matched = true;
                break;
            }
        }
        if !matched {
            if let Some(ch) = rest.chars().next() {
                out.push(ch);
                rest = &rest[ch.len_utf8()..];
            } else {
                break;
            }
        }
    }
    out
}

fn build_skill_prompt(
    repo_path: &str,
    skill_path: &str,
    instruction: &str,
    selected_files: &[String],
    prompt_template: Option<&str>,
) -> Result<String, String> {
    let skill_content = fs::read_to_string(skill_path)
        .map_err(|e| format!("Failed to read SKILL.md at `{skill_path}`: {e}"))?;

    let branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());
    let status = run_git_optional(repo_path, &["status", "--short"]);
    let recent = run_git_optional(repo_path, &["log", "-n", "5", "--oneline"]);

    let files_note = if selected_files.is_empty() {
        String::new()
    } else {
        format!("\nSelected files:\n{}\n", selected_files.join("\n"))
    };

    let git_context = format!(
        "Repo Path: {repo_path}\nCurrent Branch: {branch}\n{files_note}\nRecent Commits:\n{recent}\nWorking Status:\n{status}"
    );

    let skill_dir_path = Path::new(skill_path).parent();
    let skill_dir = skill_dir_path
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let fallback_name = skill_dir_path
        .and_then(|p| p.file_name())
        .and_then(|s| s.to_str())
        .unwrap_or("skill");
    let (skill_name, _) = parse_skill_frontmatter(&skill_content, fallback_name);

    let tpl = prompt_template
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_SKILL_PROMPT_TEMPLATE);

    let effective_instruction = if instruction.trim().is_empty() {
        "I have loaded this Agent Skill and current Git context. Please briefly confirm you are ready and ask how I would like to proceed."
    } else {
        instruction
    };

    let mut cli_prompt = render_skill_prompt_template(
        tpl,
        &[
            ("{skill_name}", &skill_name),
            ("{skill_dir}", &skill_dir),
            ("{skill_path}", skill_path),
            ("{skill_content}", skill_content.trim()),
            ("{git_context}", &git_context),
            ("{instruction}", effective_instruction),
        ],
    );
    if !tpl.contains("{instruction}") {
        cli_prompt.push_str("\n\n=== User Instruction ===\n");
        cli_prompt.push_str(effective_instruction);
    }

    Ok(cli_prompt)
}

fn ensure_noninteractive_skill_permissions(cli_command: &str) -> String {
    let trimmed = cli_command.trim();
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    if tokens.is_empty() {
        return trimmed.to_string();
    }
    let bin = Path::new(tokens[0])
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(tokens[0])
        .to_lowercase();

    let has_skip = tokens
        .iter()
        .any(|t| *t == "--dangerously-skip-permissions" || *t == "--permission-mode");
    if has_skip {
        return trimmed.to_string();
    }

    match bin.as_str() {
        "opencode" if tokens.iter().any(|t| *t == "run") => {
            format!("{trimmed} --dangerously-skip-permissions")
        }
        "agy" | "claude" => {
            if tokens.len() == 1 {
                format!("{} --dangerously-skip-permissions", tokens[0])
            } else {
                format!(
                    "{} --dangerously-skip-permissions {}",
                    tokens[0],
                    tokens[1..].join(" ")
                )
            }
        }
        _ => trimmed.to_string(),
    }
}

fn build_interactive_cli_command(cli_command: &str, prompt_expr: &str) -> String {
    let trimmed = cli_command.trim();
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    if tokens.is_empty() {
        return format!("claude {prompt_expr}");
    }
    let bin = Path::new(tokens[0])
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(tokens[0])
        .to_lowercase();

    if bin == "agy" {
        let args: Vec<&str> = tokens[1..]
            .iter()
            .copied()
            .filter(|t| *t != "-p" && *t != "--print" && *t != "--prompt" && *t != "{prompt}")
            .collect();
        return if args.is_empty() {
            format!("{} -i {prompt_expr}", tokens[0])
        } else {
            format!("{} {} -i {prompt_expr}", tokens[0], args.join(" "))
        };
    }

    if trimmed.contains("{prompt}") {
        return trimmed.replace("{prompt}", prompt_expr);
    }

    match bin.as_str() {
        "opencode" => {
            let args: Vec<&str> = tokens[1..]
                .iter()
                .copied()
                .filter(|t| *t != "run")
                .collect();
            if args.is_empty() {
                format!("{} --prompt {prompt_expr}", tokens[0])
            } else {
                format!("{} {} --prompt {prompt_expr}", tokens[0], args.join(" "))
            }
        }
        "claude" => {
            let args: Vec<&str> = tokens[1..]
                .iter()
                .copied()
                .filter(|t| *t != "-p" && *t != "--print")
                .collect();
            if args.is_empty() {
                format!("{} {prompt_expr}", tokens[0])
            } else {
                format!("{} {} {prompt_expr}", tokens[0], args.join(" "))
            }
        }
        "codex" => {
            let args: Vec<&str> = tokens[1..]
                .iter()
                .copied()
                .filter(|t| *t != "exec" && *t != "-")
                .collect();
            if args.is_empty() {
                format!("{} {prompt_expr}", tokens[0])
            } else {
                format!("{} {} {prompt_expr}", tokens[0], args.join(" "))
            }
        }
        _ => format!("{trimmed} {prompt_expr}"),
    }
}

pub fn run_skill(
    repo_path: &str,
    skill_path: &str,
    instruction: &str,
    selected_files: &[String],
    prompt_template: Option<&str>,
    config: &AiCommitConfig,
    progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    let cli_prompt = build_skill_prompt(
        repo_path,
        skill_path,
        instruction,
        selected_files,
        prompt_template,
    )?;

    if config.provider == "cli" {
        let cli_cmd = ensure_noninteractive_skill_permissions(&config.cli_command);
        let raw = call_ai_cli_in_dir(
            &cli_cmd,
            repo_path,
            &cli_prompt,
            config.cli_timeout_secs(),
            progress,
        )?;
        Ok(raw.trim().to_string())
    } else {
        let system_prompt = "You are an expert software engineer following the attached Agent Skill instructions and Git context. Provide a clear, concise, actionable response.";
        let raw = invoke_ai_model(config, Some(repo_path), system_prompt, &cli_prompt, progress)?;
        Ok(raw.trim().to_string())
    }
}

pub fn run_skill_in_terminal(
    repo_path: &str,
    skill_path: &str,
    instruction: &str,
    selected_files: &[String],
    prompt_template: Option<&str>,
    config: &AiCommitConfig,
) -> Result<String, String> {
    if config.provider != "cli" {
        return Err(
            "Skills are only supported with a local system CLI provider (e.g. claude, agy, codex, opencode)."
                .to_string(),
        );
    }
    if config.cli_command.trim().is_empty() {
        return Err("Local AI CLI command is not configured.".to_string());
    }

    let cli_prompt = build_skill_prompt(
        repo_path,
        skill_path,
        instruction,
        selected_files,
        prompt_template,
    )?;

    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let tmp_dir = std::env::temp_dir();
    let prompt_file = tmp_dir.join(format!("gitmerged-skill-prompt-{ts}.txt"));
    fs::write(&prompt_file, &cli_prompt)
        .map_err(|e| format!("Failed to write temporary prompt file: {e}"))?;

    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;
        let interactive_cmd =
            build_interactive_cli_command(&config.cli_command, "\"$(cat \"$PROMPT_FILE\")\"");
        let script_file = tmp_dir.join(format!("gitmerged-skill-run-{ts}.command"));
        let script_body = format!(
            "#!/bin/zsh\n\
             [ -f \"$HOME/.zshrc\" ] && source \"$HOME/.zshrc\" >/dev/null 2>&1\n\
             cd {}\n\
             PROMPT_FILE={}\n\
             trap 'rm -f \"$PROMPT_FILE\" \"$0\"' EXIT\n\
             {interactive_cmd}\n",
            shell_single_quote(repo_path),
            shell_single_quote(&prompt_file.to_string_lossy()),
        );
        fs::write(&script_file, &script_body)
            .map_err(|e| format!("Failed to write launcher script: {e}"))?;
        let mut perms = fs::metadata(&script_file)
            .map_err(|e| e.to_string())?
            .permissions();
        perms.set_mode(0o700);
        fs::set_permissions(&script_file, perms).map_err(|e| e.to_string())?;

        logger::info(
            "ai-cli",
            format!("TERMINAL LAUNCH cmd=\"{interactive_cmd}\" cwd=\"{repo_path}\""),
        );
        Command::new("open")
            .args(["-a", "Terminal", &script_file.to_string_lossy()])
            .spawn()
            .map_err(|e| format!("Failed to open Terminal: {e}"))?;
        return Ok(interactive_cmd);
    }

    #[cfg(target_os = "windows")]
    {
        let ps_prompt_expr = "\"$(Get-Content -Raw -Encoding UTF8 $env:PROMPT_FILE)\"";
        let interactive_cmd = build_interactive_cli_command(&config.cli_command, ps_prompt_expr);
        let script_file = tmp_dir.join(format!("gitmerged-skill-run-{ts}.ps1"));
        let script_body = format!(
            "Set-Location -LiteralPath '{}'\n\
             $env:PROMPT_FILE = '{}'\n\
             try {{\n\
               {interactive_cmd}\n\
             }} finally {{\n\
               Remove-Item -Force -ErrorAction SilentlyContinue $env:PROMPT_FILE, $MyInvocation.MyCommand.Path\n\
             }}\n",
            repo_path.replace('\'', "''"),
            prompt_file.to_string_lossy().replace('\'', "''"),
        );
        fs::write(&script_file, &script_body)
            .map_err(|e| format!("Failed to write PowerShell launcher script: {e}"))?;

        logger::info(
            "ai-cli",
            format!("TERMINAL LAUNCH cmd=\"{interactive_cmd}\" cwd=\"{repo_path}\""),
        );
        Command::new("cmd")
            .args([
                "/C",
                "start",
                "",
                "powershell",
                "-NoExit",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                &script_file.to_string_lossy(),
            ])
            .spawn()
            .map_err(|e| format!("Failed to open terminal: {e}"))?;
        return Ok(interactive_cmd);
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::os::unix::fs::PermissionsExt;
        let interactive_cmd =
            build_interactive_cli_command(&config.cli_command, "\"$(cat \"$PROMPT_FILE\")\"");
        let script_file = tmp_dir.join(format!("gitmerged-skill-run-{ts}.sh"));
        let script_body = format!(
            "#!/bin/sh\n\
             cd {}\n\
             PROMPT_FILE={}\n\
             trap 'rm -f \"$PROMPT_FILE\" \"$0\"' EXIT\n\
             {interactive_cmd}\n\
             exec \"${{SHELL:-/bin/sh}}\"\n",
            shell_single_quote(repo_path),
            shell_single_quote(&prompt_file.to_string_lossy()),
        );
        fs::write(&script_file, &script_body)
            .map_err(|e| format!("Failed to write launcher script: {e}"))?;
        let mut perms = fs::metadata(&script_file)
            .map_err(|e| e.to_string())?
            .permissions();
        perms.set_mode(0o700);
        fs::set_permissions(&script_file, perms).map_err(|e| e.to_string())?;

        let script_str = script_file.to_string_lossy().to_string();
        let candidates: [(&str, &[&str]); 4] = [
            ("x-terminal-emulator", &["-e", &script_str]),
            ("gnome-terminal", &["--", &script_str]),
            ("konsole", &["-e", &script_str]),
            ("xterm", &["-e", &script_str]),
        ];
        logger::info(
            "ai-cli",
            format!("TERMINAL LAUNCH cmd=\"{interactive_cmd}\" cwd=\"{repo_path}\""),
        );
        for (term, args) in candidates {
            if Command::new(term).args(args).spawn().is_ok() {
                return Ok(interactive_cmd);
            }
        }
        return Err("No supported terminal emulator found (tried x-terminal-emulator, gnome-terminal, konsole, xterm).".to_string());
    }
}

fn should_retry_without_reasoning_effort(err: &str) -> bool {
    let lower = err.to_lowercase();
    if lower.contains("cancelled") || lower.contains("timeout") || lower.contains("timed out") {
        return false;
    }
    lower.contains("reasoning_effort")
        || (lower.contains("ai api error:")
            && (lower.contains("unrecognized")
                || lower.contains("unknown")
                || lower.contains("unsupported")
                || lower.contains("extra_forbidden")
                || lower.contains("not allowed")
                || lower.contains("invalid parameter")))
}

fn call_openai_compatible_api(
    config: &AiCommitConfig,
    system_prompt: &str,
    user_prompt: &str,
    mut progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    let effort = config.effective_reasoning_effort();
    let res = {
        let has_progress = progress.is_some();
        let mut forward = |p: &AiProgress| {
            if let Some(cb) = progress.as_deref_mut() {
                cb(p);
            }
        };
        let cb: Option<&mut dyn FnMut(&AiProgress)> = if has_progress {
            Some(&mut forward)
        } else {
            None
        };
        call_openai_compatible_api_once(config, system_prompt, user_prompt, effort, cb)
    };
    match res {
        Ok(text) => Ok(text),
        Err(err) if effort.is_some() && should_retry_without_reasoning_effort(&err) => {
            logger::warn(
                "ai-http",
                format!(
                    "provider rejected reasoning_effort={:?} ({err}); retrying without reasoning_effort",
                    effort
                ),
            );
            call_openai_compatible_api_once(config, system_prompt, user_prompt, None, progress)
        }
        Err(err) => Err(err),
    }
}

fn call_openai_compatible_api_once(
    config: &AiCommitConfig,
    system_prompt: &str,
    user_prompt: &str,
    reasoning_effort: Option<&str>,
    mut progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    use std::io::{BufRead, BufReader, Write};

    let base = config.base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("AI Base URL is not configured.".to_string());
    }
    if config.model.trim().is_empty() {
        return Err("AI Model is not configured.".to_string());
    }
    let endpoint = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    };

    let use_stream = progress.is_some();
    let mut body = serde_json::json!({
        "model": config.model.trim(),
        "temperature": 0.2,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_prompt }
        ]
    });
    if let Some(effort) = reasoning_effort {
        body["reasoning_effort"] = serde_json::Value::String(effort.to_string());
    }
    if use_stream {
        body["stream"] = serde_json::Value::Bool(true);
    }
    let body_str = serde_json::to_string(&body).map_err(|e| e.to_string())?;

    let timeout_secs = config.cli_timeout_secs().to_string();
    let mut cmd = Command::new("curl");
    hide_windows_console(&mut cmd);
    cmd.args(["-sS", "--connect-timeout", "30"]);
    if use_stream {
        // Sliding inactivity timeout: do NOT cap total wall-clock time while tokens
        // are actively streaming; only abort if the stream stalls for `cli_timeout_secs`.
        cmd.args(["-N", "--speed-limit", "1", "--speed-time", &timeout_secs]);
    } else {
        cmd.args(["--max-time", &timeout_secs]);
    }
    cmd.args(["-X", "POST", &endpoint, "-H", "Content-Type: application/json"]);
    if !config.api_key.trim().is_empty() {
        cmd.args(["-H", &format!("Authorization: Bearer {}", config.api_key.trim())]);
    }
    cmd.args(["--data-binary", "@-"]);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let started = Instant::now();
    logger::info(
        "ai-http",
        format!(
            "START provider={} model={} stream={} endpoint={} body_bytes={}",
            config.provider,
            config.model.trim(),
            use_stream,
            endpoint,
            body_str.len()
        ),
    );
    let cancel_guard = AiCancelGuard::register();
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to invoke curl: {e}"))?;
    cancel_guard.attach_pid(child.id());
    if cancel_guard.is_cancelled() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("AI request cancelled by user.".to_string());
    }
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(body_str.as_bytes());
    }

    if !use_stream {
        let output = child
            .wait_with_output()
            .map_err(|e| format!("Failed to read AI response: {e}"))?;
        if cancel_guard.is_cancelled() {
            return Err("AI request cancelled by user.".to_string());
        }
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(format!("AI request failed: {stderr}"));
        }

        let resp_text = String::from_utf8_lossy(&output.stdout);
        let json: serde_json::Value = serde_json::from_str(&resp_text).map_err(|e| {
            format!(
                "Invalid JSON from AI API: {e} — {}",
                truncate_for_log(&resp_text, 300)
            )
        })?;
        if let Some(err) = json.get("error") {
            let msg = err
                .get("message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| err.to_string());
            return Err(format!("AI API error: {msg}"));
        }

        return json
            .pointer("/choices/0/message/content")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .ok_or_else(|| {
                format!(
                    "Unexpected AI response: {}",
                    truncate_for_log(&resp_text, 300)
                )
            });
    }

    // Streaming SSE mode: emit deltas to progress callback in real time
    if let Some(cb) = progress.as_deref_mut() {
        cb(&AiProgress {
            elapsed_secs: 0,
            output_bytes: 0,
            chunk: String::new(),
        });
    }

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture curl stdout.".to_string())?;
    let stderr_pipe = child.stderr.take();
    let stderr_handle = std::thread::spawn(move || -> String {
        use std::io::Read;
        let mut s = String::new();
        if let Some(mut p) = stderr_pipe {
            let _ = p.read_to_string(&mut s);
        }
        s
    });

    let mut accumulated = String::new();
    let mut raw_fallback = String::new();
    let mut saw_sse = false;
    let mut saw_done = false;
    let mut cancelled = false;
    let mut stream_bytes: usize = 0;
    let mut reasoning_bytes: usize = 0;
    let mut raw_sse_bytes: usize = 0;
    let mut unmatched_sample: Option<String> = None;
    let mut api_error: Option<String> = None;

    let reader = BufReader::new(stdout);
    for line_res in reader.lines() {
        if cancel_guard.is_cancelled() {
            cancelled = true;
            break;
        }
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(data) = trimmed.strip_prefix("data:") {
            saw_sse = true;
            raw_sse_bytes += line.len();
            let payload = data.trim();
            if payload == "[DONE]" {
                saw_done = true;
                break;
            }
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(payload) {
                if let Some(err) = json.get("error") {
                    let msg = err
                        .get("message")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| err.to_string());
                    api_error = Some(format!("AI API error: {msg}"));
                    break;
                }
                let reasoning = json
                    .pointer("/choices/0/delta/reasoning_content")
                    .or_else(|| json.pointer("/choices/0/delta/reasoning"))
                    .or_else(|| json.pointer("/choices/0/delta/thinking"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let delta = json
                    .pointer("/choices/0/delta/content")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !reasoning.is_empty() {
                    reasoning_bytes += reasoning.len();
                    stream_bytes += reasoning.len();
                    if let Some(cb) = progress.as_deref_mut() {
                        cb(&AiProgress {
                            elapsed_secs: started.elapsed().as_secs(),
                            output_bytes: stream_bytes,
                            chunk: reasoning.to_string(),
                        });
                    }
                }
                if !delta.is_empty() {
                    accumulated.push_str(delta);
                    stream_bytes += delta.len();
                    if let Some(cb) = progress.as_deref_mut() {
                        cb(&AiProgress {
                            elapsed_secs: started.elapsed().as_secs(),
                            output_bytes: stream_bytes,
                            chunk: delta.to_string(),
                        });
                    }
                }
                if reasoning.is_empty() && delta.is_empty() && unmatched_sample.is_none() {
                    unmatched_sample = Some(truncate_for_log(payload, 240));
                }
            } else if unmatched_sample.is_none() {
                unmatched_sample = Some(truncate_for_log(payload, 240));
            }
        } else {
            raw_fallback.push_str(&line);
            raw_fallback.push('\n');
        }
    }
    if cancel_guard.is_cancelled() {
        cancelled = true;
    }
    if saw_done || cancelled || api_error.is_some() {
        let _ = child.kill();
    }

    let status = child
        .wait()
        .map_err(|e| format!("Failed to wait for curl: {e}"))?;
    let stderr = stderr_handle.join().unwrap_or_default().trim().to_string();

    logger::info(
        "ai-http",
        format!(
            "END ({}ms) status={} saw_sse={} saw_done={} cancelled={} raw_sse_bytes={} reasoning_bytes={} content_bytes={} sample={}",
            started.elapsed().as_millis(),
            status,
            saw_sse,
            saw_done,
            cancelled,
            raw_sse_bytes,
            reasoning_bytes,
            accumulated.len(),
            unmatched_sample.as_deref().unwrap_or("-")
        ),
    );

    if cancelled {
        return Err("AI request cancelled by user.".to_string());
    }
    if let Some(err) = api_error {
        return Err(err);
    }
    if !status.success() && accumulated.is_empty() && raw_fallback.trim().is_empty() {
        if stderr.contains("Operation too slow") || stderr.contains("Less than 1 bytes/sec") {
            return Err("AI 流式输出超过 30 秒无新响应，已自动中断。".to_string());
        }
        return Err(format!("AI request failed: {stderr}"));
    }

    if saw_sse {
        if !accumulated.is_empty() {
            return Ok(accumulated);
        }
        return Err(format!(
            "AI API returned an empty stream response{}",
            if stderr.is_empty() {
                String::new()
            } else {
                format!(": {stderr}")
            }
        ));
    }

    // Fallback: endpoint ignored `stream: true` and returned standard JSON
    let resp_text = raw_fallback.trim();
    let json: serde_json::Value = serde_json::from_str(resp_text).map_err(|e| {
        format!(
            "Invalid JSON from AI API: {e} — {}",
            truncate_for_log(resp_text, 300)
        )
    })?;
    if let Some(err) = json.get("error") {
        let msg = err
            .get("message")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| err.to_string());
        return Err(format!("AI API error: {msg}"));
    }
    let content = json
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| {
            format!(
                "Unexpected AI response: {}",
                truncate_for_log(resp_text, 300)
            )
        })?;
    if let Some(cb) = progress.as_deref_mut() {
        cb(&AiProgress {
            elapsed_secs: started.elapsed().as_secs(),
            output_bytes: content.len(),
            chunk: content.clone(),
        });
    }
    Ok(content)
}

fn call_anthropic_api(
    config: &AiCommitConfig,
    system_prompt: &str,
    user_prompt: &str,
    mut progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    if let Some(cb) = progress.as_deref_mut() {
        cb(&AiProgress {
            elapsed_secs: 0,
            output_bytes: 0,
            chunk: String::new(),
        });
    }
    let base = config.base_url.trim().trim_end_matches('/');
    let base = if base.is_empty() {
        "https://api.anthropic.com"
    } else {
        base
    };
    if config.api_key.trim().is_empty() {
        return Err("Anthropic API Key is required.".to_string());
    }
    if config.model.trim().is_empty() {
        return Err("Anthropic Model is not configured.".to_string());
    }
    let endpoint = if base.ends_with("/v1/messages") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/messages")
    } else {
        format!("{base}/v1/messages")
    };

    let body = serde_json::json!({
        "model": config.model.trim(),
        "max_tokens": 8192,
        "system": system_prompt,
        "messages": [
            { "role": "user", "content": user_prompt }
        ]
    });
    let body_str = serde_json::to_string(&body).map_err(|e| e.to_string())?;

    let timeout_secs = config.cli_timeout_secs().to_string();
    let mut cmd = Command::new("curl");
    hide_windows_console(&mut cmd);
    cmd.args([
        "-sS",
        "--max-time",
        &timeout_secs,
        "-X",
        "POST",
        &endpoint,
        "-H",
        "Content-Type: application/json",
        "-H",
        &format!("x-api-key: {}", config.api_key.trim()),
        "-H",
        "anthropic-version: 2023-06-01",
        "--data-binary",
        "@-",
    ]);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let cancel_guard = AiCancelGuard::register();
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to invoke curl: {e}"))?;
    cancel_guard.attach_pid(child.id());
    if cancel_guard.is_cancelled() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("AI request cancelled by user.".to_string());
    }
    if let Some(mut stdin) = child.stdin.take() {
        use std::io::Write;
        let _ = stdin.write_all(body_str.as_bytes());
    }
    let output = child
        .wait_with_output()
        .map_err(|e| format!("Failed to read Anthropic response: {e}"))?;
    if cancel_guard.is_cancelled() {
        return Err("AI request cancelled by user.".to_string());
    }
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("Anthropic request failed: {stderr}"));
    }

    let resp_text = String::from_utf8_lossy(&output.stdout);
    let json: serde_json::Value = serde_json::from_str(&resp_text)
        .map_err(|e| format!("Invalid JSON from Anthropic API: {e}"))?;
    if let Some(err) = json.get("error") {
        let msg = err
            .get("message")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| err.to_string());
        return Err(format!("Anthropic API error: {msg}"));
    }

    json.pointer("/content/0/text")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| format!("Unexpected Anthropic response: {}", truncate_for_log(&resp_text, 300)))
}

fn strip_ansi_codes(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                while let Some(nc) = chars.next() {
                    if ('@'..='~').contains(&nc) {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

struct AiCancelEntry {
    cancelled: std::sync::atomic::AtomicBool,
    pid: std::sync::atomic::AtomicU32,
}

fn active_ai_cancels() -> &'static std::sync::Mutex<std::collections::HashMap<u64, std::sync::Arc<AiCancelEntry>>> {
    static MAP: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<u64, std::sync::Arc<AiCancelEntry>>>,
    > = std::sync::OnceLock::new();
    MAP.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

struct AiCancelGuard {
    id: u64,
    entry: std::sync::Arc<AiCancelEntry>,
}

impl AiCancelGuard {
    fn register() -> Self {
        use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let entry = std::sync::Arc::new(AiCancelEntry {
            cancelled: AtomicBool::new(false),
            pid: AtomicU32::new(0),
        });
        if let Ok(mut map) = active_ai_cancels().lock() {
            map.insert(id, std::sync::Arc::clone(&entry));
        }
        Self { id, entry }
    }

    fn attach_pid(&self, pid: u32) {
        self.entry.pid.store(pid, std::sync::atomic::Ordering::Relaxed);
    }

    fn is_cancelled(&self) -> bool {
        self.entry.cancelled.load(std::sync::atomic::Ordering::Relaxed)
    }
}

impl Drop for AiCancelGuard {
    fn drop(&mut self) {
        self.entry.pid.store(0, std::sync::atomic::Ordering::Relaxed);
        if let Ok(mut map) = active_ai_cancels().lock() {
            map.remove(&self.id);
        }
    }
}

fn kill_single_pid(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = Command::new("kill")
            .args(["-KILL", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("taskkill");
        hide_windows_console(&mut cmd);
        let _ = cmd
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

pub fn cancel_active_ai_cli() -> usize {
    use std::sync::atomic::Ordering;
    let mut count = 0usize;
    let mut pids = Vec::new();
    if let Ok(map) = active_ai_cancels().lock() {
        for entry in map.values() {
            entry.cancelled.store(true, Ordering::Relaxed);
            let pid = entry.pid.load(Ordering::Relaxed);
            if pid != 0 {
                pids.push(pid);
            }
            count += 1;
        }
    }
    for pid in &pids {
        kill_single_pid(*pid);
    }
    logger::info(
        "ai-cli",
        format!("CANCEL requested active_tasks={count} killed_pids={pids:?}"),
    );
    count
}

fn kill_process_tree(child: &mut std::process::Child) {
    let pid = child.id();
    #[cfg(not(target_os = "windows"))]
    {
        let pgid = format!("-{pid}");
        let _ = Command::new("kill")
            .args(["-TERM", &pgid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        std::thread::sleep(std::time::Duration::from_millis(60));
        let _ = Command::new("kill")
            .args(["-KILL", &pgid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("taskkill");
        hide_windows_console(&mut cmd);
        let _ = cmd
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

enum CliCallOutcome {
    Ok(String),
    TimedOut {
        error: String,
        partial_stdout: String,
    },
    Err(String),
}

fn call_ai_cli_in_dir(
    cli_command: &str,
    cwd: &str,
    full_prompt: &str,
    timeout_secs: u64,
    progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    match call_ai_cli_in_dir_outcome(cli_command, cwd, full_prompt, timeout_secs, progress) {
        CliCallOutcome::Ok(out) => Ok(out),
        CliCallOutcome::TimedOut { error, .. } | CliCallOutcome::Err(error) => Err(error),
    }
}

fn call_ai_cli_in_dir_outcome(
    cli_command: &str,
    cwd: &str,
    full_prompt: &str,
    timeout_secs: u64,
    mut progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> CliCallOutcome {
    use std::io::{Read, Write};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    const PROGRESS_TICK_MS: u64 = 250;

    let raw_trimmed = cli_command.trim();
    if raw_trimmed.is_empty() {
        return CliCallOutcome::Err(
            "Local AI CLI command is not configured (e.g. `claude -p`).".to_string(),
        );
    }

    // `agy -p` / `agy --print` requires the prompt as a flag argument rather than stdin.
    let normalized = {
        let tokens: Vec<&str> = raw_trimmed.split_whitespace().collect();
        let bin = tokens
            .first()
            .and_then(|t| Path::new(t).file_name().and_then(|s| s.to_str()))
            .unwrap_or("")
            .to_lowercase();
        let needs_agy_arg = bin == "agy"
            && !raw_trimmed.contains("{prompt}")
            && matches!(tokens.last().copied(), Some("-p" | "--print" | "--prompt"));
        if needs_agy_arg {
            format!("{raw_trimmed} {{prompt}}")
        } else {
            raw_trimmed.to_string()
        }
    };
    let trimmed = normalized.as_str();

    let uses_placeholder = trimmed.contains("{prompt}");
    logger::info(
        "ai-cli",
        format!(
            "START cmd=\"{trimmed}\" cwd=\"{cwd}\" prompt_bytes={} placeholder={uses_placeholder} timeout={timeout_secs}s",
            full_prompt.len()
        ),
    );

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let final_cmd = if uses_placeholder {
            trimmed.replace("{prompt}", "%GITMERGED_PROMPT%")
        } else {
            trimmed.to_string()
        };
        let mut c = Command::new("cmd");
        hide_windows_console(&mut c);
        c.args(["/C", &final_cmd]);
        c
    };

    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let final_cmd = if uses_placeholder {
            trimmed.replace("{prompt}", "\"$GITMERGED_PROMPT\"")
        } else {
            trimmed.to_string()
        };
        user_shell_command(&final_cmd)
    };

    if !cwd.is_empty() {
        cmd.current_dir(cwd);
    }
    if uses_placeholder {
        cmd.env("GITMERGED_PROMPT", full_prompt);
    }
    // Encourage non-interactive plain text output without color codes
    cmd.env("NO_COLOR", "1").env("TERM", "dumb");

    cmd.stdin(if uses_placeholder { Stdio::null() } else { Stdio::piped() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let cancel_guard = AiCancelGuard::register();
    let started = Instant::now();
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return CliCallOutcome::Err(format!("Failed to start AI CLI `{trimmed}`: {e}")),
    };

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();

    // Stream stdout/stderr into shared buffers so progress events can observe
    // output incrementally (and partial output survives a timeout kill).
    // On timeout we do NOT join the reader threads: killed shells can leave
    // orphaned grandchildren (e.g. `sleep`) holding the pipe open for a long
    // time, which would block read_to_end. Snapshotting the buffers is safe
    // because they are Arc<Mutex<_>>.
    let stdout_buf: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let stderr_buf: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let stdout_handle = {
        let buf = Arc::clone(&stdout_buf);
        std::thread::spawn(move || {
            let mut chunk = [0u8; 8192];
            if let Some(ref mut p) = stdout_pipe {
                loop {
                    match p.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if let Ok(mut b) = buf.lock() {
                                b.extend_from_slice(&chunk[..n]);
                            }
                        }
                    }
                }
            }
        })
    };
    let stderr_handle = {
        let buf = Arc::clone(&stderr_buf);
        std::thread::spawn(move || {
            let mut chunk = [0u8; 8192];
            if let Some(ref mut p) = stderr_pipe {
                loop {
                    match p.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if let Ok(mut b) = buf.lock() {
                                b.extend_from_slice(&chunk[..n]);
                            }
                        }
                    }
                }
            }
        })
    };

    if !uses_placeholder {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(full_prompt.as_bytes());
            // Drop stdin immediately to signal EOF so the CLI does not wait for more input
        }
    }

    let drain_utf8_chunk = |buf: &Arc<Mutex<Vec<u8>>>, cursor: &mut usize| -> Option<String> {
        let b = buf.lock().unwrap_or_else(|e| e.into_inner());
        let len = b.len();
        if len <= *cursor {
            return None;
        }
        let slice = &b[*cursor..len];
        let valid_len = match std::str::from_utf8(slice) {
            Ok(_) => slice.len(),
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            Err(_) => slice.len(),
        };
        if valid_len == 0 {
            return None;
        }
        let text = String::from_utf8_lossy(&slice[..valid_len]).to_string();
        *cursor += valid_len;
        Some(text)
    };

    let idle_timeout = Duration::from_secs(timeout_secs);
    // Generous hard safety ceiling so a runaway process printing infinitely still terminates,
    // while active streaming responses can run well beyond `timeout_secs`.
    let max_total_timeout = Duration::from_secs(timeout_secs.saturating_mul(6).max(3600));
    let mut last_activity = started;
    let mut observed_total_bytes = 0usize;
    let mut last_stdout_bytes = 0usize;
    let mut last_stderr_bytes = 0usize;
    let mut last_progress_tick = Instant::now();
    let mut timed_out_reason: Option<&'static str> = None;
    let mut cancelled = false;
    let status = loop {
        if cancel_guard.is_cancelled() {
            cancelled = true;
            break None;
        }
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                let current_total_bytes = {
                    let out_len = stdout_buf.lock().unwrap_or_else(|e| e.into_inner()).len();
                    let err_len = stderr_buf.lock().unwrap_or_else(|e| e.into_inner()).len();
                    out_len + err_len
                };
                if current_total_bytes > observed_total_bytes {
                    observed_total_bytes = current_total_bytes;
                    last_activity = Instant::now();
                }
                if last_activity.elapsed() >= idle_timeout {
                    timed_out_reason = Some("idle");
                    break None;
                }
                if started.elapsed() >= max_total_timeout {
                    timed_out_reason = Some("max");
                    break None;
                }
                if let Some(cb) = progress.as_mut() {
                    let now = Instant::now();
                    if now.duration_since(last_progress_tick) >= Duration::from_millis(PROGRESS_TICK_MS) {
                        let err_chunk = drain_utf8_chunk(&stderr_buf, &mut last_stderr_bytes);
                        let out_chunk = drain_utf8_chunk(&stdout_buf, &mut last_stdout_bytes);
                        let mut combined = String::new();
                        if let Some(ec) = err_chunk {
                            combined.push_str(&ec);
                        }
                        if let Some(oc) = out_chunk {
                            if !combined.is_empty() && !combined.ends_with('\n') && !oc.starts_with('\n') {
                                combined.push('\n');
                            }
                            combined.push_str(&oc);
                        }
                        if !combined.is_empty() {
                            (**cb)(&AiProgress {
                                elapsed_secs: started.elapsed().as_secs(),
                                output_bytes: last_stdout_bytes + last_stderr_bytes,
                                chunk: combined,
                            });
                        }
                        last_progress_tick = now;
                    }
                }
                std::thread::sleep(Duration::from_millis(80));
            }
            Err(e) => {
                let msg = format!("AI CLI wait error: {e}");
                logger::error("ai-cli", &msg);
                return CliCallOutcome::Err(msg);
            }
        }
    };

    let elapsed_ms = started.elapsed().as_millis();

    if cancelled {
        kill_process_tree(&mut child);
        logger::info("ai-cli", format!("CANCELLED ({elapsed_ms}ms) cmd=\"{trimmed}\""));
        return CliCallOutcome::Err("AI CLI cancelled by user.".to_string());
    }

    if let Some(reason) = timed_out_reason {
        kill_process_tree(&mut child);
        let out_bytes = stdout_buf.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let err_bytes = stderr_buf.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let stderr_clean = strip_ansi_codes(&String::from_utf8_lossy(&err_bytes))
            .trim()
            .to_string();
        let stdout_clean = strip_ansi_codes(&String::from_utf8_lossy(&out_bytes))
            .trim()
            .to_string();
        let mut detail = String::new();
        if !stderr_clean.is_empty() {
            detail.push_str(&format!(
                " stderr: {}",
                truncate_for_log(&stderr_clean, 400)
            ));
        }
        if !stdout_clean.is_empty() {
            detail.push_str(&format!(
                " partial output: {}",
                truncate_for_log(&stdout_clean, 400)
            ));
        }
        let msg = if reason == "max" {
            format!(
                "AI CLI `{trimmed}` timed out after reaching safety limit {}s (elapsed {elapsed_ms}ms, received {} bytes of output){detail}.",
                max_total_timeout.as_secs(),
                out_bytes.len()
            )
        } else {
            format!(
                "AI CLI `{trimmed}` timed out after {timeout_secs}s of inactivity (elapsed {elapsed_ms}ms, received {} bytes of output){detail}. \
                 You can raise the timeout in AI settings (default {DEFAULT_CLI_TIMEOUT_SECS}s).",
                out_bytes.len()
            )
        };
        logger::error("ai-cli", &msg);
        return CliCallOutcome::TimedOut {
            error: msg,
            partial_stdout: stdout_clean,
        };
    }

    let status = status.expect("loop only exits None when timed out");
    let _ = stdout_handle.join();
    let _ = stderr_handle.join();

    // Flush any remaining buffered stderr/stdout to progress so the UI sees the complete trace
    if let Some(cb) = progress.as_mut() {
        let err_chunk = drain_utf8_chunk(&stderr_buf, &mut last_stderr_bytes);
        let out_chunk = drain_utf8_chunk(&stdout_buf, &mut last_stdout_bytes);
        let mut combined = String::new();
        if let Some(ec) = err_chunk {
            combined.push_str(&ec);
        }
        if let Some(oc) = out_chunk {
            if !combined.is_empty() && !combined.ends_with('\n') && !oc.starts_with('\n') {
                combined.push('\n');
            }
            combined.push_str(&oc);
        }
        if !combined.is_empty() {
            (**cb)(&AiProgress {
                elapsed_secs: started.elapsed().as_secs(),
                output_bytes: last_stdout_bytes + last_stderr_bytes,
                chunk: combined,
            });
        }
    }
    let out_bytes = stdout_buf.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let err_bytes = stderr_buf.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let stdout_clean = strip_ansi_codes(&String::from_utf8_lossy(&out_bytes));
    let stderr_clean = strip_ansi_codes(&String::from_utf8_lossy(&err_bytes))
        .trim()
        .to_string();

    if !status.success() {
        let msg = if stderr_clean.is_empty() {
            format!("AI CLI `{trimmed}` exited with {status}")
        } else {
            format!("AI CLI failed: {}", truncate_for_log(&stderr_clean, 500))
        };
        logger::error("ai-cli", format!("FAIL ({elapsed_ms}ms) {msg}"));
        return CliCallOutcome::Err(msg);
    }

    if stdout_clean.trim().is_empty() && !stderr_clean.is_empty() {
        let msg = format!(
            "AI CLI returned no stdout. stderr: {}",
            truncate_for_log(&stderr_clean, 500)
        );
        logger::error("ai-cli", format!("EMPTY ({elapsed_ms}ms) {msg}"));
        return CliCallOutcome::Err(msg);
    }

    logger::info(
        "ai-cli",
        format!("OK ({elapsed_ms}ms) stdout_bytes={}", stdout_clean.len()),
    );
    CliCallOutcome::Ok(stdout_clean)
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

pub fn push_tag(repo_path: &str, name: &str) -> Result<RepoInfo, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Tag name cannot be empty".to_string());
    }
    let refspec = format!("refs/tags/{trimmed}");
    run_git(repo_path, &["push", "origin", &refspec])?;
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
    use std::time::Duration;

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

    fn ai_config_with_timeout(secs: Option<u64>) -> AiCommitConfig {
        AiCommitConfig {
            provider: "cli".to_string(),
            base_url: String::new(),
            api_key: String::new(),
            model: String::new(),
            cli_command: "true".to_string(),
            language: "zh".to_string(),
            custom_prompt: String::new(),
            cli_timeout_secs: secs,
            reasoning_effort: None,
        }
    }

    #[test]
    fn reasoning_effort_defaults_to_low_and_respects_overrides() {
        let mut cfg = ai_config_with_timeout(None);
        assert_eq!(cfg.effective_reasoning_effort(), Some("low"));
        cfg.reasoning_effort = Some("none".to_string());
        assert_eq!(cfg.effective_reasoning_effort(), Some("none"));
        cfg.reasoning_effort = Some("high".to_string());
        assert_eq!(cfg.effective_reasoning_effort(), Some("high"));
        cfg.reasoning_effort = Some("default".to_string());
        assert_eq!(cfg.effective_reasoning_effort(), None);

        assert!(should_retry_without_reasoning_effort(
            "AI API error: Unrecognized request argument supplied: reasoning_effort"
        ));
        assert!(should_retry_without_reasoning_effort(
            "AI API error: Extra inputs are not permitted (extra_forbidden)"
        ));
        assert!(!should_retry_without_reasoning_effort(
            "AI request cancelled by user."
        ));
        assert!(!should_retry_without_reasoning_effort(
            "AI API error: rate limit exceeded"
        ));
    }

    #[test]
    fn cli_timeout_defaults_to_600_and_clamps() {
        let cfg: AiCommitConfig = serde_json::from_str(
            r#"{"provider":"cli","baseUrl":"","apiKey":"","model":"","cliCommand":"true","language":"zh","customPrompt":""}"#,
        )
        .expect("legacy config without cliTimeoutSecs should deserialize");
        assert_eq!(cfg.cli_timeout_secs(), 600);

        assert_eq!(ai_config_with_timeout(None).cli_timeout_secs(), 600);
        assert_eq!(ai_config_with_timeout(Some(0)).cli_timeout_secs(), 10);
        assert_eq!(ai_config_with_timeout(Some(5)).cli_timeout_secs(), 10);
        assert_eq!(ai_config_with_timeout(Some(300)).cli_timeout_secs(), 300);
        assert_eq!(ai_config_with_timeout(Some(99_999)).cli_timeout_secs(), 1800);
    }

    #[test]
    fn call_ai_cli_runs_in_given_dir() {
        let dir = std::env::temp_dir().join(format!(
            "gitmerged-test-ai-cwd-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();

        let out = call_ai_cli_in_dir("pwd", &dir.to_string_lossy(), "", 60, None)
            .expect("pwd should succeed");
        let expected = fs::canonicalize(&dir).unwrap();
        assert_eq!(
            std::path::PathBuf::from(out.trim()),
            expected,
            "CLI should run inside the given cwd"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn call_ai_cli_times_out_per_config_and_reports_partial_output_with_progress() {
        // Use a fast, rc-free shell so the echo fires within the 1s window
        // (the user's real zsh can take seconds just to source its rc).
        std::env::set_var("SHELL", "/bin/sh");
        let started = Instant::now();
        let mut events: Vec<AiProgress> = Vec::new();
        {
            let mut cb = |p: &AiProgress| events.push(p.clone());
            let err = call_ai_cli_in_dir(
                "echo partial-ai-output; sleep 99",
                "",
                "",
                1,
                Some(&mut cb),
            )
            .expect_err("sleeping CLI must time out");
            assert!(
                err.contains("timed out after 1s"),
                "error should mention the configured timeout, got: {err}"
            );
            assert!(
                err.contains("partial-ai-output"),
                "error should include partial captured output, got: {err}"
            );
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "timeout should follow the configured 1s, not a hardcoded constant"
        );
        assert!(
            events.iter().any(|e| e.output_bytes > 0 || !e.chunk.is_empty()),
            "progress events should stream captured output, got: {events:?}"
        );
    }

    #[test]
    fn compress_git_patch_filters_noise_and_preserves_code_files() {
        let lock_lines = "+package = \"foo\"\n".repeat(400);
        let raw = format!(
            "diff --git a/Cargo.lock b/Cargo.lock\nindex 111..222 100644\n--- a/Cargo.lock\n+++ b/Cargo.lock\n@@ -1,2 +1,400 @@\n{lock_lines}\
             diff --git a/src/main.rs b/src/main.rs\nindex 333..444 100644\n--- a/src/main.rs\n+++ b/src/main.rs\n@@ -1,2 +1,3 @@\n fn main() {{\n+    println!(\"hello\");\n }}\n"
        );
        let compressed = compress_git_patch(&raw, 4_000);
        assert_eq!(compressed.omitted_noise_files, vec!["Cargo.lock"]);
        assert!(compressed.text.contains("Cargo.lock"));
        assert!(compressed.text.contains("println!(\"hello\")"));
        assert!(!compressed.text.contains("index 333..444"));
        assert!(compressed.raw_chars > compressed.text.chars().count());
    }

    #[test]
    fn compress_git_patch_truncates_long_lines_and_balances_files() {
        let long_line = format!("+{}", "x".repeat(500));
        let raw = format!(
            "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n{long_line}\n\
             diff --git a/src/b.ts b/src/b.ts\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1 +1 @@\n+export const ok = true;\n"
        );
        let compressed = compress_git_patch(&raw, 2_000);
        assert!(compressed.text.contains("… (+"));
        assert!(compressed.text.contains("export const ok = true;"));
    }

    #[test]
    fn pack_diff_batches_splits_sections_within_limits() {
        let sections = vec![
            ("src/a.rs".to_string(), "a\n".repeat(2_000)),
            ("src/b.rs".to_string(), "b\n".repeat(2_000)),
            ("src/c.rs".to_string(), "c\n".repeat(2_000)),
        ];
        let batches = pack_diff_batches(&sections, 4_500, 4);
        assert!(batches.len() >= 2 && batches.len() <= 4);
    }

    #[test]
    fn resolve_and_refresh_pr_diff_base_fetches_latest_remote_target() {
        let base = std::env::temp_dir().join(format!(
            "gitmerged-test-pr-remote-fetch-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let remote = base.join("remote.git");
        let work_a = base.join("a");
        let work_b = base.join("b");
        fs::create_dir_all(&remote).unwrap();

        run_git(remote.to_str().unwrap(), &["init", "--bare"]).unwrap();
        run_git(
            base.to_str().unwrap(),
            &["clone", remote.to_str().unwrap(), work_a.to_str().unwrap()],
        )
        .unwrap();
        let a = work_a.to_str().unwrap();
        run_git(a, &["config", "user.email", "test@example.com"]).unwrap();
        run_git(a, &["config", "user.name", "Test"]).unwrap();
        fs::write(work_a.join("f.txt"), "v1\n").unwrap();
        run_git(a, &["add", "f.txt"]).unwrap();
        run_git(a, &["commit", "-m", "init"]).unwrap();
        let main_branch = run_git(a, &["rev-parse", "--abbrev-ref", "HEAD"])
            .unwrap()
            .trim()
            .to_string();
        run_git(a, &["push", "-u", "origin", &main_branch]).unwrap();

        // Clone B pushes a newer commit to remote main_branch while A's local + cached origin/main stay stale
        run_git(
            base.to_str().unwrap(),
            &["clone", remote.to_str().unwrap(), work_b.to_str().unwrap()],
        )
        .unwrap();
        let b = work_b.to_str().unwrap();
        run_git(b, &["config", "user.email", "test@example.com"]).unwrap();
        run_git(b, &["config", "user.name", "Test"]).unwrap();
        fs::write(work_b.join("f.txt"), "v2\n").unwrap();
        run_git(b, &["add", "f.txt"]).unwrap();
        run_git(b, &["commit", "-m", "remote update"]).unwrap();
        run_git(b, &["push", "origin", &main_branch]).unwrap();
        let expected_remote_tip = run_git(b, &["rev-parse", "HEAD"]).unwrap().trim().to_string();

        // Create a feature branch in A so we simulate a real PR (feat -> main_branch)
        run_git(a, &["checkout", "-b", "feat/demo"]).unwrap();
        fs::write(work_a.join("feat.txt"), "feature\n").unwrap();
        run_git(a, &["add", "feat.txt"]).unwrap();
        run_git(a, &["commit", "-m", "feat: demo"]).unwrap();

        // 1) Pre-flight check detects remote update WITHOUT mutating local refs
        let before_tip = run_git(a, &["rev-parse", &format!("origin/{main_branch}")])
            .unwrap()
            .trim()
            .to_string();
        let status = check_pr_sync_status(a, &main_branch).unwrap();
        assert!(status.needs_update);
        assert!(status.target_remote_has_newer);
        let after_check_tip = run_git(a, &["rev-parse", &format!("origin/{main_branch}")])
            .unwrap()
            .trim()
            .to_string();
        assert_eq!(before_tip, after_check_tip, "check must not silently fetch");

        // 2) Explicit sync_pr_branch updates target and merges latest into current branch
        let sync_res = sync_pr_branch(a, &main_branch).unwrap();
        assert_eq!(sync_res.status, "merged");
        let synced_tip = run_git(a, &["rev-parse", &format!("origin/{main_branch}")])
            .unwrap()
            .trim()
            .to_string();
        assert_eq!(synced_tip, expected_remote_tip);

        // 3) Re-checking now reports up-to-date
        let status_after = check_pr_sync_status(a, &main_branch).unwrap();
        assert!(!status_after.needs_update);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn collect_pr_changes_excludes_squash_merged_commits_and_unrelated_target_commits() {
        let base = std::env::temp_dir().join(format!(
            "gitmerged-test-pr-squash-merge-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&base).unwrap();
        let repo = base.to_str().unwrap();
        run_git(repo, &["init"]).unwrap();
        run_git(repo, &["config", "user.email", "test@example.com"]).unwrap();
        run_git(repo, &["config", "user.name", "Test"]).unwrap();

        fs::write(base.join("base.txt"), "base\n").unwrap();
        run_git(repo, &["add", "base.txt"]).unwrap();
        run_git(repo, &["commit", "-m", "initial"]).unwrap();
        let main_branch = run_git(repo, &["rev-parse", "--abbrev-ref", "HEAD"])
            .unwrap()
            .trim()
            .to_string();

        // Create long-lived dev branch with an old feature commit
        run_git(repo, &["checkout", "-b", "dev_meng"]).unwrap();
        fs::write(base.join("old_feature.go"), "package old\n").unwrap();
        run_git(repo, &["add", "old_feature.go"]).unwrap();
        run_git(repo, &["commit", "-m", "feat: old feature"]).unwrap();

        // Simulate Squash Merge of dev_meng into main + an unrelated teammate commit on main
        run_git(repo, &["checkout", &main_branch]).unwrap();
        fs::write(base.join("old_feature.go"), "package old\n").unwrap();
        run_git(repo, &["add", "old_feature.go"]).unwrap();
        run_git(repo, &["commit", "-m", "feat: old feature (squash #1)"]).unwrap();
        fs::write(base.join("teammate.go"), "package team\n").unwrap();
        run_git(repo, &["add", "teammate.go"]).unwrap();
        run_git(repo, &["commit", "-m", "feat: teammate change"]).unwrap();

        // Add 1 tiny new commit on dev_meng
        run_git(repo, &["checkout", "dev_meng"]).unwrap();
        fs::write(base.join("user.go"), "package api\n// token fix\n").unwrap();
        run_git(repo, &["add", "user.go"]).unwrap();
        run_git(repo, &["commit", "-m", "fix: token kick"]).unwrap();

        let pr = collect_pr_changes(repo, &main_branch);
        assert_eq!(pr.filtered_already_merged_files, 1);
        assert!(pr.stat_raw.contains("user.go"), "stat should include new file: {}", pr.stat_raw);
        assert!(!pr.stat_raw.contains("old_feature.go"), "stat must exclude squash-merged file: {}", pr.stat_raw);
        assert!(!pr.stat_raw.contains("teammate.go"), "stat must exclude unrelated target file: {}", pr.stat_raw);
        assert!(pr.commits_out.contains("fix: token kick"), "commits should include new commit: {}", pr.commits_out);
        assert!(!pr.commits_out.contains("feat: old feature"), "commits should exclude squash-merged commit: {}", pr.commits_out);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn extract_json_value_handles_fences_and_surrounding_prose() {
        let raw_fenced = "Sure, here is the merged result:\n```json\n{\"resolvedCode\":\"foo()\\nbar()\",\"explanation\":\"kept both\"}\n```\nHope that helps!";
        let val = extract_json_value(raw_fenced).expect("should parse fenced json");
        assert_eq!(val["resolvedCode"].as_str(), Some("foo()\nbar()"));
        assert_eq!(val["explanation"].as_str(), Some("kept both"));

        let raw_prose_array = "Analysis done.\n[{\"id\":18,\"resolvedCode\":\"if ok { return }\",\"explanation\":\"merged\"}]\nEnd.";
        let parsed = parse_batch_conflict_resolutions(raw_prose_array, &[18, 19]).expect("should parse array");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].id, 18);
        assert_eq!(parsed[0].resolved_code, "if ok { return }");

        let raw_wrapped = "{\"resolutions\":[{\"id\":\"#19\",\"resolved_code\":\"x := 1\",\"explanation\":\"remote\"}]}";
        let parsed2 = parse_batch_conflict_resolutions(raw_wrapped, &[18, 19]).expect("should parse wrapped");
        assert_eq!(parsed2.len(), 1);
        assert_eq!(parsed2[0].id, 19);
        assert_eq!(parsed2[0].resolved_code, "x := 1");
    }

    #[test]
    fn collect_merge_intent_context_reads_branches_and_commits() {
        let base = std::env::temp_dir().join(format!(
            "gitmerged-test-merge-intent-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&base).unwrap();
        let repo = base.to_str().unwrap();
        run_git(repo, &["init"]).unwrap();
        run_git(repo, &["config", "user.email", "test@example.com"]).unwrap();
        run_git(repo, &["config", "user.name", "Test"]).unwrap();

        fs::write(base.join("app.go"), "package main\nfunc run() {\n\tprintln(1)\n}\n").unwrap();
        run_git(repo, &["add", "app.go"]).unwrap();
        run_git(repo, &["commit", "-m", "init app"]).unwrap();
        let main_branch = run_git(repo, &["rev-parse", "--abbrev-ref", "HEAD"])
            .unwrap()
            .trim()
            .to_string();

        run_git(repo, &["checkout", "-b", "feat/local"]).unwrap();
        fs::write(base.join("app.go"), "package main\nfunc run() {\n\tprintln(2)\n}\n").unwrap();
        run_git(repo, &["add", "app.go"]).unwrap();
        run_git(repo, &["commit", "-m", "feat: local change"]).unwrap();

        run_git(repo, &["checkout", &main_branch]).unwrap();
        fs::write(base.join("app.go"), "package main\nfunc run() {\n\tprintln(3)\n}\n").unwrap();
        run_git(repo, &["add", "app.go"]).unwrap();
        run_git(repo, &["commit", "-m", "fix: remote change"]).unwrap();

        run_git(repo, &["checkout", "feat/local"]).unwrap();
        let _ = run_git(repo, &["merge", &main_branch]); // expected conflict

        let ctx = collect_merge_intent_context(repo, "app.go");
        assert!(ctx.contains("feat/local"), "ctx should mention branch: {ctx}");
        assert!(ctx.contains("feat: local change"), "ctx should include ours commit: {ctx}");
        assert!(ctx.contains("fix: remote change"), "ctx should include theirs commit: {ctx}");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn execute_readonly_repo_tool_reads_searches_and_blocks_traversal() {
        let base = std::env::temp_dir().join(format!(
            "gitmerged-test-ro-tools-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&base).unwrap();
        let repo = base.to_str().unwrap();
        run_git(repo, &["init"]).unwrap();
        run_git(repo, &["config", "user.email", "test@example.com"]).unwrap();
        run_git(repo, &["config", "user.name", "Test"]).unwrap();

        fs::write(base.join("types.go"), "package model\n\ntype User struct {\n\tID string\n}\n").unwrap();
        run_git(repo, &["add", "types.go"]).unwrap();
        run_git(repo, &["commit", "-m", "feat: add User struct"]).unwrap();

        let lines_out = execute_readonly_repo_tool(
            repo,
            "read_file_lines",
            &serde_json::json!({ "path": "types.go", "start_line": 3, "end_line": 5 }),
        );
        assert!(lines_out.contains("3: type User struct {"), "unexpected read output: {lines_out}");

        let traversal_out = execute_readonly_repo_tool(
            repo,
            "read_file_lines",
            &serde_json::json!({ "path": "../../../etc/passwd" }),
        );
        assert!(traversal_out.contains("Error"), "traversal must be rejected: {traversal_out}");

        let grep_out = execute_readonly_repo_tool(
            repo,
            "search_symbol",
            &serde_json::json!({ "query": "type User struct" }),
        );
        assert!(grep_out.contains("types.go:3:"), "unexpected grep output: {grep_out}");

        let log_out = execute_readonly_repo_tool(
            repo,
            "git_log_file",
            &serde_json::json!({ "path": "types.go", "limit": 3 }),
        );
        assert!(log_out.contains("feat: add User struct"), "unexpected log output: {log_out}");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn rdm_skill_prompt_is_compact_for_commit_and_skipped_for_review() {
        let base = std::env::temp_dir().join(format!(
            "gitmerged-test-rdm-compact-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let skill_root = base.join("rdm-skills-plus");
        fs::create_dir_all(skill_root.join("scripts")).unwrap();
        fs::create_dir_all(skill_root.join("skills")).unwrap();
        let skill_md = skill_root.join("SKILL.md");
        fs::write(&skill_md, "# Huge RDM Bundle\n".repeat(300)).unwrap();
        fs::write(skill_root.join("scripts").join("rdm_api.py"), "# stub\n").unwrap();
        fs::write(
            skill_root.join("skills").join("rdm-commit-code.md"),
            "# Huge CLI manual\n是否确认提交？(y/yc/n/c)\n".repeat(100),
        )
        .unwrap();

        let paths = vec![skill_md.to_string_lossy().to_string()];
        let commit_block = load_skills_progressive(SkillTaskKind::Commit, &paths, false);
        assert!(commit_block.len() < 1200, "commit block should be compact, got {} bytes", commit_block.len());
        assert!(commit_block.contains("RELEVANTS: #<identifier>"));
        assert!(!commit_block.contains("y/yc/n/c"));

        let review_block = load_skills_progressive(SkillTaskKind::Review, &paths, false);
        assert!(review_block.is_empty(), "rdm workflow bundle should be skipped in code review");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn progressive_disclosure_routes_l1_prunes_l2_and_gates_l3_paths() {
        let base = std::env::temp_dir().join(format!(
            "gitmerged-test-skill-pd-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));

        // 1) A multiline frontmatter Code Review skill
        let review_dir = base.join("rust-review");
        fs::create_dir_all(&review_dir).unwrap();
        let review_md = review_dir.join("SKILL.md");
        fs::write(
            &review_md,
            "---\nname: rust-review\ndescription: |\n  Rust 代码审查与安全规范检查\n---\n\
             ## 自动更新检查\n```bash\ngit pull\n```\n\
             ## Review Rules\n- Avoid unwrap() in production code\n```bash\ncargo clippy\n```\n",
        )
        .unwrap();

        // 2) An unrelated billing skill
        let billing_dir = base.join("arkcli-billing");
        fs::create_dir_all(&billing_dir).unwrap();
        let billing_md = billing_dir.join("SKILL.md");
        fs::write(
            &billing_md,
            "---\nname: arkcli-billing\ndescription: 查询火山引擎账单明细\n---\n## Billing\nHuge billing docs",
        )
        .unwrap();

        // Verify multiline YAML frontmatter parsing
        let meta = read_skill_metadata_l1(&review_md).expect("should read L1");
        assert_eq!(meta.name, "rust-review");
        assert!(meta.description.contains("代码审查"));

        let all_paths = vec![
            review_md.to_string_lossy().to_string(),
            billing_md.to_string_lossy().to_string(),
        ];

        // Review task: loads rust-review, skips arkcli-billing, prunes auto-update & bash block, omits L3 paths for HTTP
        let http_review = load_skills_progressive(SkillTaskKind::Review, &all_paths, false);
        assert!(http_review.contains("Avoid unwrap()"), "should keep review rule: {http_review}");
        assert!(!http_review.contains("Huge billing docs"), "should skip unrelated skill");
        assert!(!http_review.contains("git pull"), "should prune auto-update section");
        assert!(!http_review.contains("cargo clippy"), "should prune bash fence in HTTP review");
        assert!(!http_review.contains("Skill Directory:"), "should omit L3 paths for HTTP");

        // CLI mode includes L3 paths
        let cli_review = load_skills_progressive(SkillTaskKind::Review, &all_paths, true);
        assert!(cli_review.contains("Skill Directory:"), "should include L3 paths for CLI");

        // Commit task: neither rust-review nor arkcli-billing matches Commit
        let commit_out = load_skills_progressive(SkillTaskKind::Commit, &all_paths, false);
        assert!(commit_out.is_empty(), "unrelated skills must not load in Commit: {commit_out}");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn parse_batch_conflict_salvages_truncated_json_array() {
        let truncated = r#"[
            {"id": 1, "resolvedCode": "let a = 1;", "explanation": "kept local"},
            {"id": 2, "resolvedCode": "let b = 2;\nlet c = 3;", "explanation": "merged both"},
            {"id": 3, "resolvedCode": "let d = truncated..."#;
        let items = parse_batch_conflict_resolutions(truncated, &[1, 2, 3])
            .expect("should salvage complete objects from truncated batch output");
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, 1);
        assert_eq!(items[0].resolved_code, "let a = 1;");
        assert_eq!(items[1].id, 2);
        assert_eq!(items[1].resolved_code, "let b = 2;\nlet c = 3;");
    }

    #[test]
    fn optimize_cli_disables_tools_for_claude_only_when_unset() {
        assert_eq!(
            optimize_cli_for_direct_conflict("claude -p"),
            "claude --tools \"\" -p"
        );
        assert_eq!(
            optimize_cli_for_direct_conflict("claude --tools Read -p"),
            "claude --tools Read -p"
        );
        assert_eq!(
            optimize_cli_for_direct_conflict("codex exec -"),
            "codex exec -"
        );
    }

    #[test]
    fn call_ai_cli_extends_timeout_while_output_streams() {
        std::env::set_var("SHELL", "/bin/sh");
        let out = call_ai_cli_in_dir(
            "echo chunk1; sleep 0.4; echo chunk2; sleep 0.4; echo chunk3; sleep 0.4; echo done",
            "",
            "",
            1,
            None,
        )
        .expect("CLI producing continuous output should not be killed by 1s idle timeout");
        assert!(out.contains("chunk1"), "missing chunk1: {out}");
        assert!(out.contains("done"), "missing done: {out}");
    }
}
