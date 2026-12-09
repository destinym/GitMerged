import { AlertTriangle, RefreshCw, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { PrSyncStatus } from "../types";

interface PrSyncGuardModalProps {
  status: PrSyncStatus;
  updating: boolean;
  error: string | null;
  onUpdate: () => void;
  onContinueAnyway: () => void;
  onClose: () => void;
}

export function PrSyncGuardModal({
  status,
  updating,
  error,
  onUpdate,
  onContinueAnyway,
  onClose,
}: PrSyncGuardModalProps) {
  const { t } = useI18n();

  const reasons: string[] = [];
  if (status.currentBehindUpstream > 0) {
    reasons.push(
      t("pr.syncReasonCurrentBehindUpstream", {
        branch: status.currentBranch,
        count: status.currentBehindUpstream,
      })
    );
  } else if (status.currentRemoteHasNewer) {
    reasons.push(
      t("pr.syncReasonCurrentRemoteNewer", {
        branch: status.currentBranch,
      })
    );
  }

  if (status.targetBehindRemote > 0) {
    reasons.push(
      t("pr.syncReasonTargetBehindRemote", {
        target: status.targetBranch,
        count: status.targetBehindRemote,
      })
    );
  } else if (status.targetRemoteHasNewer) {
    reasons.push(
      t("pr.syncReasonTargetRemoteNewer", {
        target: status.targetBranch,
      })
    );
  }

  if (status.currentBehindTarget > 0) {
    reasons.push(
      t("pr.syncReasonCurrentBehindTarget", {
        branch: status.currentBranch,
        target: status.targetBranch,
        count: status.currentBehindTarget,
      })
    );
  }

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!updating) onClose();
      }}
    >
      <div
        className="modal-card pr-sync-guard-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span className="pr-sync-guard-title">
            <AlertTriangle size={15} className="pr-sync-guard-icon" />
            {t("pr.syncGuardTitle")}
          </span>
          <button
            type="button"
            className="icon-btn"
            disabled={updating}
            onClick={onClose}
            aria-label={t("branch.cancel")}
          >
            <X size={14} />
          </button>
        </div>

        <div className="modal-body pr-sync-guard-body">
          <p className="pr-sync-guard-desc">
            {t("pr.syncGuardDesc", {
              source: status.currentBranch,
              target: status.targetBranch,
            })}
          </p>

          {reasons.length > 0 && (
            <ul className="pr-sync-guard-reasons">
              {reasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          )}

          {error && <div className="pr-sync-guard-error">{error}</div>}
        </div>

        <div className="modal-footer pr-sync-guard-footer">
          <button
            type="button"
            className="btn"
            disabled={updating}
            onClick={onClose}
          >
            {t("branch.cancel")}
          </button>
          <button
            type="button"
            className="btn"
            disabled={updating}
            onClick={onContinueAnyway}
          >
            {t("pr.syncGuardContinueAnyway")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={updating}
            onClick={onUpdate}
          >
            <RefreshCw size={13} className={updating ? "spin" : ""} />
            <span>
              {updating ? t("pr.syncGuardUpdating") : t("pr.syncGuardUpdateBtn")}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
