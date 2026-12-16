import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  ExternalLink,
  Menu,
  Moon,
  PanelLeft,
  RefreshCw,
  Settings,
  Sun,
} from "lucide-react";
import type { Locale } from "../i18n";

interface WindowsTitleBarProps {
  theme: "dark" | "light";
  locale: Locale;
  repoName?: string;
  branch?: string;
  onOpenSettings: () => void;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
  onSetLocale: (locale: Locale) => void;
  onCheckUpdate: () => void;
}

export function WindowsTitleBar({
  theme,
  locale,
  repoName,
  branch,
  onOpenSettings,
  onToggleSidebar,
  onToggleTheme,
  onSetLocale,
  onCheckUpdate,
}: WindowsTitleBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const menuAnchorRef = useRef<HTMLDivElement>(null);
  const isZh = locale === "zh-CN";

  useEffect(() => {
    const win = getCurrentWindow();
    let mounted = true;
    void win.isMaximized().then((v) => {
      if (mounted) setIsMaximized(v);
    });

    let unlisten: (() => void) | undefined;
    void win
      .onResized(() => {
        void win.isMaximized().then((v) => {
          if (mounted) setIsMaximized(v);
        });
      })
      .then((fn) => {
        if (mounted) {
          unlisten = fn;
        } else {
          fn();
        }
      });

    return () => {
      mounted = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        menuAnchorRef.current &&
        !menuAnchorRef.current.contains(e.target as Node)
      ) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const handleMinimize = () => {
    void getCurrentWindow().minimize();
  };

  const handleToggleMaximize = () => {
    void getCurrentWindow().toggleMaximize();
  };

  const handleClose = () => {
    void getCurrentWindow().close();
  };

  const handleDragMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (e.detail === 2) {
      handleToggleMaximize();
      return;
    }
    void getCurrentWindow().startDragging();
  };

  const runAction = (fn: () => void) => {
    setMenuOpen(false);
    fn();
  };

  return (
    <header className="win-titlebar">
      <div className="win-titlebar-left">
        <div
          className="win-titlebar-brand"
          data-tauri-drag-region
          onMouseDown={handleDragMouseDown}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 1024 1024"
            aria-hidden="true"
            className="win-titlebar-logo"
          >
            <rect
              x="48"
              y="48"
              width="928"
              height="928"
              rx="210"
              fill="#1e2027"
              stroke="#3d424d"
              strokeWidth="36"
            />
            <path
              d="M 320 300 C 320 450, 512 425, 512 550"
              fill="none"
              stroke="#5b9cff"
              strokeWidth="74"
              strokeLinecap="round"
            />
            <path
              d="M 704 300 C 704 450, 512 425, 512 550"
              fill="none"
              stroke="#5dd677"
              strokeWidth="74"
              strokeLinecap="round"
            />
            <path
              d="M 512 520 L 512 730"
              fill="none"
              stroke="#a87dff"
              strokeWidth="74"
              strokeLinecap="round"
            />
            <circle cx="320" cy="300" r="88" fill="#5b9cff" />
            <circle cx="320" cy="300" r="38" fill="#1e2027" />
            <circle cx="704" cy="300" r="88" fill="#5dd677" />
            <circle cx="704" cy="300" r="38" fill="#1e2027" />
            <circle cx="512" cy="730" r="94" fill="#a87dff" />
            <circle cx="512" cy="730" r="40" fill="#1e2027" />
          </svg>
          <span className="win-titlebar-appname">GitMerged</span>
        </div>

        <div className="win-menu-anchor" ref={menuAnchorRef}>
          <button
            type="button"
            className={`win-menu-icon-btn ${menuOpen ? "open" : ""}`}
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-label={isZh ? "应用菜单" : "Menu"}
            title={isZh ? "应用菜单" : "Menu"}
          >
            <Menu size={14} />
          </button>
          {menuOpen && (
            <div className="win-menu-dropdown" role="menu">
              <button
                type="button"
                className="win-menu-item"
                role="menuitem"
                onClick={() => runAction(onOpenSettings)}
              >
                <Settings size={13} className="win-menu-item-icon" />
                <span className="win-menu-item-label">
                  {isZh ? "AI 与模板设置..." : "AI & Templates Settings..."}
                </span>
                <span className="win-menu-item-shortcut">Ctrl+,</span>
              </button>
              <button
                type="button"
                className="win-menu-item"
                role="menuitem"
                onClick={() => runAction(onToggleSidebar)}
              >
                <PanelLeft size={13} className="win-menu-item-icon" />
                <span className="win-menu-item-label">
                  {isZh ? "切换侧边栏" : "Toggle Sidebar"}
                </span>
                <span className="win-menu-item-shortcut">Ctrl+B</span>
              </button>
              <button
                type="button"
                className="win-menu-item"
                role="menuitem"
                onClick={() => runAction(onToggleTheme)}
              >
                {theme === "dark" ? (
                  <Sun size={13} className="win-menu-item-icon" />
                ) : (
                  <Moon size={13} className="win-menu-item-icon" />
                )}
                <span className="win-menu-item-label">
                  {theme === "dark"
                    ? isZh
                      ? "切换浅色主题"
                      : "Switch to Light Theme"
                    : isZh
                      ? "切换深色主题"
                      : "Switch to Dark Theme"}
                </span>
              </button>
              <div className="win-menu-sep" />
              <div className="win-menu-section-title">
                {isZh ? "语言 / Language" : "Language / 语言"}
              </div>
              <button
                type="button"
                className="win-menu-item"
                role="menuitemradio"
                aria-checked={locale === "zh-CN"}
                onClick={() => runAction(() => onSetLocale("zh-CN"))}
              >
                <span className="win-menu-item-icon">
                  {locale === "zh-CN" && <Check size={13} />}
                </span>
                <span className="win-menu-item-label">中文 (简体)</span>
              </button>
              <button
                type="button"
                className="win-menu-item"
                role="menuitemradio"
                aria-checked={locale === "en"}
                onClick={() => runAction(() => onSetLocale("en"))}
              >
                <span className="win-menu-item-icon">
                  {locale === "en" && <Check size={13} />}
                </span>
                <span className="win-menu-item-label">English</span>
              </button>
              <div className="win-menu-sep" />
              <button
                type="button"
                className="win-menu-item"
                role="menuitem"
                onClick={() => runAction(onCheckUpdate)}
              >
                <RefreshCw size={13} className="win-menu-item-icon" />
                <span className="win-menu-item-label">
                  {isZh ? "检查更新..." : "Check for Updates..."}
                </span>
              </button>
              <button
                type="button"
                className="win-menu-item"
                role="menuitem"
                onClick={() =>
                  runAction(() => {
                    void invoke("open_external_url_cmd", {
                      url: "https://github.com/destinym/gitmerged",
                    });
                  })
                }
              >
                <ExternalLink size={13} className="win-menu-item-icon" />
                <span className="win-menu-item-label">
                  GitHub / {isZh ? "反馈与支持" : "Support & Community"}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      <div
        className="win-titlebar-drag"
        data-tauri-drag-region
        onMouseDown={handleDragMouseDown}
      >
        {repoName && (
          <span className="win-titlebar-context">
            <span className="win-titlebar-repo">{repoName}</span>
            {branch && (
              <>
                <span className="win-titlebar-sep">/</span>
                <span className="win-titlebar-branch">{branch}</span>
              </>
            )}
          </span>
        )}
      </div>

      <div className="win-window-controls">
        <button
          type="button"
          className="win-ctrl-btn"
          onClick={handleMinimize}
          aria-label={isZh ? "最小化" : "Minimize"}
          title={isZh ? "最小化" : "Minimize"}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path
              d="M1 5.5H9"
              stroke="currentColor"
              strokeWidth="1.1"
              strokeLinecap="round"
            />
          </svg>
        </button>
        <button
          type="button"
          className="win-ctrl-btn"
          onClick={handleToggleMaximize}
          aria-label={
            isMaximized
              ? isZh
                ? "还原"
                : "Restore"
              : isZh
                ? "最大化"
                : "Maximize"
          }
          title={
            isMaximized
              ? isZh
                ? "还原"
                : "Restore"
              : isZh
                ? "最大化"
                : "Maximize"
          }
        >
          {isMaximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path
                d="M3 2.5V1.5H8.5V7H7.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.05"
              />
              <rect
                x="1.5"
                y="3"
                width="5.5"
                height="5.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.05"
              />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <rect
                x="1.5"
                y="1.5"
                width="7"
                height="7"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.05"
              />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="win-ctrl-btn win-ctrl-close"
          onClick={handleClose}
          aria-label={isZh ? "关闭" : "Close"}
          title={isZh ? "关闭" : "Close"}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path
              d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5"
              stroke="currentColor"
              strokeWidth="1.15"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
    </header>
  );
}
