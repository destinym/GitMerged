import { useMemo, useState } from "react";
import type { TwoWayDiffData } from "../types";
import { CodePane, type InlineHighlight, type LineHighlight } from "./CodePane";
import { useI18n } from "../i18n";

interface DiffViewerProps {
  diff: TwoWayDiffData | null;
  loading?: boolean;
  emptyText?: string;
}

export function DiffViewer({
  diff,
  loading = false,
  emptyText,
}: DiffViewerProps) {
  const { t } = useI18n();
  const [scrollTop, setScrollTop] = useState(0);

  const leftHighlights = useMemo<LineHighlight[]>(() => {
    if (!diff) return [];
    return diff.leftRanges.map((r) => ({
      startLine: r.startLine,
      endLine: r.endLine,
      className: r.kind === "deleted" ? "cm-diff-deleted" : "cm-diff-modified",
    }));
  }, [diff]);

  const rightHighlights = useMemo<LineHighlight[]>(() => {
    if (!diff) return [];
    return diff.rightRanges.map((r) => ({
      startLine: r.startLine,
      endLine: r.endLine,
      className: r.kind === "added" ? "cm-diff-added" : "cm-diff-modified",
    }));
  }, [diff]);

  const leftInline = useMemo<InlineHighlight[]>(() => {
    if (!diff?.leftInline) return [];
    return diff.leftInline.map((s) => ({
      line: s.line,
      fromCol: s.fromCol,
      toCol: s.toCol,
      className: "cm-inline-deleted",
    }));
  }, [diff]);

  const rightInline = useMemo<InlineHighlight[]>(() => {
    if (!diff?.rightInline) return [];
    return diff.rightInline.map((s) => ({
      line: s.line,
      fromCol: s.fromCol,
      toCol: s.toCol,
      className: "cm-inline-added",
    }));
  }, [diff]);

  if (loading) {
    return <div className="diff-placeholder">{t("diff.loading")}</div>;
  }

  if (!diff) {
    return <div className="diff-placeholder">{emptyText ?? t("diff.empty")}</div>;
  }

  return (
    <div className="diff-viewer">
      <div className="diff-file-bar">
        <span className="file-title">{diff.filePath}</span>
        <span className="diff-stats">
          {t("diff.stats", {
            left: diff.leftRanges.length,
            right: diff.rightRanges.length,
          })}
        </span>
      </div>
      <div className="two-pane-grid">
        <div className="pane">
          <div className="pane-header pane-ours">{diff.leftLabel}</div>
          <CodePane
            value={diff.leftContent}
            filePath={diff.filePath}
            readOnly
            highlights={leftHighlights}
            inlineHighlights={leftInline}
            scrollTop={scrollTop}
            onScroll={setScrollTop}
          />
        </div>
        <div className="pane">
          <div className="pane-header pane-theirs">{diff.rightLabel}</div>
          <CodePane
            value={diff.rightContent}
            filePath={diff.filePath}
            readOnly
            highlights={rightHighlights}
            inlineHighlights={rightInline}
            scrollTop={scrollTop}
            onScroll={setScrollTop}
          />
        </div>
      </div>
    </div>
  );
}
