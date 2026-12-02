import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { History, RotateCcw, X } from "lucide-react";
import type { ReflogEntry, RepoInfo } from "../types";
import { useI18n } from "../i18n";

interface ReflogModalProps {
  repoPath: string;
  disabled: boolean;
  onResetDone: (repo: RepoInfo, notice: string) => void;
  onError: (err: string) => void;
  onClose: () => void;
}

export function ReflogModal({
  repoPath,
  disabled,
  onResetDone,
  onError,
  onClose,
}: ReflogModalProps) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<ReflogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyHash, setBusyHash] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    invoke<ReflogEntry[]>("reflog_list_cmd", { repoPath, limit: 80 })
      .then((list) => {
        if (!cancelled) setEntries(list);
      })
      .catch((e) => {
        if (!cancelled) onError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repoPath]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleReset = async (entry: ReflogEntry, mode: "soft" | "mixed" | "hard") => {
    if (disabled || busyHash) return;
    if (mode === "hard") {
      const ok = window.confirm(
        `Reset --hard to ${entry.selector} (${entry.shortHash})?`
      );
      if (!ok) return;
    }
    setBusyHash(entry.hash);
    try {
      const nextRepo = await invoke<RepoInfo>("reset_commit_cmd", {
        repoPath,
        targetHash: entry.hash,
        mode,
      });
      onResetDone(nextRepo, t("notice.resetDone", { hash: entry.shortHash, mode }));
      onClose();
    } catch (e) {
      onError(String(e));
    } finally {
      setBusyHash(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">
            <History size={14} />
            <span>{t("reflog.title")}</span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <div className="reflog-subtitle">{t("reflog.subtitle")}</div>
        <div className="reflog-list">
          {loading ? (
            <div className="empty-hint">{t("reflog.loading")}</div>
          ) : entries.length === 0 ? (
            <div className="empty-hint">{t("reflog.empty")}</div>
          ) : (
            entries.map((entry, idx) => (
              <div key={`${entry.hash}-${entry.selector}-${idx}`} className="reflog-row">
                <div className="reflog-main">
                  <span className="reflog-selector">{entry.selector}</span>
                  <span className="commit-hash">{entry.shortHash}</span>
                  <span className="reflog-subject" title={entry.subject}>
                    {entry.subject}
                  </span>
                </div>
                <div className="reflog-right">
                  <span className="reflog-date">{entry.date}</span>
                  <button
                    className="btn-tiny"
                    disabled={disabled || busyHash !== null}
                    onClick={() => handleReset(entry, "soft")}
                  >
                    {t("reflog.resetSoft")}
                  </button>
                  <button
                    className="btn-tiny"
                    disabled={disabled || busyHash !== null}
                    onClick={() => handleReset(entry, "mixed")}
                  >
                    {t("reflog.resetMixed")}
                  </button>
                  <button
                    className="btn-tiny btn-tiny-danger"
                    disabled={disabled || busyHash !== null}
                    onClick={() => handleReset(entry, "hard")}
                  >
                    <RotateCcw size={10} /> {t("reflog.resetHard")}
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
