import { useCallback, useEffect, useRef, useState } from "react";
import { storeGet, storeSet } from "../store";

export function usePersistedSize(
  storageKey: string,
  defaultValue: number,
  min: number,
  max: number
): [number, (next: number | ((prev: number) => number)) => void] {
  const [size, setSizeState] = useState<number>(() => {
    try {
      const raw = storeGet(storageKey);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          return Math.min(max, Math.max(min, parsed));
        }
      }
    } catch {
      // ignore storage errors
    }
    return defaultValue;
  });

  const setSize = useCallback(
    (next: number | ((prev: number) => number)) => {
      setSizeState((prev) => {
        const raw = typeof next === "function" ? next(prev) : next;
        const clamped = Math.min(max, Math.max(min, Math.round(raw)));
        try {
          storeSet(storageKey, String(clamped));
        } catch {
          // ignore storage errors
        }
        return clamped;
      });
    },
    [storageKey, min, max]
  );

  return [size, setSize];
}

interface ResizeHandleProps {
  direction: "horizontal" | "vertical";
  onDragDelta: (delta: number) => void;
  onDoubleClick?: () => void;
  title?: string;
}

/**
 * Draggable splitter handle between adjacent panes.
 * - direction="horizontal": drags left/right to resize sibling widths
 * - direction="vertical": drags up/down to resize sibling heights
 */
export function ResizeHandle({
  direction,
  onDragDelta,
  onDoubleClick,
  title,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const lastPosRef = useRef(0);
  const onDragDeltaRef = useRef(onDragDelta);
  onDragDeltaRef.current = onDragDelta;

  useEffect(() => {
    if (!dragging) return;

    const onMouseMove = (e: MouseEvent) => {
      const current = direction === "horizontal" ? e.clientX : e.clientY;
      const delta = current - lastPosRef.current;
      if (delta !== 0) {
        lastPosRef.current = current;
        onDragDeltaRef.current(delta);
      }
    };

    const onMouseUp = () => {
      setDragging(false);
    };

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = direction === "horizontal" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);

    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [dragging, direction]);

  return (
    <div
      className={`resize-handle resize-handle-${direction} ${dragging ? "is-dragging" : ""}`}
      onMouseDown={(e) => {
        e.preventDefault();
        lastPosRef.current = direction === "horizontal" ? e.clientX : e.clientY;
        setDragging(true);
      }}
      onDoubleClick={onDoubleClick}
      title={title}
      role="separator"
      aria-orientation={direction === "horizontal" ? "vertical" : "horizontal"}
    />
  );
}
