import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { CheckCircle2, Download, ExternalLink, RefreshCw, Sparkles, X } from "lucide-react";
import { useI18n } from "../i18n";

const RELEASES_URL = "https://github.com/destinym/GitMerged/releases/latest";

export type UpdateCheckOutcome = "available" | "up-to-date" | "error";

export interface UpdateModalState {
  status: "checking" | "available" | "up-to-date" | "downloading" | "error";
  update?: Update;
  error?: string;
}

export interface RunUpdateCheckOptions {
  silent: boolean;
  onState: (next: UpdateModalState | null) => void;
  onAvailable?: (update: Update) => void;
  shouldOpenModal?: (update: Update) => boolean;
}

interface UpdateModalProps {
  state: UpdateModalState;
  onUpdateState: (next: UpdateModalState | null) => void;
  onRetry?: () => void;
  onDismissAvailable?: (version: string) => void;
}

async function checkWithRetry(): Promise<Update | null> {
  try {
    return await check({ timeout: 20000 });
  } catch (firstErr) {
    await new Promise((r) => window.setTimeout(r, 1200));
    try {
      return await check({ timeout: 20000 });
    } catch {
      throw firstErr;
    }
  }
}

export async function runUpdateCheck({
  silent,
  onState,
  onAvailable,
  shouldOpenModal,
}: RunUpdateCheckOptions): Promise<UpdateCheckOutcome> {
  if (!silent) {
    onState({ status: "checking" });
  }
  try {
    const update = await checkWithRetry();
    if (update) {
      onAvailable?.(update);
      if (!silent || !shouldOpenModal || shouldOpenModal(update)) {
        onState({ status: "available", update });
      }
      return "available";
    }
    if (!silent) {
      onState({ status: "up-to-date" });
    }
    return "up-to-date";
  } catch (e) {
    if (!silent) {
      onState({ status: "error", error: String(e) });
    }
    return "error";
  }
}

export function UpdateModal({
  state,
  onUpdateState,
  onRetry,
  onDismissAvailable,
}: UpdateModalProps) {
  const { t } = useI18n();
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState<number | null>(null);

  const handleClose = () => {
    if (state.status === "downloading") return;
    if (state.status === "available" && state.update) {
      onDismissAvailable?.(state.update.version);
    }
    onUpdateState(null);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && state.status !== "downloading") {
        if (state.status === "available" && state.update) {
          onDismissAvailable?.(state.update.version);
        }
        onUpdateState(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.status, state.update, onUpdateState, onDismissAvailable]);

  const handleInstall = async () => {
    const upd = state.update;
    if (!upd || state.status === "downloading") return;
    setDownloadedBytes(0);
    setTotalBytes(null);
    onUpdateState({ status: "downloading", update: upd });
    try {
      let acc = 0;
      await upd.downloadAndInstall((event) => {
        if (event.event === "Started") {
          setTotalBytes(event.data.contentLength ?? null);
        } else if (event.event === "Progress") {
          acc += event.data.chunkLength;
          setDownloadedBytes(acc);
        }
      });
      await relaunch();
    } catch (e) {
      onUpdateState({ status: "error", update: upd, error: String(e) });
    }
  };

  const handleOpenReleases = () => {
    void invoke("open_external_url_cmd", { url: RELEASES_URL });
  };

  const pct =
    totalBytes && totalBytes > 0
      ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
      : null;

  return (
    <div
      className="modal-backdrop"
      onClick={handleClose}
    >
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">
            <Sparkles size={14} className="icon-accent" />
            <span>{t("update.title")}</span>
          </div>
          <button
            className="icon-btn"
            disabled={state.status === "downloading"}
            onClick={handleClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="modal-body ai-settings-body">
          {state.status === "checking" && (
            <div className="empty-hint" style={{ padding: "18px 0" }}>
              <RefreshCw size={14} className="spin" /> {t("update.checking")}
            </div>
          )}

          {state.status === "up-to-date" && (
            <div className="update-status-row is-ok">
              <CheckCircle2 size={16} />
              <span>{t("update.upToDate")}</span>
            </div>
          )}

          {(state.status === "available" || state.status === "downloading") && state.update && (
            <>
              <div className="update-version-row">
                <span className="update-version-badge">v{state.update.currentVersion}</span>
                <span className="muted-icon">→</span>
                <span className="update-version-badge is-new">v{state.update.version}</span>
              </div>
              {state.update.body && (
                <pre className="ai-output-pre update-notes-pre">{state.update.body}</pre>
              )}
              {state.status === "downloading" && (
                <div className="update-progress-wrap">
                  <div className="update-progress-bar">
                    <div
                      className="update-progress-fill"
                      style={{ width: pct !== null ? `${pct}%` : "45%" }}
                    />
                  </div>
                  <div className="update-progress-text">
                    {pct !== null
                      ? t("update.downloadingPct", { pct })
                      : t("update.downloading")}
                  </div>
                </div>
              )}
            </>
          )}

          {state.status === "error" && (
            <div className="skill-error-box">
              <div>{t("update.failed")}</div>
              {state.error && <div style={{ marginTop: "4px", opacity: 0.85 }}>{state.error}</div>}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button
            className="btn btn-sm"
            disabled={state.status === "downloading"}
            onClick={handleOpenReleases}
            style={{ marginRight: "auto" }}
          >
            <ExternalLink size={12} /> {t("update.manualDownload")}
          </button>

          {state.status === "available" && (
            <>
              <button className="btn btn-sm" onClick={handleClose}>
                {t("update.later")}
              </button>
              <button className="btn btn-sm btn-primary" onClick={() => void handleInstall()}>
                <Download size={12} /> {t("update.installNow")}
              </button>
            </>
          )}

          {state.status === "downloading" && (
            <button className="btn btn-sm btn-primary" disabled>
              <RefreshCw size={12} className="spin" /> {t("update.downloading")}
            </button>
          )}

          {state.status === "up-to-date" && (
            <button className="btn btn-sm btn-primary" onClick={handleClose}>
              {t("update.close")}
            </button>
          )}

          {state.status === "error" && (
            <>
              {onRetry && (
                <button className="btn btn-sm" onClick={onRetry}>
                  <RefreshCw size={12} /> {t("update.retry")}
                </button>
              )}
              <button className="btn btn-sm btn-primary" onClick={handleClose}>
                {t("update.close")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
