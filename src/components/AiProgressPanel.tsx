import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Maximize2,
  Minimize2,
  RefreshCw,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { type AiProgressState } from "../hooks/useAiProgress";

interface AiProgressPanelProps {
  progress: AiProgressState | null;
  label?: string;
  className?: string;
  cancellable?: boolean;
  onCancel?: () => void;
  onClear?: () => void;
}

function formatProgressSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AiProgressPanel({
  progress,
  label,
  className,
  cancellable = true,
  onCancel,
  onClear,
}: AiProgressPanelProps) {
  const { t } = useI18n();
  const previewRef = useRef<HTMLPreElement | null>(null);
  const [stopping, setStopping] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [openAfterDone, setOpenAfterDone] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!progress) {
      setStopping(false);
      setDismissed(false);
      setOpenAfterDone(false);
      return;
    }
    if (progress.running) {
      setStopping(false);
      setDismissed(false);
      setOpenAfterDone(false);
    }
  }, [progress?.running]);

  useEffect(() => {
    const el = previewRef.current;
    if (el && progress?.running) {
      el.scrollTop = el.scrollHeight;
    }
  }, [progress?.preview, progress?.running, expanded, openAfterDone]);

  if (!progress || dismissed) return null;

  const isRunning = progress.running;
  const hasPreview = progress.preview.trim().length > 0;
  const showBody = isRunning || openAfterDone;

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      if (onCancel) {
        onCancel();
      } else {
        await invoke<number>("cancel_ai_cli_cmd");
      }
    } catch {
      setStopping(false);
    }
  };

  const handleCopy = async () => {
    if (!hasPreview) return;
    try {
      await navigator.clipboard.writeText(progress.preview);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDismiss = () => {
    if (onClear) {
      onClear();
    } else {
      setDismissed(true);
    }
  };

  return (
    <div
      className={`ai-progress-panel${!isRunning ? " is-done" : ""}${
        className ? ` ${className}` : ""
      }`}
    >
      <div className="ai-progress-header">
        {isRunning ? (
          <RefreshCw size={12} className="spin" />
        ) : (
          <button
            type="button"
            className="ai-progress-toggle"
            onClick={() => setOpenAfterDone((v) => !v)}
          >
            {openAfterDone ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <Terminal size={11} />
            <span>{t("ai.progressTrace")}</span>
          </button>
        )}
        {isRunning ? (
          <span>
            {label ?? t("ai.generating")} · {progress.elapsedSecs}s
          </span>
        ) : (
          <span className="ai-progress-bytes">· {progress.elapsedSecs}s</span>
        )}
        {progress.outputBytes > 0 && (
          <span className="ai-progress-bytes">
            · {t("ai.progressReceived", { size: formatProgressSize(progress.outputBytes) })}
          </span>
        )}
        <div className="ai-progress-actions">
          {showBody && hasPreview && (
            <>
              <button
                type="button"
                className="icon-btn"
                onClick={() => void handleCopy()}
                title={copied ? t("ai.copied") : t("ai.copyMarkdown")}
              >
                {copied ? <Check size={11} /> : <Copy size={11} />}
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setExpanded((v) => !v)}
                title={expanded ? t("ai.progressCollapse") : t("ai.progressExpand")}
              >
                {expanded ? <Minimize2 size={11} /> : <Maximize2 size={11} />}
              </button>
            </>
          )}
          {isRunning && cancellable && (
            <button
              type="button"
              className="btn-tiny btn-tiny-danger ai-stop-btn"
              disabled={stopping}
              onClick={() => void handleStop()}
              title={t("ai.stopHint")}
            >
              <Square size={9} fill="currentColor" />
              <span>{stopping ? t("ai.stopping") : t("ai.stopBtn")}</span>
            </button>
          )}
          {!isRunning && (
            <button
              type="button"
              className="icon-btn"
              onClick={handleDismiss}
              title={t("branch.cancel")}
            >
              <X size={11} />
            </button>
          )}
        </div>
      </div>
      {showBody && (
        <pre
          ref={previewRef}
          className={`ai-progress-preview${expanded ? " is-expanded" : ""}`}
        >
          {hasPreview ? progress.preview : t("ai.progressWaiting")}
        </pre>
      )}
    </div>
  );
}
