import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { GitCommitHorizontal, Search, FileCode2, RefreshCw } from "lucide-react";
import type { BranchEntry, ChangedFile, CommitEntry, TwoWayDiffData } from "../types";
import { DiffViewer } from "./DiffViewer";
import { useI18n } from "../i18n";

interface GitLogViewProps {
  repoPath: string;
  branches: BranchEntry[];
  refreshToken: number;
}

const LANE_COLORS = ["#3574f0", "#499c54", "#9b6dff", "#e5a54b", "#e05561", "#38b2ac"];

interface GraphRow {
  lane: number;
  color: string;
  activeLanes: number[];
  maxLane: number;
}

function computeGraphRows(commits: CommitEntry[]): GraphRow[] {
  const lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];

  for (const c of commits) {
    let lane = lanes.indexOf(c.hash);
    if (lane === -1) {
      const emptySlot = lanes.indexOf(null);
      if (emptySlot !== -1) {
        lane = emptySlot;
        lanes[lane] = c.hash;
      } else {
        lane = lanes.length;
        lanes.push(c.hash);
      }
    }

    const activeLanes: number[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] !== null) activeLanes.push(i);
    }

    // Replace current commit slot with first parent; add extra parents to other lanes
    if (c.parents.length === 0) {
      lanes[lane] = null;
    } else {
      lanes[lane] = c.parents[0];
      for (let p = 1; p < c.parents.length; p++) {
        const parentHash = c.parents[p];
        if (!lanes.includes(parentHash)) {
          const emptySlot = lanes.indexOf(null);
          if (emptySlot !== -1) {
            lanes[emptySlot] = parentHash;
          } else if (lanes.length < 8) {
            lanes.push(parentHash);
          }
        }
      }
    }

    // Deduplicate same hash across lanes
    const seen = new Set<string>();
    for (let i = 0; i < lanes.length; i++) {
      const h = lanes[i];
      if (!h) continue;
      if (seen.has(h)) {
        lanes[i] = null;
      } else {
        seen.add(h);
      }
    }

    rows.push({
      lane,
      color: LANE_COLORS[lane % LANE_COLORS.length],
      activeLanes,
      maxLane: Math.max(lane, ...activeLanes, 0),
    });
  }

  return rows;
}

function classifyRef(refText: string): "head" | "remote" | "tag" | "local" {
  if (refText.startsWith("HEAD ->") || refText === "HEAD") return "head";
  if (refText.startsWith("tag:")) return "tag";
  if (refText.includes("/")) return "remote";
  return "local";
}

export function GitLogView({ repoPath, branches, refreshToken }: GitLogViewProps) {
  const { t } = useI18n();
  const [branchFilter, setBranchFilter] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [commits, setCommits] = useState<CommitEntry[]>([]);
  const [loadingLog, setLoadingLog] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);

  const [selectedCommit, setSelectedCommit] = useState<CommitEntry | null>(null);
  const [files, setFiles] = useState<ChangedFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [selectedFile, setSelectedFile] = useState<ChangedFile | null>(null);
  const [diffData, setDiffData] = useState<TwoWayDiffData | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  const loadLog = async () => {
    setLoadingLog(true);
    setLogError(null);
    try {
      const list = await invoke<CommitEntry[]>("git_log", {
        repoPath,
        branch: branchFilter || null,
        limit: 250,
      });
      setCommits(list);
      if (list.length > 0) {
        setSelectedCommit((prev) =>
          prev && list.some((c) => c.hash === prev.hash) ? prev : list[0]
        );
      } else {
        setSelectedCommit(null);
      }
    } catch (e) {
      setLogError(String(e));
    } finally {
      setLoadingLog(false);
    }
  };

  useEffect(() => {
    void loadLog();
  }, [repoPath, branchFilter, refreshToken]);

  useEffect(() => {
    if (!selectedCommit) {
      setFiles([]);
      setSelectedFile(null);
      setDiffData(null);
      return;
    }

    let cancelled = false;
    setLoadingFiles(true);
    setFiles([]);
    setSelectedFile(null);
    setDiffData(null);

    invoke<ChangedFile[]>("commit_files", {
      repoPath,
      commitHash: selectedCommit.hash,
    })
      .then((list) => {
        if (cancelled) return;
        setFiles(list);
        if (list.length > 0) {
          setSelectedFile(list[0]);
        }
      })
      .catch((e) => {
        if (!cancelled) setLogError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoadingFiles(false);
      });

    return () => {
      cancelled = true;
    };
  }, [repoPath, selectedCommit]);

  useEffect(() => {
    if (!selectedCommit || !selectedFile) {
      setDiffData(null);
      return;
    }

    let cancelled = false;
    setLoadingDiff(true);

    invoke<TwoWayDiffData>("commit_file_diff", {
      repoPath,
      commitHash: selectedCommit.hash,
      filePath: selectedFile.path,
      oldPath: selectedFile.oldPath ?? null,
    })
      .then((data) => {
        if (!cancelled) setDiffData(data);
      })
      .catch((e) => {
        if (!cancelled) setLogError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoadingDiff(false);
      });

    return () => {
      cancelled = true;
    };
  }, [repoPath, selectedCommit, selectedFile]);

  const filteredCommits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return commits;
    return commits.filter(
      (c) =>
        c.subject.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q) ||
        c.shortHash.toLowerCase().includes(q) ||
        c.refs.some((r) => r.toLowerCase().includes(q))
    );
  }, [commits, searchQuery]);

  const graphRows = useMemo(() => computeGraphRows(filteredCommits), [filteredCommits]);

  return (
    <div className="log-workspace">
      <div className="view-toolbar">
        <div className="toolbar-left">
          <GitCommitHorizontal size={15} />
          <span className="view-title">{t("log.title")}</span>
          <select
            className="select-input"
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
          >
            <option value="">{t("log.allBranches")}</option>
            {branches.map((b) => (
              <option key={b.name} value={b.name}>
                {b.isRemote ? t("log.remotePrefix", { name: b.name }) : b.name}
              </option>
            ))}
          </select>
          <div className="search-box">
            <Search size={13} />
            <input
              type="text"
              placeholder={t("log.filterPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>
        <div className="toolbar-actions">
          <span className="muted-meta">
            {t("log.commitCount", { count: filteredCommits.length })}
          </span>
          <button className="btn btn-sm" onClick={loadLog} disabled={loadingLog}>
            <RefreshCw size={12} /> {t("log.reload")}
          </button>
        </div>
      </div>

      {logError && <div className="inline-error">{logError}</div>}

      <div className="log-split">
        <div className="commit-list-pane">
          {loadingLog && commits.length === 0 ? (
            <div className="empty-state">{t("log.loading")}</div>
          ) : filteredCommits.length === 0 ? (
            <div className="empty-state">{t("log.empty")}</div>
          ) : (
            <div className="commit-table">
              {filteredCommits.map((c, idx) => {
                const g = graphRows[idx];
                const svgWidth = Math.max(24, (Math.min(g.maxLane, 6) + 1) * 14 + 10);
                const isSelected = selectedCommit?.hash === c.hash;
                return (
                  <button
                    key={c.hash}
                    className={`commit-row ${isSelected ? "active" : ""}`}
                    onClick={() => setSelectedCommit(c)}
                  >
                    <svg className="commit-graph" width={svgWidth} height={28}>
                      {g.activeLanes.map((ln) => (
                        <line
                          key={ln}
                          x1={ln * 14 + 10}
                          y1={0}
                          x2={ln * 14 + 10}
                          y2={28}
                          stroke={LANE_COLORS[ln % LANE_COLORS.length]}
                          strokeWidth={1.6}
                          strokeOpacity={0.55}
                        />
                      ))}
                      <circle
                        cx={g.lane * 14 + 10}
                        cy={14}
                        r={3.8}
                        fill={g.color}
                        stroke="#1e1f22"
                        strokeWidth={1.5}
                      />
                    </svg>
                    <div className="commit-main">
                      {c.refs.map((r) => (
                        <span key={r} className={`ref-pill ref-${classifyRef(r)}`}>
                          {r}
                        </span>
                      ))}
                      <span className="commit-subject">{c.subject}</span>
                    </div>
                    <span className="commit-author">{c.author}</span>
                    <span className="commit-hash">{c.shortHash}</span>
                    <span className="commit-date">{c.date}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="commit-detail-pane">
          <div className="changed-files-column">
            <div className="pane-header">
              {t("log.changedFiles")} {selectedCommit ? `(${files.length})` : ""}
            </div>
            {selectedCommit && (
              <div className="commit-summary-card">
                <div className="commit-summary-title">{selectedCommit.subject}</div>
                <div className="commit-summary-meta">
                  <code>{selectedCommit.shortHash}</code> · {selectedCommit.author} ·{" "}
                  {selectedCommit.date}
                </div>
              </div>
            )}
            <div className="file-list-scroll">
              {loadingFiles ? (
                <div className="empty-hint">{t("log.loadingFiles")}</div>
              ) : files.length === 0 ? (
                <div className="empty-hint">{t("log.noFileChanges")}</div>
              ) : (
                files.map((f) => (
                  <button
                    key={`${f.status}:${f.path}`}
                    className={`changed-file-item ${
                      selectedFile?.path === f.path ? "active" : ""
                    }`}
                    onClick={() => setSelectedFile(f)}
                    title={f.path}
                  >
                    <span className={`file-status status-${f.status}`}>{f.status}</span>
                    <FileCode2 size={12} className="muted-icon" />
                    <span className="conflict-path">{f.path}</span>
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="commit-diff-column">
            <DiffViewer
              diff={diffData}
              loading={loadingDiff}
              emptyText={t("log.selectFileDiff")}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
