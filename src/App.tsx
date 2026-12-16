import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import type { Update } from "@tauri-apps/plugin-updater";
import {
  FolderOpen,
  RefreshCw,
  FileWarning,
  GitBranch,
  GitMerge,
  GitCompareArrows,
  GitCommitHorizontal,
  GitPullRequest,
  CloudDownload,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  XCircle,
  Search,
  Copy,
  FileDiff,
  ChevronDown,
  ChevronRight,
  Folder,
  Check,
  X,
  Plus,
  Pencil,
  Trash2,
  PanelLeftClose,
  PanelLeftOpen,
  FolderGit2,
  Settings,
  Zap,
  Sparkles,
  ExternalLink,
} from "lucide-react";
import type {
  BranchEntry,
  CommitResult,
  MergeResult,
  PrSyncStatus,
  RepoInfo,
  SkillPrSubmitResult,
  ThreeWayMergeData,
} from "./types";
import { MergeWorkspace } from "./components/MergeWorkspace";
import { GitLogView } from "./components/GitLogView";
import { BranchCompareView } from "./components/BranchCompareView";
import { BranchTree, buildBranchTree, type TreeNode as BranchTreeNode } from "./components/BranchTree";
import { CommitView } from "./components/CommitView";
import { StashTagsPanel } from "./components/StashTagsPanel";
import { WorktreesPanel } from "./components/WorktreesPanel";
import { AiOutputModal, SkillRunnerModal, resolvePrSkillPath } from "./components/SkillRunnerModal";
import { PrSyncGuardModal } from "./components/PrSyncGuardModal";
import { UpdateModal, runUpdateCheck, type UpdateModalState } from "./components/UpdateModal";
import { WindowsTitleBar } from "./components/WindowsTitleBar";
import { useAiProgress } from "./hooks/useAiProgress";
import { initTaskNotificationListeners, notifyTaskComplete } from "./utils/taskNotify";
import {
  AI_CONFIG_CHANGED_EVENT,
  AiSettingsModal,
  getAiConfigSummary,
  isAiConfigured,
  loadActiveAiProfile,
  loadActiveTemplateId,
  loadAiConfig,
  loadAiProfiles,
  loadCommitTemplates,
  loadEnabledSkillPaths,
  loadPrTemplate,
  saveActiveTemplateId,
  saveAiConfig,
  saveCommitTemplates,
  setActiveAiProfile,
  supportsSkills,
} from "./components/AiSettingsModal";
import { storeGet, storeRemove, storeSet } from "./store";
import { ResizeHandle, usePersistedSize } from "./components/ResizeHandle";
import { useI18n } from "./i18n";

type ActiveTab = "log" | "commit" | "compare" | "merge";

const LAST_REPO_KEY = "gitmerged.lastRepoPath";
const RECENT_REPOS_KEY = "gitmerged.recentRepos";
const OPEN_TABS_KEY = "gitmerged.openRepoTabs";
const THEME_KEY = "gitmerged.theme";
const AUTO_FETCH_MINUTES_KEY = "gitmerged.autoFetchMinutes";
const MAX_RECENT_REPOS = 12;
const AUTO_FETCH_OPTIONS = [0, 1, 3, 5, 10] as const;
type AutoFetchMinutes = (typeof AUTO_FETCH_OPTIONS)[number];
const DEFAULT_AUTO_FETCH_MINUTES: AutoFetchMinutes = 3;
const FOCUS_FETCH_COOLDOWN_MS = 60_000;

function loadAutoFetchMinutes(): AutoFetchMinutes {
  try {
    const raw = storeGet(AUTO_FETCH_MINUTES_KEY);
    if (raw !== null) {
      const n = Number(raw);
      if ((AUTO_FETCH_OPTIONS as readonly number[]).includes(n)) {
        return n as AutoFetchMinutes;
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_AUTO_FETCH_MINUTES;
}

function saveAutoFetchMinutes(minutes: AutoFetchMinutes) {
  try {
    storeSet(AUTO_FETCH_MINUTES_KEY, String(minutes));
  } catch {
    // ignore storage errors
  }
}

const DEFAULT_PR_TARGETS = [
  "origin/main",
  "origin/master",
  "main",
  "master",
  "origin/develop",
  "develop",
  "origin/dev",
  "dev",
];

function isDefaultMainBranch(branch: string): boolean {
  const short = branch.replace(/^origin\//, "");
  return short === "main" || short === "master" || short === "HEAD";
}

function getPrTargetBranches(repo: RepoInfo | null): string[] {
  if (!repo) return [];
  const current = repo.branch;
  const currentRemote = `origin/${current}`;
  const candidates = repo.branches
    .map((b) => b.name)
    .filter((name) => name !== current && name !== currentRemote && !name.endsWith("/HEAD"));
  const unique = Array.from(new Set(candidates));
  unique.sort((a, b) => {
    const ia = DEFAULT_PR_TARGETS.indexOf(a);
    const ib = DEFAULT_PR_TARGETS.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    const aRemote = a.startsWith("origin/");
    const bRemote = b.startsWith("origin/");
    if (aRemote !== bRemote) return aRemote ? -1 : 1;
    return a.localeCompare(b);
  });
  return unique;
}

function getDefaultPrTargetBranch(repo: RepoInfo | null): string {
  const candidates = getPrTargetBranches(repo);
  return candidates[0] ?? "";
}

const PR_TARGET_STORAGE_KEY = "gitmerged.prTargetBranchMap.v1";

function loadPrTargetMap(): Record<string, string> {
  try {
    const raw = storeGet(PR_TARGET_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function loadSavedPrTarget(repo: RepoInfo | null, candidates: string[]): string | null {
  if (!repo || candidates.length === 0) return null;
  const map = loadPrTargetMap();
  const branchKey = `${repo.path}::${repo.branch}`;
  const byBranch = map[branchKey];
  if (byBranch && candidates.includes(byBranch)) return byBranch;
  const byRepo = map[repo.path];
  if (byRepo && candidates.includes(byRepo)) return byRepo;
  return null;
}

function savePrTarget(repoPath: string, currentBranch: string, targetBranch: string): void {
  if (!repoPath || !targetBranch) return;
  try {
    const map = loadPrTargetMap();
    if (currentBranch) {
      map[`${repoPath}::${currentBranch}`] = targetBranch;
    }
    map[repoPath] = targetBranch;
    // Cap stored entries to avoid unbounded growth
    const keys = Object.keys(map);
    if (keys.length > 200) {
      for (const k of keys.slice(0, keys.length - 200)) {
        delete map[k];
      }
    }
    storeSet(PR_TARGET_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function hasRemoteStateChanged(prev: RepoInfo, next: RepoInfo): boolean {
  if (
    prev.branch !== next.branch ||
    (prev.headHash ?? "") !== (next.headHash ?? "") ||
    prev.isMerging !== next.isMerging ||
    prev.isRebasing !== next.isRebasing ||
    prev.behindCount !== next.behindCount ||
    prev.aheadCount !== next.aheadCount ||
    prev.changesCount !== next.changesCount ||
    prev.stashesCount !== next.stashesCount ||
    prev.tagsCount !== next.tagsCount ||
    prev.conflicts.length !== next.conflicts.length ||
    prev.branches.length !== next.branches.length
  ) {
    return true;
  }
  for (let i = 0; i < prev.branches.length; i++) {
    const a = prev.branches[i];
    const b = next.branches[i];
    if (
      a.name !== b.name ||
      a.isRemote !== b.isRemote ||
      a.commitHash !== b.commitHash ||
      a.aheadCount !== b.aheadCount ||
      a.behindCount !== b.behindCount
    ) {
      return true;
    }
  }
  return false;
}

function formatSyncTime(ts: number | null, neverLabel: string): string {
  if (!ts) return neverLabel;
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function loadRecentRepos(): string[] {
  try {
    const raw = storeGet(RECENT_REPOS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === "string" && x.length > 0);
    }
  } catch {
    // ignore storage errors
  }
  return [];
}

function saveRecentRepos(paths: string[]) {
  try {
    storeSet(RECENT_REPOS_KEY, JSON.stringify(paths.slice(0, MAX_RECENT_REPOS)));
  } catch {
    // ignore storage errors
  }
}

const IS_WINDOWS =
  typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

function pathBaseName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

export function App() {
  const { locale, setLocale, t } = useI18n();
  const [repo, setRepo] = useState<RepoInfo | null>(null);
  const [recentRepos, setRecentRepos] = useState<string[]>(loadRecentRepos);
  const [openRepoTabs, setOpenRepoTabs] = useState<string[]>(() => {
    try {
      const raw = storeGet(OPEN_TABS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((x): x is string => typeof x === "string" && x.length > 0);
        }
      }
    } catch {
      // ignore
    }
    return [];
  });
  const [tabChangeCounts, setTabChangeCounts] = useState<Record<string, number>>({});
  const openRepoTabsRef = useRef<string[]>(openRepoTabs);
  openRepoTabsRef.current = openRepoTabs;
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try {
      return storeGet(THEME_KEY) === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      storeSet(THEME_KEY, theme);
    } catch {
      // ignore
    }
    void getCurrentWindow()
      .setTheme(theme)
      .catch(() => {
        // ignore outside Tauri runtime
      });
  }, [theme]);

  const toggleTheme = useCallback(
    () => setTheme((prev) => (prev === "dark" ? "light" : "dark")),
    []
  );
  const [repoMenuOpen, setRepoMenuOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>("log");
  const [compareBranch, setCompareBranch] = useState<string | null>(null);
  const [selectedConflict, setSelectedConflict] = useState<string | null>(null);
  const [mergeData, setMergeData] = useState<ThreeWayMergeData | null>(null);
  const [resolvedConflictFiles, setResolvedConflictFiles] = useState<string[]>([]);
  const [reviewingMergeAi, setReviewingMergeAi] = useState(false);
  const [mergeReviewOutput, setMergeReviewOutput] = useState<string | null>(null);
  const [mergeReviewError, setMergeReviewError] = useState<string | null>(null);
  const mergeReviewProgress = useAiProgress();

  const [branchQuery, setBranchQuery] = useState("");
  const [sidebarWidth, setSidebarWidth] = usePersistedSize(
    "gitmerged.layout.sidebarWidth",
    256,
    180,
    460
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return storeGet("gitmerged.layout.sidebarCollapsed") === "1";
    } catch {
      return false;
    }
  });
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        storeSet("gitmerged.layout.sidebarCollapsed", next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // Listen to native OS menu bar events (Language, Theme, Toggle Sidebar)
  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];

    void Promise.all([
      listen<string>("menu:set-locale", (event) => {
        if (event.payload === "zh-CN" || event.payload === "en") {
          setLocale(event.payload);
        }
      }),
      listen("menu:toggle-theme", () => {
        toggleTheme();
      }),
      listen("menu:toggle-sidebar", () => {
        toggleSidebar();
      }),
      listen("menu:open-settings", () => {
        setGlobalAiSettingsOpen(true);
      }),
      listen("menu:check-update", () => {
        void triggerUpdateCheckRef.current(false);
      }),
    ]).then((fns) => {
      if (!active) {
        fns.forEach((fn) => fn());
      } else {
        unlisteners.push(...fns);
      }
    });

    return () => {
      active = false;
      unlisteners.forEach((fn) => fn());
    };
  }, [setLocale, toggleTheme, toggleSidebar]);

  // Windows custom titlebar replaces native menu accelerators, so bind Ctrl+, and Ctrl+B here
  useEffect(() => {
    if (!IS_WINDOWS) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === ",") {
        e.preventDefault();
        setGlobalAiSettingsOpen(true);
      } else if (e.key.toLowerCase() === "b") {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleSidebar]);
  const [fetching, setFetching] = useState(false);
  const [autoFetching, setAutoFetching] = useState(false);
  const [autoFetchMinutes, setAutoFetchMinutes] = useState<AutoFetchMinutes>(loadAutoFetchMinutes);
  const [autoFetchMenuOpen, setAutoFetchMenuOpen] = useState(false);
  const [prMenuOpen, setPrMenuOpen] = useState(false);
  const [prTargetBranch, setPrTargetBranch] = useState("");
  const [prTargetPickerOpen, setPrTargetPickerOpen] = useState(false);
  const [prBranchQuery, setPrBranchQuery] = useState("");
  const [prOpenFolders, setPrOpenFolders] = useState<Set<string>>(() => new Set());
  const [generatingPr, setGeneratingPr] = useState(false);
  const [checkingPrSync, setCheckingPrSync] = useState(false);
  const [prSyncGuard, setPrSyncGuard] = useState<PrSyncStatus | null>(null);
  const [prSyncUpdating, setPrSyncUpdating] = useState(false);
  const [prSyncError, setPrSyncError] = useState<string | null>(null);
  const [prOutput, setPrOutput] = useState<string | null>(null);
  const [prError, setPrError] = useState<string | null>(null);
  const [prOutputTarget, setPrOutputTarget] = useState<string>("");
  const prAiProgress = useAiProgress();
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [globalAiSettingsOpen, setGlobalAiSettingsOpen] = useState(false);
  const [globalAiSettingsNotice, setGlobalAiSettingsNotice] = useState<string | null>(null);
  const openGlobalAiSettings = (guideNotice?: string) => {
    setGlobalAiSettingsNotice(guideNotice ?? null);
    setGlobalAiSettingsOpen(true);
  };
  const [updateModal, setUpdateModal] = useState<UpdateModalState | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const lastUpdateCheckAtRef = useRef<number>(0);
  const updateCheckInFlightRef = useRef<boolean>(false);

  const triggerUpdateCheck = useCallback(async (silent: boolean) => {
    if (updateCheckInFlightRef.current) {
      if (!silent) {
        setUpdateModal((prev) => prev ?? { status: "checking" });
      }
      return "up-to-date" as const;
    }
    updateCheckInFlightRef.current = true;
    try {
      const outcome = await runUpdateCheck({
        silent,
        onState: setUpdateModal,
        onAvailable: (upd) => {
          setAvailableUpdate(upd);
        },
        shouldOpenModal: () => false,
      });
      if (outcome !== "error") {
        lastUpdateCheckAtRef.current = Date.now();
        if (outcome === "up-to-date") {
          setAvailableUpdate(null);
        }
      }
      return outcome;
    } finally {
      updateCheckInFlightRef.current = false;
    }
  }, []);

  const triggerUpdateCheckRef = useRef(triggerUpdateCheck);
  triggerUpdateCheckRef.current = triggerUpdateCheck;

  useEffect(() => {
    const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours
    const STARTUP_DELAY_MS = 3000;
    const STARTUP_RETRY_DELAY_MS = 2 * 60 * 1000; // 2 minutes

    let cancelled = false;
    let retryTimer: number | undefined;

    const startupTimer = window.setTimeout(() => {
      void triggerUpdateCheckRef.current(true).then((outcome) => {
        if (!cancelled && outcome === "error") {
          retryTimer = window.setTimeout(() => {
            if (!cancelled) {
              void triggerUpdateCheckRef.current(true);
            }
          }, STARTUP_RETRY_DELAY_MS);
        }
      });
    }, STARTUP_DELAY_MS);

    const intervalId = window.setInterval(() => {
      void triggerUpdateCheckRef.current(true);
    }, CHECK_INTERVAL_MS);

    const onWindowActive = () => {
      if (document.visibilityState === "hidden") return;
      if (
        lastUpdateCheckAtRef.current > 0 &&
        Date.now() - lastUpdateCheckAtRef.current >= CHECK_INTERVAL_MS
      ) {
        void triggerUpdateCheckRef.current(true);
      }
    };
    window.addEventListener("focus", onWindowActive);
    document.addEventListener("visibilitychange", onWindowActive);

    return () => {
      cancelled = true;
      window.clearTimeout(startupTimer);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onWindowActive);
      document.removeEventListener("visibilitychange", onWindowActive);
    };
  }, []);
  const [aiConfig, setAiConfig] = useState(loadAiConfig);
  const [aiProfiles, setAiProfiles] = useState(loadAiProfiles);
  const [activeAiProfile, setActiveAiProfileState] = useState(loadActiveAiProfile);
  const [aiMenuOpen, setAiMenuOpen] = useState(false);
  const [enabledSkillsCount, setEnabledSkillsCount] = useState<number>(() =>
    loadEnabledSkillPaths().length
  );
  const aiSummary = getAiConfigSummary(aiConfig);
  const canUseSkills = supportsSkills(aiConfig);

  useEffect(() => {
    const sync = () => {
      setAiConfig(loadAiConfig());
      setAiProfiles(loadAiProfiles());
      setActiveAiProfileState(loadActiveAiProfile());
      setEnabledSkillsCount(loadEnabledSkillPaths().length);
    };
    window.addEventListener(AI_CONFIG_CHANGED_EVENT, sync);
    return () => window.removeEventListener(AI_CONFIG_CHANGED_EVENT, sync);
  }, []);
  const [lastFetchedAt, setLastFetchedAt] = useState<number | null>(null);
  const [pullingTarget, setPullingTarget] = useState<string | null>(null);
  const [pushing, setPushing] = useState(false);
  const [mergingTarget, setMergingTarget] = useState<string | null>(null);
  const [completingMerge, setCompletingMerge] = useState(false);
  const [newBranchModal, setNewBranchModal] = useState<{ baseRef: string } | null>(null);
  const [newBranchName, setNewBranchName] = useState("");
  const [checkoutNewBranch, setCheckoutNewBranch] = useState(true);
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [renameModal, setRenameModal] = useState<{ oldName: string; newName: string } | null>(
    null
  );
  const [worktreeBranchDeleteModal, setWorktreeBranchDeleteModal] = useState<{
    branch: string;
    forceBranch: boolean;
    worktreePath: string;
  } | null>(null);
  const [forceRemoveWorktree, setForceRemoveWorktree] = useState(false);
  const [removingWorktreeBranch, setRemovingWorktreeBranch] = useState(false);
  const [worktreeBranchDeleteError, setWorktreeBranchDeleteError] = useState<string | null>(null);
  const [prModalMinimized, setPrModalMinimized] = useState(false);
  const prModalMinimizedRef = useRef(false);
  const [prModalUnread, setPrModalUnread] = useState(false);
  const [prSkillStatus, setPrSkillStatus] = useState<{
    submitting: boolean;
    result: SkillPrSubmitResult | null;
    error: string | null;
  }>({ submitting: false, result: null, error: null });
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    prModalMinimizedRef.current = prModalMinimized;
  }, [prModalMinimized]);

  useEffect(() => {
    return initTaskNotificationListeners();
  }, []);

  const [notice, setNotice] = useState<string | null>(null);
  const [noticeAction, setNoticeAction] = useState<{
    label: string;
    kind?: "pr" | "merge";
    onClick: () => void;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Sync default PR target branch when repo or current branch changes
  const prTargetCandidates = getPrTargetBranches(repo);
  const filteredPrTargetCandidates = (() => {
    const q = prBranchQuery.trim().toLowerCase();
    if (!q) return prTargetCandidates;
    const tokens = q.split(/\s+/).filter(Boolean);
    return prTargetCandidates.filter((b) => {
      const lower = b.toLowerCase();
      return tokens.every((tok) => lower.includes(tok));
    });
  })();
  const prBranchTree = (() => {
    const branchMap = new Map((repo?.branches ?? []).map((b) => [b.name, b]));
    const entries: BranchEntry[] = filteredPrTargetCandidates.map(
      (name) =>
        branchMap.get(name) ?? {
          name,
          isRemote: name.includes("/"),
          isCurrent: false,
          commitHash: "",
          commitDate: "",
          subject: "",
          upstream: null,
          aheadCount: 0,
          behindCount: 0,
        }
    );
    return buildBranchTree(entries, "pr-target");
  })();
  useEffect(() => {
    if (!prMenuOpen) {
      setPrTargetPickerOpen(false);
      setPrBranchQuery("");
    }
  }, [prMenuOpen]);
  const renderPrBranchTreeNodes = (nodes: BranchTreeNode[], depth: number): React.ReactNode =>
    nodes.map((node) => {
      if (node.type === "folder") {
        const isTopLevelDefaultOpen = depth === 0 && nodes.length <= 2 && !prOpenFolders.has(`__closed:${node.key}`);
        const isOpen =
          Boolean(prBranchQuery.trim()) ||
          prOpenFolders.has(node.key) ||
          isTopLevelDefaultOpen;
        return (
          <div key={node.key}>
            <button
              type="button"
              className="log-branch-item log-branch-folder"
              style={{ paddingLeft: `${8 + depth * 14}px` }}
              onClick={() => {
                if (isTopLevelDefaultOpen && !prOpenFolders.has(node.key)) {
                  setPrOpenFolders((prev) => {
                    const next = new Set(prev);
                    next.add(`__closed:${node.key}`);
                    return next;
                  });
                } else {
                  setPrOpenFolders((prev) => {
                    const next = new Set(prev);
                    next.delete(`__closed:${node.key}`);
                    if (next.has(node.key)) next.delete(node.key);
                    else next.add(node.key);
                    return next;
                  });
                }
              }}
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
            {isOpen && renderPrBranchTreeNodes(node.children, depth + 1)}
          </div>
        );
      }
      const b = node.branch;
      const isSelected = prTargetBranch === b.name;
      return (
        <button
          key={b.name}
          type="button"
          className={`log-branch-item ${isSelected ? "is-active" : ""}`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          onClick={() => {
            setPrTargetBranch(b.name);
            if (repo) savePrTarget(repo.path, repo.branch, b.name);
            setPrTargetPickerOpen(false);
            setPrBranchQuery("");
          }}
          title={b.name}
        >
          <span className="log-branch-chevron" />
          <GitBranch size={12} className={isSelected ? "icon-accent" : "muted-icon"} />
          <span className="log-branch-item-name">{node.name}</span>
          {isSelected && <Check size={12} className="icon-accent" />}
        </button>
      );
    });
  useEffect(() => {
    if (!repo) {
      setPrTargetBranch("");
      return;
    }
    const candidates = getPrTargetBranches(repo);
    const saved = loadSavedPrTarget(repo, candidates);
    if (saved) {
      setPrTargetBranch(saved);
      return;
    }
    setPrTargetBranch((prev) =>
      prev && candidates.includes(prev) ? prev : (candidates[0] ?? "")
    );
  }, [repo?.path, repo?.branch, repo?.branches.length]);

  // Auto-dismiss success notices (longer when an action button is attached)
  useEffect(() => {
    if (!notice) {
      setNoticeAction(null);
      return;
    }
    const timer = window.setTimeout(
      () => {
        setNotice(null);
        setNoticeAction(null);
      },
      noticeAction ? 7500 : 4000
    );
    return () => window.clearTimeout(timer);
  }, [notice, noticeAction]);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    branch: BranchEntry;
  } | null>(null);

  useEffect(() => {
    if (!contextMenu && !repoMenuOpen && !autoFetchMenuOpen && !prMenuOpen && !aiMenuOpen) return;
    const close = () => {
      setContextMenu(null);
      setRepoMenuOpen(false);
      setAutoFetchMenuOpen(false);
      setPrMenuOpen(false);
      setAiMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [contextMenu, repoMenuOpen, autoFetchMenuOpen, prMenuOpen, aiMenuOpen]);

  const bumpRefresh = useCallback(() => setRefreshToken((n) => n + 1), []);

  const repoRef = useRef<RepoInfo | null>(null);
  repoRef.current = repo;
  const repoPathRef = useRef<string | null>(null);
  repoPathRef.current = repo?.path ?? null;

  const busyRef = useRef(false);
  busyRef.current = Boolean(
    fetching ||
      pullingTarget !== null ||
      pushing ||
      mergingTarget !== null ||
      completingMerge ||
      repo?.isMerging ||
      repo?.isRebasing
  );

  const silentFetchingRef = useRef(false);
  const lastFetchedAtRef = useRef<number | null>(null);
  const repoMutationSeqRef = useRef(0);
  const localSyncingRef = useRef(false);
  const lastLocalSyncAtRef = useRef<number>(0);

  // Keep active repo's tab count immediately synchronized
  useEffect(() => {
    if (!repo?.path) return;
    setTabChangeCounts((prev) =>
      prev[repo.path] === repo.changesCount
        ? prev
        : { ...prev, [repo.path]: repo.changesCount }
    );
  }, [repo?.path, repo?.changesCount]);

  const runSilentLocalSync = useCallback(async () => {
    if (document.hidden || localSyncingRef.current || busyRef.current) return;
    const activePath = repoPathRef.current;
    const tabs = openRepoTabsRef.current;
    if (!activePath && tabs.length === 0) return;

    localSyncingRef.current = true;
    lastLocalSyncAtRef.current = Date.now();
    const seqAtStart = repoMutationSeqRef.current;
    try {
      if (activePath) {
        const info = await invoke<RepoInfo>("refresh_repo", { repoPath: activePath });
        if (repoPathRef.current === activePath && repoMutationSeqRef.current === seqAtStart) {
          const prev = repoRef.current;
          if (!prev || prev.path !== activePath || hasRemoteStateChanged(prev, info)) {
            setRepo(info);
            bumpRefresh();
          }
          setTabChangeCounts((prevCounts) =>
            prevCounts[activePath] === info.changesCount
              ? prevCounts
              : { ...prevCounts, [activePath]: info.changesCount }
          );
        }
      }

      const otherTabs = tabs.filter((p) => p !== activePath);
      if (otherTabs.length > 0) {
        const counts = await invoke<Record<string, number>>("repo_changes_counts_cmd", {
          paths: otherTabs,
        });
        setTabChangeCounts((prevCounts) => {
          let changed = false;
          const next = { ...prevCounts };
          for (const p of otherTabs) {
            const c = counts[p] ?? 0;
            if (next[p] !== c) {
              next[p] = c;
              changed = true;
            }
          }
          return changed ? next : prevCounts;
        });
      }
    } catch {
      // ignore transient local sync errors
    } finally {
      localSyncingRef.current = false;
    }
  }, [bumpRefresh]);

  // Refresh local repo state + multi-repo tab change counts on window focus & foreground poll
  useEffect(() => {
    const LOCAL_POLL_MS = 5000;
    const FOCUS_THROTTLE_MS = 1000;

    const onWake = () => {
      if (document.hidden) return;
      if (Date.now() - lastLocalSyncAtRef.current >= FOCUS_THROTTLE_MS) {
        void runSilentLocalSync();
      }
    };

    const pollId = window.setInterval(() => {
      void runSilentLocalSync();
    }, LOCAL_POLL_MS);

    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.clearInterval(pollId);
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [runSilentLocalSync]);

  // Refresh tab badges whenever openRepoTabs list changes
  useEffect(() => {
    if (openRepoTabs.length === 0) return;
    void invoke<Record<string, number>>("repo_changes_counts_cmd", {
      paths: openRepoTabs,
    })
      .then((counts) => {
        setTabChangeCounts((prev) => ({ ...prev, ...counts }));
      })
      .catch(() => {
        // ignore
      });
  }, [openRepoTabs]);

  const runSilentFetch = useCallback(
    async (targetRepoPath?: string) => {
      const path = targetRepoPath ?? repoPathRef.current;
      if (!path || document.hidden || silentFetchingRef.current || busyRef.current) {
        return;
      }
      silentFetchingRef.current = true;
      setAutoFetching(true);
      const seqBefore = repoMutationSeqRef.current;
      try {
        const info = await invoke<RepoInfo>("fetch_repo_cmd", { repoPath: path });
        if (repoPathRef.current !== path || repoMutationSeqRef.current !== seqBefore) return;
        const now = Date.now();
        lastFetchedAtRef.current = now;
        setLastFetchedAt(now);
        const prev = repoRef.current;
        if (!prev || prev.path !== path || hasRemoteStateChanged(prev, info)) {
          setRepo(info);
          bumpRefresh();
        }
      } catch (e) {
        console.warn("[GitMerged] auto-fetch failed:", e);
      } finally {
        silentFetchingRef.current = false;
        setAutoFetching(false);
      }
    },
    [bumpRefresh]
  );

  const handleSelectAutoFetch = (minutes: AutoFetchMinutes) => {
    setAutoFetchMinutes(minutes);
    saveAutoFetchMinutes(minutes);
    setAutoFetchMenuOpen(false);
  };

  // Trigger an initial silent fetch when opening/switching repo
  useEffect(() => {
    lastFetchedAtRef.current = null;
    setLastFetchedAt(null);
    if (!repo?.path || autoFetchMinutes <= 0) return;
    const path = repo.path;
    const timer = window.setTimeout(() => {
      void runSilentFetch(path);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [repo?.path, autoFetchMinutes > 0, runSilentFetch]);

  // Periodic background fetch timer
  useEffect(() => {
    if (!repo?.path || autoFetchMinutes <= 0) return;
    const intervalMs = autoFetchMinutes * 60_000;
    const id = window.setInterval(() => {
      void runSilentFetch();
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [repo?.path, autoFetchMinutes, runSilentFetch]);

  // Catch-up silent fetch when window regains focus/visibility (with cooldown)
  useEffect(() => {
    if (!repo?.path || autoFetchMinutes <= 0) return;
    const maybeFetchOnWake = () => {
      if (document.hidden) return;
      const last = lastFetchedAtRef.current ?? 0;
      if (Date.now() - last >= FOCUS_FETCH_COOLDOWN_MS) {
        void runSilentFetch();
      }
    };
    window.addEventListener("focus", maybeFetchOnWake);
    document.addEventListener("visibilitychange", maybeFetchOnWake);
    return () => {
      window.removeEventListener("focus", maybeFetchOnWake);
      document.removeEventListener("visibilitychange", maybeFetchOnWake);
    };
  }, [repo?.path, autoFetchMinutes, runSilentFetch]);

  const recordOpenedRepo = (repoPath: string) => {
    try {
      storeSet(LAST_REPO_KEY, repoPath);
    } catch {
      // ignore storage errors
    }
    setRecentRepos((prev) => {
      const next = [repoPath, ...prev.filter((p) => p !== repoPath)].slice(0, MAX_RECENT_REPOS);
      saveRecentRepos(next);
      return next;
    });
    setOpenRepoTabs((prev) => {
      const next = prev.includes(repoPath) ? prev : [...prev, repoPath];
      try {
        storeSet(OPEN_TABS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const closeRepoTab = (tabPath: string) => {
    setOpenRepoTabs((prev) => {
      const next = prev.filter((p) => p !== tabPath);
      try {
        storeSet(OPEN_TABS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      if (repo?.path === tabPath) {
        if (next.length > 0) {
          void openRepoByPath(next[next.length - 1], true);
        } else {
          setRepo(null);
          try {
            storeRemove(LAST_REPO_KEY);
          } catch {
            // ignore
          }
        }
      }
      return next;
    });
  };

  const removeRecentRepo = (repoPath: string) => {
    setRecentRepos((prev) => {
      const next = prev.filter((p) => p !== repoPath);
      saveRecentRepos(next);
      return next;
    });
  };

  const openRepoByPath = async (repoPath: string, silent = false) => {
    if (!silent) {
      setError(null);
      setNotice(null);
    }
    try {
      const info = await invoke<RepoInfo>("open_repo", { repoPath });
      setRepo(info);
      recordOpenedRepo(info.path);
      setCompareBranch(null);
      setMergeData(null);
      setSelectedConflict(null);
      setRepoMenuOpen(false);
      bumpRefresh();

      if (info.conflicts.length > 0) {
        await selectConflictFile(info.path, info.conflicts[0].path);
      } else {
        setActiveTab("log");
      }
    } catch (e) {
      if (!silent) {
        setError(String(e));
      }
    }
  };

  // Auto-restore last opened repository on startup
  useEffect(() => {
    try {
      const last = storeGet(LAST_REPO_KEY);
      if (last) {
        void openRepoByPath(last, true);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleOpenRepo = async () => {
    setError(null);
    setNotice(null);
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: t("dialog.selectRepo"),
      });
      if (!picked || typeof picked !== "string") return;
      await openRepoByPath(picked);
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
    console.info("[GitMerged] fetch start:", repo.path);
    setError(null);
    setNotice(null);
    setFetching(true);
    try {
      const info = await invoke<RepoInfo>("fetch_repo_cmd", { repoPath: repo.path });
      console.info("[GitMerged] fetch success:", info.branch);
      const now = Date.now();
      lastFetchedAtRef.current = now;
      setLastFetchedAt(now);
      setRepo(info);
      bumpRefresh();
      setNotice(t("notice.fetched"));
    } catch (e) {
      console.error("[GitMerged] fetch failed:", e);
      setError(String(e));
    } finally {
      setFetching(false);
    }
  };

  const handlePullBranch = async (branchName?: string) => {
    if (!repo) return;
    const target = branchName ?? repo.branch;
    console.info("[GitMerged] pull start:", repo.path, "branch=", target);
    setError(null);
    setNotice(null);
    setPullingTarget(target);
    try {
      const result = await invoke<MergeResult>("pull_branch_cmd", {
        repoPath: repo.path,
        branch: branchName ?? null,
      });
      console.info("[GitMerged] pull result:", result.status, result.message);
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
      console.error("[GitMerged] pull failed:", e);
      setError(String(e));
    } finally {
      setPullingTarget(null);
    }
  };

  const handlePushBranch = async (forceWithLease = false) => {
    if (!repo) return;
    if (forceWithLease) {
      const ok = window.confirm(t("push.forceConfirm", { branch: repo.branch }));
      if (!ok) return;
    }
    console.info("[GitMerged] push start:", repo.path, "forceWithLease=", forceWithLease);
    setError(null);
    setNotice(null);
    setPushing(true);
    try {
      const result = await invoke<CommitResult>("push_branch_cmd", {
        repoPath: repo.path,
        forceWithLease,
      });
      console.info("[GitMerged] push result:", result.message);
      setRepo(result.repo);
      bumpRefresh();
      const defaultTarget = getDefaultPrTargetBranch(result.repo);
      if (defaultTarget && !isDefaultMainBranch(result.repo.branch)) {
        setNoticeAction({
          label: t("ai.createPrBtn"),
          onClick: () => {
            setNotice(null);
            setNoticeAction(null);
            const candidates = getPrTargetBranches(result.repo);
            const saved = loadSavedPrTarget(result.repo, candidates);
            setPrTargetBranch((prev) =>
              saved ?? (prev && candidates.includes(prev) ? prev : defaultTarget)
            );
            setPrMenuOpen(true);
          },
        });
      } else {
        setNoticeAction(null);
      }
      setNotice(result.message);
      notifyTaskComplete({
        title: t("notify.pushDoneTitle"),
        body: result.message,
      });
    } catch (e) {
      console.error("[GitMerged] push failed:", e);
      const msg = String(e);
      setError(msg);
      notifyTaskComplete({
        title: t("notify.pushFailedTitle"),
        body: msg,
      });
    } finally {
      setPushing(false);
    }
  };

  const openNewBranchDialog = (baseRef: string) => {
    setContextMenu(null);
    setRepoMenuOpen(false);
    setNewBranchName("");
    setCheckoutNewBranch(true);
    setNewBranchModal({ baseRef });
  };

  const handleCreateBranch = async () => {
    if (!repo || !newBranchModal || !newBranchName.trim() || creatingBranch) return;
    setError(null);
    setNotice(null);
    setCreatingBranch(true);
    try {
      const createdName = newBranchName.trim();
      const info = await invoke<RepoInfo>("create_branch_cmd", {
        repoPath: repo.path,
        name: createdName,
        baseRef: newBranchModal.baseRef,
        checkout: checkoutNewBranch,
      });
      setRepo(info);
      setNewBranchModal(null);
      setNewBranchName("");
      bumpRefresh();
      setNotice(t("notice.branchCreated", { branch: createdName }));
    } catch (e) {
      setError(String(e));
    } finally {
      setCreatingBranch(false);
    }
  };

  const handleCheckoutBranch = async (branch: BranchEntry) => {
    if (!repo) return;
    setError(null);
    setNotice(null);
    try {
      const info = await invoke<RepoInfo>("checkout_branch_cmd", {
        repoPath: repo.path,
        branch: branch.name,
        isRemote: branch.isRemote,
      });
      setRepo(info);
      bumpRefresh();
      setNotice(t("notice.branchCheckedOut", { branch: info.branch }));
    } catch (e) {
      setError(String(e));
    }
  };

  const handleRenameBranch = async () => {
    if (!repo || !renameModal || !renameModal.newName.trim()) return;
    setError(null);
    setNotice(null);
    try {
      const nextName = renameModal.newName.trim();
      const info = await invoke<RepoInfo>("rename_branch_cmd", {
        repoPath: repo.path,
        oldName: renameModal.oldName,
        newName: nextName,
      });
      setRepo(info);
      setRenameModal(null);
      bumpRefresh();
      setNotice(t("notice.branchRenamed", { branch: nextName }));
    } catch (e) {
      setError(String(e));
    }
  };

  const handleDeleteBranch = async (branchName: string, force: boolean) => {
    if (!repo) return;
    setError(null);
    setNotice(null);
    try {
      const info = await invoke<RepoInfo>("delete_branch_cmd", {
        repoPath: repo.path,
        branch: branchName,
        force,
      });
      setRepo(info);
      if (compareBranch === branchName) {
        setCompareBranch(null);
        setActiveTab("log");
      }
      bumpRefresh();
      setNotice(t("notice.branchDeleted", { branch: branchName }));
    } catch (e) {
      const msg = String(e);
      const wtMatch = msg.match(/(?:used by worktree|checked out) at ['"]([^'"]+)['"]/i);
      const wtPath = wtMatch?.[1]?.trim();
      if (wtPath && wtPath !== repo.path) {
        setWorktreeBranchDeleteModal({
          branch: branchName,
          forceBranch: force,
          worktreePath: wtPath,
        });
        setForceRemoveWorktree(false);
        setWorktreeBranchDeleteError(null);
        return;
      }
      setError(msg);
    }
  };

  const handleConfirmRemoveWorktreeAndDeleteBranch = async () => {
    if (!repo || !worktreeBranchDeleteModal || removingWorktreeBranch) return;
    const { branch, forceBranch, worktreePath } = worktreeBranchDeleteModal;
    setRemovingWorktreeBranch(true);
    setWorktreeBranchDeleteError(null);
    let worktreeRemoved = false;
    try {
      await invoke<RepoInfo>("worktree_remove_cmd", {
        repoPath: repo.path,
        worktreePath,
        force: forceRemoveWorktree,
      });
      worktreeRemoved = true;
      const info = await invoke<RepoInfo>("delete_branch_cmd", {
        repoPath: repo.path,
        branch,
        force: forceBranch,
      });
      setRepo(info);
      if (compareBranch === branch) {
        setCompareBranch(null);
        setActiveTab("log");
      }
      setWorktreeBranchDeleteModal(null);
      setForceRemoveWorktree(false);
      bumpRefresh();
      setNotice(t("worktree.branchDeletedNotice", { branch }));
    } catch (e) {
      const msg = String(e);
      if (worktreeRemoved) {
        bumpRefresh();
        setWorktreeBranchDeleteModal(null);
        setForceRemoveWorktree(false);
        setError(msg);
      } else {
        setWorktreeBranchDeleteError(msg);
        if (!forceRemoveWorktree && /modified or untracked|use --force/i.test(msg)) {
          setForceRemoveWorktree(true);
        }
      }
    } finally {
      setRemovingWorktreeBranch(false);
    }
  };

  const applyMergeResult = async (result: MergeResult) => {
    setRepo(result.repo);
    bumpRefresh();
    if (result.status === "conflicts") {
      setNotice(result.message);
      if (result.repo.conflicts.length > 0) {
        await selectConflictFile(result.repo.path, result.repo.conflicts[0].path);
      }
    } else {
      setSelectedConflict(null);
      setMergeData(null);
      setNotice(result.message);
      setActiveTab("log");
    }
  };

  const handleRebaseOnto = async (ontoRef: string) => {
    if (!repo) return;
    setError(null);
    setNotice(null);
    setMergingTarget(ontoRef);
    try {
      const result = await invoke<MergeResult>("rebase_branch_cmd", {
        repoPath: repo.path,
        ontoRef,
      });
      await applyMergeResult(result);
    } catch (e) {
      setError(String(e));
    } finally {
      setMergingTarget(null);
    }
  };

  const handleContinueRebase = async () => {
    if (!repo) return;
    setError(null);
    setNotice(null);
    setCompletingMerge(true);
    try {
      const result = await invoke<MergeResult>("continue_rebase_cmd", {
        repoPath: repo.path,
      });
      await applyMergeResult(result);
    } catch (e) {
      setError(String(e));
    } finally {
      setCompletingMerge(false);
    }
  };

  const handleAbortRebase = async () => {
    if (!repo) return;
    setError(null);
    setNotice(null);
    try {
      const info = await invoke<RepoInfo>("abort_rebase_cmd", { repoPath: repo.path });
      setRepo(info);
      setSelectedConflict(null);
      setMergeData(null);
      setActiveTab("log");
      bumpRefresh();
      setNotice(t("notice.rebaseAborted"));
    } catch (e) {
      setError(String(e));
    }
  };

  // Global JetBrains-style shortcuts: Cmd+K (Commit), Cmd+T (Pull), Cmd+Shift+K (Push)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !repo) return;
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (isInput) return;

      const key = e.key.toLowerCase();
      if (key === "b" && !e.shiftKey) {
        e.preventDefault();
        toggleSidebar();
      } else if (key === "k" && e.shiftKey) {
        e.preventDefault();
        if (!pushing && !repo.isMerging && !repo.isRebasing) void handlePushBranch();
      } else if (key === "k") {
        e.preventDefault();
        setActiveTab("commit");
      } else if (key === "t") {
        e.preventDefault();
        if (!pullingTarget && !repo.isMerging && !repo.isRebasing) void handlePullBranch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [repo, pushing, pullingTarget]);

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

  const handleOpenCreatePr = async (targetBranch: string, prTitle?: string, prBody?: string) => {
    if (!repo || !targetBranch) return;
    setError(null);
    setPrMenuOpen(false);
    try {
      await invoke<string>("open_create_pr_cmd", {
        repoPath: repo.path,
        targetBranch,
        title: prTitle ?? null,
        body: prBody ?? null,
      });
    } catch (e) {
      setError(String(e));
    }
  };

  const prGenSeqRef = useRef(0);
  const mergeReviewSeqRef = useRef(0);

  const handleQuickGeneratePr = async (targetBranch: string, skipSyncCheck = false) => {
    if (!repo || !targetBranch || generatingPr || checkingPrSync) return;
    setPrMenuOpen(false);
    const cfg = loadAiConfig();
    if (!isAiConfigured(cfg)) {
      openGlobalAiSettings(t("ai.setupGuide"));
      return;
    }
    if (!skipSyncCheck) {
      setCheckingPrSync(true);
      setError(null);
      try {
        const status = await invoke<PrSyncStatus>("check_pr_sync_status_cmd", {
          repoPath: repo.path,
          targetBranch,
        });
        if (status.needsUpdate) {
          setPrSyncError(null);
          setPrSyncGuard(status);
          return;
        }
      } catch (e) {
        console.warn("check_pr_sync_status_cmd failed:", e);
      } finally {
        setCheckingPrSync(false);
      }
    }
    const seq = ++prGenSeqRef.current;
    setError(null);
    setPrError(null);
    setGeneratingPr(true);
    setPrOutputTarget(targetBranch);
    setPrOutput((prev) => prev ?? "");
    setPrModalMinimized(false);
    setPrModalUnread(false);
    setPrSkillStatus({ submitting: false, result: null, error: null });
    const progressChannel = prAiProgress.start();
    try {
      const prTpl = loadPrTemplate().trim();
      const enabledSkills = supportsSkills(cfg) ? loadEnabledSkillPaths(cfg) : [];
      const skillPaths =
        enabledSkills.length > 0
          ? enabledSkills
          : supportsSkills(cfg)
            ? ((await resolvePrSkillPath(repo.path)) ? [await resolvePrSkillPath(repo.path) as string] : [])
            : [];
      const md = await invoke<string>("ai_generate_pr_cmd", {
        repoPath: repo.path,
        targetBranch,
        prTemplate: prTpl ? prTpl : null,
        skillPaths,
        config: cfg,
        progress: progressChannel,
      });
      if (prGenSeqRef.current === seq) {
        setPrOutput(md);
        if (prModalMinimizedRef.current) {
          setPrModalUnread(true);
        }
        notifyTaskComplete({
          title: t("notify.prGenDoneTitle"),
          body: t("notify.prGenDoneBody", { target: targetBranch }),
          notifyWhenFocused: prModalMinimizedRef.current,
        });
      }
    } catch (e) {
      if (prGenSeqRef.current === seq) {
        const msg = String(e);
        setPrError(msg);
        if (prModalMinimizedRef.current) {
          setPrModalUnread(true);
        }
        notifyTaskComplete({
          title: t("notify.prGenFailedTitle"),
          body: msg,
          notifyWhenFocused: prModalMinimizedRef.current,
        });
      }
    } finally {
      if (prGenSeqRef.current === seq) {
        prAiProgress.stop();
        setGeneratingPr(false);
      }
    }
  };

  const handleConfirmPrSyncUpdate = async () => {
    if (!repo || !prSyncGuard || prSyncUpdating) return;
    const target = prSyncGuard.targetBranch;
    setPrSyncUpdating(true);
    setPrSyncError(null);
    try {
      const result = await invoke<MergeResult>("sync_pr_branch_cmd", {
        repoPath: repo.path,
        targetBranch: target,
      });
      await applyMergeResult(result);
      setPrSyncGuard(null);
      if (result.status !== "conflicts") {
        void handleQuickGeneratePr(target, true);
      }
    } catch (e) {
      setPrSyncError(String(e));
    } finally {
      setPrSyncUpdating(false);
    }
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
      setResolvedConflictFiles([]);
      setMergeReviewOutput(null);
      setActiveTab("log");
      bumpRefresh();
      setNotice(t("notice.mergeCompleted"));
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
      setResolvedConflictFiles([]);
      setMergeReviewOutput(null);
      setActiveTab("log");
      bumpRefresh();
      setNotice(t("notice.mergeAborted"));
    } catch (e) {
      setError(String(e));
    }
  };

  const handleAiReviewMerge = async () => {
    if (!repo || reviewingMergeAi) return;
    const cfg = loadAiConfig();
    if (!isAiConfigured(cfg)) {
      openGlobalAiSettings(t("ai.setupGuide"));
      return;
    }
    const seq = ++mergeReviewSeqRef.current;
    setReviewingMergeAi(true);
    setMergeReviewError(null);
    setMergeReviewOutput((prev) => prev ?? "");
    const progressChannel = mergeReviewProgress.start();
    try {
      const enabledSkills = supportsSkills(cfg) ? loadEnabledSkillPaths(cfg) : [];
      const report = await invoke<string>("ai_review_changes_cmd", {
        repoPath: repo.path,
        files: resolvedConflictFiles,
        skillPaths: enabledSkills,
        config: cfg,
        progress: progressChannel,
      });
      if (mergeReviewSeqRef.current === seq) {
        setMergeReviewOutput(report);
      }
    } catch (e) {
      if (mergeReviewSeqRef.current === seq) {
        setMergeReviewError(String(e));
      }
    } finally {
      if (mergeReviewSeqRef.current === seq) {
        mergeReviewProgress.stop();
        setReviewingMergeAi(false);
      }
    }
  };

  const handleSaveConflict = async (content: string, stage: boolean) => {
    if (!repo || !selectedConflict) return;
    const savedPath = selectedConflict;
    const fileName = savedPath.split("/").pop() ?? savedPath;
    await invoke("save_resolved_file", {
      repoPath: repo.path,
      filePath: savedPath,
      content,
      stage,
    });
    setResolvedConflictFiles((prev) => (prev.includes(savedPath) ? prev : [...prev, savedPath]));
    const info = await invoke<RepoInfo>("refresh_repo", { repoPath: repo.path });
    setRepo(info);
    bumpRefresh();

    if (info.conflicts.length > 0) {
      const stillExists = info.conflicts.some((c) => c.path === savedPath);
      setNoticeAction(null);
      if (!stillExists) {
        await selectConflictFile(info.path, info.conflicts[0].path);
        setNotice(
          t("notice.conflictFileResolved", {
            file: fileName,
            remaining: info.conflicts.length,
          })
        );
      } else {
        setNotice(t("merge.msgSaved"));
      }
    } else {
      setSelectedConflict(null);
      setMergeData(null);
      setActiveTab("commit");
      setNotice(t("notice.allConflictsResolved"));
      if (info.isMerging) {
        setNoticeAction({
          label: t("sidebar.completeMerge"),
          kind: "merge",
          onClick: () => {
            setNotice(null);
            setNoticeAction(null);
            void handleCompleteMerge();
          },
        });
      } else if (info.isRebasing) {
        setNoticeAction({
          label: t("sidebar.continueRebase"),
          kind: "merge",
          onClick: () => {
            setNotice(null);
            setNoticeAction(null);
            void handleContinueRebase();
          },
        });
      } else {
        setNoticeAction(null);
      }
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
    ? t("busy.pulling", { branch: pullingTarget })
    : pushing && repo
      ? t("busy.pushing", { branch: repo.branch })
      : fetching
        ? t("busy.fetching")
        : mergingTarget
          ? t("busy.merging", { branch: mergingTarget })
          : completingMerge
            ? t("busy.completing")
            : null;

  return (
    <div className={IS_WINDOWS ? "app-root is-windows" : "app-root"}>
      {IS_WINDOWS && (
        <WindowsTitleBar
          theme={theme}
          locale={locale}
          repoName={repo ? pathBaseName(repo.path) : undefined}
          branch={repo?.branch}
          onOpenSettings={() => setGlobalAiSettingsOpen(true)}
          onToggleSidebar={toggleSidebar}
          onToggleTheme={toggleTheme}
          onSetLocale={setLocale}
          onCheckUpdate={() => {
            void triggerUpdateCheckRef.current(false);
          }}
        />
      )}
      <div className="app-shell">
      {!sidebarCollapsed && (
        <>
          <aside className="sidebar" style={{ width: `${sidebarWidth}px` }}>
        <div className="brand">
          <div className="brand-left">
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
          <button
            className="icon-btn has-tooltip tooltip-right"
            onClick={toggleSidebar}
            data-tooltip={t("layout.toggleSidebar")}
          >
            <PanelLeftClose size={15} />
          </button>
        </div>

        <div className="sidebar-actions">
          <button className="btn btn-primary btn-full" onClick={handleOpenRepo}>
            <FolderOpen size={14} /> {t("action.openRepo")}
          </button>
        </div>

        {repo && (
          <div className="repo-switcher-wrap">
            <div
              className={`repo-meta clickable ${activeTab === "log" ? "active" : ""}`}
              onClick={() => setActiveTab("log")}
              title={t("tooltip.backToLog")}
            >
              <div className="repo-header">
                <button
                  className="repo-select-trigger has-tooltip"
                  onClick={(e) => {
                    e.stopPropagation();
                    setContextMenu(null);
                    setRepoMenuOpen((v) => !v);
                  }}
                  data-tooltip={t("tooltip.switchRepo")}
                >
                  <span className="repo-path" title={repo.path}>
                    {repo.path.split("/").pop()}
                  </span>
                  <ChevronDown size={13} className="muted-icon" />
                </button>
                <div className="repo-header-btns" onClick={(e) => e.stopPropagation()}>
                  <button
                    className={`icon-btn has-tooltip ${repo.behindCount > 0 ? "icon-btn-behind" : ""}`}
                    onClick={() => handlePullBranch()}
                    disabled={pullingTarget !== null || pushing || repo.isMerging}
                    data-tooltip={
                      repo.behindCount > 0
                        ? t("tooltip.pullBranchBehind", {
                            branch: repo.branch,
                            count: repo.behindCount,
                          })
                        : t("tooltip.pullBranch", { branch: repo.branch })
                    }
                  >
                    <ArrowDownLeft size={14} className={pullingTarget ? "spin" : ""} />
                    {repo.behindCount > 0 && (
                      <span className="behind-dot">{repo.behindCount}</span>
                    )}
                  </button>
                  <button
                    className={`icon-btn has-tooltip ${repo.aheadCount > 0 ? "icon-btn-ahead" : ""}`}
                    onClick={(e) => void handlePushBranch(e.shiftKey)}
                    disabled={pushing || pullingTarget !== null || repo.isMerging}
                    data-tooltip={
                      repo.aheadCount > 0
                        ? t("tooltip.pushBranchAhead", {
                            branch: repo.branch,
                            count: repo.aheadCount,
                          })
                        : t("tooltip.pushBranch", { branch: repo.branch })
                    }
                  >
                    <ArrowUpRight size={14} className={pushing ? "spin" : ""} />
                    {repo.aheadCount > 0 && (
                      <span className="ahead-dot">{repo.aheadCount}</span>
                    )}
                  </button>
                  <button
                    className="icon-btn has-tooltip"
                    onClick={handleFetch}
                    disabled={fetching}
                    data-tooltip={t("tooltip.fetchAll")}
                  >
                    <CloudDownload size={13} className={fetching || autoFetching ? "spin" : ""} />
                  </button>
                  <button
                    className="icon-btn has-tooltip tooltip-right"
                    onClick={handleRefresh}
                    data-tooltip={t("tooltip.refreshRepo")}
                  >
                    <RefreshCw size={13} />
                  </button>
                </div>
              </div>
              <div className="repo-branch">
                <GitBranch size={12} /> {repo.branch}
              </div>
            </div>

            {repoMenuOpen && (
              <div className="repo-dropdown" onClick={(e) => e.stopPropagation()}>
                <div className="repo-dropdown-header">{t("repo.recent")}</div>
                <div className="repo-dropdown-list">
                  {recentRepos.map((p) => {
                    const isCurrentRepo = p === repo.path;
                    const name = p.split("/").pop() || p;
                    return (
                      <div
                        key={p}
                        className={`repo-dropdown-row ${isCurrentRepo ? "active" : ""}`}
                      >
                        <button
                          className="repo-dropdown-item"
                          onClick={() => openRepoByPath(p)}
                          title={p}
                        >
                          <div className="repo-dropdown-name">
                            {isCurrentRepo && <Check size={12} className="icon-accent" />}
                            <span>{name}</span>
                          </div>
                          <div className="repo-dropdown-path">{p}</div>
                        </button>
                        {!isCurrentRepo && (
                          <button
                            className="icon-btn repo-remove-btn"
                            onClick={() => removeRecentRepo(p)}
                            title={t("repo.removeRecent")}
                          >
                            <X size={11} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="context-menu-sep" />
                <button
                  className="context-menu-item"
                  onClick={() => {
                    setRepoMenuOpen(false);
                    void handleOpenRepo();
                  }}
                >
                  <FolderOpen size={13} />
                  <span>{t("repo.openOther")}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {repo?.isMerging && (
          <div className="merging-banner">
            <div className="merging-banner-title">
              <GitMerge size={13} />
              {repo.conflicts.length > 0
                ? t("sidebar.mergingConflicts", { count: repo.conflicts.length })
                : t("sidebar.mergingReady")}
            </div>
            <div className="merging-banner-actions">
              <button
                className="btn btn-primary btn-sm"
                disabled={repo.conflicts.length > 0 || completingMerge}
                onClick={handleCompleteMerge}
              >
                <CheckCircle2 size={12} />
                {completingMerge ? t("sidebar.committing") : t("sidebar.completeMerge")}
              </button>
              <button className="btn btn-danger btn-sm" onClick={handleAbortMerge}>
                <XCircle size={12} /> {t("sidebar.abort")}
              </button>
            </div>
          </div>
        )}

        {repo?.isRebasing && (
          <div className="merging-banner">
            <div className="merging-banner-title">
              <GitMerge size={13} />
              {repo.conflicts.length > 0
                ? t("sidebar.rebasingConflicts", { count: repo.conflicts.length })
                : t("sidebar.rebasingReady")}
            </div>
            <div className="merging-banner-actions">
              <button
                className="btn btn-primary btn-sm"
                disabled={repo.conflicts.length > 0 || completingMerge}
                onClick={handleContinueRebase}
              >
                <CheckCircle2 size={12} />
                {t("sidebar.continueRebase")}
              </button>
              <button className="btn btn-danger btn-sm" onClick={handleAbortRebase}>
                <XCircle size={12} /> {t("sidebar.abort")}
              </button>
            </div>
          </div>
        )}

        {repo && repo.conflicts.length > 0 && (
          <div className="conflict-section">
            <div className="section-label">
              {t("sidebar.conflictedFiles", { count: repo.conflicts.length })}
            </div>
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
            <div className="branch-search-row">
              <div className="branch-search">
                <Search size={12} />
                <input
                  type="text"
                  placeholder={t("sidebar.filterBranches")}
                  value={branchQuery}
                  onChange={(e) => setBranchQuery(e.target.value)}
                />
              </div>
              <button
                className="btn-icon-square has-tooltip tooltip-right"
                disabled={repo.isMerging}
                onClick={() => openNewBranchDialog(repo.branch)}
                data-tooltip={t("branch.newBtnHint")}
              >
                <Plus size={14} />
              </button>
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
              <StashTagsPanel
                repoPath={repo.path}
                tagsCount={repo.tagsCount}
                refreshToken={refreshToken}
                disabled={repo.isMerging || repo.isRebasing}
                onRepoUpdated={(nextRepo, msg) => {
                  setRepo(nextRepo);
                  setError(null);
                  if (msg) setNotice(msg);
                  bumpRefresh();
                }}
                onError={(err) => setError(err)}
              />
              <WorktreesPanel
                repoPath={repo.path}
                refreshToken={refreshToken}
                disabled={repo.isMerging || repo.isRebasing}
                onOpenWorktree={(p) => void openRepoByPath(p)}
                onRepoUpdated={(nextRepo, msg) => {
                  setRepo(nextRepo);
                  setError(null);
                  if (msg) setNotice(msg);
                  bumpRefresh();
                }}
                onError={(err) => setError(err)}
              />
            </div>
          </div>
        )}

        {availableUpdate && (
          <div className="sidebar-update-footer">
            <button
              className="sidebar-update-btn has-tooltip"
              onClick={() =>
                setUpdateModal({ status: "available", update: availableUpdate })
              }
              data-tooltip={t("update.badgeTooltip", {
                version: availableUpdate.version,
              })}
            >
              <span className="sidebar-update-dot" aria-hidden="true" />
              <Sparkles size={13} className="sidebar-update-icon" />
              <span className="sidebar-update-text">
                {t("update.sidebarBanner", { version: availableUpdate.version })}
              </span>
            </button>
          </div>
        )}
      </aside>
          <ResizeHandle
            direction="horizontal"
            onDragDelta={(delta) => setSidebarWidth((w) => w + delta)}
            onDoubleClick={() => setSidebarWidth(256)}
            title={t("layout.dragResize")}
          />
        </>
      )}

      <main className="main-area">
        {openRepoTabs.length > 0 && (
          <div className="repo-tabs-bar">
            {sidebarCollapsed && (
              <button
                className="icon-btn repo-tab-sidebar-btn has-tooltip"
                onClick={toggleSidebar}
                data-tooltip={t("layout.toggleSidebar")}
              >
                <PanelLeftOpen size={15} />
              </button>
            )}
            {sidebarCollapsed && availableUpdate && (
              <button
                className="lang-btn update-available-btn repo-tab-update-btn has-tooltip"
                onClick={() =>
                  setUpdateModal({ status: "available", update: availableUpdate })
                }
                data-tooltip={t("update.badgeTooltip", {
                  version: availableUpdate.version,
                })}
              >
                <Sparkles size={11} />
                <span>{t("update.badge", { version: availableUpdate.version })}</span>
              </button>
            )}
            <div className="repo-tabs-scroll">
              {openRepoTabs.map((tabPath) => {
                const isActive = repo?.path === tabPath;
                const name = pathBaseName(tabPath);
                const tabChanges = isActive
                  ? (repo?.changesCount ?? 0)
                  : (tabChangeCounts[tabPath] ?? 0);
                return (
                  <div
                    key={tabPath}
                    className={`repo-tab-item ${isActive ? "active" : ""}`}
                    onClick={() => {
                      if (!isActive) void openRepoByPath(tabPath);
                    }}
                    title={tabPath}
                  >
                    <FolderGit2 size={12} className="repo-tab-icon" />
                    <span className="repo-tab-name">{name}</span>
                    {isActive && repo && (
                      <span className="repo-tab-branch">{repo.branch}</span>
                    )}
                    {tabChanges > 0 && (
                      <span className="repo-tab-count" title={`${tabChanges}`}>
                        {tabChanges}
                      </span>
                    )}
                    <button
                      className="repo-tab-close"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeRepoTab(tabPath);
                      }}
                      title={t("tabs.closeRepo")}
                    >
                      <X size={11} />
                    </button>
                  </div>
                );
              })}
            </div>
            <button
              className="icon-btn repo-tab-add"
              onClick={handleOpenRepo}
              title={t("tabs.openRepo")}
            >
              <Plus size={13} />
            </button>
          </div>
        )}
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
                {noticeAction && (
                  <button
                    className="toast-action-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      noticeAction.onClick();
                    }}
                  >
                    {noticeAction.kind === "merge" ? (
                      <GitMerge size={12} />
                    ) : (
                      <GitPullRequest size={12} />
                    )}
                    <span>{noticeAction.label}</span>
                  </button>
                )}
                <button
                  className="toast-close"
                  onClick={() => {
                    setNotice(null);
                    setNoticeAction(null);
                  }}
                >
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
          <>
            <div className="welcome-screen">
              <h1>GitMerged</h1>
              <p>{t("app.tagline")}</p>
              <div className="welcome-actions">
                <button className="btn btn-primary" onClick={handleOpenRepo}>
                  <FolderOpen size={15} /> {t("action.openGitRepo")}
                </button>
              </div>
              {recentRepos.length > 0 && (
                <div className="welcome-recents">
                  <div className="section-label">{t("repo.recent")}</div>
                  <div className="welcome-recent-list">
                    {recentRepos.map((p) => (
                      <button
                        key={p}
                        className="welcome-recent-item"
                        onClick={() => openRepoByPath(p)}
                        title={p}
                      >
                        <span className="welcome-recent-name">{pathBaseName(p)}</span>
                        <span className="welcome-recent-path">{p}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="top-tabs">
              {sidebarCollapsed && openRepoTabs.length === 0 && (
                <>
                  <button
                    className="icon-btn sidebar-toggle-btn has-tooltip"
                    onClick={toggleSidebar}
                    data-tooltip={t("layout.toggleSidebar")}
                  >
                    <PanelLeftOpen size={15} />
                  </button>
                  {availableUpdate && (
                    <button
                      className="lang-btn update-available-btn has-tooltip"
                      onClick={() =>
                        setUpdateModal({ status: "available", update: availableUpdate })
                      }
                      data-tooltip={t("update.badgeTooltip", {
                        version: availableUpdate.version,
                      })}
                      style={{ marginRight: "6px" }}
                    >
                      <Sparkles size={11} />
                      <span>{t("update.badge", { version: availableUpdate.version })}</span>
                    </button>
                  )}
                </>
              )}
              <button
                className={`top-tab ${activeTab === "log" ? "active" : ""}`}
                onClick={() => setActiveTab("log")}
              >
                <GitCommitHorizontal size={14} /> {t("tab.gitLog")}
              </button>
              <button
                className={`top-tab ${activeTab === "commit" ? "active" : ""}`}
                onClick={() => setActiveTab("commit")}
              >
                <FileDiff size={14} /> {t("tab.commit")}
                {repo.changesCount > 0 && (
                  <span className="tab-count">{repo.changesCount}</span>
                )}
              </button>
              {compareBranch && (
                <button
                  className={`top-tab ${activeTab === "compare" ? "active" : ""}`}
                  onClick={() => setActiveTab("compare")}
                >
                  <GitCompareArrows size={14} /> {t("tab.compare", { branch: compareBranch })}
                </button>
              )}
              {mergeData && (
                <button
                  className={`top-tab ${activeTab === "merge" ? "active" : ""}`}
                  onClick={() => setActiveTab("merge")}
                >
                  <GitMerge size={14} />{" "}
                  {t("tab.merge", { file: pathBaseName(mergeData.filePath) })}
                </button>
              )}
              <div className="top-tabs-spacer" />
              <div
                className="pr-menu-wrap"
                onClick={(e) => e.stopPropagation()}
                style={{ marginRight: "6px" }}
              >
                {prOutput !== null && prModalMinimized && (
                  <button
                    type="button"
                    className={`pr-bg-pill ${
                      prError || prSkillStatus.error
                        ? "is-error"
                        : generatingPr || prSkillStatus.submitting
                          ? "is-running"
                          : "is-done"
                    }`}
                    title={t("pr.pillHint")}
                    onClick={() => {
                      setPrModalMinimized(false);
                      setPrModalUnread(false);
                    }}
                  >
                    {generatingPr || prSkillStatus.submitting ? (
                      <RefreshCw size={12} className="spin" />
                    ) : (
                      <Sparkles size={12} />
                    )}
                    <span>
                      {generatingPr
                        ? t("pr.pillGenerating")
                        : prSkillStatus.submitting
                          ? t("pr.pillSubmitting")
                          : prError || prSkillStatus.error
                            ? t("pr.pillFailed")
                            : prSkillStatus.result
                              ? t("pr.pillSubmitted")
                              : t("pr.pillReady")}
                    </span>
                    {prModalUnread && <span className="pr-bg-pill-dot" aria-hidden="true" />}
                  </button>
                )}
                <button
                  className={`lang-btn pr-trigger-btn has-tooltip tooltip-right ${
                    prMenuOpen ? "is-open" : ""
                  }`}
                  disabled={prTargetCandidates.length === 0}
                  onClick={() => {
                    setContextMenu(null);
                    setRepoMenuOpen(false);
                    setAutoFetchMenuOpen(false);
                    setPrMenuOpen((v) => !v);
                  }}
                  data-tooltip={
                    prTargetCandidates.length > 0
                      ? t("pr.menuTooltip", {
                          source: repo.branch,
                          target: prTargetBranch || prTargetCandidates[0],
                        })
                      : t("pr.noTargetBranch")
                  }
                >
                  <GitPullRequest size={12} />
                  <span>{t("ai.createPrBtn")}</span>
                  <ChevronDown size={11} className="muted-icon" />
                </button>
                {prMenuOpen && prTargetCandidates.length > 0 && (
                  <div className="pr-menu">
                    <div className="repo-dropdown-header">
                      {t("pr.menuHeader", { source: repo.branch })}
                    </div>
                    <div className="pr-target-row">
                      <span className="pr-target-label">{t("pr.targetBranch")}</span>
                      <button
                        type="button"
                        className={`pr-target-trigger ${prTargetPickerOpen ? "is-open" : ""}`}
                        onClick={() => {
                          setPrTargetPickerOpen((v) => !v);
                          setPrBranchQuery("");
                        }}
                        title={prTargetBranch}
                      >
                        <GitBranch size={12} className="muted-icon" />
                        <span className="pr-target-value">{prTargetBranch}</span>
                        <ChevronDown size={11} className="muted-icon" />
                      </button>
                    </div>
                    {prTargetPickerOpen && (
                      <div className="pr-branch-picker">
                        <div className="pr-branch-search-wrap">
                          <Search size={12} className="pr-branch-search-icon" />
                          <input
                            type="text"
                            className="pr-branch-search-input"
                            placeholder={t("log.branchSearchPlaceholder")}
                            value={prBranchQuery}
                            autoFocus
                            onChange={(e) => setPrBranchQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                const picked = filteredPrTargetCandidates[0];
                                if (picked) {
                                  setPrTargetBranch(picked);
                                  if (repo) savePrTarget(repo.path, repo.branch, picked);
                                  setPrTargetPickerOpen(false);
                                  setPrBranchQuery("");
                                }
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                e.stopPropagation();
                                setPrTargetPickerOpen(false);
                                setPrBranchQuery("");
                              }
                            }}
                          />
                          {prBranchQuery && (
                            <button
                              type="button"
                              className="pr-branch-search-clear"
                              onClick={() => setPrBranchQuery("")}
                            >
                              <X size={11} />
                            </button>
                          )}
                        </div>
                        <div className="pr-branch-list">
                          {filteredPrTargetCandidates.length === 0 ? (
                            <div className="pr-branch-empty">{t("log.noBranchMatch")}</div>
                          ) : (
                            renderPrBranchTreeNodes(prBranchTree, 0)
                          )}
                        </div>
                      </div>
                    )}
                    <div className="context-menu-sep" />
                    <button
                      className="context-menu-item primary"
                      disabled={!prTargetBranch || generatingPr}
                      onClick={() => void handleQuickGeneratePr(prTargetBranch)}
                    >
                      <Sparkles size={13} />
                      <span>{t("pr.actionAiGenerate")}</span>
                    </button>
                    <button
                      className="context-menu-item"
                      disabled={!prTargetBranch}
                      onClick={() => void handleOpenCreatePr(prTargetBranch)}
                    >
                      <ExternalLink size={13} />
                      <span>{t("pr.actionOpenBrowser")}</span>
                    </button>
                    <button
                      className="context-menu-item"
                      disabled={!prTargetBranch}
                      onClick={() => {
                        setPrMenuOpen(false);
                        handleCompareBranch(prTargetBranch);
                      }}
                    >
                      <GitCompareArrows size={13} />
                      <span>{t("pr.actionCompare")}</span>
                    </button>
                  </div>
                )}
              </div>
              <div
                className="autofetch-wrap"
                onClick={(e) => e.stopPropagation()}
                style={{ marginRight: "6px" }}
              >
                <button
                  className={`lang-btn ai-engine-btn has-tooltip tooltip-right ${
                    aiSummary.configured ? "is-on" : ""
                  }`}
                  onClick={() => {
                    setContextMenu(null);
                    setRepoMenuOpen(false);
                    setAutoFetchMenuOpen(false);
                    setPrMenuOpen(false);
                    setAiMenuOpen((v) => !v);
                  }}
                  data-tooltip={
                    aiSummary.configured
                      ? t("ai.currentEngine", { name: aiSummary.detail })
                      : t("ai.settingsBtn")
                  }
                >
                  <Settings size={12} />
                  <span>
                    {aiSummary.configured
                      ? activeAiProfile.name || aiSummary.label
                      : "AI"}
                  </span>
                  <ChevronDown size={11} className="muted-icon" />
                </button>
                {aiMenuOpen && (
                  <div className="autofetch-menu ai-profile-menu">
                    <div className="repo-dropdown-header">{t("ai.profileMenuHeader")}</div>
                    {aiProfiles.map((p) => {
                      const isCur = p.id === activeAiProfile.id;
                      const label = p.name.trim() || getAiConfigSummary(p.config).label;
                      return (
                        <button
                          key={p.id}
                          className={`context-menu-item ${isCur ? "autofetch-active" : ""}`}
                          onClick={() => {
                            setAiMenuOpen(false);
                            const switched = setActiveAiProfile(p.id);
                            if (switched) {
                              setNotice(t("ai.profileSwitched", { name: label }));
                            }
                          }}
                        >
                          <Check
                            size={12}
                            className={isCur ? "icon-accent" : "icon-placeholder"}
                          />
                          <span className="ai-profile-menu-name">{label}</span>
                          {p.enabledSkills.length > 0 && (
                            <span className="tree-count">{p.enabledSkills.length}</span>
                          )}
                        </button>
                      );
                    })}
                    <div className="context-menu-sep" />
                    <button
                      className="context-menu-item"
                      onClick={() => {
                        setAiMenuOpen(false);
                        setGlobalAiSettingsOpen(true);
                      }}
                    >
                      <Settings size={12} />
                      <span>{t("ai.profileManage")}</span>
                    </button>
                  </div>
                )}
              </div>
              <button
                className={`lang-btn skills-trigger-btn has-tooltip tooltip-right ${
                  canUseSkills && enabledSkillsCount > 0 ? "is-on" : ""
                }`}
                disabled={!canUseSkills}
                onClick={() => setSkillModalOpen(true)}
                data-tooltip={canUseSkills ? t("skills.title") : t("ai.notConfigured")}
                style={{ marginRight: "6px" }}
              >
                <Zap size={12} />
                <span>{t("skills.btn")}</span>
                {canUseSkills && enabledSkillsCount > 0 && (
                  <span className="skills-count-badge">{enabledSkillsCount}</span>
                )}
              </button>
              <div className="autofetch-wrap" onClick={(e) => e.stopPropagation()}>
                <button
                  className={`lang-btn autofetch-btn has-tooltip tooltip-right ${
                    autoFetchMinutes > 0 ? "is-on" : ""
                  }`}
                  onClick={() => {
                    setContextMenu(null);
                    setRepoMenuOpen(false);
                    setPrMenuOpen(false);
                    setAutoFetchMenuOpen((v) => !v);
                  }}
                  data-tooltip={
                    autoFetching
                      ? t("autofetch.syncing")
                      : autoFetchMinutes > 0
                        ? t("autofetch.tooltipOn", {
                            minutes: autoFetchMinutes,
                            time: formatSyncTime(lastFetchedAt, t("autofetch.never")),
                          })
                        : t("autofetch.tooltipOff")
                  }
                >
                  <CloudDownload
                    size={12}
                    className={autoFetching || fetching ? "spin" : ""}
                  />
                  <span>
                    {autoFetchMinutes > 0
                      ? t("autofetch.shortInterval", { minutes: autoFetchMinutes })
                      : t("autofetch.shortOff")}
                  </span>
                  <ChevronDown size={11} className="muted-icon" />
                </button>
                {autoFetchMenuOpen && (
                  <div className="autofetch-menu">
                    <div className="repo-dropdown-header">{t("autofetch.title")}</div>
                    {AUTO_FETCH_OPTIONS.map((mins) => (
                      <button
                        key={mins}
                        className={`context-menu-item ${
                          autoFetchMinutes === mins ? "autofetch-active" : ""
                        }`}
                        onClick={() => handleSelectAutoFetch(mins)}
                      >
                        <Check
                          size={12}
                          className={
                            autoFetchMinutes === mins ? "icon-accent" : "icon-placeholder"
                          }
                        />
                        <span>
                          {mins === 0
                            ? t("autofetch.off")
                            : t("autofetch.interval", { minutes: mins })}
                        </span>
                      </button>
                    ))}
                    <div className="context-menu-sep" />
                    <button
                      className="context-menu-item"
                      disabled={fetching}
                      onClick={() => {
                        setAutoFetchMenuOpen(false);
                        void handleFetch();
                      }}
                    >
                      <RefreshCw size={12} className={fetching ? "spin" : ""} />
                      <span>{t("autofetch.fetchNow")}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {(repo.isMerging || repo.isRebasing) && repo.conflicts.length === 0 && (
              <div className="merge-resolved-banner">
                <div className="merge-resolved-banner-info">
                  <CheckCircle2 size={16} className="merge-resolved-banner-icon" />
                  <div className="merge-resolved-banner-text">
                    <strong>{t("merge.resolvedBannerTitle")}</strong>
                    <span>
                      {repo.isMerging
                        ? t("merge.resolvedBannerDescMerge")
                        : t("merge.resolvedBannerDescRebase")}
                    </span>
                  </div>
                </div>
                <div className="merge-resolved-banner-actions">
                  <button
                    className="btn btn-sm btn-ai"
                    disabled={reviewingMergeAi}
                    onClick={() => void handleAiReviewMerge()}
                  >
                    {reviewingMergeAi ? (
                      <RefreshCw size={12} className="spin" />
                    ) : (
                      <Sparkles size={12} />
                    )}
                    <span>
                      {reviewingMergeAi ? t("merge.aiReviewing") : t("merge.aiReviewBtn")}
                    </span>
                  </button>
                  {repo.isMerging ? (
                    <button
                      className="btn btn-sm btn-success"
                      disabled={completingMerge}
                      onClick={() => void handleCompleteMerge()}
                    >
                      <GitMerge size={12} />
                      <span>
                        {completingMerge ? t("sidebar.committing") : t("sidebar.completeMerge")}
                      </span>
                    </button>
                  ) : (
                    <button
                      className="btn btn-sm btn-success"
                      disabled={completingMerge}
                      onClick={() => void handleContinueRebase()}
                    >
                      <GitMerge size={12} />
                      <span>{t("sidebar.continueRebase")}</span>
                    </button>
                  )}
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() =>
                      void (repo.isMerging ? handleAbortMerge() : handleAbortRebase())
                    }
                  >
                    <XCircle size={12} />
                    <span>{t("sidebar.abort")}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="tab-body">
              {activeTab === "log" && (
                <GitLogView
                  key={repo.path}
                  repoPath={repo.path}
                  branches={repo.branches}
                  refreshToken={refreshToken}
                  disabled={repo.isMerging || repo.isRebasing}
                  onRepoUpdated={(nextRepo, msg) => {
                    repoMutationSeqRef.current += 1;
                    setRepo(nextRepo);
                    setError(null);
                    if (msg) setNotice(msg);
                    bumpRefresh();
                  }}
                  onMergeResult={applyMergeResult}
                  onError={(err) => setError(err)}
                />
              )}

              {activeTab === "commit" && (
                <CommitView
                  key={repo.path}
                  repoPath={repo.path}
                  stashesCount={repo.stashesCount}
                  aheadCount={repo.aheadCount}
                  pushing={pushing}
                  refreshToken={refreshToken}
                  disabled={repo.isMerging || repo.isRebasing}
                  onPush={() => handlePushBranch(false)}
                  onRepoUpdated={(nextRepo, msg) => {
                    repoMutationSeqRef.current += 1;
                    setRepo(nextRepo);
                    setError(null);
                    if (msg) setNotice(msg);
                    bumpRefresh();
                  }}
                  onChangesCountChange={(count) => {
                    setRepo((prev) =>
                      prev && prev.path === repo.path && prev.changesCount !== count
                        ? { ...prev, changesCount: count }
                        : prev
                    );
                  }}
                  onMergeResult={applyMergeResult}
                  onError={(err) => setError(err)}
                />
              )}

              {activeTab === "compare" && compareBranch && (
                <BranchCompareView
                  key={`${repo.path}::${compareBranch}`}
                  repoPath={repo.path}
                  targetBranch={compareBranch}
                  isMerging={repo.isMerging}
                  mergingTarget={mergingTarget}
                  refreshToken={refreshToken}
                  onMerge={handleMergeBranch}
                  onMergeResult={applyMergeResult}
                  onOpenAiSettings={openGlobalAiSettings}
                />
              )}

              {mergeData && (
                <div
                  style={{
                    display: activeTab === "merge" ? "flex" : "none",
                    flex: 1,
                    minHeight: 0,
                    minWidth: 0,
                  }}
                >
                  <MergeWorkspace
                    repoPath={repo?.path}
                    data={mergeData}
                    onSave={handleSaveConflict}
                    onOpenAiSettings={openGlobalAiSettings}
                  />
                </div>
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

          <button
            className="context-menu-item"
            disabled={repo.isMerging}
            onClick={() => openNewBranchDialog(contextMenu.branch.name)}
          >
            <Plus size={13} />
            <span>{t("menu.newBranchFrom", { branch: contextMenu.branch.name })}</span>
          </button>

          {!contextMenu.branch.isCurrent && (
            <button
              className="context-menu-item"
              disabled={repo.isMerging}
              onClick={() => {
                const target = contextMenu.branch;
                setContextMenu(null);
                void handleCheckoutBranch(target);
              }}
            >
              <GitBranch size={13} />
              <span>{t("menu.checkout", { branch: contextMenu.branch.name })}</span>
            </button>
          )}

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
              <ArrowDownLeft size={13} />
              <span>
                {contextMenu.branch.isCurrent
                  ? t("menu.pullCurrent", { branch: contextMenu.branch.name })
                  : t("menu.pullUpdate", { branch: contextMenu.branch.name })}
              </span>
            </button>
          )}

          {contextMenu.branch.isCurrent && (
            <>
              <button
                className="context-menu-item primary"
                disabled={repo.isMerging || pushing}
                onClick={() => {
                  setContextMenu(null);
                  void handlePushBranch(false);
                }}
              >
                <ArrowUpRight size={13} />
                <span>{t("menu.pushCurrent", { branch: contextMenu.branch.name })}</span>
              </button>
              <button
                className="context-menu-item danger"
                disabled={repo.isMerging || pushing}
                onClick={() => {
                  setContextMenu(null);
                  void handlePushBranch(true);
                }}
              >
                <ArrowUpRight size={13} />
                <span>{t("push.forceWithLease")}</span>
              </button>
            </>
          )}

          {!contextMenu.branch.isCurrent && (
            <>
              <button
                className="context-menu-item primary"
                disabled={repo.isMerging || repo.isRebasing || mergingTarget === contextMenu.branch.name}
                onClick={() => {
                  const target = contextMenu.branch.name;
                  setContextMenu(null);
                  void handleMergeBranch(target);
                }}
              >
                <GitMerge size={13} />
                <span>
                  {t("menu.mergeInto", {
                    source: contextMenu.branch.name,
                    target: repo.branch,
                  })}
                </span>
              </button>

              <button
                className="context-menu-item"
                disabled={repo.isMerging || repo.isRebasing || mergingTarget === contextMenu.branch.name}
                onClick={() => {
                  const target = contextMenu.branch.name;
                  setContextMenu(null);
                  void handleRebaseOnto(target);
                }}
              >
                <GitMerge size={13} />
                <span>
                  {t("menu.rebaseOnto", {
                    source: contextMenu.branch.name,
                    target: repo.branch,
                  })}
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
                <span>{t("menu.compareWith", { target: repo.branch })}</span>
              </button>

              <button
                className="context-menu-item"
                onClick={() => {
                  const target = contextMenu.branch.name;
                  setContextMenu(null);
                  void handleOpenCreatePr(target);
                }}
              >
                <GitPullRequest size={13} />
                <span>
                  {t("menu.createPrTo", {
                    source: repo.branch,
                    target: contextMenu.branch.name,
                  })}
                </span>
              </button>

              <div className="context-menu-sep" />
            </>
          )}

          {!contextMenu.branch.isRemote && (
            <button
              className="context-menu-item"
              disabled={repo.isMerging || repo.isRebasing}
              onClick={() => {
                const name = contextMenu.branch.name;
                setContextMenu(null);
                setRenameModal({ oldName: name, newName: name });
              }}
            >
              <Pencil size={13} />
              <span>{t("menu.renameBranch", { branch: contextMenu.branch.name })}</span>
            </button>
          )}

          {!contextMenu.branch.isRemote && !contextMenu.branch.isCurrent && (
            <>
              <button
                className="context-menu-item danger"
                disabled={repo.isMerging || repo.isRebasing}
                onClick={() => {
                  const name = contextMenu.branch.name;
                  setContextMenu(null);
                  void handleDeleteBranch(name, false);
                }}
              >
                <Trash2 size={13} />
                <span>{t("menu.deleteBranch", { branch: contextMenu.branch.name })}</span>
              </button>
              <button
                className="context-menu-item danger"
                disabled={repo.isMerging || repo.isRebasing}
                onClick={() => {
                  const name = contextMenu.branch.name;
                  setContextMenu(null);
                  void handleDeleteBranch(name, true);
                }}
              >
                <Trash2 size={13} />
                <span>{t("menu.forceDeleteBranch", { branch: contextMenu.branch.name })}</span>
              </button>
            </>
          )}

          <button
            className="context-menu-item"
            onClick={() => {
              const name = contextMenu.branch.name;
              setContextMenu(null);
              navigator.clipboard?.writeText(name).catch(() => {});
              setNotice(t("notice.copiedBranch", { branch: name }));
            }}
          >
            <Copy size={13} />
            <span>{t("menu.copyBranch")}</span>
          </button>
        </div>
      )}

      {newBranchModal && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!creatingBranch) setNewBranchModal(null);
          }}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">
                <GitBranch size={14} />
                <span>{t("branch.newTitle")}</span>
              </div>
              <button
                className="icon-btn"
                disabled={creatingBranch}
                onClick={() => setNewBranchModal(null)}
              >
                <X size={14} />
              </button>
            </div>

            <div className="modal-body">
              <div className="modal-field">
                <span className="modal-label">{t("branch.baseLabel")}</span>
                <code className="modal-base-pill">{newBranchModal.baseRef}</code>
              </div>

              <label className="modal-field">
                <span className="modal-label">{t("branch.nameLabel")}</span>
                <input
                  className="modal-input"
                  type="text"
                  autoFocus
                  placeholder={t("branch.namePlaceholder")}
                  value={newBranchName}
                  onChange={(e) => setNewBranchName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && newBranchName.trim()) {
                      e.preventDefault();
                      void handleCreateBranch();
                    } else if (e.key === "Escape" && !creatingBranch) {
                      setNewBranchModal(null);
                    }
                  }}
                />
              </label>

              <label className="modal-checkbox">
                <input
                  type="checkbox"
                  checked={checkoutNewBranch}
                  onChange={(e) => setCheckoutNewBranch(e.target.checked)}
                />
                <span>{t("branch.checkoutAfter")}</span>
              </label>
            </div>

            <div className="modal-footer">
              <button
                className="btn"
                disabled={creatingBranch}
                onClick={() => setNewBranchModal(null)}
              >
                {t("branch.cancel")}
              </button>
              <button
                className="btn btn-primary"
                disabled={!newBranchName.trim() || creatingBranch}
                onClick={handleCreateBranch}
              >
                {creatingBranch ? t("branch.creating") : t("branch.create")}
              </button>
            </div>
          </div>
        </div>
      )}

      {renameModal && (
        <div className="modal-backdrop" onClick={() => setRenameModal(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">
                <Pencil size={14} />
                <span>{t("branch.renameTitle")}</span>
              </div>
              <button className="icon-btn" onClick={() => setRenameModal(null)}>
                <X size={14} />
              </button>
            </div>
            <div className="modal-body">
              <input
                className="modal-input"
                type="text"
                autoFocus
                value={renameModal.newName}
                onChange={(e) =>
                  setRenameModal((prev) => (prev ? { ...prev, newName: e.target.value } : null))
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" && renameModal.newName.trim()) void handleRenameBranch();
                  if (e.key === "Escape") setRenameModal(null);
                }}
              />
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setRenameModal(null)}>
                {t("branch.cancel")}
              </button>
              <button
                className="btn btn-primary"
                disabled={!renameModal.newName.trim()}
                onClick={handleRenameBranch}
              >
                {t("branch.renameSave")}
              </button>
            </div>
          </div>
        </div>
      )}

      {mergeReviewOutput !== null && (
        <AiOutputModal
          title={t("merge.aiReviewTitle")}
          content={mergeReviewOutput}
          loading={reviewingMergeAi}
          error={mergeReviewError}
          onRetry={() => void handleAiReviewMerge()}
          progress={mergeReviewProgress.progress}
          loadingLabel={t("merge.aiReviewing")}
          onClose={() => {
            if (reviewingMergeAi) {
              mergeReviewSeqRef.current += 1;
              mergeReviewProgress.stop();
              setReviewingMergeAi(false);
            }
            setMergeReviewOutput(null);
            setMergeReviewError(null);
          }}
        />
      )}

      {worktreeBranchDeleteModal && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!removingWorktreeBranch) {
              setWorktreeBranchDeleteModal(null);
              setWorktreeBranchDeleteError(null);
            }
          }}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">
                <Trash2 size={14} />
                <span>{t("worktree.branchDeleteTitle")}</span>
              </div>
              <button
                className="icon-btn"
                disabled={removingWorktreeBranch}
                onClick={() => {
                  setWorktreeBranchDeleteModal(null);
                  setWorktreeBranchDeleteError(null);
                }}
              >
                <X size={14} />
              </button>
            </div>
            <div className="modal-body">
              <div className="modal-field">
                <span className="modal-label">
                  {t("worktree.branchDeleteDesc", {
                    branch: worktreeBranchDeleteModal.branch,
                  })}
                </span>
                <code className="modal-base-pill" style={{ wordBreak: "break-all" }}>
                  {worktreeBranchDeleteModal.worktreePath}
                </code>
              </div>
              <label className="modal-checkbox">
                <input
                  type="checkbox"
                  checked={forceRemoveWorktree}
                  disabled={removingWorktreeBranch}
                  onChange={(e) => setForceRemoveWorktree(e.target.checked)}
                />
                <span>{t("worktree.forceCheck")}</span>
              </label>
              {worktreeBranchDeleteError && (
                <div
                  style={{
                    fontSize: "12px",
                    color: "#ff9ca5",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {worktreeBranchDeleteError}
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-sm"
                disabled={removingWorktreeBranch}
                onClick={() => {
                  setWorktreeBranchDeleteModal(null);
                  setWorktreeBranchDeleteError(null);
                }}
              >
                {t("branch.cancel")}
              </button>
              <button
                className="btn btn-sm btn-danger"
                disabled={removingWorktreeBranch}
                onClick={() => void handleConfirmRemoveWorktreeAndDeleteBranch()}
              >
                {removingWorktreeBranch
                  ? t("worktree.branchDeleting")
                  : t("worktree.branchDeleteConfirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      {prSyncGuard && (
        <PrSyncGuardModal
          status={prSyncGuard}
          updating={prSyncUpdating}
          error={prSyncError}
          onUpdate={() => void handleConfirmPrSyncUpdate()}
          onContinueAnyway={() => {
            const target = prSyncGuard.targetBranch;
            setPrSyncGuard(null);
            setPrSyncError(null);
            void handleQuickGeneratePr(target, true);
          }}
          onClose={() => {
            setPrSyncGuard(null);
            setPrSyncError(null);
          }}
        />
      )}

      {prOutput !== null && (
        <AiOutputModal
          title={t("ai.prTitle")}
          content={prOutput}
          loading={generatingPr}
          error={prError}
          onRetry={prOutputTarget ? () => void handleQuickGeneratePr(prOutputTarget) : undefined}
          progress={prAiProgress.progress}
          loadingLabel={t("ai.prGenerating")}
          onCreatePr={(prTitle, prBody) =>
            void handleOpenCreatePr(prOutputTarget, prTitle, prBody)
          }
          skillPrContext={
            repo && prOutputTarget
              ? { repoPath: repo.path, targetBranch: prOutputTarget }
              : null
          }
          minimized={prModalMinimized}
          onMinimize={() => {
            setPrModalMinimized(true);
            setPrModalUnread(false);
          }}
          onSkillPrStatusChange={(status) => {
            setPrSkillStatus(status);
            if (!status.submitting && (status.result || status.error)) {
              if (prModalMinimizedRef.current) {
                setPrModalUnread(true);
              }
              if (status.result) {
                notifyTaskComplete({
                  title: t("notify.prSubmitDoneTitle"),
                  body: status.result.prUrl || prOutputTarget,
                  notifyWhenFocused: prModalMinimizedRef.current,
                });
              } else if (status.error) {
                notifyTaskComplete({
                  title: t("notify.prSubmitFailedTitle"),
                  body: status.error,
                  notifyWhenFocused: prModalMinimizedRef.current,
                });
              }
            }
          }}
          onClose={() => {
            if (generatingPr) {
              prGenSeqRef.current += 1;
              prAiProgress.stop();
              setGeneratingPr(false);
            }
            setPrOutput(null);
            setPrError(null);
            setPrModalMinimized(false);
            setPrModalUnread(false);
            setPrSkillStatus({ submitting: false, result: null, error: null });
          }}
        />
      )}

      {repo && skillModalOpen && (
        <SkillRunnerModal
          repoPath={repo.path}
          onOpenAiSettings={() => {
            setSkillModalOpen(false);
            setGlobalAiSettingsOpen(true);
          }}
          onClose={() => setSkillModalOpen(false)}
        />
      )}

      {updateModal && (
        <UpdateModal
          state={updateModal}
          onUpdateState={setUpdateModal}
          onRetry={() => void triggerUpdateCheck(false)}
        />
      )}

      {globalAiSettingsOpen && (
        <AiSettingsModal
          initialTab="ai"
          notice={globalAiSettingsNotice}
          repoPath={repo?.path}
          config={loadAiConfig()}
          templates={loadCommitTemplates()}
          activeTemplateId={loadActiveTemplateId()}
          onSaveConfig={(cfg) => saveAiConfig(cfg)}
          onSaveTemplates={(list) => saveCommitTemplates(list)}
          onApplyTemplate={(tpl) => saveActiveTemplateId(tpl.id)}
          onRunSkill={() => {
            setGlobalAiSettingsOpen(false);
            setGlobalAiSettingsNotice(null);
            setSkillModalOpen(true);
          }}
          onClose={() => {
            setGlobalAiSettingsOpen(false);
            setGlobalAiSettingsNotice(null);
          }}
        />
      )}
      </div>
    </div>
  );
}

export default App;
