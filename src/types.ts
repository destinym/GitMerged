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

export interface DiffChange {
  leftStart: number;
  leftEnd: number;
  rightStart: number;
  rightEnd: number;
  kind: "added" | "deleted" | "modified";
}

export interface LargeDiffLine {
  kind: "context" | "added" | "deleted";
  leftLine?: number | null;
  rightLine?: number | null;
  text: string;
  truncated?: boolean;
}

export interface LargeDiffHunk {
  header: string;
  leftStart: number;
  rightStart: number;
  lines: LargeDiffLine[];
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
  changes: DiffChange[];
  isBinary?: boolean;
  isImage?: boolean;
  leftImageDataUrl?: string | null;
  rightImageDataUrl?: string | null;
  isLargeFile?: boolean;
  isLockFile?: boolean;
  leftSize?: number;
  rightSize?: number;
  addedLines?: number;
  deletedLines?: number;
  totalHunks?: number;
  hunksTruncated?: boolean;
  largeHunks?: LargeDiffHunk[];
}

export interface BlameLine {
  line: number;
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  summary: string;
}

export interface ReflogEntry {
  hash: string;
  shortHash: string;
  selector: string;
  subject: string;
  date: string;
}

export interface WorktreeEntry {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
  isCurrent: boolean;
  prunable: boolean;
}

export type AiProvider = "openai" | "anthropic" | "cli";

export type AiReasoningEffort = "none" | "low" | "medium" | "high" | "default";

export interface AiCommitConfig {
  provider: AiProvider;
  baseUrl: string;
  apiKey: string;
  model: string;
  cliCommand: string;
  language: "zh" | "en";
  customPrompt: string;
  /** Local CLI timeout in seconds (10-1800, default 600). */
  cliTimeoutSecs?: number;
  /** Reasoning effort for OpenAI-compatible reasoning models (default: "low"). */
  reasoningEffort?: AiReasoningEffort;
}

export interface AiProfile {
  id: string;
  name: string;
  config: AiCommitConfig;
  enabledSkills: string[];
}

export interface AiCommitGenResult {
  status: "ready" | "needs_input";
  message: string;
  question: string;
  options: string[];
  linkFormat?: string;
  closeFormat?: string;
}

export interface CommitTemplate {
  id: string;
  name: string;
  content: string;
}

export interface SkillEntry {
  name: string;
  description: string;
  path: string;
  source: string;
}

export interface SkillPrSubmitResult {
  output: string;
  prUrl: string | null;
}

export interface PrSyncStatus {
  currentBranch: string;
  targetBranch: string;
  currentBehindUpstream: number;
  currentRemoteHasNewer: boolean;
  targetBehindRemote: number;
  targetRemoteHasNewer: boolean;
  currentBehindTarget: number;
  needsUpdate: boolean;
  remoteName?: string | null;
  targetRemoteBranch?: string | null;
}

export interface AiConflictResolution {
  resolvedCode: string;
  explanation: string;
}

export interface AiConflictHunkInput {
  id: number;
  baseText: string;
  oursText: string;
  theirsText: string;
  contextBefore?: string;
  contextAfter?: string;
  startLine?: number;
}

export interface AiBatchConflictItem {
  id: number;
  resolvedCode: string;
  explanation: string;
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
  headHash?: string;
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
  pushError?: string;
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
