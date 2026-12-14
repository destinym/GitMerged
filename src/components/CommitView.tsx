import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Archive,
  Check,
  ChevronDown,
  CornerUpLeft,
  FileText,
  FolderTree,
  List,
  Play,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import type {
  AiCommitConfig,
  AiCommitGenResult,
  CommitResult,
  CommitTemplate,
  DiffChange,
  MergeResult,
  RepoInfo,
  SkillEntry,
  StashEntry,
  TwoWayDiffData,
  WorkingChangeEntry,
} from "../types";
import { DiffViewer } from "./DiffViewer";
import { AiProgressPanel } from "./AiProgressPanel";
import { useAiProgress } from "../hooks/useAiProgress";
import { notifyTaskComplete } from "../utils/taskNotify";
import {
  FileChangeList,
  loadFileViewMode,
  saveFileViewMode,
  type FileViewMode,
} from "./FileChangeList";
import { FileHistoryModal } from "./FileHistoryModal";
import {
  AI_CONFIG_CHANGED_EVENT,
  AiSettingsModal,
  getAiConfigSummary,
  isAiConfigured,
  loadActiveTemplateId,
  loadAiConfig,
  loadCommitTemplates,
  loadEnabledSkillPaths,
  loadExtraSkillDirs,
  loadSkillPromptTemplate,
  saveActiveTemplateId,
  saveAiConfig,
  saveCommitTemplates,
  supportsSkills,
} from "./AiSettingsModal";
import { AiOutputModal, SkillRunnerModal } from "./SkillRunnerModal";
import { ResizeHandle, usePersistedSize } from "./ResizeHandle";
import { useI18n } from "../i18n";

interface CommitViewProps {
  repoPath: string;
  stashesCount: number;
  aheadCount: number;
  pushing: boolean;
  refreshToken: number;
  disabled: boolean;
  onPush: () => Promise<void>;
  onRepoUpdated: (repo: RepoInfo, notice?: string) => void;
  onChangesCountChange?: (count: number) => void;
  onMergeResult: (result: MergeResult) => Promise<void>;
  onError: (err: string) => void;
}

export function CommitView({
  repoPath,
  stashesCount,
  aheadCount,
  pushing,
  refreshToken,
  disabled,
  onPush,
  onRepoUpdated,
  onChangesCountChange,
  onMergeResult,
  onError,
}: CommitViewProps) {
  const { t } = useI18n();
  const [leftWidth, setLeftWidth] = usePersistedSize(
    "gitmerged.layout.commitLeftWidth",
    290,
    180,
    560
  );
  const [composerHeight, setComposerHeight] = usePersistedSize(
    "gitmerged.layout.commitComposerHeight",
    236,
    175,
    620
  );
  const [fileViewMode, setFileViewMode] = useState<FileViewMode>(loadFileViewMode);
  const [historyFile, setHistoryFile] = useState<string | null>(null);
  const [aiConfig, setAiConfig] = useState<AiCommitConfig>(loadAiConfig);
  const [aiSyncTick, setAiSyncTick] = useState(0);
  const [enabledSkillPaths, setEnabledSkillPaths] = useState<string[]>(loadEnabledSkillPaths);
  const [discoveredSkills, setDiscoveredSkills] = useState<SkillEntry[]>([]);
  const [templates, setTemplates] = useState<CommitTemplate[]>(loadCommitTemplates);
  const [activeTemplateId, setActiveTemplateId] = useState<string | null>(loadActiveTemplateId);
  const [tplMenuOpen, setTplMenuOpen] = useState(false);
  const [aiModalTab, setAiModalTab] = useState<"ai" | "templates" | "skills" | null>(null);
  const [aiModalNotice, setAiModalNotice] = useState<string | null>(null);
  const [generatingAi, setGeneratingAi] = useState(false);
  const [reviewingAi, setReviewingAi] = useState(false);
  const [reviewOutput, setReviewOutput] = useState<string | null>(null);
  const [skillRunnerPath, setSkillRunnerPath] = useState<string | null | undefined>(undefined);
  const [commitClarify, setCommitClarify] = useState<AiCommitGenResult | null>(null);
  const [clarifyAnswer, setClarifyAnswer] = useState("");
  const [clarifyCloseTask, setClarifyCloseTask] = useState(false);
  const [clarifyDraft, setClarifyDraft] = useState("");
  const commitProgress = useAiProgress();
  const reviewProgress = useAiProgress();

  const activeTemplate = templates.find((tpl) => tpl.id === activeTemplateId) ?? null;
  const aiSummary = getAiConfigSummary(aiConfig);
  const canUseSkills = supportsSkills(aiConfig);
  const activeEnabledSkills = enabledSkillPaths
    .map((p) => discoveredSkills.find((s) => s.path === p))
    .filter((s): s is SkillEntry => Boolean(s));
  const enabledSkillsCount = enabledSkillPaths.length;

  useEffect(() => {
    const sync = () => {
      setAiConfig(loadAiConfig());
      setEnabledSkillPaths(loadEnabledSkillPaths());
      setAiSyncTick((n) => n + 1);
    };
    window.addEventListener(AI_CONFIG_CHANGED_EVENT, sync);
    return () => window.removeEventListener(AI_CONFIG_CHANGED_EVENT, sync);
  }, []);

  useEffect(() => {
    if (!canUseSkills) {
      setDiscoveredSkills([]);
      return;
    }
    let cancelled = false;
    invoke<SkillEntry[]>("discover_skills_cmd", {
      repoPath,
      extraDirs: loadExtraSkillDirs(),
    })
      .then((list) => {
        if (!cancelled) setDiscoveredSkills(list);
      })
      .catch(() => {
        if (!cancelled) setDiscoveredSkills([]);
      });
    return () => {
      cancelled = true;
    };
  }, [canUseSkills, repoPath, aiSyncTick]);

  useEffect(() => {
    if (!tplMenuOpen) return;
    const close = () => setTplMenuOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [tplMenuOpen]);

  const handleSaveAiConfig = (next: AiCommitConfig) => {
    setAiConfig(next);
    saveAiConfig(next);
  };

  const handleSaveTemplates = (next: CommitTemplate[]) => {
    setTemplates(next);
    saveCommitTemplates(next);
    if (activeTemplateId && !next.some((tpl) => tpl.id === activeTemplateId)) {
      setActiveTemplateId(null);
      saveActiveTemplateId(null);
    }
  };

  const handleApplyTemplate = (tpl: CommitTemplate | null) => {
    const id = tpl?.id ?? null;
    setActiveTemplateId(id);
    saveActiveTemplateId(id);
    if (tpl) {
      setMessage(tpl.content);
    }
    setTplMenuOpen(false);
  };

  const handleGenerateAiCommit = async (userAnswer?: string) => {
    if (generatingAi || disabled) return;
    const freshConfig = loadAiConfig();
    setAiConfig(freshConfig);
    if (!isAiConfigured(freshConfig)) {
      setAiModalNotice(t("ai.setupGuide"));
      setAiModalTab("ai");
      return;
    }
    const files = Array.from(checkedPaths);
    if (files.length === 0) return;
    setGeneratingAi(true);
    const progressChannel = commitProgress.start();
    try {
      const enabledSkills = supportsSkills(freshConfig) ? loadEnabledSkillPaths(freshConfig) : [];
      const answerStr = typeof userAnswer === "string" ? userAnswer.trim() : "";
      const result = await invoke<AiCommitGenResult>("generate_ai_commit_cmd", {
        repoPath,
        files,
        template: activeTemplate?.content ?? null,
        skillPaths: enabledSkills,
        userAnswer: answerStr ? answerStr : null,
        config: freshConfig,
        progress: progressChannel,
      });
      if (result.status === "needs_input") {
        const defaultAnswer = result.options[0] ?? "";
        setCommitClarify(result);
        setClarifyAnswer(defaultAnswer);
        setClarifyCloseTask(false);
        const initialDraft = result.message.trim()
          ? tryApplyClarifyLocally(result, defaultAnswer, false, result.message) ?? result.message
          : "";
        setClarifyDraft(initialDraft);
        notifyTaskComplete({
          title: t("notify.aiCommitDoneTitle"),
          body: result.question || result.message.slice(0, 80),
        });
      } else {
        setCommitClarify(null);
        setClarifyAnswer("");
        setClarifyCloseTask(false);
        setClarifyDraft("");
        setMessage(result.message);
        notifyTaskComplete({
          title: t("notify.aiCommitDoneTitle"),
          body: result.message.split("\n")[0] || result.message.slice(0, 80),
        });
      }
    } catch (e) {
      const msg = String(e);
      onError(msg);
      notifyTaskComplete({
        title: t("notify.aiCommitFailedTitle"),
        body: msg,
      });
    } finally {
      commitProgress.stop();
      setGeneratingAi(false);
    }
  };

  const isNoTaskChoice = (raw: string) =>
    /^(不关联|无关联|无需关联|no\s*task|none|skip)/i.test(raw.trim());

  const stripTaskTrailers = (text: string, linkFmt: string, closeFmt: string): string => {
    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    let out = text.replace(/\n*(?:RELEVANTS|CLOSES)\s*:[^\n]*/gi, "");
    for (const fmt of [linkFmt, closeFmt]) {
      const trimmed = fmt.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\{id\}/g).map(escapeRegExp);
      if (parts.length >= 2) {
        const pattern = new RegExp(`\\n*${parts.join("[^\\n]+")}`, "gi");
        out = out.replace(pattern, "");
      }
    }
    return out.trimEnd();
  };

  const tryApplyClarifyLocally = (
    clarify: AiCommitGenResult,
    rawAnswer: string,
    closeTask: boolean,
    baseMessage?: string
  ): string | null => {
    const draft = (baseMessage ?? clarify.message).trim();
    const ans = rawAnswer.trim();
    if (!draft || !ans) return null;

    const linkFmt = (clarify.linkFormat || "RELEVANTS: {id}").trim();
    const closeFmt = (clarify.closeFormat || "CLOSES: {id}").trim();

    // Strip any existing trailer lines from draft so we don't duplicate
    const cleanedDraft = stripTaskTrailers(draft, linkFmt, closeFmt);

    if (isNoTaskChoice(ans)) {
      return cleanedDraft;
    }

    // Match task IDs like #2006-1528, 2006-1528, #123, PROJ-123
    const match = ans.match(/(#[\w-]+|\b[A-Z][A-Z0-9]+-\d+\b|\b\d+-\d+\b)/);
    if (!match) {
      // Free-form instruction/note -> let AI rewrite
      return null;
    }

    let taskId = match[1];

    // Ensure `#` prefix for numeric/RDM IDs when template doesn't already include `#{id}`
    if (!taskId.startsWith("#") && /^\d+(?:-\d+)?$/.test(taskId) && !linkFmt.includes("#{id}")) {
      taskId = `#${taskId}`;
    } else if (taskId.startsWith("#") && linkFmt.includes("#{id}")) {
      taskId = taskId.slice(1);
    }

    const linkLine = linkFmt.replace(/\{id\}/g, taskId);
    const closeLine = closeFmt.replace(/\{id\}/g, taskId);

    if (closeTask) {
      // RDM requires RELEVANTS + CLOSES; GitHub/GitLab only needs Closes #id
      const isRdmStyle = /^RELEVANTS:/i.test(linkLine) && /^CLOSES:/i.test(closeLine);
      const trailer = isRdmStyle ? `${linkLine}\n${closeLine}` : closeLine;
      return `${cleanedDraft}\n\n${trailer}`;
    }
    return `${cleanedDraft}\n\n${linkLine}`;
  };

  const closeClarifyModal = () => {
    setCommitClarify(null);
    setClarifyAnswer("");
    setClarifyCloseTask(false);
    setClarifyDraft("");
  };

  const handleClarifyAnswerChange = (nextAnswer: string) => {
    setClarifyAnswer(nextAnswer);
    if (!commitClarify) return;
    setClarifyDraft((prev) => {
      const base = prev.trim() ? prev : commitClarify.message;
      const updated = tryApplyClarifyLocally(commitClarify, nextAnswer, clarifyCloseTask, base);
      return updated ?? prev;
    });
  };

  const handleClarifyCloseTaskChange = (nextClose: boolean) => {
    setClarifyCloseTask(nextClose);
    if (!commitClarify) return;
    setClarifyDraft((prev) => {
      const base = prev.trim() ? prev : commitClarify.message;
      const updated = tryApplyClarifyLocally(commitClarify, clarifyAnswer, nextClose, base);
      return updated ?? prev;
    });
  };

  const canApplyClarifyLocally = Boolean(
    commitClarify &&
      ((clarifyAnswer.trim() &&
        tryApplyClarifyLocally(
          commitClarify,
          clarifyAnswer,
          clarifyCloseTask,
          clarifyDraft.trim() ? clarifyDraft : commitClarify.message
        ) !== null) ||
        (!clarifyAnswer.trim() && clarifyDraft.trim()))
  );

  const handleConfirmClarify = () => {
    if (!commitClarify || generatingAi) return;
    if (!clarifyAnswer.trim() && !clarifyDraft.trim()) return;
    if (canApplyClarifyLocally) {
      const finalMsg =
        clarifyDraft.trim() ||
        tryApplyClarifyLocally(commitClarify, clarifyAnswer, clarifyCloseTask) ||
        commitClarify.message.trim();
      setMessage(finalMsg);
      closeClarifyModal();
      return;
    }
    const raw = clarifyAnswer.trim();
    const finalAns = isNoTaskChoice(raw)
      ? raw
      : clarifyCloseTask
        ? `${raw}\n[Task Action: Close this task (use the skill's task-closing syntax, e.g. CLOSES / Closes)]`
        : `${raw}\n[Task Action: Link only, do NOT close this task (use link-only syntax, do NOT add a close marker)]`;
    void handleGenerateAiCommit(finalAns);
  };

  const handleOpenCommitInTerminal = async () => {
    const freshConfig = loadAiConfig();
    const firstSkill = supportsSkills(freshConfig) ? loadEnabledSkillPaths()[0] ?? null : null;
    if (!firstSkill) return;
    const files = Array.from(checkedPaths);
    const baseHint = commitClarify?.question
      ? `${commitClarify.question}\n${clarifyAnswer.trim()}`.trim()
      : "请结合当前 git 改动与 RDM 任务，帮我确认要关联的任务并生成提交信息。";
    try {
      await invoke<string>("run_skill_in_terminal_cmd", {
        repoPath,
        skillPath: firstSkill,
        instruction: baseHint,
        selectedFiles: files,
        promptTemplate: loadSkillPromptTemplate(),
        config: freshConfig,
      });
      setCommitClarify(null);
    } catch (e) {
      onError(String(e));
    }
  };

  const reviewSeqRef = useRef(0);

  const handleAiReview = async () => {
    if (reviewingAi || disabled) return;
    const freshConfig = loadAiConfig();
    setAiConfig(freshConfig);
    if (!isAiConfigured(freshConfig)) {
      setAiModalNotice(t("ai.setupGuide"));
      setAiModalTab("ai");
      return;
    }
    const files = Array.from(checkedPaths);
    if (files.length === 0) return;
    const seq = ++reviewSeqRef.current;
    setReviewingAi(true);
    setReviewOutput("");
    const progressChannel = reviewProgress.start();
    try {
      const enabledSkills = supportsSkills(freshConfig) ? loadEnabledSkillPaths(freshConfig) : [];
      const report = await invoke<string>("ai_review_changes_cmd", {
        repoPath,
        files,
        skillPaths: enabledSkills,
        config: freshConfig,
        progress: progressChannel,
      });
      if (reviewSeqRef.current === seq) {
        setReviewOutput(report);
      }
    } catch (e) {
      if (reviewSeqRef.current === seq) {
        setReviewOutput(null);
        onError(String(e));
      }
    } finally {
      if (reviewSeqRef.current === seq) {
        reviewProgress.stop();
        setReviewingAi(false);
      }
    }
  };
  const toggleFileViewMode = () => {
    setFileViewMode((prev) => {
      const next: FileViewMode = prev === "tree" ? "flat" : "tree";
      saveFileViewMode(next);
      return next;
    });
  };
  const [subTab, setSubTab] = useState<"changes" | "stash">("changes");

  // Working changes state
  const [changes, setChanges] = useState<WorkingChangeEntry[]>([]);
  const [checkedPaths, setCheckedPaths] = useState<Set<string>>(new Set());
  const [selectedFile, setSelectedFile] = useState<WorkingChangeEntry | null>(null);
  const [diffData, setDiffData] = useState<TwoWayDiffData | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingDiff, setLoadingDiff] = useState(false);

  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [submitting, setSubmitting] = useState<"commit" | "push" | null>(null);

  // Stash state
  const [stashes, setStashes] = useState<StashEntry[]>([]);
  const [loadingStashes, setLoadingStashes] = useState(false);
  const [stashModal, setStashModal] = useState(false);
  const [stashMsg, setStashMsg] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(true);

  const loadChanges = async () => {
    setLoadingList(true);
    try {
      const list = await invoke<WorkingChangeEntry[]>("working_changes", { repoPath });
      setChanges(list);
      onChangesCountChange?.(list.length);
      setCheckedPaths((prev) => {
        if (prev.size === 0) {
          return new Set(list.map((c) => c.path));
        }
        const valid = new Set(list.map((c) => c.path));
        const next = new Set<string>();
        for (const p of prev) {
          if (valid.has(p)) next.add(p);
        }
        for (const c of list) {
          if (!prev.has(c.path) && next.size === 0) {
            next.add(c.path);
          }
        }
        return next.size > 0 ? next : new Set(list.map((c) => c.path));
      });

      setSelectedFile((prev) => {
        if (prev && list.some((c) => c.path === prev.path)) {
          return list.find((c) => c.path === prev.path) ?? null;
        }
        return list[0] ?? null;
      });
    } catch (e) {
      onError(String(e));
    } finally {
      setLoadingList(false);
    }
  };

  const loadStashes = async () => {
    setLoadingStashes(true);
    try {
      const list = await invoke<StashEntry[]>("stash_list", { repoPath });
      setStashes(list);
    } catch (e) {
      onError(String(e));
    } finally {
      setLoadingStashes(false);
    }
  };

  useEffect(() => {
    void loadChanges();
    void loadStashes();
  }, [repoPath, refreshToken]);

  useEffect(() => {
    if (!selectedFile) {
      setDiffData(null);
      return;
    }

    let cancelled = false;
    setLoadingDiff(true);

    invoke<TwoWayDiffData>("working_file_diff", {
      repoPath,
      filePath: selectedFile.path,
    })
      .then((data) => {
        if (!cancelled) setDiffData(data);
      })
      .catch((e) => {
        if (!cancelled) onError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoadingDiff(false);
      });

    return () => {
      cancelled = true;
    };
  }, [repoPath, selectedFile, refreshToken]);

  const toggleAmend = async (checked: boolean) => {
    setAmend(checked);
    if (checked && !message.trim()) {
      try {
        const lastMsg = await invoke<string>("last_commit_message", { repoPath });
        if (lastMsg) setMessage(lastMsg);
      } catch {
        // ignore if repo has no commits yet
      }
    }
  };

  const handleSaveStash = async () => {
    try {
      const repo = await invoke<RepoInfo>("stash_save_cmd", {
        repoPath,
        message: stashMsg.trim() || null,
        includeUntracked,
      });
      setStashModal(false);
      setStashMsg("");
      onRepoUpdated(repo, t("notice.stashed"));
      await Promise.all([loadChanges(), loadStashes()]);
    } catch (e) {
      onError(String(e));
    }
  };

  const handleApplyStash = async (ref: string, pop: boolean) => {
    try {
      const result = await invoke<MergeResult>("stash_apply_cmd", {
        repoPath,
        reference: ref,
        pop,
      });
      await onMergeResult(result);
      await Promise.all([loadChanges(), loadStashes()]);
    } catch (e) {
      onError(String(e));
    }
  };

  const handleDropStash = async (ref: string) => {
    try {
      const repo = await invoke<RepoInfo>("stash_drop_cmd", { repoPath, reference: ref });
      onRepoUpdated(repo, t("notice.stashDropped", { ref }));
      await loadStashes();
    } catch (e) {
      onError(String(e));
    }
  };

  const togglePath = (path: string) => {
    setCheckedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const allChecked = changes.length > 0 && checkedPaths.size === changes.length;

  const toggleAll = () => {
    if (allChecked) {
      setCheckedPaths(new Set());
    } else {
      setCheckedPaths(new Set(changes.map((c) => c.path)));
    }
  };

  const handleCommit = async (push: boolean) => {
    const files = changes.filter((c) => checkedPaths.has(c.path)).map((c) => c.path);
    if ((!amend && files.length === 0) || !message.trim() || submitting) return;

    setSubmitting(push ? "push" : "commit");
    try {
      const result = await invoke<CommitResult>("commit_changes_cmd", {
        repoPath,
        files,
        message: message.trim(),
        push,
        amend,
      });
      setMessage("");
      setAmend(false);
      setCheckedPaths(new Set());
      commitProgress.clear();
      onRepoUpdated(result.repo, result.pushError ? undefined : result.message);
      if (result.pushError) {
        onError(result.pushError);
        notifyTaskComplete({
          title: t("notify.pushFailedTitle"),
          body: result.pushError,
        });
      } else {
        notifyTaskComplete({
          title: push ? t("notify.commitPushDoneTitle") : t("notify.commitDoneTitle"),
          body: result.message,
        });
      }
      await loadChanges();
    } catch (e) {
      const msg = String(e);
      onError(msg);
      notifyTaskComplete({
        title: t("notify.commitFailedTitle"),
        body: msg,
      });
      await loadChanges();
    } finally {
      setSubmitting(null);
    }
  };

  const handleDiscard = async (entry: WorkingChangeEntry) => {
    try {
      const repo = await invoke<RepoInfo>("discard_file_cmd", {
        repoPath,
        filePath: entry.path,
        isUntracked: entry.status === "U",
      });
      onRepoUpdated(repo, t("commit.discarded", { file: entry.path }));
      await loadChanges();
    } catch (e) {
      onError(String(e));
    }
  };

  const selectedCount = changes.filter((c) => checkedPaths.has(c.path)).length;
  const canCommit =
    (selectedCount > 0 || amend) && message.trim().length > 0 && submitting === null && !pushing;
  const showPushOnly = !canCommit && aheadCount > 0 && submitting === null;

  return (
    <div className="commit-workspace">
      <div className="commit-left-column" style={{ width: `${leftWidth}px` }}>
        {/* JetBrains-style Commit | Stash sub-tab header */}
        <div className="commit-subtabs">
          <button
            className={`commit-subtab ${subTab === "changes" ? "active" : ""}`}
            onClick={() => setSubTab("changes")}
          >
            {t("commit.changes", { count: changes.length })}
          </button>
          <button
            className={`commit-subtab ${subTab === "stash" ? "active" : ""}`}
            onClick={() => setSubTab("stash")}
          >
            <Archive size={12} />
            {t("stash.section", { count: stashes.length || stashesCount })}
          </button>
        </div>

        {subTab === "changes" ? (
          <>
            <div className="commit-list-header">
              <label className="check-all-label">
                <input
                  type="checkbox"
                  checked={allChecked}
                  disabled={changes.length === 0}
                  onChange={toggleAll}
                />
                <span>{t("commit.selectAll")}</span>
              </label>
              <div className="inline-btns">
                <button
                  className="icon-btn"
                  onClick={toggleFileViewMode}
                  title={fileViewMode === "tree" ? t("files.viewFlat") : t("files.viewTree")}
                >
                  {fileViewMode === "tree" ? <List size={12} /> : <FolderTree size={12} />}
                </button>
                <button
                  className="icon-btn"
                  onClick={loadChanges}
                  disabled={loadingList}
                  title={t("commit.refresh")}
                >
                  <RefreshCw size={12} className={loadingList ? "spin" : ""} />
                </button>
              </div>
            </div>

            <div className="commit-file-list">
              {loadingList && changes.length === 0 ? (
                <div className="empty-hint">{t("commit.loading")}</div>
              ) : changes.length === 0 ? (
                <div className="empty-state small">{t("commit.clean")}</div>
              ) : (
                <FileChangeList
                  items={changes}
                  mode={fileViewMode}
                  selectedPath={selectedFile?.path ?? null}
                  onSelect={(item) => setSelectedFile(item)}
                  onShowHistory={(p) => setHistoryFile(p)}
                  checkedPaths={checkedPaths}
                  onToggleCheck={togglePath}
                  onDiscard={(item) => {
                    if (window.confirm(`${t("commit.discardHint")}: ${item.path}?`)) {
                      void handleDiscard(item);
                    }
                  }}
                  disabled={disabled}
                />
              )}
            </div>

            <ResizeHandle
              direction="vertical"
              onDragDelta={(delta) => setComposerHeight((h) => h - delta)}
              onDoubleClick={() => setComposerHeight(236)}
              title={t("layout.dragResizeVertical")}
            />

            <div className="commit-composer" style={{ height: `${composerHeight}px` }}>
              <div className="commit-options-row">
                <label className="modal-checkbox">
                  <input
                    type="checkbox"
                    checked={amend}
                    onChange={(e) => void toggleAmend(e.target.checked)}
                  />
                  <span>{t("commit.amend")}</span>
                </label>
                <div className="inline-btns">
                  <button
                    className={`ai-engine-badge ${aiSummary.configured ? (aiSummary.isCli ? "is-cli" : "is-api") : "is-off"}`}
                    onClick={() => setAiModalTab("ai")}
                    title={
                      aiSummary.configured
                        ? t("ai.currentEngine", { name: aiSummary.detail })
                        : t("ai.notConfigured")
                    }
                  >
                    {aiSummary.isCli ? <Terminal size={10} /> : <Sparkles size={10} />}
                    <span className="ai-engine-badge-label">
                      {aiSummary.configured ? aiSummary.label : t("ai.notConfiguredShort")}
                    </span>
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={changes.length === 0 || submitting !== null || disabled}
                    onClick={() => {
                      setStashMsg(message.trim());
                      setStashModal(true);
                    }}
                    title={t("stash.saveBtn")}
                  >
                    <Archive size={11} /> {t("commit.stashBtn")}
                  </button>
                </div>
              </div>
              <div className="commit-ai-bar">
                <button
                  className="btn btn-sm btn-ai"
                  disabled={selectedCount === 0 || generatingAi || submitting !== null || disabled}
                  onClick={() => void handleGenerateAiCommit()}
                  title={t("ai.generateHint")}
                >
                  {generatingAi ? (
                    <RefreshCw size={12} className="spin" />
                  ) : (
                    <Sparkles size={12} />
                  )}
                  <span>{generatingAi ? t("ai.generating") : t("ai.generateBtn")}</span>
                </button>

                <button
                  className="btn btn-sm"
                  disabled={selectedCount === 0 || reviewingAi || submitting !== null || disabled}
                  onClick={() => void handleAiReview()}
                  title={t("ai.reviewTitle")}
                >
                  {reviewingAi ? (
                    <RefreshCw size={12} className="spin" />
                  ) : (
                    <ShieldCheck size={12} />
                  )}
                  <span>{reviewingAi ? t("ai.reviewing") : t("ai.reviewBtn")}</span>
                </button>

                <button
                  className={`btn btn-sm commit-skill-btn ${
                    canUseSkills && enabledSkillsCount > 0 ? "is-on" : ""
                  }`}
                  disabled={!canUseSkills}
                  onClick={() => setAiModalTab("skills")}
                  title={
                    canUseSkills
                      ? activeEnabledSkills.length > 0
                        ? `${t("skills.title")} · ${activeEnabledSkills.map((s) => s.name).join(", ")}`
                        : `${t("skills.title")} (${enabledSkillsCount})`
                      : t("ai.notConfigured")
                  }
                >
                  <Zap size={12} />
                  <span className="commit-skill-label">
                    {activeEnabledSkills.length === 1
                      ? activeEnabledSkills[0].name
                      : t("skills.btn")}
                  </span>
                  {canUseSkills && enabledSkillsCount > 0 && (
                    <span className="skills-count-badge">{enabledSkillsCount}</span>
                  )}
                </button>

                <div className="tpl-dropdown-wrap" onClick={(e) => e.stopPropagation()}>
                  <button
                    className={`btn btn-sm ${activeTemplate ? "btn-tpl-active" : ""}`}
                    onClick={() => setTplMenuOpen((v) => !v)}
                    title={
                      activeTemplate
                        ? `${activeTemplate.name} · ${t("tpl.activeForAi")}`
                        : t("tpl.btnHint")
                    }
                  >
                    <FileText size={11} />
                    <span className="tpl-btn-label">
                      {activeTemplate ? activeTemplate.name : t("tpl.btn")}
                    </span>
                    <ChevronDown size={11} />
                  </button>
                  {tplMenuOpen && (
                    <div className="tpl-dropdown-menu">
                      <button
                        className={`context-menu-item ${!activeTemplate ? "autofetch-active" : ""}`}
                        onClick={() => handleApplyTemplate(null)}
                      >
                        <Check
                          size={11}
                          className={!activeTemplate ? "icon-accent" : "icon-placeholder"}
                        />
                        <span>{t("tpl.none")}</span>
                      </button>
                      {templates.map((tpl) => (
                        <button
                          key={tpl.id}
                          className={`context-menu-item ${
                            activeTemplateId === tpl.id ? "autofetch-active" : ""
                          }`}
                          onClick={() => handleApplyTemplate(tpl)}
                        >
                          <Check
                            size={11}
                            className={
                              activeTemplateId === tpl.id ? "icon-accent" : "icon-placeholder"
                            }
                          />
                          <span>{tpl.name}</span>
                        </button>
                      ))}
                      <div className="context-menu-sep" />
                      <button
                        className="context-menu-item"
                        onClick={() => {
                          setTplMenuOpen(false);
                          setAiModalTab("templates");
                        }}
                      >
                        <Settings size={11} />
                        <span>{t("tpl.manage")}</span>
                      </button>
                    </div>
                  )}
                </div>

                <button
                  className="icon-btn"
                  onClick={() => setAiModalTab("ai")}
                  title={t("ai.settingsBtn")}
                >
                  <Settings size={13} />
                </button>
              </div>
              <AiProgressPanel
                progress={commitProgress.progress}
                label={t("ai.generating")}
                className="ai-progress-block"
              />
              {reviewingAi && reviewOutput === null && (
                <AiProgressPanel
                  progress={reviewProgress.progress}
                  label={t("ai.reviewing")}
                  className="ai-progress-block"
                />
              )}
              <textarea
                className="commit-textarea"
                rows={4}
                placeholder={t("commit.messagePlaceholder")}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canCommit) {
                    e.preventDefault();
                    void handleCommit(false);
                  }
                }}
              />
              <div className="commit-actions">
                <button
                  className={`btn ${showPushOnly ? "" : "btn-primary"}`}
                  disabled={!canCommit}
                  onClick={() => handleCommit(false)}
                >
                  {submitting === "commit" ? (
                    <RefreshCw size={13} className="spin" />
                  ) : (
                    <Check size={13} />
                  )}
                  {submitting === "commit"
                    ? t("commit.committing")
                    : t("commit.commitBtn", { count: selectedCount })}
                </button>
                {showPushOnly ? (
                  <button
                    className="btn btn-primary"
                    disabled={pushing || disabled}
                    onClick={() => void onPush()}
                  >
                    {pushing ? (
                      <RefreshCw size={13} className="spin" />
                    ) : (
                      <Upload size={13} />
                    )}
                    {pushing
                      ? t("commit.pushOnlyPushing")
                      : t("commit.pushBtn", { count: aheadCount })}
                  </button>
                ) : (
                  <button
                    className="btn"
                    disabled={!canCommit}
                    onClick={() => handleCommit(true)}
                  >
                    {submitting === "push" ? (
                      <RefreshCw size={13} className="spin" />
                    ) : (
                      <Upload size={13} />
                    )}
                    {submitting === "push" ? t("commit.pushing") : t("commit.commitPushBtn")}
                  </button>
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="commit-list-header">
              <button
                className="btn btn-sm btn-primary"
                disabled={changes.length === 0 || disabled}
                onClick={() => setStashModal(true)}
              >
                <Plus size={12} /> {t("stash.saveBtn")}
              </button>
              <button
                className="icon-btn"
                onClick={loadStashes}
                disabled={loadingStashes}
                title={t("commit.refresh")}
              >
                <RefreshCw size={12} className={loadingStashes ? "spin" : ""} />
              </button>
            </div>

            <div className="commit-file-list">
              {stashes.length === 0 ? (
                <div className="empty-state small">{t("stash.empty")}</div>
              ) : (
                stashes.map((s) => (
                  <div
                    key={s.reference}
                    className="stash-card"
                    title={`${s.reference}: ${s.message}`}
                  >
                    <div className="stash-card-top">
                      <span className="stash-ref">{s.reference}</span>
                      <span className="stash-date">{s.date}</span>
                    </div>
                    <div className="stash-msg">{s.message}</div>
                    <div className="stash-card-actions">
                      <button
                        className="btn-tiny"
                        disabled={disabled}
                        onClick={() => handleApplyStash(s.reference, true)}
                      >
                        <CornerUpLeft size={10} /> {t("stash.pop")}
                      </button>
                      <button
                        className="btn-tiny"
                        disabled={disabled}
                        onClick={() => handleApplyStash(s.reference, false)}
                      >
                        <Play size={10} /> {t("stash.apply")}
                      </button>
                      <button
                        className="btn-tiny btn-tiny-danger"
                        disabled={disabled}
                        onClick={() => handleDropStash(s.reference)}
                      >
                        <Trash2 size={10} /> {t("stash.drop")}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>

      <ResizeHandle
        direction="horizontal"
        onDragDelta={(delta) => setLeftWidth((w) => w + delta)}
        onDoubleClick={() => setLeftWidth(290)}
        title={t("layout.dragResize")}
      />

      <div className="commit-right-diff">
        <DiffViewer
          diff={diffData}
          loading={loadingDiff}
          repoPath={repoPath}
          onRevertHunk={
            selectedFile && !disabled
              ? async (change: DiffChange) => {
                  try {
                    const updatedDiff = await invoke<TwoWayDiffData>(
                      "revert_working_hunk_cmd",
                      {
                        repoPath,
                        filePath: selectedFile.path,
                        leftStart: change.leftStart,
                        leftEnd: change.leftEnd,
                        rightStart: change.rightStart,
                        rightEnd: change.rightEnd,
                      }
                    );
                    setDiffData(updatedDiff);
                    const nextRepo = await invoke<RepoInfo>("refresh_repo", { repoPath });
                    onRepoUpdated(nextRepo);
                    await loadChanges();
                  } catch (e) {
                    onError(String(e));
                  }
                }
              : undefined
          }
          emptyText={changes.length === 0 ? t("commit.clean") : t("commit.selectFile")}
        />
      </div>

      {historyFile && (
        <FileHistoryModal
          repoPath={repoPath}
          filePath={historyFile}
          onClose={() => setHistoryFile(null)}
        />
      )}

      {aiModalTab && (
        <AiSettingsModal
          initialTab={aiModalTab}
          notice={aiModalNotice}
          repoPath={repoPath}
          config={aiConfig}
          templates={templates}
          activeTemplateId={activeTemplateId}
          onSaveConfig={handleSaveAiConfig}
          onSaveTemplates={handleSaveTemplates}
          onApplyTemplate={(tpl) => handleApplyTemplate(tpl)}
          onRunSkill={(p) => setSkillRunnerPath(p)}
          onClose={() => {
            setAiModalTab(null);
            setAiModalNotice(null);
          }}
        />
      )}

      {reviewOutput !== null && (
        <AiOutputModal
          title={t("ai.reviewTitle")}
          content={reviewOutput}
          loading={reviewingAi}
          progress={reviewProgress.progress}
          loadingLabel={t("ai.reviewing")}
          onClose={() => {
            if (reviewingAi) {
              reviewSeqRef.current += 1;
              reviewProgress.stop();
              setReviewingAi(false);
            }
            setReviewOutput(null);
          }}
        />
      )}

      {skillRunnerPath !== undefined && (
        <SkillRunnerModal
          repoPath={repoPath}
          selectedFiles={Array.from(checkedPaths)}
          initialSkillPath={skillRunnerPath}
          onApplyCommitMessage={(msg) => setMessage(msg)}
          onOpenAiSettings={() => setAiModalTab("ai")}
          onClose={() => setSkillRunnerPath(undefined)}
        />
      )}

      {commitClarify && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!generatingAi) closeClarifyModal();
          }}
        >
          <div className="modal-card modal-lg" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">
                <Sparkles size={14} className="icon-accent" />
                <span>{t("ai.clarifyTitle")}</span>
              </div>
              <button
                className="icon-btn"
                disabled={generatingAi}
                onClick={closeClarifyModal}
              >
                <X size={14} />
              </button>
            </div>
            <div className="modal-body ai-settings-body">
              <div className="skill-desc-box">{commitClarify.question}</div>

              {commitClarify.options.length > 0 && (
                <div className="clarify-options">
                  {commitClarify.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className={`clarify-option-btn ${clarifyAnswer === opt ? "is-selected" : ""}`}
                      onClick={() => handleClarifyAnswerChange(opt)}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              )}

              <label className="modal-field">
                <span className="modal-label">{t("ai.clarifyInputLabel")}</span>
                <input
                  className="modal-input"
                  type="text"
                  autoFocus
                  value={clarifyAnswer}
                  onChange={(e) => handleClarifyAnswerChange(e.target.value)}
                  placeholder={t("ai.clarifyInputPlaceholder")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (clarifyAnswer.trim() || clarifyDraft.trim()) && !generatingAi) {
                      e.preventDefault();
                      handleConfirmClarify();
                    }
                    if (e.key === "Escape" && !generatingAi) {
                      closeClarifyModal();
                    }
                  }}
                />
              </label>

              {clarifyAnswer.trim() && !isNoTaskChoice(clarifyAnswer) && (
                <div className="modal-field">
                  <span className="modal-label">{t("ai.clarifyTaskActionLabel")}</span>
                  <div className="ai-provider-segmented" role="radiogroup">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={!clarifyCloseTask}
                      className={`ai-provider-seg-btn ${!clarifyCloseTask ? "is-active" : ""}`}
                      onClick={() => handleClarifyCloseTaskChange(false)}
                    >
                      <span>{t("ai.clarifyKeepOpen")}</span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={clarifyCloseTask}
                      className={`ai-provider-seg-btn ${clarifyCloseTask ? "is-active" : ""}`}
                      onClick={() => handleClarifyCloseTaskChange(true)}
                    >
                      <span>{t("ai.clarifyCloseTask")}</span>
                    </button>
                  </div>
                </div>
              )}

              {(commitClarify.message.trim() || clarifyDraft.trim()) && (
                <label className="modal-field">
                  <span className="modal-label">{t("ai.clarifyMessageLabel")}</span>
                  <textarea
                    className="modal-input ai-textarea"
                    rows={5}
                    value={clarifyDraft}
                    onChange={(e) => setClarifyDraft(e.target.value)}
                    placeholder={t("ai.clarifyMessagePlaceholder")}
                    disabled={generatingAi}
                    onKeyDown={(e) => {
                      if (
                        (e.metaKey || e.ctrlKey) &&
                        e.key === "Enter" &&
                        (clarifyAnswer.trim() || clarifyDraft.trim()) &&
                        !generatingAi
                      ) {
                        e.preventDefault();
                        handleConfirmClarify();
                      }
                      if (e.key === "Escape" && !generatingAi) {
                        closeClarifyModal();
                      }
                    }}
                  />
                </label>
              )}

              <AiProgressPanel
                progress={commitProgress.progress}
                label={t("ai.generating")}
                className="ai-progress-block"
              />
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-sm"
                disabled={generatingAi}
                onClick={() => void handleOpenCommitInTerminal()}
                style={{ marginRight: "auto" }}
              >
                <Terminal size={12} /> {t("skills.runInTerminal")}
              </button>
              {!canApplyClarifyLocally && (clarifyDraft.trim() || commitClarify.message.trim()) && (
                <button
                  className="btn btn-sm"
                  disabled={generatingAi}
                  onClick={() => {
                    setMessage((clarifyDraft.trim() || commitClarify.message.trim()));
                    closeClarifyModal();
                  }}
                >
                  {t("ai.clarifyUseDraft")}
                </button>
              )}
              <button
                className="btn btn-sm btn-primary"
                disabled={generatingAi || (!clarifyAnswer.trim() && !clarifyDraft.trim())}
                onClick={handleConfirmClarify}
              >
                {generatingAi ? <RefreshCw size={12} className="spin" /> : <Sparkles size={12} />}{" "}
                {generatingAi
                  ? t("ai.generating")
                  : canApplyClarifyLocally
                    ? t("ai.clarifyApply")
                    : t("ai.clarifyContinue")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stash Save Modal */}
      {stashModal && (
        <div className="modal-backdrop" onClick={() => setStashModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">
                <Archive size={14} />
                <span>{t("stash.saveTitle")}</span>
              </div>
              <button className="icon-btn" onClick={() => setStashModal(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="modal-body">
              <input
                className="modal-input"
                type="text"
                autoFocus
                placeholder={t("stash.msgPlaceholder")}
                value={stashMsg}
                onChange={(e) => setStashMsg(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSaveStash();
                  if (e.key === "Escape") setStashModal(false);
                }}
              />
              <label className="modal-checkbox">
                <input
                  type="checkbox"
                  checked={includeUntracked}
                  onChange={(e) => setIncludeUntracked(e.target.checked)}
                />
                <span>{t("stash.includeUntracked")}</span>
              </label>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setStashModal(false)}>
                {t("branch.cancel")}
              </button>
              <button className="btn btn-primary" onClick={handleSaveStash}>
                {t("stash.saveConfirm")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
