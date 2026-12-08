import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Wand2,
  ChevronUp,
  ChevronDown,
  ChevronsRight,
  ChevronsLeft,
  Check,
  Save,
  GitMerge,
  Sparkles,
  RefreshCw,
  RotateCcw,
  X,
  Eye,
  AlertTriangle,
  CheckCircle2,
  Search,
} from "lucide-react";
import type {
  AiBatchConflictItem,
  AiConflictHunkInput,
  AiConflictResolution,
  HunkChoice,
  MergeHunk,
  ThreeWayMergeData,
} from "../types";
import {
  CodePane,
  lineHeightForFont,
  type InlineHighlight,
  type LineHighlight,
  type LineSpacer,
} from "./CodePane";
import { AiProgressPanel } from "./AiProgressPanel";
import { useAiProgress } from "../hooks/useAiProgress";
import { isAiConfigured, loadAiConfig } from "./AiSettingsModal";
import { useI18n } from "../i18n";

interface MergeWorkspaceProps {
  repoPath?: string;
  data: ThreeWayMergeData;
  onSave?: (content: string, stage: boolean) => Promise<void>;
  onOpenAiSettings?: (notice?: string) => void;
}

interface ResultRange {
  start: number;
  endRaw: number;
  end: number;
}

function buildResultFromChoices(
  base: string,
  hunks: MergeHunk[],
  choices: Record<number, HunkChoice>,
  aiTexts: Record<number, string>
): { text: string; resultRanges: Map<number, ResultRange> } {
  const baseLines = base.length === 0 ? [] : base.split("\n");
  const outLines: string[] = [];
  const resultRanges = new Map<number, ResultRange>();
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

    const endRaw = outLines.length;
    resultRanges.set(h.id, { start: startLine, endRaw, end: Math.max(startLine + 1, endRaw) });
    cursor = h.baseEnd;
  }

  while (cursor < baseLines.length) {
    outLines.push(baseLines[cursor]);
    cursor++;
  }

  return { text: outLines.join("\n"), resultRanges };
}

function computeLineInlineDiff(
  refLine: string,
  targetLine: string
): { fromCol: number; toCol: number } | null {
  if (refLine === targetLine || targetLine.length === 0) return null;
  const maxPrefix = Math.min(refLine.length, targetLine.length);
  let prefix = 0;
  while (prefix < maxPrefix && refLine.charCodeAt(prefix) === targetLine.charCodeAt(prefix)) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < maxPrefix - prefix &&
    refLine.charCodeAt(refLine.length - 1 - suffix) ===
      targetLine.charCodeAt(targetLine.length - 1 - suffix)
  ) {
    suffix++;
  }
  const fromCol = prefix;
  const toCol = targetLine.length - suffix;
  if (toCol <= fromCol) return null;
  return { fromCol, toCol };
}

function buildHunkInlineHighlights(
  hunks: MergeHunk[],
  side: "ours" | "theirs"
): InlineHighlight[] {
  const out: InlineHighlight[] = [];
  for (const h of hunks) {
    const isOurs = side === "ours";
    if (isOurs && h.kind === "theirsOnly") continue;
    if (!isOurs && h.kind === "oursOnly") continue;

    const sideText = isOurs ? h.oursText : h.theirsText;
    const otherText = h.baseText.length > 0 ? h.baseText : isOurs ? h.theirsText : h.oursText;
    if (!sideText || !otherText) continue;

    const sideLines = sideText.split("\n");
    const refLines = otherText.split("\n");
    const pairCount = Math.min(sideLines.length, refLines.length);
    const startLine = isOurs ? h.oursStart : h.theirsStart;
    const className =
      h.kind === "conflict"
        ? "cm-inline-conflict"
        : isOurs
          ? "cm-inline-ours"
          : "cm-inline-theirs";

    for (let i = 0; i < pairCount; i++) {
      const span = computeLineInlineDiff(refLines[i], sideLines[i]);
      if (span) {
        out.push({
          line: startLine + i,
          fromCol: span.fromCol,
          toCol: span.toCol,
          className,
        });
      }
    }
  }
  return out;
}

interface VisualRange {
  start: number;
  oursEnd: number;
  resultEnd: number;
  theirsEnd: number;
}

interface PendingConfirm {
  title: string;
  description: string;
  onConfirm: () => void;
}

function extractFileHeader(text: string, maxLines = 40, maxChars = 2400): string {
  if (!text) return "";
  const lines = text.split("\n").slice(0, maxLines);
  const joined = lines.join("\n");
  return joined.length > maxChars ? joined.slice(0, maxChars) : joined;
}

function buildConflictHunkInput(
  hunk: MergeHunk,
  resultLines: string[],
  resultRanges: Map<number, ResultRange>,
  windowLines: number
): AiConflictHunkInput {
  const range = resultRanges.get(hunk.id);
  let contextBefore = "";
  let contextAfter = "";
  let startLine = hunk.oursStart + 1;

  if (range) {
    const beforeStart = Math.max(0, range.start - windowLines);
    const afterEnd = Math.min(resultLines.length, range.endRaw + windowLines);
    contextBefore = resultLines.slice(beforeStart, range.start).join("\n");
    contextAfter = resultLines.slice(range.endRaw, afterEnd).join("\n");
    startLine = range.start + 1;
  }

  return {
    id: hunk.id,
    baseText: hunk.baseText,
    oursText: hunk.oursText,
    theirsText: hunk.theirsText,
    contextBefore,
    contextAfter,
    startLine,
  };
}

export function MergeWorkspace({ repoPath, data, onSave, onOpenAiSettings }: MergeWorkspaceProps) {
  const { t } = useI18n();
  const [choices, setChoices] = useState<Record<number, HunkChoice>>({});
  const [aiTexts, setAiTexts] = useState<Record<number, string>>({});
  const [aiExplanations, setAiExplanations] = useState<Record<number, string>>({});
  const [aiResolvingId, setAiResolvingId] = useState<number | null>(null);
  const [aiBatchProgress, setAiBatchProgress] = useState<{ current: number; total: number } | null>(
    null
  );
  const [deepMode, setDeepMode] = useState(false);
  const [refinePrompt, setRefinePrompt] = useState("");
  const [manualText, setManualText] = useState<string | null>(null);
  const [activeHunkId, setActiveHunkId] = useState<number | null>(null);
  const [jumpToken, setJumpToken] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [showBase, setShowBase] = useState(false);
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const aiProgress = useAiProgress();

  useEffect(() => {
    const initial: Record<number, HunkChoice> = {};
    for (const h of data.hunks) {
      initial[h.id] = "unresolved";
    }
    const firstTarget = data.hunks.find((h) => h.kind === "conflict") ?? data.hunks[0] ?? null;
    setChoices(initial);
    setAiTexts({});
    setAiExplanations({});
    setAiBatchProgress(null);
    setRefinePrompt("");
    setManualText(null);
    setActiveHunkId(firstTarget?.id ?? null);
    setJumpToken(firstTarget ? 1 : 0);
    setScrollTop(0);
    setStatusMsg(null);
    setShowBase(false);
    setConfirmSaveOpen(false);
    setPendingConfirm(null);
  }, [data]);

  const { text: computedText, resultRanges } = useMemo(
    () => buildResultFromChoices(data.base, data.hunks, choices, aiTexts),
    [data.base, data.hunks, choices, aiTexts]
  );

  const resultText = manualText ?? computedText;
  const hasConflictMarkers = useMemo(() => /<{7}|={7}|>{7}/.test(resultText), [resultText]);

  const unresolvedCount = useMemo(
    () => data.hunks.filter((h) => (choices[h.id] ?? "unresolved") === "unresolved").length,
    [data.hunks, choices]
  );

  const unresolvedConflictCount = useMemo(
    () =>
      data.hunks.filter(
        (h) => h.kind === "conflict" && (choices[h.id] ?? "unresolved") === "unresolved"
      ).length,
    [data.hunks, choices]
  );

  const simpleCount = useMemo(
    () =>
      data.hunks.filter(
        (h) => h.kind !== "conflict" && (choices[h.id] ?? "unresolved") === "unresolved"
      ).length,
    [data.hunks, choices]
  );

  const guardManualEdit = (action: () => void) => {
    if (manualText !== null) {
      setPendingConfirm({
        title: t("merge.confirmManualOverwriteTitle"),
        description: t("merge.confirmManualOverwriteDesc"),
        onConfirm: () => {
          setPendingConfirm(null);
          action();
        },
      });
      return;
    }
    action();
  };

  const setHunkChoice = (id: number, choice: HunkChoice) => {
    guardManualEdit(() => {
      setManualText(null);
      setAiTexts((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setAiExplanations((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setChoices((prev) => ({ ...prev, [id]: choice }));
      setStatusMsg(null);
    });
  };

  const handleAiResolveHunk = async (hunk: MergeHunk, customInstruction?: string) => {
    if (aiResolvingId !== null || aiBatchProgress !== null) return;
    const cfg = loadAiConfig();
    if (!isAiConfigured(cfg)) {
      if (onOpenAiSettings) {
        onOpenAiSettings(t("ai.setupGuide"));
      } else {
        setStatusMsg(t("ai.notConfigured"));
      }
      return;
    }
    const instruction = (customInstruction ?? refinePrompt).trim();
    const prevCode = aiTexts[hunk.id] ?? null;
    guardManualEdit(async () => {
      setAiResolvingId(hunk.id);
      setStatusMsg(t("ai.resolvingConflict"));
      const progressChannel = aiProgress.start();
      try {
        const resultLines = computedText.length === 0 ? [] : computedText.split("\n");
        const fileHeader = extractFileHeader(computedText);
        const hunkInput = buildConflictHunkInput(hunk, resultLines, resultRanges, 45);
        const res = await invoke<AiConflictResolution>("ai_resolve_conflict_cmd", {
          repoPath: repoPath ?? null,
          filePath: data.filePath,
          fileHeader: fileHeader || null,
          hunk: hunkInput,
          userInstruction: instruction || null,
          previousAiCode: instruction ? prevCode : null,
          deepMode,
          config: cfg,
          progress: progressChannel,
        });
        setManualText(null);
        setAiTexts((prev) => ({ ...prev, [hunk.id]: res.resolvedCode }));
        if (res.explanation) {
          setAiExplanations((prev) => ({ ...prev, [hunk.id]: res.explanation }));
        }
        setChoices((prev) => ({ ...prev, [hunk.id]: "ours" }));
        if (instruction) {
          setRefinePrompt("");
        }
        setStatusMsg(t("ai.conflictResolved"));
      } catch (e) {
        setStatusMsg(String(e));
      } finally {
        aiProgress.stop();
        setAiResolvingId(null);
      }
    });
  };

  const handleAiResolveAllConflicts = () => {
    if (aiResolvingId !== null || aiBatchProgress !== null) return;
    const targets = data.hunks.filter(
      (h) => h.kind === "conflict" && (choices[h.id] ?? "unresolved") === "unresolved"
    );
    if (targets.length === 0) return;

    const cfg = loadAiConfig();
    if (!isAiConfigured(cfg)) {
      if (onOpenAiSettings) {
        onOpenAiSettings(t("ai.setupGuide"));
      } else {
        setStatusMsg(t("ai.notConfigured"));
      }
      return;
    }

    const instruction = refinePrompt.trim();
    guardManualEdit(async () => {
      const firstTarget = targets[0];
      setActiveHunkId(firstTarget.id);
      setJumpToken((n) => n + 1);
      setAiResolvingId(firstTarget.id);
      setAiBatchProgress({ current: 1, total: targets.length });
      setStatusMsg(t("merge.aiResolvingBatch", { total: targets.length }));
      const progressChannel = aiProgress.start();
      try {
        const resultLines = computedText.length === 0 ? [] : computedText.split("\n");
        const fileHeader = extractFileHeader(computedText);
        const windowLines = targets.length > 4 ? 25 : 35;
        const hunkInputs = targets.map((h) =>
          buildConflictHunkInput(h, resultLines, resultRanges, windowLines)
        );
        const items = await invoke<AiBatchConflictItem[]>("ai_resolve_conflicts_batch_cmd", {
          repoPath: repoPath ?? null,
          filePath: data.filePath,
          fileHeader: fileHeader || null,
          hunks: hunkInputs,
          userInstruction: instruction || null,
          deepMode,
          config: cfg,
          progress: progressChannel,
        });
        setManualText(null);
        setAiTexts((prev) => {
          const next = { ...prev };
          for (const item of items) {
            next[item.id] = item.resolvedCode;
          }
          return next;
        });
        setAiExplanations((prev) => {
          const next = { ...prev };
          for (const item of items) {
            if (item.explanation) {
              next[item.id] = item.explanation;
            }
          }
          return next;
        });
        setChoices((prev) => {
          const next = { ...prev };
          for (const item of items) {
            next[item.id] = "ours";
          }
          return next;
        });
        if (items.length > 0) {
          if (instruction) {
            setRefinePrompt("");
          }
          setStatusMsg(t("merge.aiResolvedBatch", { count: items.length }));
        }
      } catch (e) {
        setStatusMsg(String(e));
      } finally {
        aiProgress.stop();
        setAiResolvingId(null);
        setAiBatchProgress(null);
      }
    });
  };

  const resolveSimpleConflicts = () => {
    guardManualEdit(() => {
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
    });
  };

  const requestAcceptAll = (side: "ours" | "theirs") => {
    setPendingConfirm({
      title: t("merge.confirmAcceptAllTitle"),
      description:
        side === "ours"
          ? t("merge.confirmAcceptAllOurs", { total: data.hunks.length })
          : t("merge.confirmAcceptAllTheirs", { total: data.hunks.length }),
      onConfirm: () => {
        setPendingConfirm(null);
        setManualText(null);
        setAiTexts({});
        setAiExplanations({});
        const next: Record<number, HunkChoice> = {};
        for (const h of data.hunks) {
          next[h.id] = side;
        }
        setChoices(next);
        setStatusMsg(side === "ours" ? t("merge.msgAcceptedLeft") : t("merge.msgAcceptedRight"));
      },
    });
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

  // F7 / Shift+F7 keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (confirmSaveOpen || pendingConfirm) return;
      if (e.key === "F7") {
        e.preventDefault();
        stepActiveHunk(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const handleExecuteSave = async (contentToSave: string, stage: boolean) => {
    if (!onSave) return;
    setConfirmSaveOpen(false);
    setSaving(true);
    try {
      await onSave(contentToSave, stage);
      setStatusMsg(stage ? t("merge.msgSavedStaged") : t("merge.msgSaved"));
    } catch (e) {
      setStatusMsg(t("merge.msgSaveFailed", { error: String(e) }));
    } finally {
      setSaving(false);
    }
  };

  // 3-way block-level spacer alignment & visual coordinates
  const alignedLayout = useMemo(() => {
    const oursSpacers: LineSpacer[] = [];
    const resultSpacers: LineSpacer[] = [];
    const theirsSpacers: LineSpacer[] = [];
    const visualRanges = new Map<number, VisualRange>();

    let cumPadOurs = 0;
    let cumPadResult = 0;
    let cumPadTheirs = 0;
    const alignResult = manualText === null;

    for (const h of data.hunks) {
      const r = resultRanges.get(h.id) ?? {
        start: h.baseStart,
        endRaw: h.baseEnd,
        end: Math.max(h.baseStart + 1, h.baseEnd),
      };
      const oursLen = Math.max(0, h.oursEnd - h.oursStart);
      const resultLen = alignResult ? Math.max(0, r.endRaw - r.start) : 0;
      const theirsLen = Math.max(0, h.theirsEnd - h.theirsStart);
      const maxLen = alignResult
        ? Math.max(oursLen, resultLen, theirsLen)
        : Math.max(oursLen, theirsLen);

      const visStart = h.oursStart + cumPadOurs;
      visualRanges.set(h.id, {
        start: visStart,
        oursEnd: visStart + Math.max(1, oursLen),
        resultEnd: alignResult ? visStart + Math.max(1, resultLen) : Math.max(r.start + 1, r.endRaw),
        theirsEnd: visStart + Math.max(1, theirsLen),
      });

      const padOurs = maxLen - oursLen;
      if (padOurs > 0) {
        oursSpacers.push({ afterLine: h.oursEnd, lineCount: padOurs });
        cumPadOurs += padOurs;
      }

      if (alignResult) {
        const padResult = maxLen - resultLen;
        if (padResult > 0) {
          resultSpacers.push({ afterLine: r.endRaw, lineCount: padResult });
          cumPadResult += padResult;
        }
      }

      const padTheirs = maxLen - theirsLen;
      if (padTheirs > 0) {
        theirsSpacers.push({ afterLine: h.theirsEnd, lineCount: padTheirs });
        cumPadTheirs += padTheirs;
      }
    }

    const oursLineCount = data.ours.length === 0 ? 1 : data.ours.split("\n").length;
    const totalVisualLines = Math.max(1, oursLineCount + cumPadOurs);
    return { oursSpacers, resultSpacers, theirsSpacers, visualRanges, totalVisualLines };
  }, [data.hunks, data.ours, resultRanges, manualText]);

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
        const range = resultRanges.get(h.id) ?? {
          start: h.baseStart,
          endRaw: h.baseEnd,
          end: Math.max(h.baseStart + 1, h.baseEnd),
        };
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

  const oursInlineHighlights = useMemo(
    () => buildHunkInlineHighlights(data.hunks, "ours"),
    [data.hunks]
  );

  const theirsInlineHighlights = useMemo(
    () => buildHunkInlineHighlights(data.hunks, "theirs"),
    [data.hunks]
  );

  const activeHunk = data.hunks.find((h) => h.id === activeHunkId) ?? null;
  const activeAiExplanation = activeHunk ? aiExplanations[activeHunk.id] ?? null : null;
  const LINE_HEIGHT = lineHeightForFont(13);
  const GUTTER_WIDTH = 42;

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
    key: string,
    hunkId: number
  ) => {
    const y1 = fromStart * LINE_HEIGHT - scrollTop + 4;
    const y2 = Math.max(fromStart + 1, fromEnd) * LINE_HEIGHT - scrollTop + 4;
    const y3 = toStart * LINE_HEIGHT - scrollTop + 4;
    const y4 = Math.max(toStart + 1, toEnd) * LINE_HEIGHT - scrollTop + 4;
    const mid = GUTTER_WIDTH / 2;
    const d = `M 0 ${y1} C ${mid} ${y1}, ${mid} ${y3}, ${GUTTER_WIDTH} ${y3} L ${GUTTER_WIDTH} ${y4} C ${mid} ${y4}, ${mid} ${y2}, 0 ${y2} Z`;
    return (
      <path
        key={key}
        d={d}
        fill={color}
        className="connector-ribbon"
        onClick={() => focusHunk(hunkId)}
      />
    );
  };

  const renderGutterActions = (side: "left" | "right") =>
    data.hunks.map((h) => {
      const hasChange =
        side === "left"
          ? h.kind === "oursOnly" || h.kind === "conflict" || h.kind === "bothSame"
          : h.kind === "theirsOnly" || h.kind === "conflict" || h.kind === "bothSame";
      if (!hasChange) return null;

      const vis = alignedLayout.visualRanges.get(h.id);
      const startLine = vis ? vis.start : side === "left" ? h.oursStart : h.theirsStart;
      const top = startLine * LINE_HEIGHT - scrollTop + 4;
      const choice = choices[h.id] ?? "unresolved";
      const isAiResolved = h.id in aiTexts;

      const apply = (nextChoice: HunkChoice) => {
        setActiveHunkId(h.id);
        setHunkChoice(h.id, nextChoice);
      };

      let buttons: React.ReactNode = null;

      if (side === "left") {
        if (choice === "unresolved") {
          buttons = (
            <>
              <button
                type="button"
                className="gutter-action-btn is-ours"
                title={t("merge.gutterApplyLocal")}
                onClick={() => apply("ours")}
              >
                <ChevronsRight size={13} />
              </button>
              <button
                type="button"
                className="gutter-action-btn is-ignore"
                title={t("merge.gutterIgnore")}
                onClick={() => apply("base")}
              >
                <X size={11} />
              </button>
            </>
          );
        } else if (choice === "theirs" && h.kind === "conflict") {
          buttons = (
            <button
              type="button"
              className="gutter-action-btn is-ours"
              title={t("merge.gutterAppendLocal")}
              onClick={() => apply("bothTheirsFirst")}
            >
              <ChevronsRight size={13} />
            </button>
          );
        } else {
          buttons = (
            <button
              type="button"
              className="gutter-action-btn is-reset"
              title={t("merge.gutterReset")}
              onClick={() => apply("unresolved")}
            >
              <RotateCcw size={11} />
            </button>
          );
        }
      } else {
        if (choice === "unresolved") {
          buttons = (
            <>
              <button
                type="button"
                className="gutter-action-btn is-ignore"
                title={t("merge.gutterIgnore")}
                onClick={() => apply("base")}
              >
                <X size={11} />
              </button>
              <button
                type="button"
                className="gutter-action-btn is-theirs"
                title={t("merge.gutterApplyRemote")}
                onClick={() => apply("theirs")}
              >
                <ChevronsLeft size={13} />
              </button>
            </>
          );
        } else if (choice === "ours" && h.kind === "conflict" && !isAiResolved) {
          buttons = (
            <button
              type="button"
              className="gutter-action-btn is-theirs"
              title={t("merge.gutterAppendRemote")}
              onClick={() => apply("bothOursFirst")}
            >
              <ChevronsLeft size={13} />
            </button>
          );
        } else {
          buttons = (
            <button
              type="button"
              className="gutter-action-btn is-reset"
              title={t("merge.gutterReset")}
              onClick={() => apply("unresolved")}
            >
              <RotateCcw size={11} />
            </button>
          );
        }
      }

      return (
        <div
          key={`${side}-act-${h.id}`}
          className={`connector-hunk-actions ${h.id === activeHunkId ? "is-active" : ""}`}
          style={{ top }}
        >
          {buttons}
        </div>
      );
    });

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
          {statusMsg ? (
            <span className="status-toast">{statusMsg}</span>
          ) : unresolvedCount === 0 && data.hunks.length > 0 ? (
            <span className="status-toast is-ready">{t("merge.readyToSave")}</span>
          ) : null}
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

          {unresolvedConflictCount > 1 && (
            <button
              className="btn btn-ai"
              onClick={handleAiResolveAllConflicts}
              disabled={aiResolvingId !== null || aiBatchProgress !== null}
            >
              {aiBatchProgress ? (
                <RefreshCw size={13} className="spin" />
              ) : (
                <Sparkles size={13} />
              )}
              {aiBatchProgress
                ? t("merge.aiResolvingBatch", { total: aiBatchProgress.total })
                : t("merge.aiResolveAll", { count: unresolvedConflictCount })}
            </button>
          )}

          {repoPath && (
            <button
              className={`btn btn-deep-toggle ${deepMode ? "is-active" : ""}`}
              onClick={() => setDeepMode((v) => !v)}
              title={t("merge.aiDeepModeHint")}
              disabled={aiResolvingId !== null || aiBatchProgress !== null}
            >
              <Search size={13} />
              {t("merge.aiDeepMode")}
            </button>
          )}

          <div className="btn-group">
            <button
              className="btn"
              onClick={() => stepActiveHunk(-1)}
              title={`${t("merge.prevChange")} (Shift+F7)`}
            >
              <ChevronUp size={14} />
            </button>
            <button
              className="btn"
              onClick={() => stepActiveHunk(1)}
              title={`${t("merge.nextChange")} (F7)`}
            >
              <ChevronDown size={14} />
            </button>
          </div>

          <button className="btn" onClick={() => requestAcceptAll("ours")}>
            {t("merge.acceptLeft")}
          </button>
          <button className="btn" onClick={() => requestAcceptAll("theirs")}>
            {t("merge.acceptRight")}
          </button>

          <button
            className={`btn ${unresolvedCount === 0 && data.hunks.length > 0 ? "btn-success" : "btn-primary"}`}
            disabled={saving}
            onClick={() => setConfirmSaveOpen(true)}
          >
            {unresolvedCount === 0 && data.hunks.length > 0 ? (
              <Check size={14} />
            ) : (
              <Save size={14} />
            )}
            {saving ? t("merge.saving") : t("merge.applyStage")}
          </button>
        </div>
      </div>

      <AiProgressPanel
        progress={aiProgress.progress}
        label={
          aiBatchProgress
            ? t("merge.aiResolvingBatch", {
                current: aiBatchProgress.current,
                total: aiBatchProgress.total,
              })
            : t("ai.resolvingConflict")
        }
        className="ai-progress-banner"
      />

      {/* Active hunk quick-resolve bar */}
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
              className={`btn btn-sm ${showBase ? "btn-primary" : ""}`}
              onClick={() => setShowBase((v) => !v)}
            >
              <Eye size={12} />
              {t("merge.showBase")}
            </button>
            <button
              className="btn btn-sm btn-ai"
              disabled={aiResolvingId !== null || aiBatchProgress !== null}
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
            {activeHunk.kind === "conflict" && (
              <button
                className="btn btn-sm"
                title={t("merge.keepBothHint")}
                onClick={() => setHunkChoice(activeHunk.id, "bothOursFirst")}
              >
                {t("merge.keepBoth")}
              </button>
            )}
            {(choices[activeHunk.id] ?? "unresolved") !== "unresolved" && (
              <button
                className="btn btn-sm"
                onClick={() => setHunkChoice(activeHunk.id, "unresolved")}
              >
                <RotateCcw size={12} /> {t("merge.undoChoice")}
              </button>
            )}
            {(activeHunk.kind === "conflict" || activeHunk.id in aiTexts) && (
              <div className="merge-ai-refine">
                <input
                  type="text"
                  className="merge-ai-refine-input"
                  value={refinePrompt}
                  onChange={(e) => setRefinePrompt(e.target.value)}
                  placeholder={t("merge.aiRefinePlaceholder")}
                  disabled={aiResolvingId !== null || aiBatchProgress !== null}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && refinePrompt.trim()) {
                      e.preventDefault();
                      void handleAiResolveHunk(activeHunk, refinePrompt);
                    }
                  }}
                />
                {refinePrompt.trim().length > 0 && (
                  <button
                    className="btn btn-sm btn-ai"
                    disabled={aiResolvingId !== null || aiBatchProgress !== null}
                    onClick={() => void handleAiResolveHunk(activeHunk, refinePrompt)}
                  >
                    <Sparkles size={12} />
                    {t("merge.aiRefineBtn")}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Collapsible Base (Common Ancestor) viewer for active hunk */}
      {activeHunk && showBase && (
        <div className="merge-base-drawer">
          <div className="merge-base-header">
            <span>
              {t("merge.baseHeader", {
                start: activeHunk.baseStart + 1,
                end: Math.max(activeHunk.baseStart + 1, activeHunk.baseEnd),
              })}
            </span>
            <div className="merge-base-actions">
              <button
                className="btn btn-sm"
                onClick={() => setHunkChoice(activeHunk.id, "base")}
              >
                {t("merge.keepBase")}
              </button>
              <button className="icon-btn" onClick={() => setShowBase(false)}>
                <X size={12} />
              </button>
            </div>
          </div>
          <pre className="merge-base-code">
            {activeHunk.baseText.length > 0 ? activeHunk.baseText : t("merge.baseEmpty")}
          </pre>
        </div>
      )}

      {/* AI Merge Explanation Banner */}
      {activeHunk && activeAiExplanation && (
        <div className="merge-ai-explanation">
          <Sparkles size={13} className="merge-ai-explanation-icon" />
          <div className="merge-ai-explanation-body">
            <strong>{t("merge.aiExplanationLabel")}：</strong>
            <span>{activeAiExplanation}</span>
          </div>
          <button
            className="icon-btn"
            onClick={() =>
              setAiExplanations((prev) => {
                const next = { ...prev };
                delete next[activeHunk.id];
                return next;
              })
            }
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* 3-Pane Editor: Local | Connector | Result | Connector | Remote | Minimap */}
      <div className="three-pane-grid">
        <div className="pane">
          <div className="pane-header pane-ours">{t("merge.paneOurs")}</div>
          <CodePane
            value={data.ours}
            filePath={data.filePath}
            readOnly
            highlights={oursHighlights}
            inlineHighlights={oursInlineHighlights}
            spacers={alignedLayout.oursSpacers}
            scrollTop={scrollTop}
            scrollToLine={
              activeHunk && jumpToken > 0
                ? { line: activeHunk.oursStart, token: jumpToken }
                : null
            }
            onScroll={setScrollTop}
          />
        </div>

        <div className="connector-gutter">
          <div className="connector-header" />
          <div className="connector-body">
            <svg className="connector-svg" aria-hidden="true">
              {data.hunks.map((h) => {
                const vis = alignedLayout.visualRanges.get(h.id);
                const r = resultRanges.get(h.id) ?? {
                  start: h.baseStart,
                  endRaw: h.baseEnd,
                  end: Math.max(h.baseStart + 1, h.baseEnd),
                };
                return renderConnectorRibbon(
                  vis ? vis.start : h.oursStart,
                  vis ? vis.oursEnd : h.oursEnd,
                  vis && manualText === null ? vis.start : r.start,
                  vis && manualText === null ? vis.resultEnd : r.end,
                  hunkBandColor(h),
                  `l-${h.id}`,
                  h.id
                );
              })}
            </svg>
            {renderGutterActions("left")}
          </div>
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
            spacers={alignedLayout.resultSpacers}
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

        <div className="connector-gutter">
          <div className="connector-header" />
          <div className="connector-body">
            <svg className="connector-svg" aria-hidden="true">
              {data.hunks.map((h) => {
                const vis = alignedLayout.visualRanges.get(h.id);
                const r = resultRanges.get(h.id) ?? {
                  start: h.baseStart,
                  endRaw: h.baseEnd,
                  end: Math.max(h.baseStart + 1, h.baseEnd),
                };
                return renderConnectorRibbon(
                  vis && manualText === null ? vis.start : r.start,
                  vis && manualText === null ? vis.resultEnd : r.end,
                  vis ? vis.start : h.theirsStart,
                  vis ? vis.theirsEnd : h.theirsEnd,
                  hunkBandColor(h),
                  `r-${h.id}`,
                  h.id
                );
              })}
            </svg>
            {renderGutterActions("right")}
          </div>
        </div>

        <div className="pane">
          <div className="pane-header pane-theirs">{t("merge.paneTheirs")}</div>
          <CodePane
            value={data.theirs}
            filePath={data.filePath}
            readOnly
            highlights={theirsHighlights}
            inlineHighlights={theirsInlineHighlights}
            spacers={alignedLayout.theirsSpacers}
            scrollTop={scrollTop}
            scrollToLine={
              activeHunk && jumpToken > 0
                ? { line: activeHunk.theirsStart, token: jumpToken }
                : null
            }
            onScroll={setScrollTop}
          />
        </div>

        {/* Overview Minimap */}
        <div className="merge-minimap" title={t("merge.minimapTitle")}>
          <div className="connector-header" />
          <div className="merge-minimap-track">
            {data.hunks.map((h, idx) => {
              const vis = alignedLayout.visualRanges.get(h.id);
              const start = vis ? vis.start : h.oursStart;
              const end = vis
                ? Math.max(vis.oursEnd, vis.resultEnd, vis.theirsEnd)
                : Math.max(h.oursEnd, h.theirsEnd);
              const topPct = (start / alignedLayout.totalVisualLines) * 100;
              const heightPct = Math.max(
                1.2,
                ((end - start) / alignedLayout.totalVisualLines) * 100
              );
              const resolved = (choices[h.id] ?? "unresolved") !== "unresolved";
              const markerClass = resolved
                ? "is-resolved"
                : h.kind === "conflict"
                  ? "is-conflict"
                  : h.kind === "oursOnly"
                    ? "is-ours"
                    : "is-theirs";
              return (
                <button
                  key={`mm-${h.id}`}
                  type="button"
                  className={`merge-minimap-marker ${markerClass} ${
                    h.id === activeHunkId ? "is-active" : ""
                  }`}
                  style={{ top: `${topPct}%`, height: `${heightPct}%` }}
                  title={`#${idx + 1} (${h.kind})`}
                  onClick={() => focusHunk(h.id)}
                />
              );
            })}
          </div>
        </div>
      </div>

      {/* Save & Stage Secondary Confirmation Modal */}
      {confirmSaveOpen && (
        <div className="modal-backdrop" onClick={() => setConfirmSaveOpen(false)}>
          <div className="modal-card merge-confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="merge-confirm-title">
                {unresolvedCount === 0 && !hasConflictMarkers ? (
                  <CheckCircle2 size={16} className="merge-confirm-icon-ok" />
                ) : (
                  <AlertTriangle size={16} className="merge-confirm-icon-warn" />
                )}
                <span>{t("merge.confirmSaveTitle")}</span>
              </div>
              <button className="icon-btn" onClick={() => setConfirmSaveOpen(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="modal-body merge-confirm-body">
              <div className="merge-confirm-file">{data.filePath}</div>
              <p className="merge-confirm-desc">
                {unresolvedCount === 0
                  ? t("merge.confirmSaveAllOk", { total: data.hunks.length })
                  : t("merge.confirmSaveUnresolved", {
                      pending: unresolvedCount,
                      total: data.hunks.length,
                      conflicts: unresolvedConflictCount,
                    })}
              </p>
              {hasConflictMarkers && (
                <div className="merge-confirm-warn-box">
                  <AlertTriangle size={14} />
                  <span>{t("merge.confirmSaveMarkerWarn")}</span>
                </div>
              )}
              <div className="merge-confirm-choices">
                <button
                  className={`btn ${unresolvedCount === 0 && !hasConflictMarkers ? "btn-success" : "btn-primary"}`}
                  onClick={() => void handleExecuteSave(resultText, true)}
                >
                  <Check size={14} />
                  {unresolvedCount === 0 && !hasConflictMarkers
                    ? t("merge.confirmSaveUseCurrent")
                    : t("merge.confirmSaveUseCurrentForce")}
                </button>
                <button
                  className="btn btn-ours"
                  onClick={() => void handleExecuteSave(data.ours, true)}
                >
                  {t("merge.confirmSaveUseOurs")}
                </button>
                <button
                  className="btn btn-theirs"
                  onClick={() => void handleExecuteSave(data.theirs, true)}
                >
                  {t("merge.confirmSaveUseTheirs")}
                </button>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setConfirmSaveOpen(false)}>
                {t("merge.confirmCancel")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Replace / Manual Overwrite Confirmation Modal */}
      {pendingConfirm && (
        <div className="modal-backdrop" onClick={() => setPendingConfirm(null)}>
          <div className="modal-card merge-confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="merge-confirm-title">
                <AlertTriangle size={16} className="merge-confirm-icon-warn" />
                <span>{pendingConfirm.title}</span>
              </div>
              <button className="icon-btn" onClick={() => setPendingConfirm(null)}>
                <X size={14} />
              </button>
            </div>
            <div className="modal-body merge-confirm-body">
              <p className="merge-confirm-desc">{pendingConfirm.description}</p>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setPendingConfirm(null)}>
                {t("merge.confirmCancel")}
              </button>
              <button className="btn btn-primary" onClick={pendingConfirm.onConfirm}>
                {t("merge.confirmProceed")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
