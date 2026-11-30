import { useMemo, useState } from "react";
import type { TwoWayDiffData } from "../types";
import { CodePane, type LineHighlight } from "./CodePane";

interface DiffViewerProps {
  diff: TwoWayDiffData | null;
  loading?: boolean;
  emptyText?: string;
}

export function DiffViewer({
  diff,
  loading = false,
  emptyText = "Select a file to inspect side-by-side diff.",
}: DiffViewerProps) {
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

  if (loading) {
    return <div className="diff-placeholder">Loading diff...</div>;
  }

  if (!diff) {
    return <div className="diff-placeholder">{emptyText}</div>;
  }

  return (
    <div className="diff-viewer">
      <div className="diff-file-bar">
        <span className="file-title">{diff.filePath}</span>
        <span className="diff-stats">
          {diff.leftRanges.length} left / {diff.rightRanges.length} right change block(s)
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
            scrollTop={scrollTop}
            onScroll={setScrollTop}
          />
        </div>
      </div>
    </div>
  );
}
