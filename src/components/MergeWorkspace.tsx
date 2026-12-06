import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Wand2,
  ChevronLeft,
  ChevronRight,
  Check,
  Save,
  ArrowRight,
  ArrowLeft,
  GitMerge,
  Sparkles,
  RefreshCw,
} from "lucide-react";
import type { AiConflictResolution, HunkChoice, MergeHunk, ThreeWayMergeData } from "../types";
import { CodePane, type LineHighlight } from "./CodePane";
import { AiProgressPanel } from "./AiProgressPanel";
import { useAiProgress } from "../hooks/useAiProgress";
import { isAiConfigured, loadAiConfig } from "./AiSettingsModal";
import { useI18n } from "../i18n";

interface MergeWorkspaceProps {
  data: ThreeWayMergeData;
  onSave?: (content: string, stage: boolean) => Promise<void>;
  onOpenAiSettings?: (notice?: string) => void;
}

function buildResultFromChoices(
  base: string,
  hunks: MergeHunk[],
  choices: Record<number, HunkChoice>,
  aiTexts: Record<number, string>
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
    if (h.id in aiTexts && choice === "ours") {
      replacement = aiTexts[h.id];
    } else {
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

export function MergeWorkspace({ data, onSave, onOpenAiSettings }: MergeWorkspaceProps) {
  const { t } = useI18n();
  const [choices, setChoices] = useState<Record<number, HunkChoice>>({});
  const [aiTexts, setAiTexts] = useState<Record<number, string>>({});
  const [aiResolvingId, setAiResolvingId] = useState<number | null>(null);
  const [manualText, setManualText] = useState<string | null>(null);
  const [activeHunkId, setActiveHunkId] = useState<number | null>(null);
  const [jumpToken, setJumpToken] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const aiProgress = useAiProgress();

  useEffect(() => {
    const initial: Record<number, HunkChoice> = {};
    for (const h of data.hunks) {
      initial[h.id] = "unresolved";
    }
    setChoices(initial);
    setAiTexts({});
    setManualText(null);
    setActiveHunkId(data.hunks[0]?.id ?? null);
    setScrollTop(0);
    setStatusMsg(null);
  }, [data]);

  const { text: computedText, resultRanges } = useMemo(
    () => buildResultFromChoices(data.base, data.hunks, choices, aiTexts),
    [data.base, data.hunks, choices, aiTexts]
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
    setAiTexts((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setChoices((prev) => ({ ...prev, [id]: choice }));
    setStatusMsg(null);
  };

  const handleAiResolveHunk = async (hunk: MergeHunk) => {
    if (aiResolvingId !== null) return;
    const cfg = loadAiConfig();
    if (!isAiConfigured(cfg)) {
      if (onOpenAiSettings) {
        onOpenAiSettings(t("ai.setupGuide"));
      } else {
        setStatusMsg(t("ai.notConfigured"));
      }
      return;
    }
    setAiResolvingId(hunk.id);
    setStatusMsg(t("ai.resolvingConflict"));
    const progressChannel = aiProgress.start();
    try {
      const res = await invoke<AiConflictResolution>("ai_resolve_conflict_cmd", {
        filePath: data.filePath,
        baseText: hunk.baseText,
        oursText: hunk.oursText,
        theirsText: hunk.theirsText,
        config: cfg,
        progress: progressChannel,
      });
      setManualText(null);
      setAiTexts((prev) => ({ ...prev, [hunk.id]: res.resolvedCode }));
      setChoices((prev) => ({ ...prev, [hunk.id]: "ours" }));
      setStatusMsg(
        res.explanation ? `AI: ${res.explanation}` : t("ai.conflictResolved")
      );
    } catch (e) {
      setStatusMsg(String(e));
    } finally {
      aiProgress.stop();
      setAiResolvingId(null);
    }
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

  const focusHunk = (id: number) => {
    setActiveHunkId(id);
    setJumpToken((n) => n + 1);
  };

  const stepActiveHunk = (dir: -1 | 1) => {
    if (data.hunks.length === 0) return;
    const idx = data.hunks.findIndex((h) => h.id === activeHunkId);
    const nextIdx = (idx + dir + data.hunks.length) % data.hunks.length;
    focusHunk(data.hunks[nextIdx].id);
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
  const LINE_HEIGHT = 20.15;

  const hunkBandColor = (h: MergeHunk) => {
    const resolved = (choices[h.id] ?? "unresolved") !== "unresolved";
    if (resolved) return "rgba(73, 156, 84, 0.22)";
    if (h.kind === "conflict") return "rgba(224, 85, 97, 0.34)";
    if (h.kind === "oursOnly") return "rgba(53, 116, 240, 0.28)";
    if (h.kind === "theirsOnly") return "rgba(73, 156, 84, 0.28)";
    return "rgba(140, 145, 155, 0.2)";
  };

  const renderConnectorRibbon = (
    fromStart: number,
    fromEnd: number,
    toStart: number,
    toEnd: number,
    color: string,
    key: string
  ) => {
    const y1 = fromStart * LINE_HEIGHT - scrollTop + 4;
    const y2 = Math.max(fromStart + 1, fromEnd) * LINE_HEIGHT - scrollTop + 4;
    const y3 = toStart * LINE_HEIGHT - scrollTop + 4;
    const y4 = Math.max(toStart + 1, toEnd) * LINE_HEIGHT - scrollTop + 4;
    const d = `M 0 ${y1} C 12 ${y1}, 12 ${y3}, 24 ${y3} L 24 ${y4} C 12 ${y4}, 12 ${y2}, 0 ${y2} Z`;
    return <path key={key} d={d} fill={color} />;
  };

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

      <AiProgressPanel
        progress={aiProgress.progress}
        label={t("ai.resolvingConflict")}
        className="ai-progress-banner"
      />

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
                  onClick={() => focusHunk(h.id)}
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
            <button
              className="btn btn-sm btn-ai"
              disabled={aiResolvingId !== null}
              onClick={() => void handleAiResolveHunk(activeHunk)}
            >
              {aiResolvingId === activeHunk.id ? (
                <RefreshCw size={12} className="spin" />
              ) : (
                <Sparkles size={12} />
              )}
              {aiResolvingId === activeHunk.id
                ? t("ai.resolvingConflict")
                : t("ai.resolveConflict")}
            </button>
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

      {/* 3-Pane Editor: Local | Connector | Result | Connector | Remote */}
      <div className="three-pane-grid">
        <div className="pane">
          <div className="pane-header pane-ours">{t("merge.paneOurs")}</div>
          <CodePane
            value={data.ours}
            filePath={data.filePath}
            readOnly
            highlights={oursHighlights}
            scrollTop={scrollTop}
            scrollToLine={
              activeHunk && jumpToken > 0
                ? { line: activeHunk.oursStart, token: jumpToken }
                : null
            }
            onScroll={setScrollTop}
          />
        </div>

        <div className="connector-gutter" aria-hidden="true">
          <div className="connector-header" />
          <svg className="connector-svg">
            {data.hunks.map((h) => {
              const r = resultRanges.get(h.id) ?? { start: h.baseStart, end: h.baseEnd };
              return renderConnectorRibbon(
                h.oursStart,
                h.oursEnd,
                r.start,
                r.end,
                hunkBandColor(h),
                `l-${h.id}`
              );
            })}
          </svg>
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
            scrollToLine={
              activeHunk && jumpToken > 0
                ? {
                    line: resultRanges.get(activeHunk.id)?.start ?? activeHunk.baseStart,
                    token: jumpToken,
                  }
                : null
            }
            onScroll={setScrollTop}
            onChange={setManualText}
          />
        </div>

        <div className="connector-gutter" aria-hidden="true">
          <div className="connector-header" />
          <svg className="connector-svg">
            {data.hunks.map((h) => {
              const r = resultRanges.get(h.id) ?? { start: h.baseStart, end: h.baseEnd };
              return renderConnectorRibbon(
                r.start,
                r.end,
                h.theirsStart,
                h.theirsEnd,
                hunkBandColor(h),
                `r-${h.id}`
              );
            })}
          </svg>
        </div>

        <div className="pane">
          <div className="pane-header pane-theirs">{t("merge.paneTheirs")}</div>
          <CodePane
            value={data.theirs}
            filePath={data.filePath}
            readOnly
            highlights={theirsHighlights}
            scrollTop={scrollTop}
            scrollToLine={
              activeHunk && jumpToken > 0
                ? { line: activeHunk.theirsStart, token: jumpToken }
                : null
            }
            onScroll={setScrollTop}
          />
        </div>
      </div>
    </div>
  );
}
