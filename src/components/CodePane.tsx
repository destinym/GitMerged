import { useEffect, useRef } from "react";
import { EditorState, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { oneDark } from "@codemirror/theme-one-dark";
import { languageForPath } from "../languages";

export interface LineHighlight {
  startLine: number; // 0-based inclusive
  endLine: number; // 0-based exclusive
  className: string;
}

interface CodePaneProps {
  value: string;
  filePath: string;
  readOnly?: boolean;
  highlights: LineHighlight[];
  scrollTop?: number;
  onScroll?: (scrollTop: number) => void;
  onChange?: (nextValue: string) => void;
}

function buildLineDecorations(doc: EditorState["doc"], highlights: LineHighlight[]) {
  const builder = new RangeSetBuilder<Decoration>();
  const lineClasses = new Map<number, string>();

  for (const h of highlights) {
    const start = Math.max(0, h.startLine);
    const end = Math.max(start + 1, h.endLine);
    for (let ln = start; ln < end && ln < doc.lines; ln++) {
      lineClasses.set(ln, h.className);
    }
  }

  const sortedLines = Array.from(lineClasses.keys()).sort((a, b) => a - b);
  for (const ln of sortedLines) {
    const line = doc.line(ln + 1);
    builder.add(line.from, line.from, Decoration.line({ class: lineClasses.get(ln)! }));
  }

  return builder.finish();
}

export function CodePane({
  value,
  filePath,
  readOnly = false,
  highlights,
  scrollTop,
  onScroll,
  onChange,
}: CodePaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const isSyncingScroll = useRef(false);
  const onChangeRef = useRef(onChange);
  const onScrollRef = useRef(onScroll);
  onChangeRef.current = onChange;
  onScrollRef.current = onScroll;

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const extensions = [
      lineNumbers(),
      highlightActiveLine(),
      oneDark,
      ...languageForPath(filePath),
      EditorView.theme({
        "&": { height: "100%", fontSize: "13px", backgroundColor: "#1e1f22" },
        ".cm-scroller": {
          fontFamily: "'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace",
          lineHeight: "1.55",
        },
        ".cm-gutters": {
          backgroundColor: "#1e1f22",
          borderRight: "1px solid #2e3035",
          color: "#60636a",
        },
      }),
      EditorView.decorations.of((view) => buildLineDecorations(view.state.doc, highlights)),
      EditorView.domEventHandlers({
        scroll: (_e, view) => {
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

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Rebuild editor when switching file or highlight set changes
  }, [filePath, readOnly, highlights]);

  // Sync external value changes (e.g. Magic Wand or hunk acceptance)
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

  // Sync scroll position from sibling panes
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

  return <div className="code-pane-editor" ref={containerRef} />;
}
