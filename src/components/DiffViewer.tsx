import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlignJustify,
  ChevronDown,
  ChevronUp,
  Columns2,
  FoldVertical,
  Maximize2,
  Minimize2,
  RotateCcw,
  Search,
  Space,
  UnfoldVertical,
  User,
  WrapText,
  X,
} from "lucide-react";
import type { BlameLine, DiffChange, TwoWayDiffData } from "../types";
import {
  CodePane,
  type FoldRange,
  type InlineHighlight,
  type LineHighlight,
  type LineSpacer,
  type ScrollMetrics,
} from "./CodePane";
import { useI18n } from "../i18n";
import { storeGet, storeSet } from "../store";

interface DiffViewerProps {
  diff: TwoWayDiffData | null;
  loading?: boolean;
  emptyText?: string;
  repoPath?: string;
  blameRev?: string | null;
  onRevertHunk?: (change: DiffChange, index: number) => Promise<void>;
}

interface SearchMatch {
  side: "left" | "right";
  line: number;
  fromCol: number;
  toCol: number;
  visualLine: number;
}

interface AlignedLayout {
  leftSpacers: LineSpacer[];
  rightSpacers: LineSpacer[];
  changeVisuals: Array<{ visualStart: number; visualSpan: number }>;
  totalVisualLines: number;
  leftLineToVisual: (line: number) => number;
  rightLineToVisual: (line: number) => number;
}

const DIFF_MODE_KEY = "gitmerged.diffMode";
const FOLD_UNCHANGED_KEY = "gitmerged.foldUnchanged";
const WORD_WRAP_KEY = "gitmerged.wordWrap";
const FONT_SIZE_KEY = "gitmerged.codeFontSize";
const CONTEXT_LINES = 3;
const MIN_FOLD_LINES = 8;

function loadBool(key: string, fallback: boolean): boolean {
  try {
    const raw = storeGet(key);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // ignore
  }
  return fallback;
}

function loadFontSize(): number {
  try {
    const raw = Number(storeGet(FONT_SIZE_KEY));
    if (Number.isFinite(raw) && raw >= 10 && raw <= 22) return raw;
  } catch {
    // ignore
  }
  return 13;
}

function isWhitespaceOnlyChange(
  leftLines: string[],
  rightLines: string[],
  c: DiffChange
): boolean {
  const leftText = leftLines.slice(c.leftStart, c.leftEnd).join("\n").replace(/\s+/g, "");
  const rightText = rightLines.slice(c.rightStart, c.rightEnd).join("\n").replace(/\s+/g, "");
  return leftText === rightText;
}

function computeAlignedLayout(
  leftContent: string,
  rightContent: string,
  changes: DiffChange[]
): AlignedLayout {
  const leftEmpty = leftContent.length === 0;
  const rightEmpty = rightContent.length === 0;
  const leftLineCount = leftEmpty ? 1 : leftContent.split("\n").length;
  const rightLineCount = rightEmpty ? 1 : rightContent.split("\n").length;

  const leftSpacers: LineSpacer[] = [];
  const rightSpacers: LineSpacer[] = [];
  const changeVisuals: Array<{ visualStart: number; visualSpan: number }> = [];

  if (leftEmpty && !rightEmpty) {
    if (rightLineCount > 1) {
      leftSpacers.push({ afterLine: 1, lineCount: rightLineCount - 1 });
    }
    for (const c of changes) {
      changeVisuals.push({
        visualStart: c.rightStart,
        visualSpan: Math.max(1, c.rightEnd - c.rightStart),
      });
    }
    return {
      leftSpacers,
      rightSpacers,
      changeVisuals,
      totalVisualLines: Math.max(1, rightLineCount),
      leftLineToVisual: (line) => line,
      rightLineToVisual: (line) => line,
    };
  }

  if (rightEmpty && !leftEmpty) {
    if (leftLineCount > 1) {
      rightSpacers.push({ afterLine: 1, lineCount: leftLineCount - 1 });
    }
    for (const c of changes) {
      changeVisuals.push({
        visualStart: c.leftStart,
        visualSpan: Math.max(1, c.leftEnd - c.leftStart),
      });
    }
    return {
      leftSpacers,
      rightSpacers,
      changeVisuals,
      totalVisualLines: Math.max(1, leftLineCount),
      leftLineToVisual: (line) => line,
      rightLineToVisual: (line) => line,
    };
  }

  let leftAdded = 0;
  for (const c of changes) {
    const leftLen = Math.max(0, c.leftEnd - c.leftStart);
    const rightLen = Math.max(0, c.rightEnd - c.rightStart);
    const visualStart = c.leftStart + leftAdded;
    const visualSpan = Math.max(1, leftLen, rightLen);
    changeVisuals.push({ visualStart, visualSpan });

    if (rightLen > leftLen) {
      const diffLines = rightLen - leftLen;
      leftSpacers.push({ afterLine: c.leftEnd, lineCount: diffLines });
      leftAdded += diffLines;
    } else if (leftLen > rightLen) {
      const diffLines = leftLen - rightLen;
      rightSpacers.push({ afterLine: c.rightEnd, lineCount: diffLines });
    }
  }

  const totalVisualLines = Math.max(1, leftLineCount + leftAdded);

  const leftLineToVisual = (line: number) => {
    let offset = 0;
    for (const sp of leftSpacers) {
      if (sp.afterLine <= line) offset += sp.lineCount;
      else break;
    }
    return line + offset;
  };

  const rightLineToVisual = (line: number) => {
    let offset = 0;
    for (const sp of rightSpacers) {
      if (sp.afterLine <= line) offset += sp.lineCount;
      else break;
    }
    return line + offset;
  };

  return {
    leftSpacers,
    rightSpacers,
    changeVisuals,
    totalVisualLines,
    leftLineToVisual,
    rightLineToVisual,
  };
}

function computeFoldPairs(
  leftLineCount: number,
  rightLineCount: number,
  changes: DiffChange[],
  expandedIds: Set<string>,
  formatLabel: (count: number) => string
): { leftFolds: FoldRange[]; rightFolds: FoldRange[] } {
  const leftFolds: FoldRange[] = [];
  const rightFolds: FoldRange[] = [];
  if (changes.length === 0) return { leftFolds, rightFolds };

  let prevLeftEnd = 0;
  let prevRightEnd = 0;

  const pushGap = (
    id: string,
    lStart: number,
    lEnd: number,
    rStart: number,
    rEnd: number,
    isFirst: boolean,
    isLast: boolean
  ) => {
    if (expandedIds.has(id)) return;
    const padTop = isFirst ? 0 : CONTEXT_LINES;
    const padBot = isLast ? 0 : CONTEXT_LINES;
    const flStart = lStart + padTop;
    const flEnd = lEnd - padBot;
    const frStart = rStart + padTop;
    const frEnd = rEnd - padBot;
    const count = Math.min(flEnd - flStart, frEnd - frStart);
    if (count >= MIN_FOLD_LINES) {
      const label = formatLabel(count);
      leftFolds.push({ id, startLine: flStart, endLine: flStart + count, label });
      rightFolds.push({ id, startLine: frStart, endLine: frStart + count, label });
    }
  };

  changes.forEach((c, idx) => {
    pushGap(
      `fold-${idx}`,
      prevLeftEnd,
      c.leftStart,
      prevRightEnd,
      c.rightStart,
      idx === 0,
      false
    );
    prevLeftEnd = c.leftEnd;
    prevRightEnd = c.rightEnd;
  });

  pushGap(
    `fold-tail`,
    prevLeftEnd,
    leftLineCount,
    prevRightEnd,
    rightLineCount,
    false,
    true
  );

  return { leftFolds, rightFolds };
}

const MAX_SEARCH_MATCHES = 2000;

function findSideMatches(
  content: string,
  query: string,
  caseSensitive: boolean,
  side: "left" | "right",
  lineToVisual: (line: number) => number,
  limit: number
): SearchMatch[] {
  if (!query || !content || limit <= 0) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const lines = content.split("\n");
  const matches: SearchMatch[] = [];

  for (let lineIdx = 0; lineIdx < lines.length && matches.length < limit; lineIdx++) {
    const raw = lines[lineIdx];
    const haystack = caseSensitive ? raw : raw.toLowerCase();
    let from = 0;
    while (matches.length < limit) {
      const found = haystack.indexOf(needle, from);
      if (found === -1) break;
      matches.push({
        side,
        line: lineIdx,
        fromCol: found,
        toCol: found + query.length,
        visualLine: lineToVisual(lineIdx),
      });
      from = found + Math.max(1, query.length);
    }
  }
  return matches;
}

interface UnifiedRow {
  kind: "context" | "deleted" | "added" | "fold" | "hunk-header";
  leftLine?: number;
  rightLine?: number;
  text: string;
  changeIndex?: number;
  change?: DiffChange;
  foldId?: string;
  foldCount?: number;
}

function buildUnifiedRows(
  leftLines: string[],
  rightLines: string[],
  changes: DiffChange[],
  foldUnchanged: boolean,
  expandedFolds: Set<string>
): UnifiedRow[] {
  const rows: UnifiedRow[] = [];
  let lCursor = 0;
  let rCursor = 0;

  const pushContext = (
    id: string,
    lEnd: number,
    isFirst: boolean,
    isLast: boolean
  ) => {
    const gap = Math.max(0, lEnd - lCursor);
    if (gap === 0) return;
    if (!foldUnchanged || expandedFolds.has(id) || gap < MIN_FOLD_LINES + CONTEXT_LINES * 2) {
      for (let i = 0; i < gap; i++) {
        rows.push({
          kind: "context",
          leftLine: lCursor + i + 1,
          rightLine: rCursor + i + 1,
          text: leftLines[lCursor + i] ?? "",
        });
      }
    } else {
      const topKeep = isFirst ? 0 : CONTEXT_LINES;
      const botKeep = isLast ? 0 : CONTEXT_LINES;
      for (let i = 0; i < topKeep; i++) {
        rows.push({
          kind: "context",
          leftLine: lCursor + i + 1,
          rightLine: rCursor + i + 1,
          text: leftLines[lCursor + i] ?? "",
        });
      }
      const hidden = gap - topKeep - botKeep;
      rows.push({
        kind: "fold",
        text: "",
        foldId: id,
        foldCount: hidden,
      });
      for (let i = gap - botKeep; i < gap; i++) {
        rows.push({
          kind: "context",
          leftLine: lCursor + i + 1,
          rightLine: rCursor + i + 1,
          text: leftLines[lCursor + i] ?? "",
        });
      }
    }
    lCursor += gap;
    rCursor += gap;
  };

  changes.forEach((c, idx) => {
    pushContext(`ufold-${idx}`, c.leftStart, idx === 0, false);
    rows.push({
      kind: "hunk-header",
      text: `@@ -${c.leftStart + 1},${c.leftEnd - c.leftStart} +${c.rightStart + 1},${c.rightEnd - c.rightStart} @@`,
      changeIndex: idx,
      change: c,
    });
    for (let l = c.leftStart; l < c.leftEnd; l++) {
      rows.push({
        kind: "deleted",
        leftLine: l + 1,
        text: leftLines[l] ?? "",
        changeIndex: idx,
      });
    }
    for (let r = c.rightStart; r < c.rightEnd; r++) {
      rows.push({
        kind: "added",
        rightLine: r + 1,
        text: rightLines[r] ?? "",
        changeIndex: idx,
      });
    }
    lCursor = c.leftEnd;
    rCursor = c.rightEnd;
  });

  pushContext("ufold-tail", leftLines.length, false, true);
  return rows;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DiffViewer({
  diff,
  loading = false,
  emptyText,
  repoPath,
  blameRev,
  onRevertHunk,
}: DiffViewerProps) {
  const { t } = useI18n();
  const [scrollTop, setScrollTop] = useState(0);
  const [scrollMetrics, setScrollMetrics] = useState<ScrollMetrics>({
    scrollTop: 0,
    scrollHeight: 1,
    clientHeight: 1,
  });
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [maximized, setMaximized] = useState(false);
  const [leftJump, setLeftJump] = useState<{ line: number; token: number } | null>(null);
  const [rightJump, setRightJump] = useState<{ line: number; token: number } | null>(null);

  // View preferences
  const [diffMode, setDiffMode] = useState<"split" | "unified">(() => {
    try {
      return storeGet(DIFF_MODE_KEY) === "unified" ? "unified" : "split";
    } catch {
      return "split";
    }
  });
  const [foldUnchanged, setFoldUnchanged] = useState<boolean>(() =>
    loadBool(FOLD_UNCHANGED_KEY, false)
  );
  const [expandedFolds, setExpandedFolds] = useState<Set<string>>(new Set());
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [wordWrap, setWordWrap] = useState<boolean>(() => loadBool(WORD_WRAP_KEY, false));
  const [fontSize, setFontSize] = useState<number>(loadFontSize);
  const [revertingHunk, setRevertingHunk] = useState(false);

  // Blame state
  const [blameOpen, setBlameOpen] = useState(false);
  const [blameLoading, setBlameLoading] = useState(false);
  const [blameMap, setBlameMap] = useState<Map<number, BlameLine> | null>(null);

  // Large-file fast mode state
  const [largeExpanded, setLargeExpanded] = useState(true);
  const [visibleLargeHunks, setVisibleLargeHunks] = useState(40);

  // Cmd/Ctrl+F search state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [searchIndex, setSearchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const jumpTokenRef = useRef(0);
  const minimapRef = useRef<HTMLDivElement | null>(null);
  const unifiedRef = useRef<HTMLDivElement | null>(null);

  const isLarge = Boolean(diff?.isLargeFile);
  const largeHunks = useMemo(
    () => (isLarge ? (diff?.largeHunks ?? []) : []),
    [isLarge, diff?.largeHunks]
  );

  const leftLines = useMemo(
    () => (!isLarge && diff?.leftContent ? diff.leftContent.split("\n") : []),
    [isLarge, diff?.leftContent]
  );
  const rightLines = useMemo(
    () => (!isLarge && diff?.rightContent ? diff.rightContent.split("\n") : []),
    [isLarge, diff?.rightContent]
  );

  const changes = useMemo<DiffChange[]>(() => {
    if (isLarge) return [];
    const raw = diff?.changes ?? [];
    if (!ignoreWhitespace) return raw;
    return raw.filter((c) => !isWhitespaceOnlyChange(leftLines, rightLines, c));
  }, [isLarge, diff?.changes, ignoreWhitespace, leftLines, rightLines]);

  const totalChanges = isLarge ? largeHunks.length : changes.length;

  const aligned = useMemo(
    () =>
      diff && !isLarge
        ? computeAlignedLayout(diff.leftContent, diff.rightContent, changes)
        : computeAlignedLayout("", "", []),
    [diff, isLarge, changes]
  );

  const { leftFolds, rightFolds } = useMemo(() => {
    if (!diff || isLarge || !foldUnchanged || wordWrap) {
      return { leftFolds: [] as FoldRange[], rightFolds: [] as FoldRange[] };
    }
    return computeFoldPairs(
      Math.max(1, leftLines.length),
      Math.max(1, rightLines.length),
      changes,
      expandedFolds,
      (count) => t("diff.unfoldLines", { count })
    );
  }, [diff, isLarge, foldUnchanged, wordWrap, leftLines.length, rightLines.length, changes, expandedFolds, t]);

  const unifiedRows = useMemo(
    () =>
      diffMode === "unified" && diff && !diff.isBinary && !isLarge
        ? buildUnifiedRows(leftLines, rightLines, changes, foldUnchanged, expandedFolds)
        : [],
    [diffMode, diff, isLarge, leftLines, rightLines, changes, foldUnchanged, expandedFolds]
  );

  useEffect(() => {
    setActiveIndex(-1);
    setScrollTop(0);
    setScrollMetrics({ scrollTop: 0, scrollHeight: 1, clientHeight: 1 });
    setLeftJump(null);
    setRightJump(null);
    setSearchIndex(0);
    setExpandedFolds(new Set());
    setBlameMap(null);
    setLargeExpanded(!diff?.isLockFile);
    setVisibleLargeHunks(40);
  }, [diff?.filePath, diff?.leftLabel, diff?.rightLabel, diff?.isLockFile]);

  // Load blame when toggled on
  useEffect(() => {
    if (!blameOpen || !repoPath || !diff?.filePath || diff.isBinary || isLarge) {
      if (!blameOpen) setBlameMap(null);
      return;
    }
    let cancelled = false;
    setBlameLoading(true);
    invoke<BlameLine[]>("file_blame_cmd", {
      repoPath,
      filePath: diff.filePath,
      rev: blameRev ?? null,
    })
      .then((list) => {
        if (cancelled) return;
        const map = new Map<number, BlameLine>();
        for (const item of list) map.set(item.line, item);
        setBlameMap(map);
      })
      .catch(() => {
        if (!cancelled) setBlameMap(new Map());
      })
      .finally(() => {
        if (!cancelled) setBlameLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [blameOpen, repoPath, diff?.filePath, diff?.isBinary, blameRev]);

  const toggleDiffMode = () => {
    setDiffMode((prev) => {
      const next = prev === "split" ? "unified" : "split";
      try {
        storeSet(DIFF_MODE_KEY, next);
      } catch {
        // ignore
      }
      return next;
    });
  };

  const toggleFoldUnchanged = () => {
    setExpandedFolds(new Set());
    setFoldUnchanged((prev) => {
      const next = !prev;
      try {
        storeSet(FOLD_UNCHANGED_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const toggleWordWrap = () => {
    setWordWrap((prev) => {
      const next = !prev;
      try {
        storeSet(WORD_WRAP_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const adjustFontSize = useCallback((delta: number | "reset") => {
    setFontSize((prev) => {
      const next = delta === "reset" ? 13 : Math.min(22, Math.max(10, prev + delta));
      try {
        storeSet(FONT_SIZE_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const handleUnfoldRange = useCallback((id: string) => {
    setExpandedFolds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const searchMatches = useMemo<SearchMatch[]>(() => {
    if (!diff || diff.isBinary || !searchOpen || !searchQuery) return [];
    const leftMatches = findSideMatches(
      diff.leftContent,
      searchQuery,
      caseSensitive,
      "left",
      aligned.leftLineToVisual,
      MAX_SEARCH_MATCHES
    );
    const remaining = MAX_SEARCH_MATCHES - leftMatches.length;
    const rightMatches = findSideMatches(
      diff.rightContent,
      searchQuery,
      caseSensitive,
      "right",
      aligned.rightLineToVisual,
      remaining
    );
    return [...leftMatches, ...rightMatches].sort(
      (a, b) =>
        a.visualLine - b.visualLine ||
        (a.side === b.side ? a.fromCol - b.fromCol : a.side === "left" ? -1 : 1)
    );
  }, [diff, searchOpen, searchQuery, caseSensitive, aligned]);

  const focusSearchMatch = useCallback(
    (idx: number) => {
      if (searchMatches.length === 0) return;
      const wrapped = ((idx % searchMatches.length) + searchMatches.length) % searchMatches.length;
      const m = searchMatches[wrapped];
      setSearchIndex(wrapped);
      const token = ++jumpTokenRef.current;
      if (m.side === "left") {
        setLeftJump({ line: m.line, token });
      } else {
        setRightJump({ line: m.line, token });
      }
    },
    [searchMatches]
  );

  useEffect(() => {
    if (!searchOpen || !searchQuery || searchMatches.length === 0) {
      setSearchIndex(0);
      return;
    }
    const clamped = Math.min(searchIndex, searchMatches.length - 1);
    const m = searchMatches[clamped];
    if (m) {
      const token = ++jumpTokenRef.current;
      if (m.side === "left") {
        setLeftJump({ line: m.line, token });
      } else {
        setRightJump({ line: m.line, token });
      }
    }
  }, [searchMatches, searchOpen, searchQuery]);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
  }, []);

  const handleMinimapPointer = useCallback(
    (clientY: number) => {
      const el = minimapRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) return;
      const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
      const maxScroll = Math.max(0, scrollMetrics.scrollHeight - scrollMetrics.clientHeight);
      setScrollTop(ratio * maxScroll);
    },
    [scrollMetrics.scrollHeight, scrollMetrics.clientHeight]
  );

  const jumpToChange = useCallback(
    (index: number) => {
      if (totalChanges === 0) return;
      const wrapped = ((index % totalChanges) + totalChanges) % totalChanges;
      setActiveIndex(wrapped);

      if (isLarge) {
        if (!largeExpanded) setLargeExpanded(true);
        if (wrapped >= visibleLargeHunks) {
          setVisibleLargeHunks(Math.min(largeHunks.length, wrapped + 20));
        }
        window.requestAnimationFrame(() => {
          const el = unifiedRef.current?.querySelector(`[data-hunk-idx="${wrapped}"]`);
          el?.scrollIntoView({ block: "center", behavior: "smooth" });
        });
        return;
      }

      const change = changes[wrapped];
      if (!change) return;
      const token = ++jumpTokenRef.current;

      if (diffMode === "unified") {
        const el = unifiedRef.current?.querySelector(`[data-hunk-idx="${wrapped}"]`);
        el?.scrollIntoView({ block: "center", behavior: "smooth" });
        return;
      }

      if (change.kind === "deleted") {
        setLeftJump({ line: change.leftStart, token });
      } else if (change.kind === "added") {
        setRightJump({ line: change.rightStart, token });
      } else {
        setLeftJump({ line: change.leftStart, token });
        setRightJump({ line: change.rightStart, token });
      }
    },
    [changes, totalChanges, diffMode, isLarge, largeExpanded, visibleLargeHunks, largeHunks.length]
  );

  const stepChange = useCallback(
    (dir: -1 | 1) => {
      if (totalChanges === 0) return;
      if (activeIndex < 0) {
        jumpToChange(dir === 1 ? 0 : totalChanges - 1);
      } else {
        jumpToChange(activeIndex + dir);
      }
    },
    [activeIndex, totalChanges, jumpToChange]
  );

  const handleRevertHunkClick = async (idx: number) => {
    if (!onRevertHunk || revertingHunk) return;
    const change = changes[idx];
    if (!change) return;
    const ok = window.confirm(t("diff.revertHunkConfirm", { index: idx + 1 }));
    if (!ok) return;
    setRevertingHunk(true);
    try {
      await onRevertHunk(change, idx);
    } finally {
      setRevertingHunk(false);
    }
  };

  useEffect(() => {
    if (!diff) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "f" && !diff.isBinary) {
          e.preventDefault();
          openSearch();
          return;
        }
        if (k === "=" || k === "+") {
          e.preventDefault();
          adjustFontSize(1);
          return;
        }
        if (k === "-") {
          e.preventDefault();
          adjustFontSize(-1);
          return;
        }
        if (k === "0") {
          e.preventDefault();
          adjustFontSize("reset");
          return;
        }
      }

      if (e.key === "Escape") {
        if (searchOpen) {
          e.preventDefault();
          closeSearch();
          return;
        }
        if (maximized) {
          e.preventDefault();
          setMaximized(false);
          return;
        }
      }

      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (isInput) return;

      if (totalChanges > 0 && e.key === "F7") {
        e.preventDefault();
        stepChange(e.shiftKey ? -1 : 1);
      } else if (totalChanges > 0 && e.altKey && !e.metaKey && !e.ctrlKey && e.key === "ArrowDown") {
        e.preventDefault();
        stepChange(1);
      } else if (totalChanges > 0 && e.altKey && !e.metaKey && !e.ctrlKey && e.key === "ArrowUp") {
        e.preventDefault();
        stepChange(-1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [diff, totalChanges, stepChange, maximized, searchOpen, openSearch, closeSearch, adjustFontSize]);

  const leftHighlights = useMemo<LineHighlight[]>(() => {
    if (!diff) return [];
    const list: LineHighlight[] = [];
    for (const c of changes) {
      if (c.leftEnd > c.leftStart) {
        list.push({
          startLine: c.leftStart,
          endLine: c.leftEnd,
          className: c.kind === "deleted" ? "cm-diff-deleted" : "cm-diff-modified",
        });
      }
    }
    const active = activeIndex >= 0 ? changes[activeIndex] : null;
    if (active && active.leftEnd > active.leftStart) {
      list.push({
        startLine: active.leftStart,
        endLine: active.leftEnd,
        className: "cm-diff-active",
      });
    }
    return list;
  }, [diff, changes, activeIndex]);

  const rightHighlights = useMemo<LineHighlight[]>(() => {
    if (!diff) return [];
    const list: LineHighlight[] = [];
    for (const c of changes) {
      if (c.rightEnd > c.rightStart) {
        list.push({
          startLine: c.rightStart,
          endLine: c.rightEnd,
          className: c.kind === "added" ? "cm-diff-added" : "cm-diff-modified",
        });
      }
    }
    const active = activeIndex >= 0 ? changes[activeIndex] : null;
    if (active && active.rightEnd > active.rightStart) {
      list.push({
        startLine: active.rightStart,
        endLine: active.rightEnd,
        className: "cm-diff-active",
      });
    }
    return list;
  }, [diff, changes, activeIndex]);

  const leftInline = useMemo<InlineHighlight[]>(() => {
    const base: InlineHighlight[] = (diff?.leftInline ?? []).map((s) => ({
      line: s.line,
      fromCol: s.fromCol,
      toCol: s.toCol,
      className: "cm-inline-deleted",
    }));
    if (searchOpen && searchMatches.length > 0) {
      searchMatches.forEach((m, idx) => {
        if (m.side !== "left") return;
        base.push({
          line: m.line,
          fromCol: m.fromCol,
          toCol: m.toCol,
          className: idx === searchIndex ? "cm-search-match-active" : "cm-search-match",
        });
      });
    }
    return base;
  }, [diff, searchOpen, searchMatches, searchIndex]);

  const rightInline = useMemo<InlineHighlight[]>(() => {
    const base: InlineHighlight[] = (diff?.rightInline ?? []).map((s) => ({
      line: s.line,
      fromCol: s.fromCol,
      toCol: s.toCol,
      className: "cm-inline-added",
    }));
    if (searchOpen && searchMatches.length > 0) {
      searchMatches.forEach((m, idx) => {
        if (m.side !== "right") return;
        base.push({
          line: m.line,
          fromCol: m.fromCol,
          toCol: m.toCol,
          className: idx === searchIndex ? "cm-search-match-active" : "cm-search-match",
        });
      });
    }
    return base;
  }, [diff, searchOpen, searchMatches, searchIndex]);

  if (loading) {
    return <div className="diff-placeholder">{t("diff.loading")}</div>;
  }

  if (!diff) {
    return <div className="diff-placeholder">{emptyText ?? t("diff.empty")}</div>;
  }

  return (
    <div className={`diff-viewer ${maximized ? "is-maximized" : ""}`}>
      <div className="diff-file-bar">
        <span className="file-title" title={diff.filePath}>
          {diff.filePath}
        </span>
        <div className="diff-nav-bar">
          {!diff.isBinary && (
            <>
              {totalChanges === 0 ? (
                <span className="diff-count-badge is-empty">{t("diff.noChanges")}</span>
              ) : (
                <button
                  className={`diff-count-badge ${activeIndex >= 0 ? "is-active" : ""}`}
                  onClick={() => stepChange(1)}
                  title={t("diff.nextChange")}
                >
                  {activeIndex >= 0
                    ? t("diff.changeProgress", {
                        current: activeIndex + 1,
                        total: totalChanges,
                      })
                    : t("diff.changeCount", { total: totalChanges })}
                </button>
              )}

              <div className="diff-nav-btns">
                <button
                  className="icon-btn diff-nav-btn has-tooltip tooltip-right"
                  disabled={totalChanges === 0}
                  onClick={() => stepChange(-1)}
                  data-tooltip={t("diff.prevChange")}
                >
                  <ChevronUp size={14} />
                </button>
                <button
                  className="icon-btn diff-nav-btn has-tooltip tooltip-right"
                  disabled={totalChanges === 0}
                  onClick={() => stepChange(1)}
                  data-tooltip={t("diff.nextChange")}
                >
                  <ChevronDown size={14} />
                </button>
              </div>

              <div className="diff-nav-btns">
                <button
                  className={`icon-btn diff-nav-btn has-tooltip tooltip-right ${
                    diffMode === "unified" ? "is-active" : ""
                  }`}
                  onClick={toggleDiffMode}
                  data-tooltip={
                    diffMode === "split" ? t("diff.modeUnified") : t("diff.modeSideBySide")
                  }
                >
                  {diffMode === "split" ? <AlignJustify size={13} /> : <Columns2 size={13} />}
                </button>
                <button
                  className={`icon-btn diff-nav-btn has-tooltip tooltip-right ${
                    foldUnchanged ? "is-active" : ""
                  }`}
                  onClick={toggleFoldUnchanged}
                  data-tooltip={t("diff.foldUnchanged")}
                >
                  {foldUnchanged ? <UnfoldVertical size={13} /> : <FoldVertical size={13} />}
                </button>
                <button
                  className={`icon-btn diff-nav-btn has-tooltip tooltip-right ${
                    ignoreWhitespace ? "is-active" : ""
                  }`}
                  onClick={() => setIgnoreWhitespace((v) => !v)}
                  data-tooltip={t("diff.ignoreWhitespace")}
                >
                  <Space size={13} />
                </button>
                <button
                  className={`icon-btn diff-nav-btn has-tooltip tooltip-right ${
                    wordWrap ? "is-active" : ""
                  }`}
                  onClick={toggleWordWrap}
                  data-tooltip={t("diff.wordWrap")}
                >
                  <WrapText size={13} />
                </button>
                {repoPath && (
                  <button
                    className={`icon-btn diff-nav-btn has-tooltip tooltip-right ${
                      blameOpen ? "is-active" : ""
                    }`}
                    onClick={() => setBlameOpen((v) => !v)}
                    data-tooltip={blameLoading ? t("diff.blameLoading") : t("diff.blame")}
                  >
                    <User size={13} />
                  </button>
                )}
                <button
                  className="icon-btn diff-nav-btn font-btn has-tooltip tooltip-right"
                  onClick={() => adjustFontSize(-1)}
                  data-tooltip={t("diff.fontSmaller")}
                >
                  A-
                </button>
                <button
                  className="icon-btn diff-nav-btn font-btn has-tooltip tooltip-right"
                  onClick={() => adjustFontSize(1)}
                  data-tooltip={t("diff.fontLarger")}
                >
                  A+
                </button>
                <button
                  className={`icon-btn diff-nav-btn has-tooltip tooltip-right ${
                    searchOpen ? "is-active" : ""
                  }`}
                  onClick={() => (searchOpen ? closeSearch() : openSearch())}
                  data-tooltip={t("diff.searchTooltip")}
                >
                  <Search size={13} />
                </button>
              </div>
            </>
          )}

          <button
            className={`icon-btn diff-nav-btn has-tooltip tooltip-right ${
              maximized ? "is-active" : ""
            }`}
            onClick={() => setMaximized((v) => !v)}
            data-tooltip={maximized ? t("diff.restore") : t("diff.maximize")}
          >
            {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>
      </div>

      {searchOpen && !diff.isBinary && (
        <div className="diff-search-bar">
          <Search size={13} className="muted-icon" />
          <input
            ref={searchInputRef}
            className="diff-search-input"
            type="text"
            value={searchQuery}
            placeholder={t("diff.searchPlaceholder")}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSearchIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                focusSearchMatch(searchIndex + (e.shiftKey ? -1 : 1));
              } else if (e.key === "Escape") {
                e.preventDefault();
                closeSearch();
              }
            }}
          />
          <button
            className={`diff-search-case ${caseSensitive ? "is-active" : ""}`}
            onClick={() => setCaseSensitive((v) => !v)}
            title={t("diff.searchCase")}
          >
            Aa
          </button>
          <span className="diff-search-count">
            {searchQuery
              ? searchMatches.length > 0
                ? `${searchIndex + 1} / ${searchMatches.length}`
                : t("diff.searchNoResult")
              : ""}
          </span>
          <button
            className="icon-btn diff-nav-btn"
            disabled={searchMatches.length === 0}
            onClick={() => focusSearchMatch(searchIndex - 1)}
            title={t("diff.searchPrev")}
          >
            <ChevronUp size={13} />
          </button>
          <button
            className="icon-btn diff-nav-btn"
            disabled={searchMatches.length === 0}
            onClick={() => focusSearchMatch(searchIndex + 1)}
            title={t("diff.searchNext")}
          >
            <ChevronDown size={13} />
          </button>
          <button
            className="icon-btn diff-nav-btn"
            onClick={closeSearch}
            title={t("diff.searchClose")}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {diff.isImage ? (
        <div className="image-diff-grid">
          <div className="image-diff-pane">
            <div className="pane-header pane-ours">{diff.leftLabel}</div>
            <div className="image-diff-stage">
              {diff.leftImageDataUrl ? (
                <img src={diff.leftImageDataUrl} alt={diff.leftLabel} />
              ) : (
                <span className="muted-meta">{t("diff.imageEmpty")}</span>
              )}
            </div>
          </div>
          <div className="image-diff-pane">
            <div className="pane-header pane-theirs">{diff.rightLabel}</div>
            <div className="image-diff-stage">
              {diff.rightImageDataUrl ? (
                <img src={diff.rightImageDataUrl} alt={diff.rightLabel} />
              ) : (
                <span className="muted-meta">{t("diff.imageEmpty")}</span>
              )}
            </div>
          </div>
        </div>
      ) : diff.isBinary ? (
        <div className="diff-placeholder">{t("diff.binaryNotice")}</div>
      ) : isLarge ? (
        <div className="large-diff-wrap">
          <div className="large-diff-banner">
            <span className={`large-diff-pill ${diff.isLockFile ? "is-lock" : ""}`}>
              {diff.isLockFile ? t("diff.lockBadge") : t("diff.largeBadge")}
            </span>
            <span className="large-diff-meta">
              {diff.leftLabel} ({formatByteSize(diff.leftSize ?? 0)}) → {diff.rightLabel} (
              {formatByteSize(diff.rightSize ?? 0)})
            </span>
            <span className="large-diff-stats">
              <span className="stat-add">+{diff.addedLines ?? 0}</span>
              <span className="stat-del">-{diff.deletedLines ?? 0}</span>
            </span>
            <span className="large-diff-hint">
              {diff.hunksTruncated
                ? t("diff.largeTruncated", {
                    shown: largeHunks.length,
                    total: diff.totalHunks ?? largeHunks.length,
                  })
                : t("diff.largeHint")}
            </span>
          </div>

          {diff.isLockFile && !largeExpanded ? (
            <div className="large-diff-collapsed">
              <div className="large-diff-collapsed-title">
                {t("diff.largeLockCollapsedTitle")}
              </div>
              <div className="large-diff-collapsed-desc">
                {t("diff.largeLockCollapsedDesc")}
              </div>
              <button
                className="btn btn-sm btn-primary"
                onClick={() => setLargeExpanded(true)}
              >
                {t("diff.largeShowHunks")}
              </button>
            </div>
          ) : largeHunks.length === 0 ? (
            <div className="diff-placeholder">{t("diff.noChanges")}</div>
          ) : (
            <div
              className={`unified-diff-scroll ${wordWrap ? "is-wrap" : ""}`}
              ref={unifiedRef}
              style={{ fontSize: `${fontSize}px` }}
            >
              {largeHunks.slice(0, visibleLargeHunks).map((hunk, hIdx) => (
                <div key={`lhunk-${hIdx}`} className="large-diff-hunk">
                  <div
                    data-hunk-idx={hIdx}
                    className={`unified-hunk-header ${activeIndex === hIdx ? "is-active" : ""}`}
                  >
                    <span>{hunk.header}</span>
                  </div>
                  {hunk.lines.map((line, lIdx) => (
                    <div
                      key={`ll-${hIdx}-${lIdx}`}
                      className={`unified-row kind-${line.kind}`}
                    >
                      <span className="unified-ln">{line.leftLine ?? ""}</span>
                      <span className="unified-ln">{line.rightLine ?? ""}</span>
                      <span className="unified-sign">
                        {line.kind === "added" ? "+" : line.kind === "deleted" ? "-" : " "}
                      </span>
                      <span className="unified-text">
                        {line.text}
                        {line.truncated && (
                          <span className="large-line-trunc-badge">
                            {t("diff.largeLineTruncated")}
                          </span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
              {visibleLargeHunks < largeHunks.length && (
                <div className="large-diff-more-bar">
                  <button
                    className="btn btn-sm"
                    onClick={() =>
                      setVisibleLargeHunks((v) => Math.min(largeHunks.length, v + 60))
                    }
                  >
                    {t("diff.largeLoadMore", {
                      remaining: largeHunks.length - visibleLargeHunks,
                    })}
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() => setVisibleLargeHunks(largeHunks.length)}
                  >
                    {t("diff.largeShowAll", { count: largeHunks.length })}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      ) : diffMode === "unified" ? (
        <div
          className={`unified-diff-scroll ${wordWrap ? "is-wrap" : ""}`}
          ref={unifiedRef}
          style={{ fontSize: `${fontSize}px` }}
        >
          {unifiedRows.map((row, i) => {
            if (row.kind === "fold") {
              return (
                <button
                  key={`fold-${row.foldId}-${i}`}
                  className="cm-fold-banner unified-fold"
                  onClick={() => row.foldId && handleUnfoldRange(row.foldId)}
                >
                  ··· {t("diff.unfoldLines", { count: row.foldCount ?? 0 })} ···
                </button>
              );
            }
            if (row.kind === "hunk-header") {
              return (
                <div
                  key={`hunk-${row.changeIndex}`}
                  data-hunk-idx={row.changeIndex}
                  className={`unified-hunk-header ${
                    activeIndex === row.changeIndex ? "is-active" : ""
                  }`}
                >
                  <span>{row.text}</span>
                  {onRevertHunk && row.changeIndex !== undefined && (
                    <button
                      className="btn-tiny btn-tiny-danger"
                      disabled={revertingHunk}
                      onClick={() => handleRevertHunkClick(row.changeIndex!)}
                    >
                      <RotateCcw size={10} /> {t("diff.revertHunk")}
                    </button>
                  )}
                </div>
              );
            }
            return (
              <div
                key={i}
                className={`unified-row kind-${row.kind} ${
                  row.changeIndex !== undefined && activeIndex === row.changeIndex
                    ? "is-active-hunk"
                    : ""
                }`}
              >
                <span className="unified-ln">{row.leftLine ?? ""}</span>
                <span className="unified-ln">{row.rightLine ?? ""}</span>
                <span className="unified-sign">
                  {row.kind === "added" ? "+" : row.kind === "deleted" ? "-" : " "}
                </span>
                <span className="unified-code">{row.text}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="diff-body">
          <div className="two-pane-grid">
            <div className="pane">
              <div className="pane-header pane-ours">{diff.leftLabel}</div>
              <CodePane
                value={diff.leftContent}
                filePath={diff.filePath}
                readOnly
                highlights={leftHighlights}
                inlineHighlights={leftInline}
                spacers={wordWrap ? [] : aligned.leftSpacers}
                foldedRanges={leftFolds}
                onUnfoldRange={handleUnfoldRange}
                wordWrap={wordWrap}
                fontSize={fontSize}
                scrollTop={scrollTop}
                scrollToLine={leftJump}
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
                spacers={wordWrap ? [] : aligned.rightSpacers}
                foldedRanges={rightFolds}
                onUnfoldRange={handleUnfoldRange}
                blameMap={blameOpen ? blameMap : null}
                wordWrap={wordWrap}
                fontSize={fontSize}
                scrollTop={scrollTop}
                scrollToLine={rightJump}
                onScroll={setScrollTop}
                onScrollMetrics={setScrollMetrics}
              />
            </div>
          </div>

          <div
            className="diff-minimap"
            ref={minimapRef}
            title={t("diff.minimapHint")}
            onMouseDown={(e) => {
              if ((e.target as HTMLElement).closest(".diff-minimap-marker")) return;
              e.preventDefault();
              handleMinimapPointer(e.clientY);
              const onMove = (ev: MouseEvent) => handleMinimapPointer(ev.clientY);
              const onUp = () => {
                window.removeEventListener("mousemove", onMove);
                window.removeEventListener("mouseup", onUp);
              };
              window.addEventListener("mousemove", onMove);
              window.addEventListener("mouseup", onUp);
            }}
          >
            {scrollMetrics.scrollHeight > scrollMetrics.clientHeight && (
              <div
                className="diff-minimap-viewport"
                style={{
                  top: `${Math.min(
                    100,
                    (scrollMetrics.scrollTop / scrollMetrics.scrollHeight) * 100
                  )}%`,
                  height: `${Math.max(
                    4,
                    Math.min(
                      100,
                      (scrollMetrics.clientHeight / scrollMetrics.scrollHeight) * 100
                    )
                  )}%`,
                }}
              />
            )}
            {changes.map((c, idx) => {
              const vis = aligned.changeVisuals[idx] ?? {
                visualStart: c.leftStart,
                visualSpan: 1,
              };
              const anchorLine = c.kind === "deleted" ? c.leftStart : c.rightStart;
              const topPct = (vis.visualStart / aligned.totalVisualLines) * 100;
              const heightPct = (vis.visualSpan / aligned.totalVisualLines) * 100;
              const kindLabel =
                c.kind === "added"
                  ? t("diff.kindAdded")
                  : c.kind === "deleted"
                    ? t("diff.kindDeleted")
                    : t("diff.kindModified");
              return (
                <button
                  key={`${c.kind}-${c.leftStart}-${c.rightStart}-${idx}`}
                  className={`diff-minimap-marker kind-${c.kind} ${
                    activeIndex === idx ? "is-active" : ""
                  }`}
                  style={{
                    top: `${Math.min(99, topPct)}%`,
                    height: `${Math.min(100 - topPct, Math.max(0.8, heightPct))}%`,
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    jumpToChange(idx);
                  }}
                  title={t("diff.minimapMarker", {
                    index: idx + 1,
                    line: anchorLine + 1,
                    kind: kindLabel,
                  })}
                />
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
