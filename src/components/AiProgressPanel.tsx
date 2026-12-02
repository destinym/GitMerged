import { useEffect, useRef } from "react";
import { RefreshCw } from "lucide-react";
import { useI18n } from "../i18n";
import { type AiProgressState } from "../hooks/useAiProgress";

interface AiProgressPanelProps {
  progress: AiProgressState | null;
  label?: string;
  className?: string;
}

export function AiProgressPanel({ progress, label, className }: AiProgressPanelProps) {
  const { t } = useI18n();
  const previewRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    const el = previewRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [progress?.preview]);

  if (!progress) return null;
  return (
    <div className={`ai-progress-panel${className ? ` ${className}` : ""}`}>
      <div className="ai-progress-header">
        <RefreshCw size={12} className="spin" />
        <span>
          {label ?? t("ai.generating")} · {progress.elapsedSecs}s
        </span>
        {progress.outputBytes > 0 && (
          <span className="ai-progress-bytes">
            · {t("ai.progressReceived", { n: progress.outputBytes })}
          </span>
        )}
      </div>
      {progress.preview.trim().length > 0 && (
        <pre ref={previewRef} className="ai-progress-preview">
          {progress.preview}
        </pre>
      )}
    </div>
  );
}
