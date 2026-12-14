import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, Eraser, FolderGit2, Trash2, X } from "lucide-react";
import type { RepoInfo, WorktreeEntry } from "../types";
import { useI18n } from "../i18n";

interface WorktreesPanelProps {
  repoPath: string;
  refreshToken: number;
  disabled?: boolean;
  onOpenWorktree: (path: string) => void;
  onRepoUpdated: (repo: RepoInfo, notice?: string) => void;
  onError: (err: string) => void;
}

export function WorktreesPanel({
  repoPath,
  refreshToken,
  disabled = false,
  onOpenWorktree,
  onRepoUpdated,
  onError,
}: WorktreesPanelProps) {
  const { t } = useI18n();
  const [worktrees, setWorktrees] = useState<WorktreeEntry[]>([]);
  const [open, setOpen] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<WorktreeEntry | null>(null);
  const [forceRemove, setForceRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    invoke<WorktreeEntry[]>("worktree_list_cmd", { repoPath })
      .then((list) => {
        if (!cancelled) {
          setWorktrees(list);
          if (list.length > 1) setOpen(true);
        }
      })
      .catch(() => {
        if (!cancelled) setWorktrees([]);
      });
    return () => {
      cancelled = true;
    };
  }, [repoPath, refreshToken]);

  const handlePrune = async () => {
    if (pruning || disabled) return;
    setPruning(true);
    try {
      const nextRepo = await invoke<RepoInfo>("worktree_prune_cmd", { repoPath });
      onRepoUpdated(nextRepo, t("worktree.prunedNotice"));
    } catch (e) {
      onError(String(e));
    } finally {
      setPruning(false);
    }
  };

  const handleConfirmRemove = async () => {
    if (!removeTarget || removing) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      const nextRepo = await invoke<RepoInfo>("worktree_remove_cmd", {
        repoPath,
        worktreePath: removeTarget.path,
        force: forceRemove,
      });
      const folder = removeTarget.path.split("/").pop() || removeTarget.path;
      setRemoveTarget(null);
      setForceRemove(false);
      onRepoUpdated(nextRepo, t("worktree.removedNotice", { name: folder }));
    } catch (e) {
      const msg = String(e);
      setRemoveError(msg);
      if (!forceRemove && /modified or untracked|use --force/i.test(msg)) {
        setForceRemove(true);
      }
    } finally {
      setRemoving(false);
    }
  };

  if (worktrees.length <= 1) return null;

  return (
    <div className="tree-section">
      <div className="tree-section-bar">
        <button className="tree-row tree-section-row" onClick={() => setOpen((v) => !v)}>
          {open ? (
            <ChevronDown size={12} className="tree-chevron" />
          ) : (
            <ChevronRight size={12} className="tree-chevron" />
          )}
          <span className="tree-section-title">
            {t("worktree.section", { count: worktrees.length })}
          </span>
        </button>
        <button
          className="icon-btn has-tooltip tooltip-right"
          disabled={disabled || pruning}
          onClick={() => void handlePrune()}
          data-tooltip={t("worktree.pruneBtn")}
        >
          <Eraser size={12} />
        </button>
      </div>
      {open && (
        <div className="tree-children">
          {worktrees.map((wt) => {
            const folder = wt.path.split("/").pop() || wt.path;
            const canRemove = !wt.isMain && !wt.isCurrent;
            return (
              <div
                key={wt.path}
                className={`extra-item ${wt.isCurrent ? "is-current" : ""}`}
                style={{ paddingLeft: "18px" }}
              >
                <button
                  className={`tree-row tree-branch-row ${wt.isCurrent ? "is-current" : ""}`}
                  style={{ flex: 1, minWidth: 0, paddingLeft: 0 }}
                  onClick={() => {
                    if (!wt.isCurrent && !wt.prunable) onOpenWorktree(wt.path);
                  }}
                  title={`${wt.branch} (${wt.head})\n${wt.path}\n${t("worktree.openHint")}`}
                >
                  <FolderGit2 size={12} className="tree-branch-icon" />
                  <span className="tree-label">
                    {wt.branch} <span className="muted-meta">· {folder}</span>
                  </span>
                  {wt.isCurrent ? (
                    <span className="current-pill">{t("worktree.current")}</span>
                  ) : wt.isMain ? (
                    <span className="tree-count">{t("worktree.main")}</span>
                  ) : wt.prunable ? (
                    <span className="tree-count">{t("worktree.prunable")}</span>
                  ) : null}
                </button>
                {canRemove && (
                  <div className="extra-item-actions">
                    <button
                      className="icon-btn"
                      disabled={disabled}
                      title={t("worktree.removeBtn")}
                      onClick={(e) => {
                        e.stopPropagation();
                        setRemoveTarget(wt);
                        setForceRemove(false);
                        setRemoveError(null);
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {removeTarget && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!removing) {
              setRemoveTarget(null);
              setRemoveError(null);
            }
          }}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">
                <FolderGit2 size={14} />
                <span>{t("worktree.removeTitle")}</span>
              </div>
              <button
                className="icon-btn"
                disabled={removing}
                onClick={() => {
                  setRemoveTarget(null);
                  setRemoveError(null);
                }}
              >
                <X size={14} />
              </button>
            </div>
            <div className="modal-body">
              <div className="modal-field">
                <span className="modal-label">
                  {removeTarget.prunable
                    ? t("worktree.removePrunableDesc")
                    : t("worktree.removeDesc")}
                </span>
                <code className="modal-base-pill" style={{ wordBreak: "break-all" }}>
                  {removeTarget.path}
                </code>
              </div>
              {!removeTarget.prunable && (
                <label className="modal-checkbox">
                  <input
                    type="checkbox"
                    checked={forceRemove}
                    disabled={removing}
                    onChange={(e) => setForceRemove(e.target.checked)}
                  />
                  <span>{t("worktree.forceCheck")}</span>
                </label>
              )}
              {removeError && (
                <div
                  style={{
                    fontSize: "12px",
                    color: "#ff9ca5",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {removeError}
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-sm"
                disabled={removing}
                onClick={() => {
                  setRemoveTarget(null);
                  setRemoveError(null);
                }}
              >
                {t("branch.cancel")}
              </button>
              <button
                className="btn btn-sm btn-danger"
                disabled={removing}
                onClick={() => void handleConfirmRemove()}
              >
                {removing ? t("worktree.removing") : t("worktree.removeConfirm")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
