export type HunkKind = "oursOnly" | "theirsOnly" | "bothSame" | "conflict";

export interface MergeHunk {
  id: number;
  kind: HunkKind;
  baseStart: number;
  baseEnd: number;
  oursStart: number;
  oursEnd: number;
  theirsStart: number;
  theirsEnd: number;
  baseText: string;
  oursText: string;
  theirsText: string;
}

export interface ThreeWayMergeData {
  filePath: string;
  base: string;
  ours: string;
  theirs: string;
  hunks: MergeHunk[];
}

export interface DiffRange {
  startLine: number;
  endLine: number;
  kind: "added" | "deleted" | "modified";
}

export interface InlineSpan {
  line: number;
  fromCol: number;
  toCol: number;
  kind: "added" | "deleted";
}

export interface TwoWayDiffData {
  filePath: string;
  leftLabel: string;
  rightLabel: string;
  leftContent: string;
  rightContent: string;
  leftRanges: DiffRange[];
  rightRanges: DiffRange[];
  leftInline: InlineSpan[];
  rightInline: InlineSpan[];
}

export interface ConflictFileEntry {
  path: string;
  status: string;
}

export interface BranchEntry {
  name: string;
  isRemote: boolean;
  isCurrent: boolean;
  commitHash: string;
  commitDate: string;
  subject: string;
  aheadCount: number;
  behindCount: number;
}

export interface RepoInfo {
  path: string;
  branch: string;
  isMerging: boolean;
  isRebasing: boolean;
  changesCount: number;
  aheadCount: number;
  behindCount: number;
  stashesCount: number;
  tagsCount: number;
  conflicts: ConflictFileEntry[];
  branches: BranchEntry[];
}

export interface StashEntry {
  index: number;
  reference: string;
  message: string;
  date: string;
}

export interface TagEntry {
  name: string;
  commitHash: string;
  date: string;
  subject: string;
}

export type RebaseAction = "pick" | "reword" | "squash" | "fixup" | "drop";

export interface RebasePlanItem {
  hash: string;
  action: RebaseAction;
  newMessage?: string | null;
}

export interface WorkingChangeEntry {
  path: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
}

export interface CommitResult {
  message: string;
  repo: RepoInfo;
}

export interface CommitEntry {
  hash: string;
  shortHash: string;
  parents: string[];
  refs: string[];
  subject: string;
  author: string;
  date: string;
}

export interface ChangedFile {
  path: string;
  oldPath?: string | null;
  status: string;
}

export interface BranchCompareData {
  currentBranch: string;
  targetBranch: string;
  incomingCommits: CommitEntry[];
  outgoingCommits: CommitEntry[];
  changedFiles: ChangedFile[];
}

export interface MergeResult {
  status: "merged" | "up_to_date" | "conflicts";
  message: string;
  repo: RepoInfo;
}

export type HunkChoice =
  | "unresolved"
  | "ours"
  | "theirs"
  | "bothOursFirst"
  | "bothTheirsFirst"
  | "base";
