import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Folder, FolderOpen, GitBranch, Tag } from "lucide-react";
import type { BranchEntry } from "../types";
import { useI18n } from "../i18n";

export interface FolderNode {
  type: "folder";
  key: string;
  name: string;
  children: TreeNode[];
  branchCount: number;
}

export interface BranchLeafNode {
  type: "branch";
  name: string;
  branch: BranchEntry;
}

export type TreeNode = FolderNode | BranchLeafNode;

interface BranchTreeProps {
  branches: BranchEntry[];
  searchQuery: string;
  activeCompareBranch: string | null;
  menuBranchName: string | null;
  onOpenBranchMenu: (
    branch: BranchEntry,
    anchor: { x: number; y: number }
  ) => void;
}

function insertPath(
  rootChildren: TreeNode[],
  segments: string[],
  branch: BranchEntry,
  keyPrefix: string
) {
  let currentList = rootChildren;
  let pathAcc = keyPrefix;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const isLeaf = i === segments.length - 1;

    if (isLeaf) {
      currentList.push({
        type: "branch",
        name: seg,
        branch,
      });
    } else {
      pathAcc = `${pathAcc}/${seg}`;
      let folder = currentList.find(
        (n): n is FolderNode => n.type === "folder" && n.name === seg
      );
      if (!folder) {
        folder = {
          type: "folder",
          key: pathAcc,
          name: seg,
          children: [],
          branchCount: 0,
        };
        currentList.push(folder);
      }
      folder.branchCount += 1;
      currentList = folder.children;
    }
  }
}

function isMainBranch(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === "master" || lower === "main";
}

function sortTreeNodes(nodes: TreeNode[]): TreeNode[] {
  const sorted = nodes.map((n) =>
    n.type === "folder" ? { ...n, children: sortTreeNodes(n.children) } : n
  );

  // Preserve git's -committerdate order among sibling branches,
  // while elevating master/main and the release/ folder to the top.
  return sorted.sort((a, b) => {
    const rank = (n: TreeNode): number => {
      if (n.type === "branch" && isMainBranch(n.name)) return 0;
      if (n.type === "folder" && n.name.toLowerCase() === "release") return 1;
      if (n.type === "branch") return 2;
      return 3;
    };
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (a.type === "folder" && b.type === "folder") {
      return a.name.localeCompare(b.name);
    }
    return 0; // keep committerdate desc order for sibling branches
  });
}

export function buildBranchTree(branches: BranchEntry[], keyPrefix: string): TreeNode[] {
  const root: TreeNode[] = [];
  for (const b of branches) {
    const segments = b.name.split("/").filter(Boolean);
    if (segments.length === 0) continue;
    insertPath(root, segments, b, keyPrefix);
  }
  return sortTreeNodes(root);
}

function isDefaultExpanded(key: string): boolean {
  // Expand Local, Remote, origin, and release folders by default
  if (key === "section:local" || key === "section:remote") return true;
  if (key === "remote/origin") return true;
  if (key.endsWith("/release")) return true;
  return false;
}

export function BranchTree({
  branches,
  searchQuery,
  activeCompareBranch,
  menuBranchName,
  onOpenBranchMenu,
}: BranchTreeProps) {
  const { t } = useI18n();
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const searching = searchQuery.trim().length > 0;

  const { localTree, remoteTree, localCount, remoteCount } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? branches.filter((b) => b.name.toLowerCase().includes(q))
      : branches;

    const locals = filtered.filter((b) => !b.isRemote);
    const remotes = filtered.filter((b) => b.isRemote);

    return {
      localTree: buildBranchTree(locals, "local"),
      remoteTree: buildBranchTree(remotes, "remote"),
      localCount: locals.length,
      remoteCount: remotes.length,
    };
  }, [branches, searchQuery]);

  const isExpanded = (key: string): boolean => {
    if (searching) return true;
    if (key in expandedOverrides) return expandedOverrides[key];
    return isDefaultExpanded(key);
  };

  const toggleFolder = (key: string) => {
    setExpandedOverrides((prev) => ({
      ...prev,
      [key]: !(key in prev ? prev[key] : isDefaultExpanded(key)),
    }));
  };

  const renderNodes = (nodes: TreeNode[], depth: number) =>
    nodes.map((node) => {
      if (node.type === "folder") {
        const open = isExpanded(node.key);
        return (
          <div key={node.key} className="tree-folder-group">
            <button
              className="tree-row tree-folder-row"
              style={{ paddingLeft: `${depth * 14 + 6}px` }}
              onClick={() => toggleFolder(node.key)}
            >
              {open ? (
                <ChevronDown size={12} className="tree-chevron" />
              ) : (
                <ChevronRight size={12} className="tree-chevron" />
              )}
              {open ? (
                <FolderOpen size={13} className="tree-folder-icon" />
              ) : (
                <Folder size={13} className="tree-folder-icon" />
              )}
              <span className="tree-label">{node.name}</span>
              <span className="tree-count">{node.branchCount}</span>
            </button>
            {open && <div className="tree-children">{renderNodes(node.children, depth + 1)}</div>}
          </div>
        );
      }

      const b = node.branch;
      const isSelected = activeCompareBranch === b.name || menuBranchName === b.name;
      const isMain = isMainBranch(node.name);
      const showTrack = !b.isRemote && (b.behindCount > 0 || b.aheadCount > 0);
      const trackParts: string[] = [];
      if (!b.isRemote && b.behindCount > 0) {
        trackParts.push(t("branch.behindHint", { count: b.behindCount }));
      }
      if (!b.isRemote && b.aheadCount > 0) {
        trackParts.push(t("branch.aheadHint", { count: b.aheadCount }));
      }
      const trackTitle = trackParts.length > 0 ? `\n${trackParts.join(" · ")}` : "";

      return (
        <button
          key={b.name}
          className={`tree-row tree-branch-row ${isSelected ? "active" : ""} ${
            isMain ? "is-main" : ""
          } ${b.isCurrent ? "is-current" : ""}`}
          style={{ paddingLeft: `${depth * 14 + 20}px` }}
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            onOpenBranchMenu(b, { x: rect.right + 6, y: rect.top });
          }}
          title={`${b.name} (${b.commitHash}) · ${b.commitDate}\n${b.subject}${trackTitle}`}
        >
          {b.isCurrent ? (
            <Tag size={12} className="tree-head-icon" />
          ) : (
            <GitBranch size={12} className="tree-branch-icon" />
          )}
          <span className="tree-label">{node.name}</span>
          {showTrack && (
            <span className="branch-track-badges">
              {b.behindCount > 0 && (
                <span className="branch-track-badge branch-behind-badge">
                  ↓{b.behindCount}
                </span>
              )}
              {b.aheadCount > 0 && (
                <span className="branch-track-badge branch-ahead-badge">
                  ↑{b.aheadCount}
                </span>
              )}
            </span>
          )}
          {b.isCurrent && <span className="current-pill">HEAD</span>}
          <ChevronRight size={12} className="tree-action-arrow" />
        </button>
      );
    });

  const localOpen = isExpanded("section:local");
  const remoteOpen = isExpanded("section:remote");

  return (
    <div className="branch-tree" onContextMenu={(e) => e.preventDefault()}>
      <div className="tree-section">
        <button
          className="tree-row tree-section-row"
          onClick={() => toggleFolder("section:local")}
        >
          {localOpen ? (
            <ChevronDown size={12} className="tree-chevron" />
          ) : (
            <ChevronRight size={12} className="tree-chevron" />
          )}
          <span className="tree-section-title">{t("tree.local")}</span>
          <span className="tree-count">{localCount}</span>
        </button>
        {localOpen && (
          <div className="tree-children">
            {localTree.length > 0 ? (
              renderNodes(localTree, 1)
            ) : (
              <div className="empty-hint">{t("tree.noLocal")}</div>
            )}
          </div>
        )}
      </div>

      <div className="tree-section">
        <button
          className="tree-row tree-section-row"
          onClick={() => toggleFolder("section:remote")}
        >
          {remoteOpen ? (
            <ChevronDown size={12} className="tree-chevron" />
          ) : (
            <ChevronRight size={12} className="tree-chevron" />
          )}
          <span className="tree-section-title">{t("tree.remote")}</span>
          <span className="tree-count">{remoteCount}</span>
        </button>
        {remoteOpen && (
          <div className="tree-children">
            {remoteTree.length > 0 ? (
              renderNodes(remoteTree, 1)
            ) : (
              <div className="empty-hint">{t("tree.noRemote")}</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
