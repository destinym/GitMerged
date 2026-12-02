import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, FolderGit2 } from "lucide-react";
import type { WorktreeEntry } from "../types";
import { useI18n } from "../i18n";

interface WorktreesPanelProps {
  repoPath: string;
  refreshToken: number;
  onOpenWorktree: (path: string) => void;
}

export function WorktreesPanel({
  repoPath,
  refreshToken,
  onOpenWorktree,
}: WorktreesPanelProps) {
  const { t } = useI18n();
  const [worktrees, setWorktrees] = useState<WorktreeEntry[]>([]);
  const [open, setOpen] = useState(false);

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

  if (worktrees.length <= 1) return null;

  return (
    <div className="tree-section">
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
      {open && (
        <div className="tree-children">
          {worktrees.map((wt) => {
            const folder = wt.path.split("/").pop() || wt.path;
            return (
              <button
                key={wt.path}
                className={`tree-row tree-branch-row ${wt.isCurrent ? "is-current" : ""}`}
                style={{ paddingLeft: "20px" }}
                onClick={() => {
                  if (!wt.isCurrent) onOpenWorktree(wt.path);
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
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
