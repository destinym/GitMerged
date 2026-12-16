mod diff3;
mod git;
mod logger;

use serde::Serialize;
use tauri::ipc::Channel;
#[cfg(not(target_os = "windows"))]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
#[cfg(not(target_os = "windows"))]
use tauri::Emitter;
use tauri::Manager;

use diff3::{compute_three_way, ThreeWayMergeData, TwoWayDiffData};
use git::{
    abort_merge, abort_rebase, ai_generate_pr, ai_resolve_conflict, ai_resolve_conflicts_batch,
    ai_review_changes,
    ai_submit_pr_via_skill,
    build_create_pr_url, cancel_active_ai_cli, check_pr_sync_status, checkout_branch, cherry_pick_commit, commit_changes, compare_branches, compare_commits,
    complete_merge, continue_rebase, create_branch, create_tag, delete_branch, delete_tag,
    discard_file_changes, discover_skills, detect_local_ai_clis, fetch_repo,
    generate_ai_commit_message, get_branch_file_diff, get_commit_file_diff, get_commit_files,
    get_commits_file_diff, get_file_blame, get_file_history, get_git_log, get_last_commit_message,
    get_repo_changes_counts, get_working_file_diff, inspect_repo, list_reflog, list_stashes, list_tags,
    list_working_changes, list_worktrees, merge_branch, prune_worktrees, pull_branch, push_current_branch, push_tag,
    read_three_stages, rebase_branch, remove_worktree, rename_branch, reset_to_commit, revert_commit,
    revert_working_hunk, run_interactive_rebase, run_skill, run_skill_in_terminal, save_and_stage,
    stash_apply,
    stash_drop, stash_save, sync_pr_branch, test_ai_connection, AiBatchConflictItem, AiCommitConfig,
    AiCommitGenResult, AiConflictHunkInput, AiConflictResolution, AiProgress, BlameLine,
    BranchCompareData,
    ChangedFile, CommitEntry, CommitResult, DetectedCli, MergeResult, PrSyncStatus, RebasePlanItem, ReflogEntry,
    RepoInfo, SkillEntry, SkillPrSubmitResult, StashEntry, TagEntry, WorkingChangeEntry, WorktreeEntry,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LogsPayload {
    path: String,
    lines: Vec<String>,
}

#[tauri::command]
async fn repo_changes_counts_cmd(
    paths: Vec<String>,
) -> Result<std::collections::HashMap<String, usize>, String> {
    tauri::async_runtime::spawn_blocking(move || get_repo_changes_counts(&paths))
        .await
        .map_err(|e| format!("Task join error: {e}"))
}

#[tauri::command]
fn get_logs_cmd() -> LogsPayload {
    LogsPayload {
        path: logger::get_log_path(),
        lines: logger::get_recent_logs(),
    }
}

#[tauri::command]
fn clear_logs_cmd() -> Result<(), String> {
    logger::clear_logs()
}

#[tauri::command]
fn open_repo(repo_path: String) -> Result<RepoInfo, String> {
    logger::info("cmd", format!("open_repo repo_path={repo_path}"));
    let res = inspect_repo(&repo_path);
    if let Err(ref e) = res {
        logger::error("cmd", format!("open_repo failed: {e}"));
    }
    res
}

#[tauri::command]
fn refresh_repo(repo_path: String) -> Result<RepoInfo, String> {
    logger::info("cmd", format!("refresh_repo repo_path={repo_path}"));
    inspect_repo(&repo_path)
}

#[tauri::command]
async fn fetch_repo_cmd(repo_path: String) -> Result<RepoInfo, String> {
    logger::info("cmd", format!("fetch_repo_cmd repo_path={repo_path}"));
    let res = tauri::async_runtime::spawn_blocking(move || fetch_repo(&repo_path))
        .await
        .map_err(|e| format!("Task join error: {e}"))?;
    if let Err(ref e) = res {
        logger::error("cmd", format!("fetch_repo_cmd failed: {e}"));
    }
    res
}

#[tauri::command]
async fn create_branch_cmd(
    repo_path: String,
    name: String,
    base_ref: Option<String>,
    checkout: bool,
) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        create_branch(&repo_path, &name, base_ref.as_deref(), checkout)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn checkout_branch_cmd(
    repo_path: String,
    branch: String,
    is_remote: bool,
) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || checkout_branch(&repo_path, &branch, is_remote))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn push_branch_cmd(
    repo_path: String,
    force_with_lease: Option<bool>,
) -> Result<CommitResult, String> {
    let force = force_with_lease.unwrap_or(false);
    logger::info(
        "cmd",
        format!("push_branch_cmd repo_path={repo_path} force_with_lease={force}"),
    );
    let res = tauri::async_runtime::spawn_blocking(move || push_current_branch(&repo_path, force))
        .await
        .map_err(|e| format!("Task join error: {e}"))?;
    if let Err(ref e) = res {
        logger::error("cmd", format!("push_branch_cmd failed: {e}"));
    }
    res
}

#[tauri::command]
async fn pull_branch_cmd(
    repo_path: String,
    branch: Option<String>,
) -> Result<MergeResult, String> {
    logger::info(
        "cmd",
        format!("pull_branch_cmd repo_path={repo_path} branch={branch:?}"),
    );
    let res = tauri::async_runtime::spawn_blocking(move || pull_branch(&repo_path, branch.as_deref()))
        .await
        .map_err(|e| format!("Task join error: {e}"))?;
    if let Err(ref e) = res {
        logger::error("cmd", format!("pull_branch_cmd failed: {e}"));
    }
    res
}

#[tauri::command]
fn git_log(
    repo_path: String,
    branch: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<CommitEntry>, String> {
    get_git_log(&repo_path, branch.as_deref(), limit.unwrap_or(200))
}

#[tauri::command]
fn commit_files(repo_path: String, commit_hash: String) -> Result<Vec<ChangedFile>, String> {
    get_commit_files(&repo_path, &commit_hash)
}

#[tauri::command]
fn commit_file_diff(
    repo_path: String,
    commit_hash: String,
    file_path: String,
    old_path: Option<String>,
) -> Result<TwoWayDiffData, String> {
    get_commit_file_diff(&repo_path, &commit_hash, &file_path, old_path.as_deref())
}

#[tauri::command]
fn branch_compare(repo_path: String, target_branch: String) -> Result<BranchCompareData, String> {
    compare_branches(&repo_path, &target_branch)
}

#[tauri::command]
fn branch_file_diff(
    repo_path: String,
    target_branch: String,
    file_path: String,
    old_path: Option<String>,
) -> Result<TwoWayDiffData, String> {
    get_branch_file_diff(&repo_path, &target_branch, &file_path, old_path.as_deref())
}

#[tauri::command]
async fn merge_branch_cmd(repo_path: String, target_branch: String) -> Result<MergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || merge_branch(&repo_path, &target_branch))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn complete_merge_cmd(repo_path: String, message: Option<String>) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || complete_merge(&repo_path, message.as_deref()))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn abort_merge_cmd(repo_path: String) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || abort_merge(&repo_path))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn working_changes(repo_path: String) -> Result<Vec<WorkingChangeEntry>, String> {
    list_working_changes(&repo_path)
}

#[tauri::command]
fn working_file_diff(repo_path: String, file_path: String) -> Result<TwoWayDiffData, String> {
    get_working_file_diff(&repo_path, &file_path)
}

#[tauri::command]
async fn commit_changes_cmd(
    repo_path: String,
    files: Vec<String>,
    message: String,
    push: bool,
    amend: Option<bool>,
) -> Result<CommitResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        commit_changes(&repo_path, &files, &message, push, amend.unwrap_or(false))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn last_commit_message(repo_path: String) -> Result<String, String> {
    get_last_commit_message(&repo_path)
}

#[tauri::command]
async fn delete_branch_cmd(
    repo_path: String,
    branch: String,
    force: bool,
) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || delete_branch(&repo_path, &branch, force))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn rename_branch_cmd(
    repo_path: String,
    old_name: String,
    new_name: String,
) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || rename_branch(&repo_path, &old_name, &new_name))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn stash_list(repo_path: String) -> Result<Vec<StashEntry>, String> {
    list_stashes(&repo_path)
}

#[tauri::command]
async fn stash_save_cmd(
    repo_path: String,
    message: Option<String>,
    include_untracked: bool,
) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        stash_save(&repo_path, message.as_deref(), include_untracked)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn stash_apply_cmd(
    repo_path: String,
    reference: String,
    pop: bool,
) -> Result<MergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || stash_apply(&repo_path, &reference, pop))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn stash_drop_cmd(repo_path: String, reference: String) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || stash_drop(&repo_path, &reference))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn tag_list(repo_path: String) -> Result<Vec<TagEntry>, String> {
    list_tags(&repo_path)
}

#[tauri::command]
async fn create_tag_cmd(
    repo_path: String,
    name: String,
    target: Option<String>,
    message: Option<String>,
) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        create_tag(&repo_path, &name, target.as_deref(), message.as_deref())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn delete_tag_cmd(repo_path: String, name: String) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || delete_tag(&repo_path, &name))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn push_tag_cmd(repo_path: String, name: String) -> Result<RepoInfo, String> {
    logger::info("cmd", format!("push_tag_cmd repo_path={repo_path} name={name}"));
    tauri::async_runtime::spawn_blocking(move || push_tag(&repo_path, &name))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn commits_compare(
    repo_path: String,
    base_hash: String,
    target_hash: String,
) -> Result<Vec<ChangedFile>, String> {
    compare_commits(&repo_path, &base_hash, &target_hash)
}

#[tauri::command]
fn commits_file_diff(
    repo_path: String,
    base_hash: String,
    target_hash: String,
    file_path: String,
    old_path: Option<String>,
) -> Result<TwoWayDiffData, String> {
    get_commits_file_diff(
        &repo_path,
        &base_hash,
        &target_hash,
        &file_path,
        old_path.as_deref(),
    )
}

#[tauri::command]
async fn cherry_pick_cmd(repo_path: String, commit_hash: String) -> Result<MergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || cherry_pick_commit(&repo_path, &commit_hash))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn revert_commit_cmd(repo_path: String, commit_hash: String) -> Result<MergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || revert_commit(&repo_path, &commit_hash))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn reset_commit_cmd(
    repo_path: String,
    commit_hash: String,
    mode: String,
) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || reset_to_commit(&repo_path, &commit_hash, &mode))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn rebase_branch_cmd(repo_path: String, onto_ref: String) -> Result<MergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || rebase_branch(&repo_path, &onto_ref))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn continue_rebase_cmd(repo_path: String) -> Result<MergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || continue_rebase(&repo_path))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn abort_rebase_cmd(repo_path: String) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || abort_rebase(&repo_path))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn interactive_rebase_cmd(
    repo_path: String,
    base_hash: String,
    items: Vec<RebasePlanItem>,
) -> Result<MergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_interactive_rebase(&repo_path, &base_hash, &items)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn discard_file_cmd(
    repo_path: String,
    file_path: String,
    is_untracked: bool,
) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        discard_file_changes(&repo_path, &file_path, is_untracked)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn load_conflict_file(repo_path: String, file_path: String) -> Result<ThreeWayMergeData, String> {
    let (base, ours, theirs) = read_three_stages(&repo_path, &file_path)?;
    Ok(compute_three_way(file_path, base, ours, theirs))
}

#[tauri::command]
fn save_resolved_file(
    repo_path: String,
    file_path: String,
    content: String,
    stage: bool,
) -> Result<(), String> {
    save_and_stage(&repo_path, &file_path, &content, stage)
}

#[tauri::command]
async fn revert_working_hunk_cmd(
    repo_path: String,
    file_path: String,
    left_start: usize,
    left_end: usize,
    right_start: usize,
    right_end: usize,
) -> Result<TwoWayDiffData, String> {
    tauri::async_runtime::spawn_blocking(move || {
        revert_working_hunk(&repo_path, &file_path, left_start, left_end, right_start, right_end)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn file_history_cmd(
    repo_path: String,
    file_path: String,
    limit: Option<usize>,
) -> Result<Vec<CommitEntry>, String> {
    get_file_history(&repo_path, &file_path, limit.unwrap_or(100))
}

#[tauri::command]
fn file_blame_cmd(
    repo_path: String,
    file_path: String,
    rev: Option<String>,
) -> Result<Vec<BlameLine>, String> {
    get_file_blame(&repo_path, &file_path, rev.as_deref())
}

#[tauri::command]
fn reflog_list_cmd(repo_path: String, limit: Option<usize>) -> Result<Vec<ReflogEntry>, String> {
    list_reflog(&repo_path, limit.unwrap_or(80))
}

#[tauri::command]
fn worktree_list_cmd(repo_path: String) -> Result<Vec<WorktreeEntry>, String> {
    list_worktrees(&repo_path)
}

#[tauri::command]
async fn worktree_remove_cmd(
    repo_path: String,
    worktree_path: String,
    force: bool,
) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || remove_worktree(&repo_path, &worktree_path, force))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn worktree_prune_cmd(repo_path: String) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || prune_worktrees(&repo_path))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
fn escape_applescript_string(input: &str) -> String {
    input
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', " ")
        .replace('\r', " ")
}

#[tauri::command]
fn notify_task_complete_cmd(
    app: tauri::AppHandle,
    title: String,
    body: String,
    badge_count: Option<i64>,
    bounce: Option<bool>,
) -> Result<(), String> {
    if let Some(win) = app.webview_windows().values().next() {
        if let Some(count) = badge_count {
            let _ = win.set_badge_count(if count > 0 { Some(count) } else { None });
        }
        if bounce.unwrap_or(false) {
            let _ = win.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }

    #[cfg(target_os = "macos")]
    {
        let escaped_title = escape_applescript_string(&title);
        let escaped_body = escape_applescript_string(&body);
        std::thread::spawn(move || {
            let script = format!(
                "display notification \"{}\" with title \"{}\" sound name \"Glass\"",
                escaped_body, escaped_title
            );
            let _ = std::process::Command::new("osascript")
                .args(["-e", &script])
                .output();
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&title, &body);
    }

    Ok(())
}

#[tauri::command]
fn set_dock_badge_cmd(app: tauri::AppHandle, count: Option<i64>) -> Result<(), String> {
    if let Some(win) = app.webview_windows().values().next() {
        let _ = win.set_badge_count(count.filter(|&c| c > 0));
    }
    Ok(())
}

#[tauri::command]
async fn generate_ai_commit_cmd(
    repo_path: String,
    files: Vec<String>,
    template: Option<String>,
    skill_paths: Option<Vec<String>>,
    user_answer: Option<String>,
    config: AiCommitConfig,
    progress: Channel<AiProgress>,
) -> Result<AiCommitGenResult, String> {
    let skills = skill_paths.unwrap_or_default();
    logger::info(
        "cmd",
        format!(
            "generate_ai_commit_cmd repo_path={repo_path} provider={} files={} skills={} has_answer={}",
            config.provider,
            files.len(),
            skills.len(),
            user_answer.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false),
        ),
    );
    tauri::async_runtime::spawn_blocking(move || {
        let mut on_progress = |p: &AiProgress| {
            let _ = progress.send(p.clone());
        };
        generate_ai_commit_message(
            &repo_path,
            &files,
            template.as_deref(),
            &skills,
            user_answer.as_deref(),
            &config,
            Some(&mut on_progress),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn ai_resolve_conflict_cmd(
    repo_path: Option<String>,
    file_path: String,
    file_header: Option<String>,
    hunk: AiConflictHunkInput,
    user_instruction: Option<String>,
    previous_ai_code: Option<String>,
    deep_mode: Option<bool>,
    config: AiCommitConfig,
    progress: Channel<AiProgress>,
) -> Result<AiConflictResolution, String> {
    let deep = deep_mode.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let mut on_progress = |p: &AiProgress| {
            let _ = progress.send(p.clone());
        };
        ai_resolve_conflict(
            repo_path.as_deref(),
            &file_path,
            file_header.as_deref(),
            &hunk,
            user_instruction.as_deref(),
            previous_ai_code.as_deref(),
            deep,
            &config,
            Some(&mut on_progress),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn ai_resolve_conflicts_batch_cmd(
    repo_path: Option<String>,
    file_path: String,
    file_header: Option<String>,
    hunks: Vec<AiConflictHunkInput>,
    user_instruction: Option<String>,
    deep_mode: Option<bool>,
    config: AiCommitConfig,
    progress: Channel<AiProgress>,
) -> Result<Vec<AiBatchConflictItem>, String> {
    let deep = deep_mode.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let mut on_progress = |p: &AiProgress| {
            let _ = progress.send(p.clone());
        };
        ai_resolve_conflicts_batch(
            repo_path.as_deref(),
            &file_path,
            file_header.as_deref(),
            &hunks,
            user_instruction.as_deref(),
            deep,
            &config,
            Some(&mut on_progress),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn ai_review_changes_cmd(
    repo_path: String,
    files: Vec<String>,
    skill_paths: Option<Vec<String>>,
    config: AiCommitConfig,
    progress: Channel<AiProgress>,
) -> Result<String, String> {
    let skills = skill_paths.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let mut on_progress = |p: &AiProgress| {
            let _ = progress.send(p.clone());
        };
        ai_review_changes(&repo_path, &files, &skills, &config, Some(&mut on_progress))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn check_pr_sync_status_cmd(
    repo_path: String,
    target_branch: String,
) -> Result<PrSyncStatus, String> {
    logger::info(
        "cmd",
        format!("check_pr_sync_status_cmd repo_path={repo_path} target={target_branch}"),
    );
    tauri::async_runtime::spawn_blocking(move || check_pr_sync_status(&repo_path, &target_branch))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn sync_pr_branch_cmd(
    repo_path: String,
    target_branch: String,
) -> Result<MergeResult, String> {
    logger::info(
        "cmd",
        format!("sync_pr_branch_cmd repo_path={repo_path} target={target_branch}"),
    );
    let res = tauri::async_runtime::spawn_blocking(move || sync_pr_branch(&repo_path, &target_branch))
        .await
        .map_err(|e| format!("Task join error: {e}"))?;
    if let Err(ref e) = res {
        logger::error("cmd", format!("sync_pr_branch_cmd failed: {e}"));
    }
    res
}

#[tauri::command]
async fn ai_generate_pr_cmd(
    repo_path: String,
    target_branch: String,
    pr_template: Option<String>,
    skill_paths: Option<Vec<String>>,
    config: AiCommitConfig,
    progress: Channel<AiProgress>,
) -> Result<String, String> {
    let skills = skill_paths.unwrap_or_default();
    logger::info(
        "cmd",
        format!(
            "ai_generate_pr_cmd repo_path={repo_path} target={target_branch} provider={} model={} skills={}",
            config.provider,
            config.model,
            skills.len()
        ),
    );
    let res = tauri::async_runtime::spawn_blocking(move || {
        let mut on_progress = |p: &AiProgress| {
            let _ = progress.send(p.clone());
        };
        ai_generate_pr(
            &repo_path,
            &target_branch,
            pr_template.as_deref(),
            &skills,
            &config,
            Some(&mut on_progress),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?;
    if let Err(ref e) = res {
        logger::error("cmd", format!("ai_generate_pr_cmd failed: {e}"));
    }
    res
}

#[tauri::command]
fn discover_skills_cmd(
    repo_path: Option<String>,
    extra_dirs: Option<Vec<String>>,
) -> Vec<SkillEntry> {
    let dirs = extra_dirs.unwrap_or_default();
    discover_skills(repo_path.as_deref(), &dirs)
}

#[tauri::command]
async fn detect_ai_clis_cmd() -> Result<Vec<DetectedCli>, String> {
    tauri::async_runtime::spawn_blocking(detect_local_ai_clis)
        .await
        .map_err(|e| format!("Task join error: {e}"))
}

#[tauri::command]
fn cancel_ai_cli_cmd() -> usize {
    cancel_active_ai_cli()
}

#[tauri::command]
async fn test_ai_connection_cmd(config: AiCommitConfig) -> Result<String, String> {
    logger::info(
        "cmd",
        format!("test_ai_connection_cmd provider={}", config.provider),
    );
    tauri::async_runtime::spawn_blocking(move || test_ai_connection(&config))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
fn open_create_pr_cmd(
    repo_path: String,
    target_branch: String,
    title: Option<String>,
    body: Option<String>,
) -> Result<String, String> {
    let url = build_create_pr_url(&repo_path, &target_branch, title.as_deref(), body.as_deref())?;
    open_external_url(&url);
    Ok(url)
}

#[tauri::command]
fn open_external_url_cmd(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http/https URLs are supported.".to_string());
    }
    open_external_url(trimmed);
    Ok(())
}

#[tauri::command]
async fn ai_submit_pr_via_skill_cmd(
    repo_path: String,
    target_branch: String,
    title: String,
    body: String,
    skill_path: String,
    config: AiCommitConfig,
    progress: Channel<AiProgress>,
) -> Result<SkillPrSubmitResult, String> {
    logger::info(
        "cmd",
        format!(
            "ai_submit_pr_via_skill_cmd repo_path={repo_path} target={target_branch} skill_path={skill_path}"
        ),
    );
    tauri::async_runtime::spawn_blocking(move || {
        let mut on_progress = |p: &AiProgress| {
            let _ = progress.send(p.clone());
        };
        ai_submit_pr_via_skill(
            &repo_path,
            &target_branch,
            &title,
            &body,
            &skill_path,
            &config,
            Some(&mut on_progress),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

fn resolve_shared_settings_path() -> Result<std::path::PathBuf, String> {
    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            return Ok(std::path::PathBuf::from(appdata)
                .join("gitmerged")
                .join("settings.json"));
        }
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        return Ok(std::path::PathBuf::from(home)
            .join(".config")
            .join("gitmerged")
            .join("settings.json"));
    }
    Err("Cannot determine user config directory.".to_string())
}

#[tauri::command]
fn load_ai_settings_file_cmd() -> Result<Option<String>, String> {
    let path = resolve_shared_settings_path()?;
    if !path.is_file() {
        return Ok(None);
    }
    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    Ok(Some(content))
}

#[tauri::command]
fn save_ai_settings_file_cmd(content: String) -> Result<String, String> {
    let path = resolve_shared_settings_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create {}: {e}", parent.display()))?;
    }
    let tmp_path = path.with_extension("json.tmp");
    std::fs::write(&tmp_path, content.as_bytes())
        .map_err(|e| format!("Failed to write {}: {e}", tmp_path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp_path, &path).or_else(|_| {
        // Fallback on Windows if rename over existing fails
        let _ = std::fs::remove_file(&path);
        std::fs::rename(&tmp_path, &path)
    })
    .map_err(|e| format!("Failed to replace {}: {e}", path.display()))?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
async fn run_skill_cmd(
    repo_path: String,
    skill_path: String,
    instruction: String,
    selected_files: Option<Vec<String>>,
    prompt_template: Option<String>,
    config: AiCommitConfig,
    progress: Channel<AiProgress>,
) -> Result<String, String> {
    let files = selected_files.unwrap_or_default();
    logger::info(
        "cmd",
        format!("run_skill_cmd skill_path={skill_path} repo_path={repo_path}"),
    );
    tauri::async_runtime::spawn_blocking(move || {
        let mut on_progress = |p: &AiProgress| {
            let _ = progress.send(p.clone());
        };
        run_skill(
            &repo_path,
            &skill_path,
            &instruction,
            &files,
            prompt_template.as_deref(),
            &config,
            Some(&mut on_progress),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn run_skill_in_terminal_cmd(
    repo_path: String,
    skill_path: String,
    instruction: String,
    selected_files: Option<Vec<String>>,
    prompt_template: Option<String>,
    config: AiCommitConfig,
) -> Result<String, String> {
    let files = selected_files.unwrap_or_default();
    logger::info(
        "cmd",
        format!("run_skill_in_terminal_cmd skill_path={skill_path} repo_path={repo_path}"),
    );
    tauri::async_runtime::spawn_blocking(move || {
        run_skill_in_terminal(
            &repo_path,
            &skill_path,
            &instruction,
            &files,
            prompt_template.as_deref(),
            &config,
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

fn open_external_url(url: &str) {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(url).spawn();

    #[cfg(target_os = "windows")]
    let _ = std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .spawn();

    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = std::process::Command::new("xdg-open").arg(url).spawn();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    logger::init();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            #[cfg(target_os = "windows")]
            {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.set_decorations(false);
                    let _ = win.set_shadow(true);
                    let _ = win.set_theme(Some(tauri::Theme::Dark));
                }
            }

            #[cfg(not(target_os = "windows"))]
            {
                let open_settings = MenuItem::with_id(
                    app,
                    "menu-open-settings",
                    "AI & Templates Settings...",
                    true,
                    Some("CmdOrCtrl+,"),
                )?;
                let toggle_sidebar =
                    MenuItem::with_id(app, "menu-toggle-sidebar", "Toggle Sidebar", true, Some("CmdOrCtrl+B"))?;
                let toggle_theme =
                    MenuItem::with_id(app, "menu-toggle-theme", "Toggle Light / Dark Theme", true, None::<&str>)?;
                let lang_zh =
                    MenuItem::with_id(app, "menu-lang-zh", "中文 (简体)", true, None::<&str>)?;
                let lang_en =
                    MenuItem::with_id(app, "menu-lang-en", "English", true, None::<&str>)?;
                let lang_menu = Submenu::with_items(app, "Language / 语言", true, &[&lang_zh, &lang_en])?;

                let view_menu = Submenu::with_items(
                    app,
                    "View",
                    true,
                    &[
                        &open_settings,
                        &PredefinedMenuItem::separator(app)?,
                        &toggle_sidebar,
                        &toggle_theme,
                        &PredefinedMenuItem::separator(app)?,
                        &lang_menu,
                    ],
                )?;

                let edit_menu = Submenu::with_items(
                    app,
                    "Edit",
                    true,
                    &[
                        &PredefinedMenuItem::undo(app, None)?,
                        &PredefinedMenuItem::redo(app, None)?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::cut(app, None)?,
                        &PredefinedMenuItem::copy(app, None)?,
                        &PredefinedMenuItem::paste(app, None)?,
                        &PredefinedMenuItem::select_all(app, None)?,
                    ],
                )?;

                let check_update_help = MenuItem::with_id(
                    app,
                    "menu-check-update-help",
                    "Check for Updates... / 检查更新",
                    true,
                    None::<&str>,
                )?;
                let open_github = MenuItem::with_id(
                    app,
                    "menu-open-github",
                    "GitHub / Support & Community",
                    true,
                    None::<&str>,
                )?;
                let help_menu = Submenu::with_items(
                    app,
                    "Help",
                    true,
                    &[&check_update_help, &PredefinedMenuItem::separator(app)?, &open_github],
                )?;

                #[cfg(target_os = "macos")]
                let check_update_app = MenuItem::with_id(
                    app,
                    "menu-check-update",
                    "Check for Updates... / 检查更新",
                    true,
                    None::<&str>,
                )?;

                #[cfg(target_os = "macos")]
                let app_menu = Submenu::with_items(
                    app,
                    "GitMerged",
                    true,
                    &[
                        &PredefinedMenuItem::about(app, None, None)?,
                        &check_update_app,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::services(app, None)?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::hide(app, None)?,
                        &PredefinedMenuItem::hide_others(app, None)?,
                        &PredefinedMenuItem::show_all(app, None)?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::quit(app, None)?,
                    ],
                )?;

                #[cfg(target_os = "macos")]
                let menu = Menu::with_items(app, &[&app_menu, &edit_menu, &view_menu, &help_menu])?;

                #[cfg(not(target_os = "macos"))]
                let menu = Menu::with_items(app, &[&edit_menu, &view_menu, &help_menu])?;

                app.set_menu(menu)?;
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            #[cfg(not(target_os = "windows"))]
            match event.id().as_ref() {
                "menu-open-settings" => {
                    let _ = app.emit("menu:open-settings", ());
                }
                "menu-toggle-sidebar" => {
                    let _ = app.emit("menu:toggle-sidebar", ());
                }
                "menu-toggle-theme" => {
                    let _ = app.emit("menu:toggle-theme", ());
                }
                "menu-lang-zh" => {
                    let _ = app.emit("menu:set-locale", "zh-CN");
                }
                "menu-lang-en" => {
                    let _ = app.emit("menu:set-locale", "en");
                }
                "menu-check-update" | "menu-check-update-help" => {
                    let _ = app.emit("menu:check-update", ());
                }
                "menu-open-github" => {
                    open_external_url("https://github.com/destinym/gitmerged");
                }
                _ => {}
            }
            #[cfg(target_os = "windows")]
            let _ = (app, event);
        })
        .invoke_handler(tauri::generate_handler![
            get_logs_cmd,
            clear_logs_cmd,
            open_repo,
            refresh_repo,
            repo_changes_counts_cmd,
            fetch_repo_cmd,
            pull_branch_cmd,
            push_branch_cmd,
            create_branch_cmd,
            checkout_branch_cmd,
            git_log,
            commit_files,
            commit_file_diff,
            branch_compare,
            branch_file_diff,
            merge_branch_cmd,
            complete_merge_cmd,
            abort_merge_cmd,
            working_changes,
            working_file_diff,
            commit_changes_cmd,
            last_commit_message,
            discard_file_cmd,
            delete_branch_cmd,
            rename_branch_cmd,
            stash_list,
            stash_save_cmd,
            stash_apply_cmd,
            stash_drop_cmd,
            tag_list,
            create_tag_cmd,
            delete_tag_cmd,
            push_tag_cmd,
            commits_compare,
            commits_file_diff,
            cherry_pick_cmd,
            revert_commit_cmd,
            reset_commit_cmd,
            rebase_branch_cmd,
            continue_rebase_cmd,
            abort_rebase_cmd,
            interactive_rebase_cmd,
            load_conflict_file,
            save_resolved_file,
            revert_working_hunk_cmd,
            file_history_cmd,
            file_blame_cmd,
            reflog_list_cmd,
            worktree_list_cmd,
            worktree_remove_cmd,
            worktree_prune_cmd,
            notify_task_complete_cmd,
            set_dock_badge_cmd,
            generate_ai_commit_cmd,
            ai_resolve_conflict_cmd,
            ai_resolve_conflicts_batch_cmd,
            ai_review_changes_cmd,
            check_pr_sync_status_cmd,
            sync_pr_branch_cmd,
            ai_generate_pr_cmd,
            ai_submit_pr_via_skill_cmd,
            discover_skills_cmd,
            detect_ai_clis_cmd,
            cancel_ai_cli_cmd,
            test_ai_connection_cmd,
            open_create_pr_cmd,
            open_external_url_cmd,
            load_ai_settings_file_cmd,
            save_ai_settings_file_cmd,
            run_skill_cmd,
            run_skill_in_terminal_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error while running GitMerged");
}
