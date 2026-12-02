import { useEffect, useRef } from "react";
import { EditorState, RangeSetBuilder, StateField } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  keymap,
  lineNumbers,
  highlightActiveLine,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { oneDark } from "@codemirror/theme-one-dark";
import { languageForPath } from "../languages";
import type { BlameLine } from "../types";

export function lineHeightForFont(fontSize: number): number {
  return Math.round(fontSize * 1.54);
}

export interface LineHighlight {
  startLine: number; // 0-based inclusive
  endLine: number; // 0-based exclusive
  className: string;
}

export interface InlineHighlight {
  line: number; // 0-based
  fromCol: number;
  toCol: number;
  className: string;
}

export interface LineSpacer {
  afterLine: number;
  lineCount: number;
}

export interface FoldRange {
  id: string;
  startLine: number; // 0-based inclusive
  endLine: number; // 0-based exclusive
  label: string;
}

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

interface CodePaneProps {
  value: string;
  filePath: string;
  readOnly?: boolean;
  highlights: LineHighlight[];
  inlineHighlights?: InlineHighlight[];
  spacers?: LineSpacer[];
  foldedRanges?: FoldRange[];
  onUnfoldRange?: (id: string) => void;
  blameMap?: Map<number, BlameLine> | null;
  wordWrap?: boolean;
  fontSize?: number;
  scrollTop?: number;
  scrollToLine?: { line: number; token: number } | null;
  onScroll?: (scrollTop: number) => void;
  onScrollMetrics?: (metrics: ScrollMetrics) => void;
  onChange?: (nextValue: string) => void;
}

class DiffSpacerWidget extends WidgetType {
  constructor(
    readonly lineCount: number,
    readonly lineHeightPx: number
  ) {
    super();
  }

  eq(other: DiffSpacerWidget) {
    return other.lineCount === this.lineCount && other.lineHeightPx === this.lineHeightPx;
  }

  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-diff-spacer";
    el.style.height = `${this.lineCount * this.lineHeightPx}px`;
    return el;
  }

  ignoreEvent() {
    return true;
  }
}

class FoldRangeWidget extends WidgetType {
  constructor(
    readonly id: string,
    readonly label: string,
    readonly onUnfold?: (id: string) => void
  ) {
    super();
  }

  eq(other: FoldRangeWidget) {
    return other.id === this.id && other.label === this.label;
  }

  toDOM() {
    const btn = document.createElement("button");
    btn.className = "cm-fold-banner";
    btn.type = "button";
    btn.textContent = `··· ${this.label} ···`;
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onUnfold?.(this.id);
    };
    return btn;
  }

  ignoreEvent() {
    return false;
  }
}

class BlameBadgeWidget extends WidgetType {
  constructor(readonly info: BlameLine) {
    super();
  }

  eq(other: BlameBadgeWidget) {
    return (
      other.info.hash === this.info.hash &&
      other.info.author === this.info.author &&
      other.info.date === this.info.date
    );
  }

  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-blame-inline";
    const author =
      this.info.author.length > 12 ? `${this.info.author.slice(0, 11)}…` : this.info.author;
    span.textContent = `${this.info.shortHash} · ${author} · ${this.info.date}`;
    span.title = `${this.info.shortHash} — ${this.info.author} (${this.info.date})\n${this.info.summary}`;
    return span;
  }

  ignoreEvent() {
    return true;
  }
}

function buildDecorations(
  doc: EditorState["doc"],
  highlights: LineHighlight[],
  inlineHighlights: InlineHighlight[],
  spacers: LineSpacer[],
  foldedRanges: FoldRange[],
  lineHeightPx: number,
  blameMap?: Map<number, BlameLine> | null,
  onUnfold?: (id: string) => void
) {
  const entries: Array<{ from: number; to: number; side: number; deco: Decoration }> = [];
  const lineClasses = new Map<number, string>();

  // Track folded lines so we don't emit conflicting marks/widgets inside replaced spans
  const isLineFolded = (ln: number) =>
    foldedRanges.some((f) => ln >= f.startLine && ln < f.endLine);

  for (const h of highlights) {
    const start = Math.max(0, h.startLine);
    const end = Math.max(start + 1, h.endLine);
    for (let ln = start; ln < end && ln < doc.lines; ln++) {
      if (isLineFolded(ln)) continue;
      const prev = lineClasses.get(ln);
      lineClasses.set(ln, prev ? `${prev} ${h.className}` : h.className);
    }
  }

  for (const [ln, cls] of lineClasses.entries()) {
    const line = doc.line(ln + 1);
    entries.push({
      from: line.from,
      to: line.from,
      side: 0,
      deco: Decoration.line({ class: cls }),
    });
  }

  if (blameMap && blameMap.size > 0) {
    for (let ln = 0; ln < doc.lines; ln++) {
      if (isLineFolded(ln)) continue;
      const info = blameMap.get(ln + 1);
      if (!info) continue;
      const line = doc.line(ln + 1);
      entries.push({
        from: line.from,
        to: line.from,
        side: -2,
        deco: Decoration.widget({
          widget: new BlameBadgeWidget(info),
          side: -2,
        }),
      });
    }
  }

  for (const ih of inlineHighlights) {
    if (ih.line < 0 || ih.line >= doc.lines || isLineFolded(ih.line)) continue;
    const line = doc.line(ih.line + 1);
    const from = Math.min(line.to, line.from + Math.max(0, ih.fromCol));
    const to = Math.min(line.to, line.from + Math.max(ih.fromCol, ih.toCol));
    if (to > from) {
      entries.push({
        from,
        to,
        side: 0,
        deco: Decoration.mark({ class: ih.className }),
      });
    }
  }

  for (const f of foldedRanges) {
    if (f.endLine <= f.startLine || f.startLine >= doc.lines) continue;
    const fromLine = doc.line(Math.max(1, f.startLine + 1));
    const toLine = doc.line(Math.min(doc.lines, f.endLine));
    entries.push({
      from: fromLine.from,
      to: toLine.to,
      side: 0,
      deco: Decoration.replace({
        widget: new FoldRangeWidget(f.id, f.label, onUnfold),
        block: true,
      }),
    });
  }

  for (const sp of spacers) {
    if (sp.lineCount <= 0 || doc.lines === 0) continue;
    if (sp.afterLine <= 0) {
      const pos = doc.line(1).from;
      entries.push({
        from: pos,
        to: pos,
        side: -1,
        deco: Decoration.widget({
          widget: new DiffSpacerWidget(sp.lineCount, lineHeightPx),
          block: true,
          side: -1,
        }),
      });
    } else {
      const targetLine = Math.min(sp.afterLine, doc.lines);
      const pos = doc.line(targetLine).to;
      entries.push({
        from: pos,
        to: pos,
        side: 1,
        deco: Decoration.widget({
          widget: new DiffSpacerWidget(sp.lineCount, lineHeightPx),
          block: true,
          side: 1,
        }),
      });
    }
  }

  entries.sort((a, b) => a.from - b.from || a.side - b.side || a.to - b.to);

  const builder = new RangeSetBuilder<Decoration>();
  for (const e of entries) {
    builder.add(e.from, e.to, e.deco);
  }
  return builder.finish();
}

export function CodePane({
  value,
  filePath,
  readOnly = false,
  highlights,
  inlineHighlights = [],
  spacers = [],
  foldedRanges = [],
  onUnfoldRange,
  blameMap,
  wordWrap = false,
  fontSize = 13,
  scrollTop,
  scrollToLine,
  onScroll,
  onScrollMetrics,
  onChange,
}: CodePaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lastFilePathRef = useRef<string>(filePath);
  const savedScrollTopRef = useRef<number>(0);
  const isSyncingScroll = useRef(false);
  const onChangeRef = useRef(onChange);
  const onScrollRef = useRef(onScroll);
  const onScrollMetricsRef = useRef(onScrollMetrics);
  const onUnfoldRef = useRef(onUnfoldRange);
  onChangeRef.current = onChange;
  onScrollRef.current = onScroll;
  onScrollMetricsRef.current = onScrollMetrics;
  onUnfoldRef.current = onUnfoldRange;

  const lineHeightPx = lineHeightForFont(fontSize);

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const decoField = StateField.define({
      create(state) {
        return buildDecorations(
          state.doc,
          highlights,
          inlineHighlights,
          spacers,
          foldedRanges,
          lineHeightPx,
          blameMap,
          (id) => onUnfoldRef.current?.(id)
        );
      },
      update(deco, tr) {
        if (tr.docChanged) {
          return buildDecorations(
            tr.newDoc,
            highlights,
            inlineHighlights,
            spacers,
            foldedRanges,
            lineHeightPx,
            blameMap,
            (id) => onUnfoldRef.current?.(id)
          );
        }
        return deco;
      },
      provide: (f) => EditorView.decorations.from(f),
    });

    const isLight = document.documentElement.dataset.theme === "light";

    const extensions = [
      lineNumbers(),
      highlightActiveLine(),
      ...(isLight ? [] : [oneDark]),
      ...languageForPath(filePath),
      ...(wordWrap ? [EditorView.lineWrapping] : []),
      EditorView.theme({
        "&": {
          height: "100%",
          fontSize: `${fontSize}px`,
          backgroundColor: isLight ? "#ffffff" : "#1e1f22",
          color: isLight ? "#1f2328" : "#dfe1e5",
        },
        ".cm-scroller": {
          fontFamily: "'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace",
          lineHeight: `${lineHeightPx}px`,
        },
        ".cm-line": {
          lineHeight: `${lineHeightPx}px`,
        },
        ".cm-gutters": {
          backgroundColor: isLight ? "#f6f8fa" : "#1e1f22",
          borderRight: isLight ? "1px solid #d0d7de" : "1px solid #2e3035",
          color: isLight ? "#6e7781" : "#60636a",
        },
      }),
      decoField,
      EditorView.domEventHandlers({
        scroll: (_e, view) => {
          onScrollMetricsRef.current?.({
            scrollTop: view.scrollDOM.scrollTop,
            scrollHeight: view.scrollDOM.scrollHeight,
            clientHeight: view.scrollDOM.clientHeight,
          });
          if (isSyncingScroll.current) return;
          onScrollRef.current?.(view.scrollDOM.scrollTop);
        },
      }),
    ];

    if (readOnly) {
      extensions.push(EditorState.readOnly.of(true), EditorView.editable.of(false));
    } else {
      extensions.push(
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current?.(update.state.doc.toString());
          }
        })
      );
    }

    const state = EditorState.create({ doc: value, extensions });
    const view = new EditorView({ state, parent });
    viewRef.current = view;

    const sameFile = lastFilePathRef.current === filePath;
    lastFilePathRef.current = filePath;
    if (sameFile && savedScrollTopRef.current > 0) {
      isSyncingScroll.current = true;
      view.scrollDOM.scrollTop = savedScrollTopRef.current;
      requestAnimationFrame(() => {
        isSyncingScroll.current = false;
      });
    } else {
      savedScrollTopRef.current = 0;
    }

    requestAnimationFrame(() => {
      if (viewRef.current === view) {
        onScrollMetricsRef.current?.({
          scrollTop: view.scrollDOM.scrollTop,
          scrollHeight: view.scrollDOM.scrollHeight,
          clientHeight: view.scrollDOM.clientHeight,
        });
      }
    });

    return () => {
      savedScrollTopRef.current = view.scrollDOM.scrollTop;
      view.destroy();
      viewRef.current = null;
    };
  }, [
    filePath,
    readOnly,
    highlights,
    inlineHighlights,
    spacers,
    foldedRanges,
    blameMap,
    wordWrap,
    fontSize,
    lineHeightPx,
  ]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || scrollTop === undefined) return;
    if (Math.abs(view.scrollDOM.scrollTop - scrollTop) > 2) {
      isSyncingScroll.current = true;
      view.scrollDOM.scrollTop = scrollTop;
      requestAnimationFrame(() => {
        isSyncingScroll.current = false;
      });
    }
  }, [scrollTop]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !scrollToLine) return;
    const totalLines = view.state.doc.lines;
    if (totalLines === 0) return;
    const lineNum = Math.min(Math.max(1, scrollToLine.line + 1), totalLines);
    const pos = view.state.doc.line(lineNum).from;
    isSyncingScroll.current = true;
    view.dispatch({
      effects: EditorView.scrollIntoView(pos, { y: "center" }),
    });
    requestAnimationFrame(() => {
      const top = view.scrollDOM.scrollTop;
      savedScrollTopRef.current = top;
      isSyncingScroll.current = false;
      onScrollRef.current?.(top);
    });
  }, [scrollToLine?.line, scrollToLine?.token]);

  return <div className="code-pane-editor" ref={containerRef} />;
}
