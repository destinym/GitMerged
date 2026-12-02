import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { History, X } from "lucide-react";
import type { CommitEntry, TwoWayDiffData } from "../types";
import { DiffViewer } from "./DiffViewer";
import { useI18n } from "../i18n";

interface FileHistoryModalProps {
  repoPath: string;
  filePath: string;
  onClose: () => void;
}

export function FileHistoryModal({ repoPath, filePath, onClose }: FileHistoryModalProps) {
  const { t } = useI18n();
  const [commits, setCommits] = useState<CommitEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedCommit, setSelectedCommit] = useState<CommitEntry | null>(null);
  const [diffData, setDiffData] = useState<TwoWayDiffData | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    invoke<CommitEntry[]>("file_history_cmd", { repoPath, filePath, limit: 120 })
      .then((list) => {
        if (cancelled) return;
        setCommits(list);
        setSelectedCommit(list[0] ?? null);
      })
      .catch(() => {
        if (!cancelled) setCommits([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repoPath, filePath]);

  useEffect(() => {
    if (!selectedCommit) {
      setDiffData(null);
      return;
    }
    let cancelled = false;
    setLoadingDiff(true);
    invoke<TwoWayDiffData>("commit_file_diff", {
      repoPath,
      commitHash: selectedCommit.hash,
      filePath,
      oldPath: null,
    })
      .then((data) => {
        if (!cancelled) setDiffData(data);
      })
      .catch(() => {
        if (!cancelled) setDiffData(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingDiff(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repoPath, filePath, selectedCommit]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-xl" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">
            <History size={14} />
            <span>
              {t("history.title")} · <code>{filePath}</code>
            </span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="history-modal-body">
          <div className="history-commit-list">
            {loading ? (
              <div className="empty-hint">{t("history.loading")}</div>
            ) : commits.length === 0 ? (
              <div className="empty-hint">{t("history.empty")}</div>
            ) : (
              commits.map((c) => (
                <button
                  key={c.hash}
                  className={`history-commit-item ${
                    selectedCommit?.hash === c.hash ? "active" : ""
                  }`}
                  onClick={() => setSelectedCommit(c)}
                >
                  <div className="history-commit-top">
                    <span className="commit-hash">{c.shortHash}</span>
                    <span className="history-commit-date">{c.date}</span>
                  </div>
                  <div className="history-commit-subject">{c.subject}</div>
                  <div className="history-commit-author">{c.author}</div>
                </button>
              ))
            )}
          </div>
          <div className="history-diff-pane">
            <DiffViewer
              diff={diffData}
              loading={loadingDiff}
              repoPath={repoPath}
              blameRev={selectedCommit?.hash ?? null}
              emptyText={t("history.empty")}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
