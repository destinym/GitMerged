import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  History,
  RotateCcw,
} from "lucide-react";
import { useI18n } from "../i18n";
import { storeGet, storeSet } from "../store";

export type FileViewMode = "tree" | "flat";

const FILE_VIEW_MODE_KEY = "gitmerged.fileViewMode";

export function loadFileViewMode(): FileViewMode {
  try {
    const raw = storeGet(FILE_VIEW_MODE_KEY);
    if (raw === "tree" || raw === "flat") return raw;
  } catch {
    // ignore
  }
  return "tree";
}

export function saveFileViewMode(mode: FileViewMode) {
  try {
    storeSet(FILE_VIEW_MODE_KEY, mode);
  } catch {
    // ignore
  }
}

export interface FileListItem {
  path: string;
  status: string;
  oldPath?: string | null;
}

interface FolderNode<T extends FileListItem> {
  type: "folder";
  key: string;
  name: string;
  children: Array<FolderNode<T> | LeafNode<T>>;
  fileCount: number;
}

interface LeafNode<T extends FileListItem> {
  type: "file";
  name: string;
  item: T;
}

function splitFilePath(path: string): { fileName: string; dirPath: string } {
  const idx = path.lastIndexOf("/");
  if (idx === -1) return { fileName: path, dirPath: "" };
  return {
    fileName: path.slice(idx + 1),
    dirPath: path.slice(0, idx),
  };
}

function buildCompactTree<T extends FileListItem>(items: T[]): Array<FolderNode<T> | LeafNode<T>> {
  const root: Array<FolderNode<T> | LeafNode<T>> = [];

  for (const item of items) {
    const parts = item.path.split("/").filter(Boolean);
    if (parts.length === 0) continue;
    let list = root;
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      const isLeaf = i === parts.length - 1;
      if (isLeaf) {
        list.push({ type: "file", name: seg, item });
      } else {
        acc = acc ? `${acc}/${seg}` : seg;
        let folder = list.find(
          (n): n is FolderNode<T> => n.type === "folder" && n.name === seg
        );
        if (!folder) {
          folder = {
            type: "folder",
            key: acc,
            name: seg,
            children: [],
            fileCount: 0,
          };
          list.push(folder);
        }
        folder.fileCount += 1;
        list = folder.children;
      }
    }
  }

  // JetBrains-style compact middle directories (a/b/c when each has a single folder child)
  const compact = (
    nodes: Array<FolderNode<T> | LeafNode<T>>
  ): Array<FolderNode<T> | LeafNode<T>> => {
    const mapped = nodes.map((n) => {
      if (n.type === "file") return n;
      let cur: FolderNode<T> = { ...n, children: compact(n.children) };
      while (cur.children.length === 1 && cur.children[0].type === "folder") {
        const only = cur.children[0];
        cur = {
          type: "folder",
          key: only.key,
          name: `${cur.name}/${only.name}`,
          children: only.children,
          fileCount: only.fileCount,
        };
      }
      return cur;
    });
    return mapped.sort((a, b) => {
      if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  };

  return compact(root);
}

interface FileChangeListProps<T extends FileListItem> {
  items: T[];
  mode: FileViewMode;
  selectedPath: string | null;
  onSelect: (item: T) => void;
  onShowHistory?: (path: string) => void;
  // Optional checkbox + discard support (used by CommitView)
  checkedPaths?: Set<string>;
  onToggleCheck?: (path: string) => void;
  onDiscard?: (item: T) => void;
  disabled?: boolean;
}

export function FileChangeList<T extends FileListItem>({
  items,
  mode,
  selectedPath,
  onSelect,
  onShowHistory,
  checkedPaths,
  onToggleCheck,
  onDiscard,
  disabled = false,
}: FileChangeListProps<T>) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const tree = useMemo(() => (mode === "tree" ? buildCompactTree(items) : []), [items, mode]);

  const toggleFolder = (key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderFileRow = (item: T, displayName: string, dirHint: string, depth: number) => {
    const isSelected = selectedPath === item.path;
    const hasCheck = Boolean(checkedPaths && onToggleCheck);
    const checked = checkedPaths?.has(item.path) ?? false;

    return (
      <div
        key={`${item.status}:${item.path}`}
        className={`fcl-row ${isSelected ? "active" : ""}`}
        style={depth > 0 ? { paddingLeft: `${depth * 14 + 6}px` } : undefined}
        onClick={() => onSelect(item)}
        title={item.path}
      >
        {hasCheck && (
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            onClick={(e) => e.stopPropagation()}
            onChange={() => onToggleCheck?.(item.path)}
          />
        )}
        <span className={`file-status status-${item.status}`}>{item.status}</span>
        <FileCode2 size={12} className="muted-icon fcl-icon" />
        <span className="fcl-name-wrap">
          <span className="fcl-filename">{displayName}</span>
          {dirHint && <span className="fcl-dir">{dirHint}</span>}
        </span>
        <span className="fcl-actions" onClick={(e) => e.stopPropagation()}>
          {onShowHistory && (
            <button
              className="fcl-action-btn"
              onClick={() => onShowHistory(item.path)}
              title={t("files.history")}
            >
              <History size={11} />
            </button>
          )}
          {onDiscard && (
            <button
              className="fcl-action-btn danger"
              disabled={disabled}
              onClick={() => onDiscard(item)}
              title={t("commit.discardHint")}
            >
              <RotateCcw size={11} />
            </button>
          )}
        </span>
      </div>
    );
  };

  if (mode === "flat") {
    return (
      <div className="fcl-list">
        {items.map((item) => {
          const { fileName, dirPath } = splitFilePath(item.path);
          return renderFileRow(item, fileName, dirPath, 0);
        })}
      </div>
    );
  }

  const renderNodes = (nodes: Array<FolderNode<T> | LeafNode<T>>, depth: number) =>
    nodes.map((node) => {
      if (node.type === "folder") {
        const isClosed = Boolean(collapsed[node.key]);
        return (
          <div key={node.key} className="fcl-folder-group">
            <button
              className="fcl-folder-row"
              style={{ paddingLeft: `${depth * 14 + 4}px` }}
              onClick={() => toggleFolder(node.key)}
              title={node.key}
            >
              {isClosed ? (
                <ChevronRight size={12} className="tree-chevron" />
              ) : (
                <ChevronDown size={12} className="tree-chevron" />
              )}
              {isClosed ? (
                <Folder size={12} className="tree-folder-icon" />
              ) : (
                <FolderOpen size={12} className="tree-folder-icon" />
              )}
              <span className="fcl-folder-name">{node.name}</span>
              <span className="tree-count">{node.fileCount}</span>
            </button>
            {!isClosed && renderNodes(node.children, depth + 1)}
          </div>
        );
      }
      return renderFileRow(node.item, node.name, "", depth);
    });

  return <div className="fcl-list">{renderNodes(tree, 0)}</div>;
}
