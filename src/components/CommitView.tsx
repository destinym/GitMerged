import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  FileCode2,
  RefreshCw,
  RotateCcw,
  Upload,
} from "lucide-react";
import type { CommitResult, RepoInfo, TwoWayDiffData, WorkingChangeEntry } from "../types";
import { DiffViewer } from "./DiffViewer";
import { useI18n } from "../i18n";

interface CommitViewProps {
  repoPath: string;
  refreshToken: number;
  onRepoUpdated: (repo: RepoInfo, notice?: string) => void;
  onError: (err: string) => void;
}

export function CommitView({
  repoPath,
  refreshToken,
  onRepoUpdated,
  onError,
}: CommitViewProps) {
  const { t } = useI18n();
  const [changes, setChanges] = useState<WorkingChangeEntry[]>([]);
  const [checkedPaths, setCheckedPaths] = useState<Set<string>>(new Set());
  const [selectedFile, setSelectedFile] = useState<WorkingChangeEntry | null>(null);
  const [diffData, setDiffData] = useState<TwoWayDiffData | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingDiff, setLoadingDiff] = useState(false);

  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState<"commit" | "push" | null>(null);
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);

  const loadChanges = async () => {
    setLoadingList(true);
    try {
      const list = await invoke<WorkingChangeEntry[]>("working_changes", { repoPath });
      setChanges(list);
      setCheckedPaths((prev) => {
        if (prev.size === 0) {
          return new Set(list.map((c) => c.path));
        }
        const valid = new Set(list.map((c) => c.path));
        const next = new Set<string>();
        for (const p of prev) {
          if (valid.has(p)) next.add(p);
        }
        // Automatically check newly discovered files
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

  useEffect(() => {
    void loadChanges();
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
    if (files.length === 0 || !message.trim() || submitting) return;

    setSubmitting(push ? "push" : "commit");
    try {
      const result = await invoke<CommitResult>("commit_changes_cmd", {
        repoPath,
        files,
        message: message.trim(),
        push,
      });
      setMessage("");
      setCheckedPaths(new Set());
      onRepoUpdated(result.repo, result.message);
      await loadChanges();
    } catch (e) {
      onError(String(e));
      await loadChanges();
    } finally {
      setSubmitting(null);
    }
  };

  const handleDiscard = async (entry: WorkingChangeEntry) => {
    setConfirmDiscardPath(null);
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
  const canCommit = selectedCount > 0 && message.trim().length > 0 && submitting === null;

  return (
    <div className="commit-workspace">
      <div className="commit-left-column">
        <div className="commit-list-header">
          <label className="check-all-label">
            <input
              type="checkbox"
              checked={allChecked}
              disabled={changes.length === 0}
              onChange={toggleAll}
            />
            <span>{t("commit.changes", { count: changes.length })}</span>
          </label>
          <button
            className="icon-btn"
            onClick={loadChanges}
            disabled={loadingList}
            title={t("commit.refresh")}
          >
            <RefreshCw size={12} className={loadingList ? "spin" : ""} />
          </button>
        </div>

        <div className="commit-file-list">
          {loadingList && changes.length === 0 ? (
            <div className="empty-hint">{t("commit.loading")}</div>
          ) : changes.length === 0 ? (
            <div className="empty-state small">{t("commit.clean")}</div>
          ) : (
            changes.map((c) => {
              const isSelected = selectedFile?.path === c.path;
              const isChecked = checkedPaths.has(c.path);
              const isConfirming = confirmDiscardPath === c.path;
              return (
                <div
                  key={c.path}
                  className={`commit-file-row ${isSelected ? "active" : ""}`}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => togglePath(c.path)}
                    onClick={(e) => e.stopPropagation()}
                  />
                  <button
                    className="commit-file-main"
                    onClick={() => setSelectedFile(c)}
                    title={c.path}
                  >
                    <span className={`file-status status-${c.status}`}>{c.status}</span>
                    <FileCode2 size={12} className="muted-icon" />
                    <span className="conflict-path">{c.path}</span>
                  </button>

                  {isConfirming ? (
                    <div className="discard-confirm">
                      <button
                        className="btn-tiny btn-tiny-danger"
                        onClick={() => handleDiscard(c)}
                      >
                        {t("commit.discardOk")}
                      </button>
                      <button
                        className="btn-tiny"
                        onClick={() => setConfirmDiscardPath(null)}
                      >
                        {t("commit.discardCancel")}
                      </button>
                    </div>
                  ) : (
                    <button
                      className="icon-btn discard-btn"
                      onClick={() => setConfirmDiscardPath(c.path)}
                      title={t("commit.discardHint")}
                    >
                      <RotateCcw size={12} />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="commit-composer">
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
              className="btn btn-primary"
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
          </div>
        </div>
      </div>

      <div className="commit-right-diff">
        <DiffViewer
          diff={diffData}
          loading={loadingDiff}
          emptyText={
            changes.length === 0 ? t("commit.clean") : t("commit.selectFile")
          }
        />
      </div>
    </div>
  );
}
