import { useEffect, useMemo, useState } from "react";
import {
  Wand2,
  ChevronLeft,
  ChevronRight,
  Check,
  Save,
  ArrowRight,
  ArrowLeft,
  GitMerge,
} from "lucide-react";
import type { HunkChoice, MergeHunk, ThreeWayMergeData } from "../types";
import { CodePane, type LineHighlight } from "./CodePane";
import { useI18n } from "../i18n";

interface MergeWorkspaceProps {
  data: ThreeWayMergeData;
  onSave?: (content: string, stage: boolean) => Promise<void>;
}

function buildResultFromChoices(
  base: string,
  hunks: MergeHunk[],
  choices: Record<number, HunkChoice>
): { text: string; resultRanges: Map<number, { start: number; end: number }> } {
  const baseLines = base.length === 0 ? [] : base.split("\n");
  const outLines: string[] = [];
  const resultRanges = new Map<number, { start: number; end: number }>();
  let cursor = 0;

  for (const h of hunks) {
    while (cursor < h.baseStart && cursor < baseLines.length) {
      outLines.push(baseLines[cursor]);
      cursor++;
    }

    const choice = choices[h.id] ?? "unresolved";
    const startLine = outLines.length;

    let replacement: string;
    switch (choice) {
      case "ours":
        replacement = h.oursText;
        break;
      case "theirs":
        replacement = h.theirsText;
        break;
      case "bothOursFirst":
        replacement = [h.oursText, h.theirsText].filter(Boolean).join("\n");
        break;
      case "bothTheirsFirst":
        replacement = [h.theirsText, h.oursText].filter(Boolean).join("\n");
        break;
      case "base":
      case "unresolved":
      default:
        replacement = h.baseText;
        break;
    }

    if (replacement.length > 0) {
      outLines.push(...replacement.split("\n"));
    }

    const endLine = outLines.length;
    resultRanges.set(h.id, { start: startLine, end: Math.max(startLine + 1, endLine) });
    cursor = h.baseEnd;
  }

  while (cursor < baseLines.length) {
    outLines.push(baseLines[cursor]);
    cursor++;
  }

  return { text: outLines.join("\n"), resultRanges };
}

export function MergeWorkspace({ data, onSave }: MergeWorkspaceProps) {
  const { t } = useI18n();
  const [choices, setChoices] = useState<Record<number, HunkChoice>>({});
  const [manualText, setManualText] = useState<string | null>(null);
  const [activeHunkId, setActiveHunkId] = useState<number | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    const initial: Record<number, HunkChoice> = {};
    for (const h of data.hunks) {
      initial[h.id] = "unresolved";
    }
    setChoices(initial);
    setManualText(null);
    setActiveHunkId(data.hunks[0]?.id ?? null);
    setScrollTop(0);
    setStatusMsg(null);
  }, [data]);

  const { text: computedText, resultRanges } = useMemo(
    () => buildResultFromChoices(data.base, data.hunks, choices),
    [data.base, data.hunks, choices]
  );

  const resultText = manualText ?? computedText;

  const unresolvedCount = useMemo(
    () => data.hunks.filter((h) => (choices[h.id] ?? "unresolved") === "unresolved").length,
    [data.hunks, choices]
  );

  const simpleCount = useMemo(
    () =>
      data.hunks.filter(
        (h) => h.kind !== "conflict" && (choices[h.id] ?? "unresolved") === "unresolved"
      ).length,
    [data.hunks, choices]
  );

  const setHunkChoice = (id: number, choice: HunkChoice) => {
    setManualText(null);
    setChoices((prev) => ({ ...prev, [id]: choice }));
    setStatusMsg(null);
  };

  const resolveSimpleConflicts = () => {
    setManualText(null);
    setChoices((prev) => {
      const next = { ...prev };
      for (const h of data.hunks) {
        if ((next[h.id] ?? "unresolved") !== "unresolved") continue;
        if (h.kind === "oursOnly" || h.kind === "bothSame") {
          next[h.id] = "ours";
        } else if (h.kind === "theirsOnly") {
          next[h.id] = "theirs";
        }
      }
      return next;
    });
    setStatusMsg(t("merge.msgResolvedSimple"));
  };

  const acceptAll = (side: "ours" | "theirs") => {
    setManualText(null);
    const next: Record<number, HunkChoice> = {};
    for (const h of data.hunks) {
      next[h.id] = side;
    }
    setChoices(next);
    setStatusMsg(side === "ours" ? t("merge.msgAcceptedLeft") : t("merge.msgAcceptedRight"));
  };

  const stepActiveHunk = (dir: -1 | 1) => {
    if (data.hunks.length === 0) return;
    const idx = data.hunks.findIndex((h) => h.id === activeHunkId);
    const nextIdx = (idx + dir + data.hunks.length) % data.hunks.length;
    setActiveHunkId(data.hunks[nextIdx].id);
  };

  const handleSave = async (stage: boolean) => {
    if (!onSave) return;
    setSaving(true);
    try {
      await onSave(resultText, stage);
      setStatusMsg(stage ? t("merge.msgSavedStaged") : t("merge.msgSaved"));
    } catch (e) {
      setStatusMsg(t("merge.msgSaveFailed", { error: String(e) }));
    } finally {
      setSaving(false);
    }
  };

  const oursHighlights = useMemo<LineHighlight[]>(
    () =>
      data.hunks.map((h) => ({
        startLine: h.oursStart,
        endLine: h.oursEnd,
        className:
          h.kind === "conflict"
            ? "cm-hunk-conflict"
            : h.kind === "oursOnly"
              ? "cm-hunk-ours"
              : "cm-hunk-same",
      })),
    [data.hunks]
  );

  const theirsHighlights = useMemo<LineHighlight[]>(
    () =>
      data.hunks.map((h) => ({
        startLine: h.theirsStart,
        endLine: h.theirsEnd,
        className:
          h.kind === "conflict"
            ? "cm-hunk-conflict"
            : h.kind === "theirsOnly"
              ? "cm-hunk-theirs"
              : "cm-hunk-same",
      })),
    [data.hunks]
  );

  const resultHighlights = useMemo<LineHighlight[]>(
    () =>
      data.hunks.map((h) => {
        const range = resultRanges.get(h.id) ?? { start: h.baseStart, end: h.baseEnd };
        const resolved = (choices[h.id] ?? "unresolved") !== "unresolved";
        return {
          startLine: range.start,
          endLine: range.end,
          className: resolved
            ? "cm-hunk-resolved"
            : h.kind === "conflict"
              ? "cm-hunk-conflict"
              : "cm-hunk-pending",
        };
      }),
    [data.hunks, resultRanges, choices]
  );

  const activeHunk = data.hunks.find((h) => h.id === activeHunkId) ?? null;

  return (
    <div className="merge-workspace">
      <div className="merge-toolbar">
        <div className="toolbar-left">
          <span className="file-title">{data.filePath}</span>
          <span className={`badge ${unresolvedCount === 0 ? "badge-ok" : "badge-warn"}`}>
            {unresolvedCount === 0
              ? t("merge.allResolved")
              : t("merge.pending", { pending: unresolvedCount, total: data.hunks.length })}
          </span>
          {statusMsg && <span className="status-toast">{statusMsg}</span>}
        </div>

        <div className="toolbar-actions">
          <button
            className="btn btn-magic"
            onClick={resolveSimpleConflicts}
            disabled={simpleCount === 0}
            title={t("merge.resolveSimpleHint")}
          >
            <Wand2 size={14} />
            {t("merge.resolveSimple", { count: simpleCount })}
          </button>

          <div className="btn-group">
            <button className="btn" onClick={() => stepActiveHunk(-1)} title={t("merge.prevChange")}>
              <ChevronLeft size={14} />
            </button>
            <button className="btn" onClick={() => stepActiveHunk(1)} title={t("merge.nextChange")}>
              <ChevronRight size={14} />
            </button>
          </div>

          <button className="btn" onClick={() => acceptAll("ours")}>
            {t("merge.acceptLeft")}
          </button>
          <button className="btn" onClick={() => acceptAll("theirs")}>
            {t("merge.acceptRight")}
          </button>

          <button
            className="btn btn-primary"
            disabled={saving}
            onClick={() => handleSave(true)}
          >
            <Save size={14} />
            {saving ? t("merge.saving") : t("merge.applyStage")}
          </button>
        </div>
      </div>

      {/* Active hunk quick-resolve bar (JetBrains-style accept left / right / both) */}
      {activeHunk && (
        <div className="hunk-action-bar">
          <div className="hunk-chips">
            {data.hunks.map((h, i) => {
              const c = choices[h.id] ?? "unresolved";
              return (
                <button
                  key={h.id}
                  className={`hunk-chip ${h.id === activeHunk.id ? "active" : ""} ${
                    c !== "unresolved" ? "resolved" : h.kind
                  }`}
                  onClick={() => setActiveHunkId(h.id)}
                >
                  {c !== "unresolved" ? <Check size={11} /> : <GitMerge size={11} />}
                  #{i + 1}{" "}
                  {h.kind === "conflict"
                    ? t("merge.chipConflict")
                    : h.kind === "oursOnly"
                      ? t("merge.chipLocal")
                      : t("merge.chipRemote")}
                </button>
              );
            })}
          </div>

          <div className="hunk-controls">
            <button className="btn btn-sm btn-ours" onClick={() => setHunkChoice(activeHunk.id, "ours")}>
              <ArrowRight size={12} /> {t("merge.useLocal")}
            </button>
            <button className="btn btn-sm btn-theirs" onClick={() => setHunkChoice(activeHunk.id, "theirs")}>
              <ArrowLeft size={12} /> {t("merge.useRemote")}
            </button>
            <button className="btn btn-sm" onClick={() => setHunkChoice(activeHunk.id, "bothOursFirst")}>
              {t("merge.bothLR")}
            </button>
            <button className="btn btn-sm" onClick={() => setHunkChoice(activeHunk.id, "bothTheirsFirst")}>
              {t("merge.bothRL")}
            </button>
            <button className="btn btn-sm" onClick={() => setHunkChoice(activeHunk.id, "base")}>
              {t("merge.keepBase")}
            </button>
          </div>
        </div>
      )}

      {/* 3-Pane Editor: Local | Result | Remote */}
      <div className="three-pane-grid">
        <div className="pane">
          <div className="pane-header pane-ours">{t("merge.paneOurs")}</div>
          <CodePane
            value={data.ours}
            filePath={data.filePath}
            readOnly
            highlights={oursHighlights}
            scrollTop={scrollTop}
            onScroll={setScrollTop}
          />
        </div>

        <div className="pane pane-center">
          <div className="pane-header pane-result">
            {t("merge.paneResult")}
            {manualText !== null ? ` • ${t("merge.paneEdited")}` : ""}
          </div>
          <CodePane
            value={resultText}
            filePath={data.filePath}
            highlights={resultHighlights}
            scrollTop={scrollTop}
            onScroll={setScrollTop}
            onChange={setManualText}
          />
        </div>

        <div className="pane">
          <div className="pane-header pane-theirs">{t("merge.paneTheirs")}</div>
          <CodePane
            value={data.theirs}
            filePath={data.filePath}
            readOnly
            highlights={theirsHighlights}
            scrollTop={scrollTop}
            onScroll={setScrollTop}
          />
        </div>
      </div>
    </div>
  );
}
