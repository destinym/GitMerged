import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  Search,
  RefreshCw,
  GitCompareArrows,
  RotateCcw,
  GitPullRequestArrow,
  ListOrdered,
  FolderTree,
  List,
  History,
  X,
} from "lucide-react";
import { buildBranchTree, type TreeNode as BranchTreeNode } from "./BranchTree";
import { storeGet, storeSet } from "../store";
import type {
  BranchEntry,
  ChangedFile,
  CommitEntry,
  MergeResult,
  RebasePlanItem,
  RepoInfo,
  TwoWayDiffData,
} from "../types";
import { DiffViewer } from "./DiffViewer";
import {
  FileChangeList,
  loadFileViewMode,
  saveFileViewMode,
  type FileViewMode,
} from "./FileChangeList";
import { FileHistoryModal } from "./FileHistoryModal";
import { ReflogModal } from "./ReflogModal";
import { InteractiveRebaseModal } from "./InteractiveRebaseModal";
import { ResizeHandle, usePersistedSize } from "./ResizeHandle";
import { useI18n } from "../i18n";

interface GitLogViewProps {
  repoPath: string;
  branches: BranchEntry[];
  refreshToken: number;
  disabled: boolean;
  onRepoUpdated: (repo: RepoInfo, notice?: string) => void;
  onMergeResult: (result: MergeResult) => Promise<void>;
  onError: (err: string) => void;
}

const LANE_COLORS = ["#3574f0", "#499c54", "#9b6dff", "#e5a54b", "#e05561", "#38b2ac"];

interface GraphRow {
  lane: number;
  color: string;
  activeLanes: number[];
  maxLane: number;
}

function computeGraphRows(commits: CommitEntry[]): GraphRow[] {
  const lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];

  for (const c of commits) {
    let lane = lanes.indexOf(c.hash);
    if (lane === -1) {
      const emptySlot = lanes.indexOf(null);
      if (emptySlot !== -1) {
        lane = emptySlot;
        lanes[lane] = c.hash;
      } else {
        lane = lanes.length;
        lanes.push(c.hash);
      }
    }

    const activeLanes: number[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] !== null) activeLanes.push(i);
    }

    if (c.parents.length === 0) {
      lanes[lane] = null;
    } else {
      lanes[lane] = c.parents[0];
      for (let p = 1; p < c.parents.length; p++) {
        const parentHash = c.parents[p];
        if (!lanes.includes(parentHash)) {
          const emptySlot = lanes.indexOf(null);
          if (emptySlot !== -1) {
            lanes[emptySlot] = parentHash;
          } else if (lanes.length < 8) {
            lanes.push(parentHash);
          }
        }
      }
    }

    const seen = new Set<string>();
    for (let i = 0; i < lanes.length; i++) {
      const h = lanes[i];
      if (!h) continue;
      if (seen.has(h)) {
        lanes[i] = null;
      } else {
        seen.add(h);
      }
    }

    rows.push({
      lane,
      color: LANE_COLORS[lane % LANE_COLORS.length],
      activeLanes,
      maxLane: Math.max(lane, ...activeLanes, 0),
    });
  }

  return rows;
}

function classifyRef(refText: string): "head" | "remote" | "tag" | "local" {
  if (refText.startsWith("HEAD ->") || refText === "HEAD") return "head";
  if (refText.startsWith("tag:")) return "tag";
  if (refText.includes("/")) return "remote";
  return "local";
}

const LOG_BRANCH_SCOPE_KEY = "gitmerged.log.branchScope";
const SCOPE_HEAD = "__head__";
const SCOPE_LOCAL = "__local__";
const SCOPE_ALL = "__all__";

function loadDefaultBranchScope(): string {
  const saved = storeGet(LOG_BRANCH_SCOPE_KEY);
  if (saved === SCOPE_HEAD || saved === SCOPE_LOCAL || saved === SCOPE_ALL) {
    return saved;
  }
  return SCOPE_HEAD;
}

export function GitLogView({
  repoPath,
  branches,
  refreshToken,
  disabled,
  onRepoUpdated,
  onMergeResult,
  onError,
}: GitLogViewProps) {
  const { t } = useI18n();
  const [logTopHeight, setLogTopHeight] = usePersistedSize(
    "gitmerged.layout.logTopHeight",
    260,
    120,
    680
  );
  const [filesWidth, setFilesWidth] = usePersistedSize(
    "gitmerged.layout.logFilesWidth",
    260,
    180,
    520
  );
  const [fileViewMode, setFileViewMode] = useState<FileViewMode>(loadFileViewMode);
  const [historyFile, setHistoryFile] = useState<string | null>(null);
  const [reflogOpen, setReflogOpen] = useState(false);
  const toggleFileViewMode = () => {
    setFileViewMode((prev) => {
      const next: FileViewMode = prev === "tree" ? "flat" : "tree";
      saveFileViewMode(next);
      return next;
    });
  };
  const [branchFilter, setBranchFilter] = useState<string>(loadDefaultBranchScope);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branchSearch, setBranchSearch] = useState("");
  const [localGroupOpen, setLocalGroupOpen] = useState(true);
  const [remoteGroupOpen, setRemoteGroupOpen] = useState(false);
  const [openBranchFolders, setOpenBranchFolders] = useState<Set<string>>(() => new Set());
  const branchMenuRef = useRef<HTMLDivElement | null>(null);
  const branchSearchRef = useRef<HTMLInputElement | null>(null);
  const [authorFilter, setAuthorFilter] = useState<string>("");

  const toggleBranchFolder = (key: string) => {
    setOpenBranchFolders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectBranchFilter = (next: string) => {
    setBranchFilter(next);
    setBranchMenuOpen(false);
    setBranchSearch("");
    if (next === SCOPE_HEAD || next === SCOPE_LOCAL || next === SCOPE_ALL) {
      storeSet(LOG_BRANCH_SCOPE_KEY, next);
    }
  };

  useEffect(() => {
    if (!branchMenuOpen) return;
    window.requestAnimationFrame(() => branchSearchRef.current?.focus());
    const onDocClick = (e: MouseEvent) => {
      if (branchMenuRef.current && !branchMenuRef.current.contains(e.target as Node)) {
        setBranchMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setBranchMenuOpen(false);
    };
    window.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [branchMenuOpen]);

  const currentBranchName = useMemo(
    () => branches.find((b) => b.isCurrent)?.name ?? "HEAD",
    [branches]
  );
  const localBranches = useMemo(
    () =>
      branches
        .filter((b) => !b.isRemote)
        .sort((a, b) => (a.isCurrent === b.isCurrent ? a.name.localeCompare(b.name) : a.isCurrent ? -1 : 1)),
    [branches]
  );
  const remoteBranches = useMemo(
    () => branches.filter((b) => b.isRemote).sort((a, b) => a.name.localeCompare(b.name)),
    [branches]
  );
  const trimmedBranchSearch = branchSearch.trim().toLowerCase();
  const filteredLocalBranches = useMemo(
    () =>
      trimmedBranchSearch
        ? localBranches.filter((b) => b.name.toLowerCase().includes(trimmedBranchSearch))
        : localBranches,
    [localBranches, trimmedBranchSearch]
  );
  const filteredRemoteBranches = useMemo(
    () =>
      trimmedBranchSearch
        ? remoteBranches.filter((b) => b.name.toLowerCase().includes(trimmedBranchSearch))
        : remoteBranches,
    [remoteBranches, trimmedBranchSearch]
  );
  const localBranchTree = useMemo(
    () => buildBranchTree(filteredLocalBranches, "log-local"),
    [filteredLocalBranches]
  );
  const remoteBranchTreeRaw = useMemo(
    () => buildBranchTree(filteredRemoteBranches, "log-remote"),
    [filteredRemoteBranches]
  );
  // If all remote branches live under a single remote (e.g. `origin`), unwrap that
  // redundant top-level folder so expanding "远端分支" shows branches/folders in 1 click.
  const singleRemoteName =
    remoteBranchTreeRaw.length === 1 && remoteBranchTreeRaw[0].type === "folder"
      ? remoteBranchTreeRaw[0].name
      : null;
  const remoteBranchTree = singleRemoteName
    ? (remoteBranchTreeRaw[0] as Extract<BranchTreeNode, { type: "folder" }>).children
    : remoteBranchTreeRaw;

  const renderBranchTreeNodes = (nodes: BranchTreeNode[], depth: number): ReactNode =>
    nodes.map((node) => {
      if (node.type === "folder") {
        const isOpen = Boolean(trimmedBranchSearch) || openBranchFolders.has(node.key);
        return (
          <div key={node.key}>
            <button
              type="button"
              className="log-branch-item log-branch-folder"
              style={{ paddingLeft: `${12 + depth * 14}px` }}
              onClick={() => toggleBranchFolder(node.key)}
            >
              <span className="log-branch-chevron">
                {isOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              </span>
              {isOpen ? (
                <FolderOpen size={12} className="icon-folder" />
              ) : (
                <Folder size={12} className="icon-folder" />
              )}
              <span className="log-branch-item-name" title={node.name}>
                {node.name}
              </span>
              <span className="log-branch-item-meta">{node.branchCount}</span>
            </button>
            {isOpen && renderBranchTreeNodes(node.children, depth + 1)}
          </div>
        );
      }
      const b = node.branch;
      const isSelected = branchFilter === b.name;
      return (
        <button
          key={b.name}
          type="button"
          className={`log-branch-item ${isSelected ? "is-active" : ""}`}
          style={{ paddingLeft: `${12 + depth * 14}px` }}
          onClick={() => selectBranchFilter(b.name)}
        >
          <span className="log-branch-chevron" />
          <GitBranch size={12} className={b.isCurrent ? "icon-accent" : "muted-icon"} />
          <span className="log-branch-item-name" title={b.name}>
            {node.name}
          </span>
          {b.isCurrent && <span className="log-branch-head-tag">HEAD</span>}
          {isSelected && <Check size={12} className="icon-accent" />}
        </button>
      );
    });
  const activeBranchLabel = useMemo(() => {
    if (branchFilter === SCOPE_HEAD) {
      return `${t("log.currentBranchScope")} (${currentBranchName})`;
    }
    if (branchFilter === SCOPE_LOCAL) return t("log.localBranchesScope");
    if (branchFilter === SCOPE_ALL || !branchFilter) return t("log.allBranches");
    return branchFilter;
  }, [branchFilter, currentBranchName, t]);
  const [searchQuery, setSearchQuery] = useState("");
  const [commits, setCommits] = useState<CommitEntry[]>([]);
  const [loadingLog, setLoadingLog] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);

  const [selectedCommit, setSelectedCommit] = useState<CommitEntry | null>(null);
  const [compareBaseCommit, setCompareBaseCommit] = useState<CommitEntry | null>(null);
  const [files, setFiles] = useState<ChangedFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [selectedFile, setSelectedFile] = useState<ChangedFile | null>(null);
  const [diffData, setDiffData] = useState<TwoWayDiffData | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  const [rebaseModal, setRebaseModal] = useState<{
    baseCommit: CommitEntry;
    commitsToRebase: CommitEntry[];
  } | null>(null);
  const [runningRebase, setRunningRebase] = useState(false);

  const loadLog = async () => {
    setLoadingLog(true);
    setLogError(null);
    try {
      const list = await invoke<CommitEntry[]>("git_log", {
        repoPath,
        branch: branchFilter || null,
        limit: 250,
      });
      setCommits(list);
      if (list.length > 0) {
        setSelectedCommit((prev) =>
          prev && list.some((c) => c.hash === prev.hash) ? prev : list[0]
        );
      } else {
        setSelectedCommit(null);
      }
    } catch (e) {
      setLogError(String(e));
    } finally {
      setLoadingLog(false);
    }
  };

  useEffect(() => {
    void loadLog();
  }, [repoPath, branchFilter, refreshToken]);

  const isComparingTwoCommits =
    compareBaseCommit !== null &&
    selectedCommit !== null &&
    compareBaseCommit.hash !== selectedCommit.hash;

  useEffect(() => {
    if (!selectedCommit) {
      setFiles([]);
      setSelectedFile(null);
      setDiffData(null);
      return;
    }

    let cancelled = false;
    setLoadingFiles(true);
    setFiles([]);
    setSelectedFile(null);
    setDiffData(null);

    const req = isComparingTwoCommits
      ? invoke<ChangedFile[]>("commits_compare", {
          repoPath,
          baseHash: compareBaseCommit!.hash,
          targetHash: selectedCommit.hash,
        })
      : invoke<ChangedFile[]>("commit_files", {
          repoPath,
          commitHash: selectedCommit.hash,
        });

    req
      .then((list) => {
        if (cancelled) return;
        setLogError(null);
        setFiles(list);
        if (list.length > 0) {
          setSelectedFile(list[0]);
        }
      })
      .catch((e) => {
        if (!cancelled) setLogError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoadingFiles(false);
      });

    return () => {
      cancelled = true;
    };
  }, [repoPath, selectedCommit, compareBaseCommit, isComparingTwoCommits]);

  useEffect(() => {
    if (!selectedCommit || !selectedFile) {
      setDiffData(null);
      return;
    }

    let cancelled = false;
    setLoadingDiff(true);

    const req = isComparingTwoCommits
      ? invoke<TwoWayDiffData>("commits_file_diff", {
          repoPath,
          baseHash: compareBaseCommit!.hash,
          targetHash: selectedCommit.hash,
          filePath: selectedFile.path,
          oldPath: selectedFile.oldPath ?? null,
        })
      : invoke<TwoWayDiffData>("commit_file_diff", {
          repoPath,
          commitHash: selectedCommit.hash,
          filePath: selectedFile.path,
          oldPath: selectedFile.oldPath ?? null,
        });

    req
      .then((data) => {
        if (!cancelled) setDiffData(data);
      })
      .catch((e) => {
        if (!cancelled) setLogError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoadingDiff(false);
      });

    return () => {
      cancelled = true;
    };
  }, [repoPath, selectedCommit, selectedFile, compareBaseCommit, isComparingTwoCommits]);

  const authors = useMemo(() => {
    const set = new Set<string>();
    for (const c of commits) set.add(c.author);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [commits]);

  const filteredCommits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return commits.filter((c) => {
      if (authorFilter && c.author !== authorFilter) return false;
      if (!q) return true;
      return (
        c.subject.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q) ||
        c.shortHash.toLowerCase().includes(q) ||
        c.refs.some((r) => r.toLowerCase().includes(q))
      );
    });
  }, [commits, searchQuery, authorFilter]);

  const graphRows = useMemo(() => computeGraphRows(filteredCommits), [filteredCommits]);

  const handleCherryPick = async (c: CommitEntry) => {
    try {
      const res = await invoke<MergeResult>("cherry_pick_cmd", {
        repoPath,
        commitHash: c.hash,
      });
      await onMergeResult(res);
    } catch (e) {
      onError(String(e));
    }
  };

  const handleRevert = async (c: CommitEntry) => {
    try {
      const res = await invoke<MergeResult>("revert_commit_cmd", {
        repoPath,
        commitHash: c.hash,
      });
      await onMergeResult(res);
    } catch (e) {
      onError(String(e));
    }
  };

  const handleReset = async (c: CommitEntry, mode: "soft" | "mixed" | "hard") => {
    try {
      const repo = await invoke<RepoInfo>("reset_commit_cmd", {
        repoPath,
        commitHash: c.hash,
        mode,
      });
      onRepoUpdated(repo, t("notice.resetDone", { hash: c.shortHash, mode }));
    } catch (e) {
      onError(String(e));
    }
  };

  const openInteractiveRebase = (baseCommit: CommitEntry) => {
    const idx = commits.findIndex((c) => c.hash === baseCommit.hash);
    if (idx <= 0) return;
    // Commits above baseCommit (newest -> oldest), reversed to oldest -> newest
    const slice = commits.slice(0, idx).reverse();
    setRebaseModal({ baseCommit, commitsToRebase: slice });
  };

  const handleRunInteractiveRebase = async (baseHash: string, items: RebasePlanItem[]) => {
    setRunningRebase(true);
    try {
      const res = await invoke<MergeResult>("interactive_rebase_cmd", {
        repoPath,
        baseHash,
        items,
      });
      setRebaseModal(null);
      await onMergeResult(res);
    } catch (e) {
      onError(String(e));
    } finally {
      setRunningRebase(false);
    }
  };

  const selectedIndexInAll = selectedCommit
    ? commits.findIndex((c) => c.hash === selectedCommit.hash)
    : -1;

  return (
    <div className="log-workspace">
      <div className="view-toolbar">
        <div className="toolbar-left">
          <GitCommitHorizontal size={15} />
          <span className="view-title">{t("log.title")}</span>
          <div className="log-branch-picker" ref={branchMenuRef}>
            <button
              type="button"
              className={`select-input log-branch-trigger ${branchMenuOpen ? "is-open" : ""}`}
              onClick={() => {
                setBranchMenuOpen((v) => !v);
                setBranchSearch("");
              }}
              title={activeBranchLabel}
            >
              <GitBranch size={12} className="muted-icon" />
              <span className="log-branch-trigger-text">{activeBranchLabel}</span>
              <ChevronDown size={12} className="muted-icon" />
            </button>
            {branchMenuOpen && (
              <div className="log-branch-popover">
                <div className="log-branch-search">
                  <Search size={12} className="muted-icon" />
                  <input
                    ref={branchSearchRef}
                    type="text"
                    placeholder={t("log.branchSearchPlaceholder")}
                    value={branchSearch}
                    onChange={(e) => setBranchSearch(e.target.value)}
                  />
                  {branchSearch && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setBranchSearch("")}
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>

                <div className="log-branch-list">
                  {!trimmedBranchSearch && (
                    <div className="log-branch-scopes">
                      <button
                        type="button"
                        className={`log-branch-item ${branchFilter === SCOPE_HEAD ? "is-active" : ""}`}
                        onClick={() => selectBranchFilter(SCOPE_HEAD)}
                      >
                        <Check
                          size={12}
                          className={branchFilter === SCOPE_HEAD ? "icon-accent" : "icon-placeholder"}
                        />
                        <span className="log-branch-item-name">{t("log.currentBranchScope")}</span>
                        <span className="log-branch-item-meta">{currentBranchName}</span>
                      </button>
                      <button
                        type="button"
                        className={`log-branch-item ${branchFilter === SCOPE_LOCAL ? "is-active" : ""}`}
                        onClick={() => selectBranchFilter(SCOPE_LOCAL)}
                      >
                        <Check
                          size={12}
                          className={branchFilter === SCOPE_LOCAL ? "icon-accent" : "icon-placeholder"}
                        />
                        <span className="log-branch-item-name">{t("log.localBranchesScope")}</span>
                        <span className="log-branch-item-meta">{localBranches.length}</span>
                      </button>
                      <button
                        type="button"
                        className={`log-branch-item ${branchFilter === SCOPE_ALL ? "is-active" : ""}`}
                        onClick={() => selectBranchFilter(SCOPE_ALL)}
                      >
                        <Check
                          size={12}
                          className={branchFilter === SCOPE_ALL ? "icon-accent" : "icon-placeholder"}
                        />
                        <span className="log-branch-item-name">{t("log.allBranches")}</span>
                        <span className="log-branch-item-meta">{branches.length}</span>
                      </button>
                    </div>
                  )}

                  {localBranchTree.length > 0 && (
                    <>
                      <button
                        type="button"
                        className="log-branch-group-toggle"
                        onClick={() => setLocalGroupOpen((v) => !v)}
                      >
                        {localGroupOpen || Boolean(trimmedBranchSearch) ? (
                          <ChevronDown size={11} />
                        ) : (
                          <ChevronRight size={11} />
                        )}
                        <GitBranch size={11} />
                        <span>{t("log.localGroup")}</span>
                        <span className="log-branch-item-meta">{filteredLocalBranches.length}</span>
                      </button>
                      {(localGroupOpen || Boolean(trimmedBranchSearch)) &&
                        renderBranchTreeNodes(localBranchTree, 0)}
                    </>
                  )}

                  {remoteBranchTree.length > 0 && (
                    <>
                      <button
                        type="button"
                        className="log-branch-group-toggle"
                        onClick={() => setRemoteGroupOpen((v) => !v)}
                      >
                        {remoteGroupOpen || Boolean(trimmedBranchSearch) ? (
                          <ChevronDown size={11} />
                        ) : (
                          <ChevronRight size={11} />
                        )}
                        <Globe size={11} />
                        <span>
                          {singleRemoteName
                            ? `${t("log.remoteGroup")} (${singleRemoteName})`
                            : t("log.remoteGroup")}
                        </span>
                        <span className="log-branch-item-meta">{filteredRemoteBranches.length}</span>
                      </button>
                      {(remoteGroupOpen || Boolean(trimmedBranchSearch)) &&
                        renderBranchTreeNodes(remoteBranchTree, 0)}
                    </>
                  )}

                  {trimmedBranchSearch &&
                    filteredLocalBranches.length === 0 &&
                    filteredRemoteBranches.length === 0 && (
                      <div className="log-branch-empty">{t("log.noBranchMatch")}</div>
                    )}
                </div>
              </div>
            )}
          </div>
          <select
            className="select-input author-select"
            value={authorFilter}
            onChange={(e) => setAuthorFilter(e.target.value)}
          >
            <option value="">{t("log.authorAll")}</option>
            {authors.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
          <div className="search-box">
            <Search size={13} />
            <input
              type="text"
              placeholder={t("log.filterPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>
        <div className="toolbar-actions">
          <span className="muted-meta">
            {t("log.commitCount", { count: filteredCommits.length })}
          </span>
          <button className="btn btn-sm" onClick={() => setReflogOpen(true)}>
            <History size={12} /> {t("reflog.btn")}
          </button>
          <button className="btn btn-sm" onClick={loadLog} disabled={loadingLog}>
            <RefreshCw size={12} /> {t("log.reload")}
          </button>
        </div>
      </div>

      {isComparingTwoCommits && (
        <div className="compare-commits-banner">
          <GitCompareArrows size={13} />
          <span>
            {t("log.comparingBanner", {
              base: compareBaseCommit!.shortHash,
              target: selectedCommit!.shortHash,
            })}
          </span>
          <button
            className="btn btn-sm"
            onClick={() => setCompareBaseCommit(null)}
          >
            <X size={11} /> {t("log.clearCompare")}
          </button>
        </div>
      )}

      {logError && <div className="inline-error">{logError}</div>}

      <div className="log-split">
        <div className="commit-list-pane" style={{ height: `${logTopHeight}px` }}>
          {loadingLog && commits.length === 0 ? (
            <div className="empty-state">{t("log.loading")}</div>
          ) : filteredCommits.length === 0 ? (
            <div className="empty-state">{t("log.empty")}</div>
          ) : (
            <div className="commit-table">
              {filteredCommits.map((c, idx) => {
                const g = graphRows[idx];
                const svgWidth = Math.max(24, (Math.min(g.maxLane, 6) + 1) * 14 + 10);
                const isSelected = selectedCommit?.hash === c.hash;
                const isBase = compareBaseCommit?.hash === c.hash;
                return (
                  <button
                    key={c.hash}
                    className={`commit-row ${isSelected ? "active" : ""} ${
                      isBase ? "compare-base" : ""
                    }`}
                    onClick={() => setSelectedCommit(c)}
                  >
                    <svg className="commit-graph" width={svgWidth} height={28}>
                      {g.activeLanes.map((ln) => (
                        <line
                          key={ln}
                          x1={ln * 14 + 10}
                          y1={0}
                          x2={ln * 14 + 10}
                          y2={28}
                          stroke={LANE_COLORS[ln % LANE_COLORS.length]}
                          strokeWidth={1.6}
                          strokeOpacity={0.55}
                        />
                      ))}
                      <circle
                        cx={g.lane * 14 + 10}
                        cy={14}
                        r={3.8}
                        fill={g.color}
                        stroke="#1e1f22"
                        strokeWidth={1.5}
                      />
                    </svg>
                    <div className="commit-main">
                      {c.refs.map((r) => (
                        <span key={r} className={`ref-pill ref-${classifyRef(r)}`}>
                          {r}
                        </span>
                      ))}
                      <span className="commit-subject">{c.subject}</span>
                    </div>
                    <span className="commit-author">{c.author}</span>
                    <span className="commit-hash">{c.shortHash}</span>
                    <span className="commit-date">{c.date}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <ResizeHandle
          direction="vertical"
          onDragDelta={(delta) => setLogTopHeight((h) => h + delta)}
          onDoubleClick={() => setLogTopHeight(260)}
          title={t("layout.dragResizeVertical")}
        />

        <div className="commit-detail-pane">
          <div className="changed-files-column" style={{ width: `${filesWidth}px` }}>
            <div className="pane-header pane-header-row">
              <span>
                {t("log.changedFiles")} {selectedCommit ? `(${files.length})` : ""}
              </span>
              <button
                className="icon-btn"
                onClick={toggleFileViewMode}
                title={fileViewMode === "tree" ? t("files.viewFlat") : t("files.viewTree")}
              >
                {fileViewMode === "tree" ? <List size={12} /> : <FolderTree size={12} />}
              </button>
            </div>
            {selectedCommit && (
              <div className="commit-summary-card">
                <div className="commit-summary-title">{selectedCommit.subject}</div>
                <div className="commit-summary-meta">
                  <code>{selectedCommit.shortHash}</code> · {selectedCommit.author} ·{" "}
                  {selectedCommit.date}
                </div>
                <div className="commit-action-pills">
                  <button
                    className="btn-tiny"
                    disabled={disabled}
                    onClick={() => handleCherryPick(selectedCommit)}
                  >
                    <GitPullRequestArrow size={10} /> {t("log.cherryPick")}
                  </button>
                  <button
                    className="btn-tiny"
                    disabled={disabled}
                    onClick={() => handleRevert(selectedCommit)}
                  >
                    <RotateCcw size={10} /> {t("log.revert")}
                  </button>
                  <button
                    className="btn-tiny"
                    disabled={disabled}
                    onClick={() => handleReset(selectedCommit, "soft")}
                  >
                    {t("log.resetSoft")}
                  </button>
                  <button
                    className="btn-tiny"
                    disabled={disabled}
                    onClick={() => handleReset(selectedCommit, "mixed")}
                  >
                    {t("log.resetMixed")}
                  </button>
                  <button
                    className="btn-tiny btn-tiny-danger"
                    disabled={disabled}
                    onClick={() => handleReset(selectedCommit, "hard")}
                  >
                    {t("log.resetHard")}
                  </button>
                  <button
                    className="btn-tiny"
                    onClick={() => setCompareBaseCommit(selectedCommit)}
                  >
                    <GitCompareArrows size={10} /> {t("log.compareSelect")}
                  </button>
                  {selectedIndexInAll > 0 && (
                    <button
                      className="btn-tiny"
                      disabled={disabled}
                      onClick={() => openInteractiveRebase(selectedCommit)}
                    >
                      <ListOrdered size={10} /> {t("log.interactiveRebase")}
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="file-list-scroll">
              {loadingFiles ? (
                <div className="empty-hint">{t("log.loadingFiles")}</div>
              ) : files.length === 0 ? (
                <div className="empty-hint">{t("log.noFileChanges")}</div>
              ) : (
                <FileChangeList
                  items={files}
                  mode={fileViewMode}
                  selectedPath={selectedFile?.path ?? null}
                  onSelect={(f) => setSelectedFile(f)}
                  onShowHistory={(p) => setHistoryFile(p)}
                />
              )}
            </div>
          </div>

          <ResizeHandle
            direction="horizontal"
            onDragDelta={(delta) => setFilesWidth((w) => w + delta)}
            onDoubleClick={() => setFilesWidth(260)}
            title={t("layout.dragResize")}
          />

          <div className="commit-diff-column">
            <DiffViewer
              diff={diffData}
              loading={loadingDiff}
              repoPath={repoPath}
              blameRev={selectedCommit?.hash ?? null}
              emptyText={t("log.selectFileDiff")}
            />
          </div>
        </div>
      </div>

      {historyFile && (
        <FileHistoryModal
          repoPath={repoPath}
          filePath={historyFile}
          onClose={() => setHistoryFile(null)}
        />
      )}

      {reflogOpen && (
        <ReflogModal
          repoPath={repoPath}
          disabled={disabled}
          onResetDone={(nextRepo, msg) => onRepoUpdated(nextRepo, msg)}
          onError={onError}
          onClose={() => setReflogOpen(false)}
        />
      )}

      {rebaseModal && (
        <InteractiveRebaseModal
          baseCommit={rebaseModal.baseCommit}
          commitsToRebase={rebaseModal.commitsToRebase}
          running={runningRebase}
          onClose={() => setRebaseModal(null)}
          onSubmit={handleRunInteractiveRebase}
        />
      )}
    </div>
  );
}
