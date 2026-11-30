import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  GitCompareArrows,
  GitMerge,
  FileCode2,
  ArrowDownLeft,
  ArrowUpRight,
  RefreshCw,
} from "lucide-react";
import type { BranchCompareData, ChangedFile, TwoWayDiffData } from "../types";
import { DiffViewer } from "./DiffViewer";
import { useI18n } from "../i18n";

interface BranchCompareViewProps {
  repoPath: string;
  targetBranch: string;
  isMerging: boolean;
  mergingTarget: string | null;
  refreshToken: number;
  onMerge: (targetBranch: string) => Promise<void>;
}

export function BranchCompareView({
  repoPath,
  targetBranch,
  isMerging,
  mergingTarget,
  refreshToken,
  onMerge,
}: BranchCompareViewProps) {
  const { t } = useI18n();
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
          <div className="changed-files-column">
            <div className="pane-header">
              {t("compare.filesDiffering", { count: compareData?.changedFiles.length ?? 0 })}
            </div>
            <div className="file-list-scroll">
              {compareData && compareData.changedFiles.length === 0 ? (
                <div className="empty-hint">{t("compare.noFileDiff")}</div>
              ) : (
                compareData?.changedFiles.map((f) => (
                  <button
                    key={`${f.status}:${f.path}`}
                    className={`changed-file-item ${
                      selectedFile?.path === f.path ? "active" : ""
                    }`}
                    onClick={() => setSelectedFile(f)}
                    title={f.path}
                  >
                    <span className={`file-status status-${f.status}`}>{f.status}</span>
                    <FileCode2 size={12} className="muted-icon" />
                    <span className="conflict-path">{f.path}</span>
                  </button>
                ))
              )}
            </div>
          </div>
          <div className="commit-diff-column">
            <DiffViewer
              diff={diffData}
              loading={loadingDiff}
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
    </div>
  );
}
