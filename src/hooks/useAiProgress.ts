import { useCallback, useEffect, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";

export interface AiProgressEvent {
  elapsedSecs: number;
  outputBytes: number;
  chunk: string;
}

export interface AiProgressState {
  running: boolean;
  elapsedSecs: number;
  outputBytes: number;
  preview: string;
}

const MAX_PREVIEW_CHARS = 12_000;

export function stripAnsi(s: string): string {
  return s.replace(
    // ESC [ ... final-byte sequences, OSC sequences, and single-char escapes
    /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[@-Z\\-_]|\r/g,
    ""
  );
}

export function useAiProgress() {
  const [progress, setProgress] = useState<AiProgressState | null>(null);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clear = useCallback(() => {
    clearTimer();
    setProgress(null);
  }, [clearTimer]);

  const stop = useCallback(() => {
    clearTimer();
    setProgress((prev) =>
      prev && prev.preview.trim().length > 0 ? { ...prev, running: false } : null
    );
  }, [clearTimer]);

  const start = useCallback((): Channel<AiProgressEvent> => {
    clearTimer();
    const ch = new Channel<AiProgressEvent>();
    ch.onmessage = (msg) => {
      setProgress((prev) => ({
        running: prev?.running ?? true,
        elapsedSecs: Math.max(prev?.elapsedSecs ?? 0, msg.elapsedSecs),
        outputBytes: msg.outputBytes,
        preview: stripAnsi((prev?.preview ?? "") + msg.chunk).slice(
          -MAX_PREVIEW_CHARS
        ),
      }));
    };
    setProgress({ running: true, elapsedSecs: 0, outputBytes: 0, preview: "" });
    timerRef.current = window.setInterval(() => {
      setProgress((prev) =>
        prev && prev.running ? { ...prev, elapsedSecs: prev.elapsedSecs + 1 } : prev
      );
    }, 1000);
    return ch;
  }, [clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  return { progress, start, stop, clear };
}
