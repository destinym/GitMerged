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

    let flush = |entries: &mut Vec<WorktreeEntry>,
                 path: &mut String,
                 head: &mut String,
                 branch: &mut String| {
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
        });
        head.clear();
        branch.clear();
    };

    for line in out.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            flush(&mut entries, &mut cur_path, &mut cur_head, &mut cur_branch);
        } else if let Some(p) = trimmed.strip_prefix("worktree ") {
            flush(&mut entries, &mut cur_path, &mut cur_head, &mut cur_branch);
            cur_path = p.trim().to_string();
        } else if let Some(h) = trimmed.strip_prefix("HEAD ") {
            cur_head = h.trim().to_string();
        } else if let Some(b) = trimmed.strip_prefix("branch ") {
            cur_branch = b.trim().strip_prefix("refs/heads/").unwrap_or(b.trim()).to_string();
        }
    }
    flush(&mut entries, &mut cur_path, &mut cur_head, &mut cur_branch);

    Ok(entries)
}

fn collect_diff_for_ai(repo_path: &str, files: &[String]) -> Result<String, String> {
    const MAX_CHARS: usize = 8_000;
    let mut sections = Vec::new();

    // 1. Stat summary
    let mut stat_args: Vec<&str> = vec!["diff", "HEAD", "--stat"];
    if !files.is_empty() {
        stat_args.push("--");
        for f in files {
            stat_args.push(f.as_str());
        }
    }
    let stat_out = run_git_optional(repo_path, &stat_args);
    if !stat_out.trim().is_empty() {
        sections.push(format!("=== Diff Stat ===\n{}", stat_out.trim()));
    }

    // 2. Patch diff against HEAD (tracked files)
    let mut diff_args: Vec<&str> = vec!["diff", "HEAD", "--unified=2"];
    if !files.is_empty() {
        diff_args.push("--");
        for f in files {
            diff_args.push(f.as_str());
        }
    }
    let diff_out = run_git_optional(repo_path, &diff_args);
    if !diff_out.trim().is_empty() {
        sections.push(format!("=== Patch ===\n{}", diff_out.trim()));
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
        let full = Path::new(repo_path).join(path);
        let preview = match fs::read(&full) {
            Ok(bytes) if !is_binary_bytes(&bytes) => {
                let text = normalize_newlines(&String::from_utf8_lossy(&bytes));
                let snippet: String = text.chars().take(1500).collect();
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

    if combined.chars().count() > MAX_CHARS {
        let mut truncated: String = combined.chars().take(MAX_CHARS).collect();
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

fn build_skill_instructions_block(skill_paths: &[String]) -> String {
    let mut seen = HashSet::new();
    let mut blocks = Vec::new();
    for raw in skill_paths {
        let p = raw.trim();
        if p.is_empty() || !seen.insert(p.to_string()) {
            continue;
        }
        let Ok(content) = fs::read_to_string(p) else {
            continue;
        };
        let dir_path = Path::new(p).parent();
        let skill_dir = dir_path
            .map(|d| d.to_string_lossy().to_string())
            .unwrap_or_default();
        let fallback_name = dir_path
            .and_then(|d| d.file_name())
            .and_then(|s| s.to_str())
            .unwrap_or("skill");
        let (skill_name, _) = parse_skill_frontmatter(&content, fallback_name);
        blocks.push(format!(
            "=== Agent Skill: {skill_name} ===\n\
             Skill Directory: {skill_dir} (resolve any relative script/reference paths in the skill from this directory)\n\
             Skill File: {p}\n\n\
             {}",
            content.trim()
        ));
    }
    blocks.join("\n\n")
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

fn build_commit_skill_instructions_block(skill_paths: &[String]) -> String {
    let mut seen = HashSet::new();
    let mut blocks = Vec::new();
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

        // If this is a multi-skill bundle (e.g. rdm-skills-plus/SKILL.md) with a dedicated
        // commit sub-skill under `skills/`, inline it directly for faster, cleaner prompts.
        let commit_subskill = dir_path.and_then(|d| {
            let sub_dir = d.join("skills");
            let entries = fs::read_dir(&sub_dir).ok()?;
            let mut candidates: Vec<std::path::PathBuf> = entries
                .filter_map(|e| e.ok().map(|x| x.path()))
                .filter(|fp| {
                    fp.is_file()
                        && fp
                            .file_name()
                            .and_then(|n| n.to_str())
                            .map(|n| {
                                let lower = n.to_lowercase();
                                lower.ends_with(".md") && lower.contains("commit")
                            })
                            .unwrap_or(false)
                })
                .collect();
            candidates.sort();
            candidates.into_iter().next()
        });

        let target_path = commit_subskill.as_deref().unwrap_or(path_obj);
        let Ok(content) = fs::read_to_string(target_path) else {
            continue;
        };
        let fallback_name = dir_path
            .and_then(|d| d.file_name())
            .and_then(|s| s.to_str())
            .unwrap_or("skill");
        let (skill_name, _) = parse_skill_frontmatter(&content, fallback_name);
        blocks.push(format!(
            "=== Agent Skill: {skill_name} ===\n\
             Skill Directory: {skill_dir}\n\
             Skill File: {}\n\n\
             {}",
            target_path.to_string_lossy(),
            content.trim()
        ));
    }
    blocks.join("\n\n")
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
    let skill_block = if !skill_paths.is_empty() {
        build_commit_skill_instructions_block(skill_paths)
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

pub fn ai_resolve_conflict(
    file_path: &str,
    base_text: &str,
    ours_text: &str,
    theirs_text: &str,
    config: &AiCommitConfig,
    progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<AiConflictResolution, String> {
    let lang_rule = if config.language == "en" {
        "Write the explanation in concise English (1-2 sentences)."
    } else {
        "请用简洁中文写 1-2 句话解释合并理由。"
    };

    let system_prompt = format!(
        "You are an expert software engineer resolving a 3-way Git merge conflict in `{file_path}`. \
         Return a valid JSON object ONLY (no markdown fences) with exactly two string fields: \
         `resolvedCode` (the exact merged code lines to replace the conflict hunk, preserving indentation) \
         and `explanation` (brief rationale). {lang_rule}"
    );
    let user_prompt = format!(
        "=== BASE (Common Ancestor) ===\n{base_text}\n\n=== OURS (Local) ===\n{ours_text}\n\n=== THEIRS (Remote) ===\n{theirs_text}"
    );

    let raw = invoke_ai_model(config, None, &system_prompt, &user_prompt, progress)?;
    let cleaned = clean_ai_commit_output(&raw);

    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&cleaned) {
        if let Some(code) = val.get("resolvedCode").and_then(|v| v.as_str()) {
            let explanation = val
                .get("explanation")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            return Ok(AiConflictResolution {
                resolved_code: normalize_newlines(code),
                explanation,
            });
        }
    }

    // Fallback: if model returned raw code without JSON wrapper, still usable
    Ok(AiConflictResolution {
        resolved_code: normalize_newlines(&cleaned),
        explanation: String::new(),
    })
}

pub fn ai_review_changes(
    repo_path: &str,
    files: &[String],
    skill_paths: &[String],
    config: &AiCommitConfig,
    progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    let diff_text = collect_diff_for_ai(repo_path, files)?;
    let skill_block = if !skill_paths.is_empty() {
        build_skill_instructions_block(skill_paths)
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

fn build_pr_skill_instructions_block(skill_paths: &[String]) -> String {
    let mut seen = HashSet::new();
    let mut blocks = Vec::new();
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

        // If this is a multi-skill bundle (e.g. rdm-skills-plus/SKILL.md) with a dedicated
        // PR sub-skill under `skills/`, inline the PR sub-skill directly so the model does not
        // waste round-trips reading it or running unrelated bundle instructions.
        let pr_subskill = dir_path.and_then(|d| {
            let sub_dir = d.join("skills");
            let entries = fs::read_dir(&sub_dir).ok()?;
            let mut candidates: Vec<std::path::PathBuf> = entries
                .filter_map(|e| e.ok().map(|x| x.path()))
                .filter(|fp| {
                    fp.is_file()
                        && fp
                            .file_name()
                            .and_then(|n| n.to_str())
                            .map(|n| {
                                let lower = n.to_lowercase();
                                lower.ends_with(".md")
                                    && (lower.contains("create-pr")
                                        || lower.contains("pull-request")
                                        || lower.ends_with("-pr.md")
                                        || lower == "pr.md")
                            })
                            .unwrap_or(false)
                })
                .collect();
            candidates.sort();
            candidates.into_iter().next()
        });

        let target_path = pr_subskill.as_deref().unwrap_or(path_obj);
        let Ok(content) = fs::read_to_string(target_path) else {
            continue;
        };
        let fallback_name = dir_path
            .and_then(|d| d.file_name())
            .and_then(|s| s.to_str())
            .unwrap_or("skill");
        let (skill_name, _) = parse_skill_frontmatter(&content, fallback_name);
        blocks.push(format!(
            "=== Agent PR Skill: {skill_name} ===\n\
             Skill Directory: {skill_dir}\n\
             Skill File: {}\n\n\
             {}",
            target_path.to_string_lossy(),
            content.trim()
        ));
    }
    blocks.join("\n\n")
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

pub fn ai_generate_pr(
    repo_path: &str,
    target_branch: &str,
    pr_template_override: Option<&str>,
    skill_paths: &[String],
    config: &AiCommitConfig,
    progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    let current_branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());
    let skill_block = if !skill_paths.is_empty() {
        build_pr_skill_instructions_block(skill_paths)
    } else {
        String::new()
    };

    let range = format!("{target_branch}..HEAD");
    let commits_out = run_git_optional(
        repo_path,
        &["log", "--no-merges", "-n", "60", "--format=- %h %s (%an)", &range],
    );
    let stat_out = run_git_optional(repo_path, &["diff", "--stat", &format!("{target_branch}...HEAD")]);
    let patch_raw = run_git_optional(repo_path, &["diff", "--unified=1", &format!("{target_branch}...HEAD")]);
    let patch: String = patch_raw.chars().take(12_000).collect();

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
        "=== Commits ({current_branch} vs {target_branch}) ===\n{commits_out}\n\n=== Diff Stat ===\n{stat_out}\n\n=== Diff Patch (truncated) ===\n{patch}"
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

    let skill_block = build_pr_skill_instructions_block(&[skill_path.to_string()]);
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
            for line in yaml.lines() {
                let l = line.trim();
                if let Some(val) = l.strip_prefix("name:") {
                    let v = val.trim().trim_matches('"').trim_matches('\'');
                    if !v.is_empty() {
                        name = v.to_string();
                    }
                } else if let Some(val) = l.strip_prefix("description:") {
                    let v = val.trim().trim_matches('"').trim_matches('\'');
                    if !v.is_empty() {
                        description = v.to_string();
                    }
                }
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

fn call_openai_compatible_api(
    config: &AiCommitConfig,
    system_prompt: &str,
    user_prompt: &str,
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
    if use_stream {
        body["stream"] = serde_json::Value::Bool(true);
    }
    let body_str = serde_json::to_string(&body).map_err(|e| e.to_string())?;

    let mut cmd = Command::new("curl");
    hide_windows_console(&mut cmd);
    cmd.args(["-sS", "--max-time", "120", "-X", "POST"]);
    if use_stream {
        cmd.arg("-N");
    }
    cmd.args([&endpoint, "-H", "Content-Type: application/json"]);
    if !config.api_key.trim().is_empty() {
        cmd.args(["-H", &format!("Authorization: Bearer {}", config.api_key.trim())]);
    }
    cmd.args(["--data-binary", "@-"]);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let started = Instant::now();
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to invoke curl: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(body_str.as_bytes())
            .map_err(|e| format!("Failed to write request body: {e}"))?;
    }

    if !use_stream {
        let output = child
            .wait_with_output()
            .map_err(|e| format!("Failed to read AI response: {e}"))?;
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
    let mut stream_bytes: usize = 0;
    let mut api_error: Option<String> = None;

    let reader = BufReader::new(stdout);
    for line_res in reader.lines() {
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(data) = trimmed.strip_prefix("data:") {
            saw_sse = true;
            let payload = data.trim();
            if payload == "[DONE]" {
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
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let delta = json
                    .pointer("/choices/0/delta/content")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !reasoning.is_empty() {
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
            }
        } else {
            raw_fallback.push_str(&line);
            raw_fallback.push('\n');
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Failed to wait for curl: {e}"))?;
    let stderr = stderr_handle.join().unwrap_or_default().trim().to_string();

    if let Some(err) = api_error {
        return Err(err);
    }
    if !status.success() && accumulated.is_empty() && raw_fallback.trim().is_empty() {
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
        "max_tokens": 4096,
        "system": system_prompt,
        "messages": [
            { "role": "user", "content": user_prompt }
        ]
    });
    let body_str = serde_json::to_string(&body).map_err(|e| e.to_string())?;

    let mut cmd = Command::new("curl");
    hide_windows_console(&mut cmd);
    cmd.args([
        "-sS",
        "--max-time",
        "45",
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

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to invoke curl: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        use std::io::Write;
        stdin
            .write_all(body_str.as_bytes())
            .map_err(|e| format!("Failed to write request body: {e}"))?;
    }
    let output = child
        .wait_with_output()
        .map_err(|e| format!("Failed to read Anthropic response: {e}"))?;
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

fn active_ai_cancels() -> &'static std::sync::Mutex<std::collections::HashMap<u64, std::sync::Arc<std::sync::atomic::AtomicBool>>> {
    static MAP: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<u64, std::sync::Arc<std::sync::atomic::AtomicBool>>>,
    > = std::sync::OnceLock::new();
    MAP.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

struct AiCancelGuard {
    id: u64,
    flag: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl AiCancelGuard {
    fn register() -> Self {
        use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let flag = std::sync::Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = active_ai_cancels().lock() {
            map.insert(id, std::sync::Arc::clone(&flag));
        }
        Self { id, flag }
    }

    fn is_cancelled(&self) -> bool {
        self.flag.load(std::sync::atomic::Ordering::Relaxed)
    }
}

impl Drop for AiCancelGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = active_ai_cancels().lock() {
            map.remove(&self.id);
        }
    }
}

pub fn cancel_active_ai_cli() -> usize {
    use std::sync::atomic::Ordering;
    let mut count = 0usize;
    if let Ok(map) = active_ai_cancels().lock() {
        for flag in map.values() {
            flag.store(true, Ordering::Relaxed);
            count += 1;
        }
    }
    logger::info("ai-cli", format!("CANCEL requested active_tasks={count}"));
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

fn call_ai_cli_in_dir(
    cli_command: &str,
    cwd: &str,
    full_prompt: &str,
    timeout_secs: u64,
    mut progress: Option<&mut dyn FnMut(&AiProgress)>,
) -> Result<String, String> {
    use std::io::{Read, Write};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    const PROGRESS_TICK_MS: u64 = 250;

    let raw_trimmed = cli_command.trim();
    if raw_trimmed.is_empty() {
        return Err("Local AI CLI command is not configured (e.g. `claude -p`).".to_string());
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
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start AI CLI `{trimmed}`: {e}"))?;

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

    let timeout = Duration::from_secs(timeout_secs);
    let mut last_stdout_bytes = 0usize;
    let mut last_stderr_bytes = 0usize;
    let mut last_progress_tick = Instant::now();
    let mut timed_out = false;
    let mut cancelled = false;
    let status = loop {
        if cancel_guard.is_cancelled() {
            cancelled = true;
            break None;
        }
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if started.elapsed() >= timeout {
                    timed_out = true;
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
                return Err(msg);
            }
        }
    };

    let elapsed_ms = started.elapsed().as_millis();

    if cancelled {
        kill_process_tree(&mut child);
        logger::info("ai-cli", format!("CANCELLED ({elapsed_ms}ms) cmd=\"{trimmed}\""));
        return Err("AI CLI cancelled by user.".to_string());
    }

    if timed_out {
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
        let msg = format!(
            "AI CLI `{trimmed}` timed out after {timeout_secs}s (elapsed {elapsed_ms}ms, received {} bytes of output){detail}. \
             You can raise the timeout in AI settings (default {DEFAULT_CLI_TIMEOUT_SECS}s).",
            out_bytes.len()
        );
        logger::error("ai-cli", &msg);
        return Err(msg);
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
        return Err(msg);
    }

    if stdout_clean.trim().is_empty() && !stderr_clean.is_empty() {
        let msg = format!(
            "AI CLI returned no stdout. stderr: {}",
            truncate_for_log(&stderr_clean, 500)
        );
        logger::error("ai-cli", format!("EMPTY ({elapsed_ms}ms) {msg}"));
        return Err(msg);
    }

    logger::info(
        "ai-cli",
        format!("OK ({elapsed_ms}ms) stdout_bytes={}", stdout_clean.len()),
    );
    Ok(stdout_clean)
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
        }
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
}
