import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  FolderOpen,
  RefreshCw,
  FileWarning,
  GitBranch,
  GitMerge,
  GitCompareArrows,
  GitCommitHorizontal,
  CloudDownload,
  ArrowDownToLine,
  CheckCircle2,
  XCircle,
  Search,
  Copy,
} from "lucide-react";
import type { BranchEntry, MergeResult, RepoInfo, ThreeWayMergeData } from "./types";
import { MergeWorkspace } from "./components/MergeWorkspace";
import { GitLogView } from "./components/GitLogView";
import { BranchCompareView } from "./components/BranchCompareView";
import { BranchTree } from "./components/BranchTree";

type ActiveTab = "log" | "compare" | "merge";

export function App() {
  const [repo, setRepo] = useState<RepoInfo | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>("log");
  const [compareBranch, setCompareBranch] = useState<string | null>(null);
  const [selectedConflict, setSelectedConflict] = useState<string | null>(null);
  const [mergeData, setMergeData] = useState<ThreeWayMergeData | null>(null);

  const [branchQuery, setBranchQuery] = useState("");
  const [fetching, setFetching] = useState(false);
  const [pullingTarget, setPullingTarget] = useState<string | null>(null);
  const [mergingTarget, setMergingTarget] = useState<string | null>(null);
  const [completingMerge, setCompletingMerge] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    branch: BranchEntry;
  } | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [contextMenu]);

  const bumpRefresh = () => setRefreshToken((n) => n + 1);

  const handleOpenRepo = async () => {
    setError(null);
    setNotice(null);
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "Select Git Repository",
      });
      if (!picked || typeof picked !== "string") return;

      const info = await invoke<RepoInfo>("open_repo", { repoPath: picked });
      setRepo(info);
      setCompareBranch(null);
      setMergeData(null);
      setSelectedConflict(null);
      bumpRefresh();

      if (info.conflicts.length > 0) {
        await selectConflictFile(info.path, info.conflicts[0].path);
      } else {
        setActiveTab("log");
      }
    } catch (e) {
      setError(String(e));
    }
  };

  const handleRefresh = async () => {
    if (!repo) return;
    setError(null);
    try {
      const info = await invoke<RepoInfo>("refresh_repo", { repoPath: repo.path });
      setRepo(info);
      bumpRefresh();
    } catch (e) {
      setError(String(e));
    }
  };

  const handleFetch = async () => {
    if (!repo) return;
    setError(null);
    setNotice(null);
    setFetching(true);
    try {
      const info = await invoke<RepoInfo>("fetch_repo_cmd", { repoPath: repo.path });
      setRepo(info);
      bumpRefresh();
      setNotice("Fetched latest remote branches.");
    } catch (e) {
      setError(String(e));
    } finally {
      setFetching(false);
    }
  };

  const handlePullBranch = async (branchName?: string) => {
    if (!repo) return;
    const target = branchName ?? repo.branch;
    setError(null);
    setNotice(null);
    setPullingTarget(target);
    try {
      const result = await invoke<MergeResult>("pull_branch_cmd", {
        repoPath: repo.path,
        branch: branchName ?? null,
      });
      setRepo(result.repo);
      bumpRefresh();

      if (result.status === "conflicts") {
        setNotice(result.message);
        if (result.repo.conflicts.length > 0) {
          await selectConflictFile(result.repo.path, result.repo.conflicts[0].path);
        }
      } else {
        setNotice(result.message);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setPullingTarget(null);
    }
  };

  const selectConflictFile = async (repoPath: string, filePath: string) => {
    setError(null);
    try {
      const data = await invoke<ThreeWayMergeData>("load_conflict_file", {
        repoPath,
        filePath,
      });
      setSelectedConflict(filePath);
      setMergeData(data);
      setActiveTab("merge");
    } catch (e) {
      setError(String(e));
    }
  };

  const handleCompareBranch = (branchName: string) => {
    setError(null);
    setNotice(null);
    setCompareBranch(branchName);
    setActiveTab("compare");
  };

  const handleMergeBranch = async (branchName: string) => {
    if (!repo) return;
    setError(null);
    setNotice(null);
    setMergingTarget(branchName);
    try {
      const result = await invoke<MergeResult>("merge_branch_cmd", {
        repoPath: repo.path,
        targetBranch: branchName,
      });
      setRepo(result.repo);
      bumpRefresh();

      if (result.status === "conflicts") {
        setNotice(result.message);
        if (result.repo.conflicts.length > 0) {
          await selectConflictFile(result.repo.path, result.repo.conflicts[0].path);
        }
      } else {
        setNotice(result.message);
        setActiveTab("log");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setMergingTarget(null);
    }
  };

  const handleCompleteMerge = async () => {
    if (!repo) return;
    setError(null);
    setNotice(null);
    setCompletingMerge(true);
    try {
      const info = await invoke<RepoInfo>("complete_merge_cmd", {
        repoPath: repo.path,
        message: null,
      });
      setRepo(info);
      setSelectedConflict(null);
      setMergeData(null);
      setActiveTab("log");
      bumpRefresh();
      setNotice("Merge commit completed.");
    } catch (e) {
      setError(String(e));
    } finally {
      setCompletingMerge(false);
    }
  };

  const handleAbortMerge = async () => {
    if (!repo) return;
    setError(null);
    setNotice(null);
    try {
      const info = await invoke<RepoInfo>("abort_merge_cmd", { repoPath: repo.path });
      setRepo(info);
      setSelectedConflict(null);
      setMergeData(null);
      setActiveTab("log");
      bumpRefresh();
      setNotice("Merge aborted.");
    } catch (e) {
      setError(String(e));
    }
  };

  const handleSaveConflict = async (content: string, stage: boolean) => {
    if (!repo || !selectedConflict) return;
    await invoke("save_resolved_file", {
      repoPath: repo.path,
      filePath: selectedConflict,
      content,
      stage,
    });
    const info = await invoke<RepoInfo>("refresh_repo", { repoPath: repo.path });
    setRepo(info);
    bumpRefresh();

    if (info.conflicts.length > 0) {
      const stillExists = info.conflicts.some((c) => c.path === selectedConflict);
      if (!stillExists) {
        await selectConflictFile(info.path, info.conflicts[0].path);
      }
    } else {
      setSelectedConflict(null);
      setMergeData(null);
      setNotice("All conflicts resolved. Click 'Complete Merge' to finish.");
    }
  };

  const openBranchMenu = (branch: BranchEntry, anchor: { x: number; y: number }) => {
    const menuWidth = 260;
    const menuHeight = 190;
    const x = Math.min(anchor.x, window.innerWidth - menuWidth - 8);
    const y = Math.min(anchor.y, window.innerHeight - menuHeight - 8);
    setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), branch });
  };

  const activeBusyText = pullingTarget
    ? `Pulling '${pullingTarget}'...`
    : fetching
      ? "Fetching remotes..."
      : mergingTarget
        ? `Merging '${mergingTarget}'...`
        : completingMerge
          ? "Completing merge commit..."
          : null;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <svg
            className="brand-logo"
            width="20"
            height="20"
            viewBox="0 0 1024 1024"
            aria-hidden="true"
          >
            <rect x="48" y="48" width="928" height="928" rx="210" fill="#1e2027" stroke="#3d424d" strokeWidth="36" />
            <path d="M 320 300 C 320 450, 512 425, 512 550" fill="none" stroke="#5b9cff" strokeWidth="74" strokeLinecap="round" />
            <path d="M 704 300 C 704 450, 512 425, 512 550" fill="none" stroke="#5dd677" strokeWidth="74" strokeLinecap="round" />
            <path d="M 512 520 L 512 730" fill="none" stroke="#a87dff" strokeWidth="74" strokeLinecap="round" />
            <circle cx="320" cy="300" r="88" fill="#5b9cff" />
            <circle cx="320" cy="300" r="38" fill="#1e2027" />
            <circle cx="704" cy="300" r="88" fill="#5dd677" />
            <circle cx="704" cy="300" r="38" fill="#1e2027" />
            <circle cx="512" cy="730" r="94" fill="#a87dff" />
            <circle cx="512" cy="730" r="40" fill="#1e2027" />
          </svg>
          <span className="brand-name">GitMerged</span>
        </div>

        <div className="sidebar-actions">
          <button className="btn btn-primary btn-full" onClick={handleOpenRepo}>
            <FolderOpen size={14} /> Open Repository
          </button>
        </div>

        {repo && (
          <div
            className={`repo-meta clickable ${activeTab === "log" ? "active" : ""}`}
            onClick={() => setActiveTab("log")}
            title="Click to view Git Log"
          >
            <div className="repo-header">
              <span className="repo-path" title={repo.path}>
                {repo.path.split("/").pop()}
              </span>
              <div className="repo-header-btns" onClick={(e) => e.stopPropagation()}>
                <button
                  className="icon-btn"
                  onClick={() => handlePullBranch()}
                  disabled={pullingTarget !== null || repo.isMerging}
                  title={`git pull (${repo.branch})`}
                >
                  <ArrowDownToLine size={13} className={pullingTarget ? "spin" : ""} />
                </button>
                <button
                  className="icon-btn"
                  onClick={handleFetch}
                  disabled={fetching}
                  title="git fetch --all --prune"
                >
                  <CloudDownload size={13} className={fetching ? "spin" : ""} />
                </button>
                <button className="icon-btn" onClick={handleRefresh} title="Refresh repository">
                  <RefreshCw size={13} />
                </button>
              </div>
            </div>
            <div className="repo-branch">
              <GitBranch size={12} /> {repo.branch}
            </div>
          </div>
        )}

        {repo?.isMerging && (
          <div className="merging-banner">
            <div className="merging-banner-title">
              <GitMerge size={13} />
              {repo.conflicts.length > 0
                ? `Merging · ${repo.conflicts.length} conflict(s)`
                : "Merging · Ready to commit"}
            </div>
            <div className="merging-banner-actions">
              <button
                className="btn btn-primary btn-sm"
                disabled={repo.conflicts.length > 0 || completingMerge}
                onClick={handleCompleteMerge}
              >
                <CheckCircle2 size={12} />
                {completingMerge ? "Committing..." : "Complete Merge"}
              </button>
              <button className="btn btn-danger btn-sm" onClick={handleAbortMerge}>
                <XCircle size={12} /> Abort
              </button>
            </div>
          </div>
        )}

        {repo && repo.conflicts.length > 0 && (
          <div className="conflict-section">
            <div className="section-label">Conflicted Files ({repo.conflicts.length})</div>
            <div className="conflict-list">
              {repo.conflicts.map((item) => (
                <button
                  key={item.path}
                  className={`conflict-item ${
                    activeTab === "merge" && selectedConflict === item.path ? "active" : ""
                  }`}
                  onClick={() => selectConflictFile(repo.path, item.path)}
                  title={item.path}
                >
                  <FileWarning size={13} className="conflict-icon" />
                  <span className="conflict-path">{item.path}</span>
                  <span className="conflict-code">{item.status}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {repo && (
          <div className="branch-section">
            <div className="branch-search">
              <Search size={12} />
              <input
                type="text"
                placeholder="Filter branches (master, release...)"
                value={branchQuery}
                onChange={(e) => setBranchQuery(e.target.value)}
              />
            </div>

            <div
              className="branch-scroll"
              onScroll={() => {
                if (contextMenu) setContextMenu(null);
              }}
            >
              <BranchTree
                branches={repo.branches}
                searchQuery={branchQuery}
                activeCompareBranch={activeTab === "compare" ? compareBranch : null}
                menuBranchName={contextMenu?.branch.name ?? null}
                onOpenBranchMenu={openBranchMenu}
              />
            </div>
          </div>
        )}

        {notice && <div className="notice-box">{notice}</div>}
        {error && <div className="error-box">{error}</div>}
      </aside>

      <main className="main-area">
        {(activeBusyText || notice || error) && (
          <div className="toast-stack">
            {activeBusyText && (
              <div className="toast-item toast-busy">
                <RefreshCw size={13} className="spin" />
                <span>{activeBusyText}</span>
              </div>
            )}
            {notice && !activeBusyText && (
              <div className="toast-item toast-ok">
                <CheckCircle2 size={13} />
                <span>{notice}</span>
                <button className="toast-close" onClick={() => setNotice(null)}>
                  ×
                </button>
              </div>
            )}
            {error && (
              <div className="toast-item toast-err">
                <XCircle size={13} />
                <span>{error}</span>
                <button className="toast-close" onClick={() => setError(null)}>
                  ×
                </button>
              </div>
            )}
          </div>
        )}
        {!repo ? (
          <div className="welcome-screen">
            <h1>GitMerged</h1>
            <p>Lightweight JetBrains-style Git Log, Branch Compare & 3-Way Merge tool.</p>
            <div className="welcome-actions">
              <button className="btn btn-primary" onClick={handleOpenRepo}>
                <FolderOpen size={15} /> Open Git Repository
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="top-tabs">
              <button
                className={`top-tab ${activeTab === "log" ? "active" : ""}`}
                onClick={() => setActiveTab("log")}
              >
                <GitCommitHorizontal size={14} /> Git Log
              </button>
              {compareBranch && (
                <button
                  className={`top-tab ${activeTab === "compare" ? "active" : ""}`}
                  onClick={() => setActiveTab("compare")}
                >
                  <GitCompareArrows size={14} /> Compare: {compareBranch}
                </button>
              )}
              {mergeData && (
                <button
                  className={`top-tab ${activeTab === "merge" ? "active" : ""}`}
                  onClick={() => setActiveTab("merge")}
                >
                  <GitMerge size={14} /> 3-Way Merge: {mergeData.filePath.split("/").pop()}
                </button>
              )}
            </div>

            <div className="tab-body">
              {activeTab === "log" && (
                <GitLogView
                  repoPath={repo.path}
                  branches={repo.branches}
                  refreshToken={refreshToken}
                />
              )}

              {activeTab === "compare" && compareBranch && (
                <BranchCompareView
                  repoPath={repo.path}
                  targetBranch={compareBranch}
                  isMerging={repo.isMerging}
                  mergingTarget={mergingTarget}
                  refreshToken={refreshToken}
                  onMerge={handleMergeBranch}
                />
              )}

              {activeTab === "merge" && mergeData && (
                <MergeWorkspace data={mergeData} onSave={handleSaveConflict} />
              )}
            </div>
          </>
        )}
      </main>

      {contextMenu && repo && (
        <div
          className="context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="context-menu-header" title={contextMenu.branch.name}>
            <GitBranch size={12} />
            <span>{contextMenu.branch.name}</span>
          </div>

          {!contextMenu.branch.isRemote && (
            <button
              className="context-menu-item"
              disabled={repo.isMerging || pullingTarget !== null}
              onClick={() => {
                const target = contextMenu.branch.name;
                setContextMenu(null);
                void handlePullBranch(target);
              }}
            >
              <ArrowDownToLine size={13} />
              <span>
                {contextMenu.branch.isCurrent
                  ? `Pull '${contextMenu.branch.name}'`
                  : `Pull / Update '${contextMenu.branch.name}'`}
              </span>
            </button>
          )}

          {!contextMenu.branch.isCurrent && (
            <>
              <button
                className="context-menu-item primary"
                disabled={repo.isMerging || mergingTarget === contextMenu.branch.name}
                onClick={() => {
                  const target = contextMenu.branch.name;
                  setContextMenu(null);
                  void handleMergeBranch(target);
                }}
              >
                <GitMerge size={13} />
                <span>
                  Merge '{contextMenu.branch.name}' into '{repo.branch}'
                </span>
              </button>

              <button
                className="context-menu-item"
                onClick={() => {
                  const target = contextMenu.branch.name;
                  setContextMenu(null);
                  handleCompareBranch(target);
                }}
              >
                <GitCompareArrows size={13} />
                <span>Compare with '{repo.branch}'</span>
              </button>

              <div className="context-menu-sep" />
            </>
          )}

          <button
            className="context-menu-item"
            onClick={() => {
              const name = contextMenu.branch.name;
              setContextMenu(null);
              navigator.clipboard?.writeText(name).catch(() => {});
              setNotice(`Copied branch name: ${name}`);
            }}
          >
            <Copy size={13} />
            <span>Copy Branch Name</span>
          </button>
        </div>
      )}
    </div>
  );
}

export default App;
