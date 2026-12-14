import { invoke } from "@tauri-apps/api/core";

let unreadDockCount = 0;
let focusListenerInitialized = false;

export function clearDockBadge(): void {
  unreadDockCount = 0;
  void invoke("set_dock_badge_cmd", { count: null }).catch(() => {});
}

export function initTaskNotificationListeners(): () => void {
  if (focusListenerInitialized) {
    return () => {};
  }
  focusListenerInitialized = true;

  const handleFocus = () => {
    if (document.visibilityState === "visible" && unreadDockCount > 0) {
      clearDockBadge();
    }
  };

  window.addEventListener("focus", handleFocus);
  document.addEventListener("visibilitychange", handleFocus);

  return () => {
    focusListenerInitialized = false;
    window.removeEventListener("focus", handleFocus);
    document.removeEventListener("visibilitychange", handleFocus);
  };
}

export interface TaskNotifyOptions {
  title: string;
  body: string;
  /** Send macOS banner even if GitMerged window is focused (e.g. minimized background task). */
  notifyWhenFocused?: boolean;
}

export function notifyTaskComplete({
  title,
  body,
  notifyWhenFocused = false,
}: TaskNotifyOptions): void {
  const isBackground = !document.hasFocus() || document.visibilityState !== "visible";
  if (!isBackground && !notifyWhenFocused) {
    return;
  }

  let badgeCount: number | null = null;
  if (isBackground) {
    unreadDockCount += 1;
    badgeCount = unreadDockCount;
  }

  void invoke("notify_task_complete_cmd", {
    title,
    body,
    badgeCount,
    bounce: isBackground,
  }).catch(() => {});
}
