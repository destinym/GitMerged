mod diff3;
mod git;

use diff3::{compute_three_way, ThreeWayMergeData, TwoWayDiffData};
use git::{
    abort_merge, commit_changes, compare_branches, complete_merge, discard_file_changes,
    fetch_repo, get_branch_file_diff, get_commit_file_diff, get_commit_files, get_git_log,
    get_working_file_diff, inspect_repo, list_working_changes, merge_branch, pull_branch,
    push_current_branch, read_three_stages, save_and_stage, BranchCompareData, ChangedFile,
    CommitEntry, CommitResult, MergeResult, RepoInfo, WorkingChangeEntry,
};

#[tauri::command]
fn open_repo(repo_path: String) -> Result<RepoInfo, String> {
    inspect_repo(&repo_path)
}

#[tauri::command]
fn refresh_repo(repo_path: String) -> Result<RepoInfo, String> {
    inspect_repo(&repo_path)
}

#[tauri::command]
async fn fetch_repo_cmd(repo_path: String) -> Result<RepoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || fetch_repo(&repo_path))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn push_branch_cmd(repo_path: String) -> Result<CommitResult, String> {
    tauri::async_runtime::spawn_blocking(move || push_current_branch(&repo_path))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn pull_branch_cmd(
    repo_path: String,
    branch: Option<String>,
) -> Result<MergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || pull_branch(&repo_path, branch.as_deref()))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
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
) -> Result<CommitResult, String> {
    tauri::async_runtime::spawn_blocking(move || commit_changes(&repo_path, &files, &message, push))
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
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            open_repo,
            refresh_repo,
            fetch_repo_cmd,
            pull_branch_cmd,
            push_branch_cmd,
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
            discard_file_cmd,
            load_conflict_file,
            save_resolved_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running GitMerged");
}
