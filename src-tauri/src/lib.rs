mod diff3;
mod git;
mod logger;

use serde::Serialize;

use diff3::{compute_three_way, ThreeWayMergeData, TwoWayDiffData};
use git::{
    abort_merge, abort_rebase, checkout_branch, cherry_pick_commit, commit_changes,
    compare_branches, compare_commits, complete_merge, continue_rebase, create_branch, create_tag,
    delete_branch, delete_tag, discard_file_changes, fetch_repo, get_branch_file_diff,
    get_commit_file_diff, get_commit_files, get_commits_file_diff, get_git_log,
    get_last_commit_message, get_working_file_diff, inspect_repo, list_stashes, list_tags,
    list_working_changes, merge_branch, pull_branch, push_current_branch, read_three_stages,
    rebase_branch, rename_branch, reset_to_commit, revert_commit, run_interactive_rebase,
    save_and_stage, stash_apply, stash_drop, stash_save, BranchCompareData, ChangedFile,
    CommitEntry, CommitResult, MergeResult, RebasePlanItem, RepoInfo, StashEntry, TagEntry,
    WorkingChangeEntry,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LogsPayload {
    path: String,
    lines: Vec<String>,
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
async fn push_branch_cmd(repo_path: String) -> Result<CommitResult, String> {
    logger::info("cmd", format!("push_branch_cmd repo_path={repo_path}"));
    let res = tauri::async_runtime::spawn_blocking(move || push_current_branch(&repo_path))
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    logger::init();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_logs_cmd,
            clear_logs_cmd,
            open_repo,
            refresh_repo,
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running GitMerged");
}
