import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  GitCompareArrows,
  GitMerge,
  ArrowDownLeft,
  ArrowUpRight,
  RefreshCw,
  FolderTree,
  List,
  Sparkles,
  Zap,
  ExternalLink,
} from "lucide-react";
import type { BranchCompareData, ChangedFile, MergeResult, PrSyncStatus, TwoWayDiffData } from "../types";
import { DiffViewer } from "./DiffViewer";
import { AiProgressPanel } from "./AiProgressPanel";
import { useAiProgress } from "../hooks/useAiProgress";
import {
  FileChangeList,
  loadFileViewMode,
  saveFileViewMode,
  type FileViewMode,
} from "./FileChangeList";
import { FileHistoryModal } from "./FileHistoryModal";
import {
  AI_CONFIG_CHANGED_EVENT,
  isAiConfigured,
  loadAiConfig,
  loadEnabledSkillPaths,
  loadPrTemplate,
  supportsSkills,
} from "./AiSettingsModal";
import { AiOutputModal, SkillRunnerModal, resolvePrSkillPath } from "./SkillRunnerModal";
import { PrSyncGuardModal } from "./PrSyncGuardModal";
import { ResizeHandle, usePersistedSize } from "./ResizeHandle";
import { useI18n } from "../i18n";

interface BranchCompareViewProps {
  repoPath: string;
  targetBranch: string;
  isMerging: boolean;
  mergingTarget: string | null;
  refreshToken: number;
  onMerge: (targetBranch: string) => Promise<void>;
  onMergeResult?: (result: MergeResult) => Promise<void>;
  onOpenAiSettings?: (notice?: string) => void;
}

export function BranchCompareView({
  repoPath,
  targetBranch,
  isMerging,
  mergingTarget,
  refreshToken,
  onMerge,
  onMergeResult,
  onOpenAiSettings,
}: BranchCompareViewProps) {
  const { t } = useI18n();
  const [filesWidth, setFilesWidth] = usePersistedSize(
    "gitmerged.layout.compareFilesWidth",
    260,
    180,
    520
  );
  const [fileViewMode, setFileViewMode] = useState<FileViewMode>(loadFileViewMode);
  const [historyFile, setHistoryFile] = useState<string | null>(null);
  const [generatingPr, setGeneratingPr] = useState(false);
  const [checkingPrSync, setCheckingPrSync] = useState(false);
  const [prSyncGuard, setPrSyncGuard] = useState<PrSyncStatus | null>(null);
  const [prSyncUpdating, setPrSyncUpdating] = useState(false);
  const [prSyncError, setPrSyncError] = useState<string | null>(null);
  const [prOutput, setPrOutput] = useState<string | null>(null);
  const [prError, setPrError] = useState<string | null>(null);
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [aiConfig, setAiConfig] = useState(loadAiConfig);
  const canUseSkills = supportsSkills(aiConfig);
  const aiProgress = useAiProgress();
  const prGenSeqRef = useRef(0);

  useEffect(() => {
    const sync = () => setAiConfig(loadAiConfig());
    window.addEventListener(AI_CONFIG_CHANGED_EVENT, sync);
    return () => window.removeEventListener(AI_CONFIG_CHANGED_EVENT, sync);
  }, []);

  const handleGeneratePr = async (skipSyncCheck = false) => {
    if (generatingPr || checkingPrSync) return;
    const cfg = loadAiConfig();
    if (!isAiConfigured(cfg)) {
      if (onOpenAiSettings) {
        onOpenAiSettings(t("ai.setupGuide"));
      } else {
        setError(t("ai.notConfigured"));
      }
      return;
    }
    if (!skipSyncCheck) {
      setCheckingPrSync(true);
      setError(null);
      try {
        const status = await invoke<PrSyncStatus>("check_pr_sync_status_cmd", {
          repoPath,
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
    setPrOutput((prev) => prev ?? "");
    const progressChannel = aiProgress.start();
    try {
      const prTpl = loadPrTemplate().trim();
      const enabledSkills = supportsSkills(cfg) ? loadEnabledSkillPaths(cfg) : [];
      const fallbackPrSkill =
        enabledSkills.length === 0 && supportsSkills(cfg)
          ? await resolvePrSkillPath(repoPath)
          : null;
      const md = await invoke<string>("ai_generate_pr_cmd", {
        repoPath,
        targetBranch,
        prTemplate: prTpl ? prTpl : null,
        skillPaths:
          enabledSkills.length > 0 ? enabledSkills : fallbackPrSkill ? [fallbackPrSkill] : [],
        config: cfg,
        progress: progressChannel,
      });
      if (prGenSeqRef.current === seq) {
        setPrOutput(md);
      }
    } catch (e) {
      if (prGenSeqRef.current === seq) {
        setPrError(String(e));
      }
    } finally {
      if (prGenSeqRef.current === seq) {
        aiProgress.stop();
        setGeneratingPr(false);
      }
    }
  };

  const handleConfirmPrSyncUpdate = async () => {
    if (!prSyncGuard || prSyncUpdating) return;
    setPrSyncUpdating(true);
    setPrSyncError(null);
    try {
      const result = await invoke<MergeResult>("sync_pr_branch_cmd", {
        repoPath,
        targetBranch: prSyncGuard.targetBranch,
      });
      if (onMergeResult) {
        await onMergeResult(result);
      }
      setPrSyncGuard(null);
      if (result.status !== "conflicts") {
        void handleGeneratePr(true);
      }
    } catch (e) {
      setPrSyncError(String(e));
    } finally {
      setPrSyncUpdating(false);
    }
  };

  const handleOpenCreatePr = async (prTitle?: string, prBody?: string) => {
    setError(null);
    try {
      await invoke<string>("open_create_pr_cmd", {
        repoPath,
        targetBranch,
        title: prTitle ?? null,
        body: prBody ?? null,
      });
    } catch (e) {
      setError(String(e));
    }
  };
  const toggleFileViewMode = () => {
    setFileViewMode((prev) => {
      const next: FileViewMode = prev === "tree" ? "flat" : "tree";
      saveFileViewMode(next);
      return next;
    });
  };
  const [compareData, setCompareData] = useState<BranchCompareData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"files" | "incoming" | "outgoing">("files");

  const [selectedFile, setSelectedFile] = useState<ChangedFile | null>(null);
  const [diffData, setDiffData] = useState<TwoWayDiffData | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  const loadCompare = async () => {
    setLoading(true);
    setError(null);
    setSelectedFile(null);
    setDiffData(null);
    try {
      const data = await invoke<BranchCompareData>("branch_compare", {
        repoPath,
        targetBranch,
      });
      setCompareData(data);
      if (data.changedFiles.length > 0) {
        setSelectedFile(data.changedFiles[0]);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCompare();
  }, [repoPath, targetBranch, refreshToken]);

  useEffect(() => {
    if (!selectedFile) {
      setDiffData(null);
      return;
    }

    let cancelled = false;
    setLoadingDiff(true);

    invoke<TwoWayDiffData>("branch_file_diff", {
      repoPath,
      targetBranch,
      filePath: selectedFile.path,
      oldPath: selectedFile.oldPath ?? null,
    })
      .then((data) => {
        if (!cancelled) setDiffData(data);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoadingDiff(false);
      });

    return () => {
      cancelled = true;
    };
  }, [repoPath, targetBranch, selectedFile]);

  const busyMerging = mergingTarget === targetBranch;

  return (
    <div className="compare-workspace">
      <div className="view-toolbar">
        <div className="toolbar-left">
          <GitCompareArrows size={15} />
          <span className="view-title">
            {t("compare.title")} <code>{compareData?.currentBranch ?? "HEAD"}</code> ←{" "}
            <code>{targetBranch}</code>
          </span>
          {compareData && (
            <span className="badge badge-info">
              {t("compare.badge", {
                commits: compareData.incomingCommits.length,
                files: compareData.changedFiles.length,
              })}
            </span>
          )}
        </div>
        <div className="toolbar-actions">
          <button
            className="btn btn-sm btn-ai"
            onClick={() => void handleGeneratePr()}
            disabled={generatingPr || loading}
          >
            {generatingPr ? <RefreshCw size={12} className="spin" /> : <Sparkles size={12} />}
            {generatingPr ? t("ai.prGenerating") : t("ai.prBtn")}
          </button>
          <button
            className="btn btn-sm"
            onClick={() => void handleOpenCreatePr()}
            disabled={loading}
            title={t("ai.openCreatePr")}
          >
            <ExternalLink size={12} /> {t("ai.createPrBtn")}
          </button>
          <button
            className="btn btn-sm"
            disabled={!canUseSkills}
            onClick={() => setSkillModalOpen(true)}
            title={canUseSkills ? t("skills.title") : t("skills.cliOnlyTooltip")}
          >
            <Zap size={12} /> {t("skills.btn")}
          </button>
          <button className="btn btn-sm" onClick={loadCompare} disabled={loading}>
            <RefreshCw size={12} /> {t("compare.refresh")}
          </button>
          <button
            className="btn btn-primary btn-sm"
            disabled={isMerging || busyMerging}
            onClick={() => onMerge(targetBranch)}
            title={
              isMerging
                ? t("compare.mergeDisabledHint")
                : t("compare.mergeHint", { branch: targetBranch })
            }
          >
            <GitMerge size={13} />
            {busyMerging
              ? t("compare.merging")
              : t("compare.mergeBtn", { branch: targetBranch })}
          </button>
        </div>
      </div>

      {generatingPr && prOutput === null && (
        <AiProgressPanel
          progress={aiProgress.progress}
          label={t("ai.prGenerating")}
          className="ai-progress-banner"
        />
      )}

      {error && <div className="inline-error">{error}</div>}

      <div className="subtab-bar">
        <button
          className={`subtab-btn ${tab === "files" ? "active" : ""}`}
          onClick={() => setTab("files")}
        >
          {t("compare.tabFiles", { count: compareData?.changedFiles.length ?? 0 })}
        </button>
        <button
          className={`subtab-btn ${tab === "incoming" ? "active" : ""}`}
          onClick={() => setTab("incoming")}
        >
          <ArrowDownLeft size={12} />{" "}
          {t("compare.tabIncoming", {
            branch: targetBranch,
            count: compareData?.incomingCommits.length ?? 0,
          })}
        </button>
        <button
          className={`subtab-btn ${tab === "outgoing" ? "active" : ""}`}
          onClick={() => setTab("outgoing")}
        >
          <ArrowUpRight size={12} />{" "}
          {t("compare.tabOutgoing", { count: compareData?.outgoingCommits.length ?? 0 })}
        </button>
      </div>

      {loading && !compareData ? (
        <div className="empty-state">{t("compare.loading")}</div>
      ) : tab === "files" ? (
        <div className="compare-files-split">
          <div className="changed-files-column" style={{ width: `${filesWidth}px` }}>
            <div className="pane-header pane-header-row">
              <span>
                {t("compare.filesDiffering", { count: compareData?.changedFiles.length ?? 0 })}
              </span>
              <button
                className="icon-btn"
                onClick={toggleFileViewMode}
                title={fileViewMode === "tree" ? t("files.viewFlat") : t("files.viewTree")}
              >
                {fileViewMode === "tree" ? <List size={12} /> : <FolderTree size={12} />}
              </button>
            </div>
            <div className="file-list-scroll">
              {compareData && compareData.changedFiles.length === 0 ? (
                <div className="empty-hint">{t("compare.noFileDiff")}</div>
              ) : (
                <FileChangeList
                  items={compareData?.changedFiles ?? []}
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
              blameRev={targetBranch}
              emptyText={t("compare.selectFile")}
            />
          </div>
        </div>
      ) : (
        <div className="compare-commits-list">
          {(tab === "incoming"
            ? compareData?.incomingCommits ?? []
            : compareData?.outgoingCommits ?? []
          ).length === 0 ? (
            <div className="empty-state">
              {tab === "incoming"
                ? t("compare.noIncoming", { branch: targetBranch })
                : t("compare.noOutgoing", { branch: targetBranch })}
            </div>
          ) : (
            (tab === "incoming"
              ? compareData?.incomingCommits ?? []
              : compareData?.outgoingCommits ?? []
            ).map((c) => (
              <div key={c.hash} className="commit-row static-row">
                <div className="commit-main">
                  <span className="commit-hash">{c.shortHash}</span>
                  <span className="commit-subject">{c.subject}</span>
                </div>
                <span className="commit-author">{c.author}</span>
                <span className="commit-date">{c.date}</span>
              </div>
            ))
          )}
        </div>
      )}

      {historyFile && (
        <FileHistoryModal
          repoPath={repoPath}
          filePath={historyFile}
          onClose={() => setHistoryFile(null)}
        />
      )}

      {prSyncGuard && (
        <PrSyncGuardModal
          status={prSyncGuard}
          updating={prSyncUpdating}
          error={prSyncError}
          onUpdate={() => void handleConfirmPrSyncUpdate()}
          onContinueAnyway={() => {
            setPrSyncGuard(null);
            setPrSyncError(null);
            void handleGeneratePr(true);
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
          onRetry={() => void handleGeneratePr()}
          progress={aiProgress.progress}
          loadingLabel={t("ai.prGenerating")}
          onCreatePr={(prTitle, prBody) => void handleOpenCreatePr(prTitle, prBody)}
          skillPrContext={{ repoPath, targetBranch }}
          onClose={() => {
            if (generatingPr) {
              prGenSeqRef.current += 1;
              aiProgress.stop();
              setGeneratingPr(false);
            }
            setPrOutput(null);
            setPrError(null);
          }}
        />
      )}

      {skillModalOpen && (
        <SkillRunnerModal
          repoPath={repoPath}
          onClose={() => setSkillModalOpen(false)}
        />
      )}
    </div>
  );
}
