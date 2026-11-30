import { useState } from "react";
import { ArrowDown, ArrowUp, GitMerge, X } from "lucide-react";
import type { CommitEntry, RebaseAction, RebasePlanItem } from "../types";
import { useI18n } from "../i18n";

interface InteractiveRebaseModalProps {
  baseCommit: CommitEntry;
  commitsToRebase: CommitEntry[]; // oldest -> newest
  running: boolean;
  onClose: () => void;
  onSubmit: (baseHash: string, items: RebasePlanItem[]) => Promise<void>;
}

interface RowState {
  commit: CommitEntry;
  action: RebaseAction;
  newMessage: string;
}

export function InteractiveRebaseModal({
  baseCommit,
  commitsToRebase,
  running,
  onClose,
  onSubmit,
}: InteractiveRebaseModalProps) {
  const { t } = useI18n();
  const [rows, setRows] = useState<RowState[]>(() =>
    commitsToRebase.map((c) => ({
      commit: c,
      action: "pick",
      newMessage: c.subject,
    }))
  );

  const moveRow = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= rows.length) return;
    setRows((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const setAction = (idx: number, action: RebaseAction) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, action } : r)));
  };

  const setNewMessage = (idx: number, msg: string) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, newMessage: msg } : r)));
  };

  const handleStart = () => {
    const items: RebasePlanItem[] = rows.map((r) => ({
      hash: r.commit.hash,
      action: r.action,
      newMessage: r.action === "reword" ? r.newMessage : null,
    }));
    void onSubmit(baseCommit.hash, items);
  };

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!running) onClose();
      }}
    >
      <div className="modal-card modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">
            <GitMerge size={14} />
            <span>{t("rebase.title")}</span>
          </div>
          <button className="icon-btn" disabled={running} onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-body">
          <div className="rebase-subtitle">
            {t("rebase.subtitle", {
              base: `${baseCommit.shortHash} (${baseCommit.subject})`,
            })}
          </div>

          <div className="rebase-rows">
            {rows.map((r, idx) => (
              <div
                key={r.commit.hash}
                className={`rebase-row action-${r.action}`}
              >
                <div className="rebase-row-top">
                  <select
                    className="select-input rebase-action-select"
                    value={r.action}
                    disabled={running}
                    onChange={(e) => setAction(idx, e.target.value as RebaseAction)}
                  >
                    <option value="pick">pick</option>
                    <option value="reword">reword</option>
                    <option value="squash" disabled={idx === 0}>
                      squash
                    </option>
                    <option value="fixup" disabled={idx === 0}>
                      fixup
                    </option>
                    <option value="drop">drop</option>
                  </select>

                  <code className="commit-hash">{r.commit.shortHash}</code>
                  <span className="rebase-subject">{r.commit.subject}</span>

                  <div className="rebase-order-btns">
                    <button
                      className="icon-btn"
                      disabled={running || idx === 0}
                      onClick={() => moveRow(idx, -1)}
                      title={t("rebase.moveUp")}
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      className="icon-btn"
                      disabled={running || idx === rows.length - 1}
                      onClick={() => moveRow(idx, 1)}
                      title={t("rebase.moveDown")}
                    >
                      <ArrowDown size={12} />
                    </button>
                  </div>
                </div>

                {r.action === "reword" && (
                  <input
                    className="modal-input rebase-reword-input"
                    type="text"
                    placeholder={t("rebase.rewordPlaceholder")}
                    value={r.newMessage}
                    onChange={(e) => setNewMessage(idx, e.target.value)}
                  />
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn" disabled={running} onClick={onClose}>
            {t("branch.cancel")}
          </button>
          <button
            className="btn btn-primary"
            disabled={running || rows.length === 0}
            onClick={handleStart}
          >
            {running ? t("rebase.running") : t("rebase.start")}
          </button>
        </div>
      </div>
    </div>
  );
}
