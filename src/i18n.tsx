import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type Locale = "zh-CN" | "en";

const STORAGE_KEY = "gitmerged.locale";

const zhCN = {
  // Brand & Welcome
  "app.tagline": "轻量级 JetBrains 风格 Git Log、分支对比与三栏合并工具。",
  "action.openRepo": "打开仓库",
  "action.openGitRepo": "打开 Git 仓库",
  "dialog.selectRepo": "选择 Git 仓库",
  "tooltip.switchLang": "切换语言 (Switch to English)",
  "tooltip.backToLog": "点击返回 Git Log",
  "tooltip.pullBranch": "拉取当前分支 (git pull {branch})",
  "tooltip.pullBranchBehind": "拉取远程更新：{branch}（远程有 {count} 条新提交）",
  "tooltip.pushBranch": "推送当前分支 (git push {branch})",
  "tooltip.pushBranchAhead": "推送当前分支（有 {count} 条待推送提交）",
  "tooltip.fetchAll": "拉取全部远端引用 (git fetch --all --prune)",
  "tooltip.refreshRepo": "刷新仓库状态",
  "tooltip.switchRepo": "切换项目仓库",
  "autofetch.off": "关闭",
  "autofetch.interval": "每 {minutes} 分钟",
  "autofetch.shortOff": "自动拉取: 关",
  "autofetch.shortInterval": "{minutes}m",
  "autofetch.title": "定时自动 Fetch",
  "autofetch.fetchNow": "立即拉取远端",
  "autofetch.syncing": "正在后台同步远端...",
  "autofetch.tooltipOff": "定时拉取远端已关闭（点击开启）",
  "autofetch.tooltipOn": "每 {minutes} 分钟自动 Fetch · 上次同步：{time}",
  "autofetch.never": "尚未同步",
  "branch.behindHint": "远程有 {count} 条新提交",
  "branch.aheadHint": "本地有 {count} 条待推送提交",

  // Recent Repositories
  "repo.recent": "最近打开的项目",
  "repo.openOther": "打开其他仓库...",
  "repo.removeRecent": "从最近列表移除",

  // Sidebar & Branch Tree
  "sidebar.mergingConflicts": "合并中 · {count} 个冲突",
  "sidebar.mergingReady": "合并中 · 可完成提交",
  "sidebar.committing": "提交中...",
  "sidebar.completeMerge": "完成合并",
  "sidebar.abort": "中止",
  "sidebar.conflictedFiles": "冲突文件 ({count})",
  "sidebar.filterBranches": "搜索分支 (master, release...)",
  "tree.local": "本地分支",
  "tree.remote": "远程分支",
  "tree.noLocal": "暂无本地分支",
  "tree.noRemote": "暂无远程分支",

  // Branch Action Menu
  "menu.checkout": "切换到 '{branch}'",
  "menu.newBranchFrom": "基于 '{branch}' 新建分支...",
  "menu.pullCurrent": "拉取 '{branch}'",
  "menu.pushCurrent": "推送 '{branch}'",
  "menu.pullUpdate": "拉取 / 更新 '{branch}'",
  "menu.mergeInto": "合并 '{source}' 到 '{target}'",
  "menu.rebaseOnto": "变基 '{target}' 到 '{source}' (Rebase)",
  "menu.compareWith": "与 '{target}' 对比差异",
  "menu.renameBranch": "重命名 '{branch}'...",
  "menu.deleteBranch": "删除 '{branch}'",
  "menu.forceDeleteBranch": "强制删除 '{branch}' (-D)",
  "menu.copyBranch": "复制分支名",

  // New / Rename / Delete Branch & Rebase Banner
  "sidebar.rebasingConflicts": "Rebase 中 · {count} 个冲突",
  "sidebar.rebasingReady": "Rebase 中 · 可继续",
  "sidebar.continueRebase": "继续 Rebase",
  "branch.newBtnHint": "新建分支",
  "branch.newTitle": "新建分支",
  "branch.baseLabel": "基于分支",
  "branch.nameLabel": "新分支名称",
  "branch.namePlaceholder": "例如: feature/my-feature",
  "branch.checkoutAfter": "创建后立即切换到该分支",
  "branch.cancel": "取消",
  "branch.create": "创建分支",
  "branch.creating": "创建中...",
  "branch.renameTitle": "重命名分支",
  "branch.renameSave": "保存重命名",
  "notice.branchCreated": "已创建分支：{branch}",
  "notice.branchCheckedOut": "已切换到分支：{branch}",
  "notice.branchRenamed": "已重命名分支为：{branch}",
  "notice.branchDeleted": "已删除分支：{branch}",
  "notice.rebaseAborted": "已中止 Rebase。",

  // Stash & Tags
  "stash.section": "暂存区 Stash ({count})",
  "stash.saveBtn": "暂存当前改动",
  "stash.saveTitle": "暂存工作区改动 (Stash)",
  "stash.msgPlaceholder": "可选备注信息...",
  "stash.includeUntracked": "包含未跟踪文件 (-u)",
  "stash.saveConfirm": "保存 Stash",
  "stash.pop": "弹出 (Pop)",
  "stash.apply": "应用 (Apply)",
  "stash.drop": "删除",
  "stash.empty": "暂无 Stash 记录",
  "notice.stashed": "已暂存工作区改动。",
  "notice.stashDropped": "已删除 {ref}。",
  "tag.section": "标签 Tags ({count})",
  "tag.newBtn": "新建标签",
  "tag.newTitle": "新建标签 (Tag)",
  "tag.nameLabel": "标签名称",
  "tag.namePlaceholder": "例如: v1.0.0",
  "tag.msgLabel": "附注信息（可选）",
  "tag.msgPlaceholder": "留空则创建轻量标签",
  "tag.create": "创建标签",
  "tag.delete": "删除标签",
  "tag.empty": "暂无标签",
  "notice.tagCreated": "已创建标签：{name}",
  "notice.tagDeleted": "已删除标签：{name}",

  // Commit Amend & Log Actions
  "commit.amend": "修改上次提交 (Amend)",
  "commit.stashBtn": "暂存 (Stash)",
  "log.authorAll": "全部作者",
  "log.cherryPick": "Cherry-Pick",
  "log.revert": "回滚提交 (Revert)",
  "log.resetSoft": "Reset Soft",
  "log.resetMixed": "Reset Mixed",
  "log.resetHard": "Reset Hard",
  "log.interactiveRebase": "交互式变基 (Interactive Rebase)",
  "log.compareSelect": "设为对比基准",
  "log.comparingBanner": "正在对比提交 {base} ↔ {target}",
  "log.clearCompare": "退出双提交对比",
  "notice.resetDone": "已 Reset 到 {hash} ({mode})。",

  // Interactive Rebase Modal
  "rebase.title": "交互式变基 (Interactive Rebase)",
  "rebase.subtitle": "基于 {base} 重排 / 压缩 / 改写以下提交（自上而下按时间顺序执行）",
  "rebase.rewordPlaceholder": "输入新的提交信息...",
  "rebase.start": "开始 Rebase",
  "rebase.running": "变基执行中...",
  "rebase.moveUp": "上移",
  "rebase.moveDown": "下移",

  // Shortcuts hint
  "shortcuts.hint": "快捷键: ⌘K 提交 · ⌘T 拉取 · ⇧⌘K 推送",

  // Tabs
  "tab.gitLog": "Git Log",
  "tab.commit": "本地变更",
  "tab.compare": "对比: {branch}",
  "tab.merge": "三栏合并: {file}",

  // Commit View
  "commit.changes": "本地变更 ({count})",
  "commit.selectAll": "全选",
  "commit.refresh": "刷新",
  "commit.loading": "正在扫描工作区变更...",
  "commit.clean": "工作区很干净，没有未提交的改动。",
  "commit.selectFile": "选择左侧文件查看 HEAD 与当前工作区的双栏对比。",
  "commit.discardHint": "撤销该文件修改",
  "commit.discardConfirm": "确认丢弃？",
  "commit.discardCancel": "取消",
  "commit.discardOk": "确认",
  "commit.messagePlaceholder": "输入提交信息 (Cmd+Enter 提交)...",
  "commit.commitBtn": "提交 ({count})",
  "commit.commitPushBtn": "提交并推送",
  "commit.committing": "提交中...",
  "commit.pushing": "提交并推送中...",
  "commit.discarded": "已撤销文件变更：{file}",

  // Busy & Toast Notices
  "busy.pulling": "正在拉取 '{branch}'...",
  "busy.pushing": "正在推送 '{branch}'...",
  "busy.fetching": "正在 Fetch 远端分支...",
  "busy.merging": "正在合并 '{branch}'...",
  "busy.completing": "正在完成合并提交...",
  "notice.fetched": "已拉取最新远端分支。",
  "notice.mergeCompleted": "合并提交已完成。",
  "notice.mergeAborted": "已中止合并。",
  "notice.allConflictsResolved": "所有冲突已解决，请点击「完成合并」提交。",
  "notice.copiedBranch": "已复制分支名：{branch}",

  // Git Log View
  "log.title": "Git Log",
  "log.allBranches": "全部分支",
  "log.remotePrefix": "[远端] {name}",
  "log.filterPlaceholder": "搜索提交信息、作者、哈希、分支...",
  "log.commitCount": "{count} 条提交",
  "log.reload": "刷新",
  "log.loading": "正在加载 Git Log...",
  "log.empty": "没有匹配的提交记录。",
  "log.changedFiles": "改动文件",
  "log.loadingFiles": "正在加载文件列表...",
  "log.noFileChanges": "该提交没有文件改动。",
  "log.selectFileDiff": "选择左侧改动文件查看双栏对比。",

  // Branch Compare View
  "compare.title": "对比",
  "compare.badge": "{commits} 条待合入 · {files} 个差异文件",
  "compare.refresh": "刷新",
  "compare.merging": "合并中...",
  "compare.mergeBtn": "合并 {branch} 到当前分支",
  "compare.mergeDisabledHint": "请先完成或中止当前合并",
  "compare.mergeHint": "将 {branch} 合并到当前分支",
  "compare.tabFiles": "差异文件 ({count})",
  "compare.tabIncoming": "来自 {branch} 的新提交 ({count})",
  "compare.tabOutgoing": "仅当前分支独有 ({count})",
  "compare.loading": "正在对比分支...",
  "compare.filesDiffering": "差异文件 ({count})",
  "compare.noFileDiff": "两个分支之间没有文件差异。",
  "compare.selectFile": "选择文件对比当前分支与目标分支。",
  "compare.noIncoming": "当前分支已包含 {branch} 的全部提交。",
  "compare.noOutgoing": "当前分支相对 {branch} 没有独有提交。",

  // Diff Viewer
  "diff.loading": "正在加载对比...",
  "diff.empty": "选择文件查看左右双栏对比。",
  "diff.stats": "左侧 {left} 处 / 右侧 {right} 处改动",

  // 3-Way Merge Workspace
  "merge.allResolved": "已全部解决",
  "merge.pending": "待解决 {pending} / {total}",
  "merge.resolveSimple": "一键解决无冲突 ({count})",
  "merge.resolveSimpleHint": "自动应用所有无冲突改动（JetBrains 魔棒）",
  "merge.prevChange": "上一处改动",
  "merge.nextChange": "下一处改动",
  "merge.acceptLeft": "全部采用左侧",
  "merge.acceptRight": "全部采用右侧",
  "merge.saving": "保存中...",
  "merge.applyStage": "保存并暂存",
  "merge.chipConflict": "冲突",
  "merge.chipLocal": "本地",
  "merge.chipRemote": "远端",
  "merge.useLocal": "采用本地",
  "merge.useRemote": "采用远端",
  "merge.bothLR": "两者保留 (左 → 右)",
  "merge.bothRL": "两者保留 (右 → 左)",
  "merge.keepBase": "保留基准",
  "merge.paneOurs": "本地 (Ours)",
  "merge.paneResult": "合并结果 (可编辑)",
  "merge.paneEdited": "已手动编辑",
  "merge.paneTheirs": "远端 (Theirs)",
  "merge.msgResolvedSimple": "已自动解决所有无冲突改动",
  "merge.msgAcceptedLeft": "已全部采用本地改动",
  "merge.msgAcceptedRight": "已全部采用远端改动",
  "merge.msgSavedStaged": "已保存并执行 git add 暂存",
  "merge.msgSaved": "已保存到工作区",
  "merge.msgSaveFailed": "保存失败：{error}",
} as const;

export type TranslationKey = keyof typeof zhCN;

const en: Record<TranslationKey, string> = {
  // Brand & Welcome
  "app.tagline": "Lightweight JetBrains-style Git Log, Branch Compare & 3-Way Merge tool.",
  "action.openRepo": "Open Repository",
  "action.openGitRepo": "Open Git Repository",
  "dialog.selectRepo": "Select Git Repository",
  "tooltip.switchLang": "Switch Language (切换到中文)",
  "tooltip.backToLog": "Click to view Git Log",
  "tooltip.pullBranch": "git pull ({branch})",
  "tooltip.pullBranchBehind": "Pull {branch} ({count} incoming commit(s))",
  "tooltip.pushBranch": "git push ({branch})",
  "tooltip.pushBranchAhead": "Push {branch} ({count} unpushed commit(s))",
  "tooltip.fetchAll": "git fetch --all --prune",
  "tooltip.refreshRepo": "Refresh repository",
  "tooltip.switchRepo": "Switch project repository",
  "autofetch.off": "Off",
  "autofetch.interval": "Every {minutes} min",
  "autofetch.shortOff": "Auto: Off",
  "autofetch.shortInterval": "{minutes}m",
  "autofetch.title": "Auto Fetch Remote",
  "autofetch.fetchNow": "Fetch Now",
  "autofetch.syncing": "Fetching remote in background...",
  "autofetch.tooltipOff": "Auto-fetch is off (click to enable)",
  "autofetch.tooltipOn": "Auto-fetch every {minutes}m · Last sync: {time}",
  "autofetch.never": "Never",
  "branch.behindHint": "{count} incoming commit(s) from remote",
  "branch.aheadHint": "{count} unpushed local commit(s)",

  // Recent Repositories
  "repo.recent": "Recent Projects",
  "repo.openOther": "Open Another Repository...",
  "repo.removeRecent": "Remove from recent list",

  // Sidebar & Branch Tree
  "sidebar.mergingConflicts": "Merging · {count} conflict(s)",
  "sidebar.mergingReady": "Merging · Ready to commit",
  "sidebar.committing": "Committing...",
  "sidebar.completeMerge": "Complete Merge",
  "sidebar.abort": "Abort",
  "sidebar.conflictedFiles": "Conflicted Files ({count})",
  "sidebar.filterBranches": "Filter branches (master, release...)",
  "tree.local": "Local",
  "tree.remote": "Remote",
  "tree.noLocal": "No local branches",
  "tree.noRemote": "No remote branches",

  // Branch Action Menu
  "menu.checkout": "Checkout '{branch}'",
  "menu.newBranchFrom": "New Branch from '{branch}'...",
  "menu.pullCurrent": "Pull '{branch}'",
  "menu.pushCurrent": "Push '{branch}'",
  "menu.pullUpdate": "Pull / Update '{branch}'",
  "menu.mergeInto": "Merge '{source}' into '{target}'",
  "menu.rebaseOnto": "Rebase '{target}' onto '{source}'",
  "menu.compareWith": "Compare with '{target}'",
  "menu.renameBranch": "Rename '{branch}'...",
  "menu.deleteBranch": "Delete '{branch}'",
  "menu.forceDeleteBranch": "Force Delete '{branch}' (-D)",
  "menu.copyBranch": "Copy Branch Name",

  // New / Rename / Delete Branch & Rebase Banner
  "sidebar.rebasingConflicts": "Rebasing · {count} conflict(s)",
  "sidebar.rebasingReady": "Rebasing · Ready to continue",
  "sidebar.continueRebase": "Continue Rebase",
  "branch.newBtnHint": "New Branch",
  "branch.newTitle": "New Branch",
  "branch.baseLabel": "Base",
  "branch.nameLabel": "New branch name",
  "branch.namePlaceholder": "e.g. feature/my-feature",
  "branch.checkoutAfter": "Checkout branch",
  "branch.cancel": "Cancel",
  "branch.create": "Create",
  "branch.creating": "Creating...",
  "branch.renameTitle": "Rename Branch",
  "branch.renameSave": "Rename",
  "notice.branchCreated": "Created branch: {branch}",
  "notice.branchCheckedOut": "Checked out branch: {branch}",
  "notice.branchRenamed": "Renamed branch to: {branch}",
  "notice.branchDeleted": "Deleted branch: {branch}",
  "notice.rebaseAborted": "Rebase aborted.",

  // Stash & Tags
  "stash.section": "Stashes ({count})",
  "stash.saveBtn": "Stash Changes",
  "stash.saveTitle": "Stash Working Changes",
  "stash.msgPlaceholder": "Optional stash message...",
  "stash.includeUntracked": "Include untracked files (-u)",
  "stash.saveConfirm": "Save Stash",
  "stash.pop": "Pop",
  "stash.apply": "Apply",
  "stash.drop": "Drop",
  "stash.empty": "No stashes",
  "notice.stashed": "Saved working changes to stash.",
  "notice.stashDropped": "Dropped {ref}.",
  "tag.section": "Tags ({count})",
  "tag.newBtn": "New Tag",
  "tag.newTitle": "Create Tag",
  "tag.nameLabel": "Tag name",
  "tag.namePlaceholder": "e.g. v1.0.0",
  "tag.msgLabel": "Annotation message (optional)",
  "tag.msgPlaceholder": "Leave empty for lightweight tag",
  "tag.create": "Create Tag",
  "tag.delete": "Delete Tag",
  "tag.empty": "No tags",
  "notice.tagCreated": "Created tag: {name}",
  "notice.tagDeleted": "Deleted tag: {name}",

  // Commit Amend & Log Actions
  "commit.amend": "Amend last commit",
  "commit.stashBtn": "Stash",
  "log.authorAll": "All Authors",
  "log.cherryPick": "Cherry-Pick",
  "log.revert": "Revert Commit",
  "log.resetSoft": "Reset Soft",
  "log.resetMixed": "Reset Mixed",
  "log.resetHard": "Reset Hard",
  "log.interactiveRebase": "Interactive Rebase",
  "log.compareSelect": "Compare with...",
  "log.comparingBanner": "Comparing {base} ↔ {target}",
  "log.clearCompare": "Exit Commit Compare",
  "notice.resetDone": "Reset to {hash} ({mode}).",

  // Interactive Rebase Modal
  "rebase.title": "Interactive Rebase",
  "rebase.subtitle": "Reordering / editing commits on top of {base} (oldest to newest)",
  "rebase.rewordPlaceholder": "New commit message...",
  "rebase.start": "Start Rebase",
  "rebase.running": "Rebasing...",
  "rebase.moveUp": "Move up",
  "rebase.moveDown": "Move down",

  // Shortcuts hint
  "shortcuts.hint": "Shortcuts: ⌘K Commit · ⌘T Pull · ⇧⌘K Push",

  // Tabs
  "tab.gitLog": "Git Log",
  "tab.commit": "Commit",
  "tab.compare": "Compare: {branch}",
  "tab.merge": "3-Way Merge: {file}",

  // Commit View
  "commit.changes": "Changes ({count})",
  "commit.selectAll": "Select All",
  "commit.refresh": "Refresh",
  "commit.loading": "Scanning working tree...",
  "commit.clean": "Working tree is clean. No uncommitted changes.",
  "commit.selectFile": "Select a file to compare HEAD vs Working Tree.",
  "commit.discardHint": "Discard changes",
  "commit.discardConfirm": "Discard?",
  "commit.discardCancel": "Cancel",
  "commit.discardOk": "Discard",
  "commit.messagePlaceholder": "Commit message (Cmd+Enter to commit)...",
  "commit.commitBtn": "Commit ({count})",
  "commit.commitPushBtn": "Commit & Push",
  "commit.committing": "Committing...",
  "commit.pushing": "Committing & Pushing...",
  "commit.discarded": "Discarded changes in: {file}",

  // Busy & Toast Notices
  "busy.pulling": "Pulling '{branch}'...",
  "busy.pushing": "Pushing '{branch}'...",
  "busy.fetching": "Fetching remotes...",
  "busy.merging": "Merging '{branch}'...",
  "busy.completing": "Completing merge commit...",
  "notice.fetched": "Fetched latest remote branches.",
  "notice.mergeCompleted": "Merge commit completed.",
  "notice.mergeAborted": "Merge aborted.",
  "notice.allConflictsResolved": "All conflicts resolved. Click 'Complete Merge' to finish.",
  "notice.copiedBranch": "Copied branch name: {branch}",

  // Git Log View
  "log.title": "Git Log",
  "log.allBranches": "All Branches",
  "log.remotePrefix": "[remote] {name}",
  "log.filterPlaceholder": "Filter commits, author, hash, branch...",
  "log.commitCount": "{count} commits",
  "log.reload": "Reload",
  "log.loading": "Loading git log...",
  "log.empty": "No commits matched.",
  "log.changedFiles": "Changed Files",
  "log.loadingFiles": "Loading files...",
  "log.noFileChanges": "No file changes in this commit.",
  "log.selectFileDiff": "Select a changed file to inspect diff.",

  // Branch Compare View
  "compare.title": "Compare",
  "compare.badge": "{commits} incoming · {files} files",
  "compare.refresh": "Refresh",
  "compare.merging": "Merging...",
  "compare.mergeBtn": "Merge {branch} into Current",
  "compare.mergeDisabledHint": "Finish or abort current merge first",
  "compare.mergeHint": "Merge {branch} into current branch",
  "compare.tabFiles": "Changed Files ({count})",
  "compare.tabIncoming": "Incoming from {branch} ({count})",
  "compare.tabOutgoing": "Only in Current ({count})",
  "compare.loading": "Comparing branches...",
  "compare.filesDiffering": "Files Differing ({count})",
  "compare.noFileDiff": "No file differences between branches.",
  "compare.selectFile": "Select a file to compare Current vs Target branch.",
  "compare.noIncoming": "Current branch already contains all commits from {branch}.",
  "compare.noOutgoing": "No commits unique to current branch compared to {branch}.",

  // Diff Viewer
  "diff.loading": "Loading diff...",
  "diff.empty": "Select a file to inspect side-by-side diff.",
  "diff.stats": "{left} left / {right} right change block(s)",

  // 3-Way Merge Workspace
  "merge.allResolved": "All resolved",
  "merge.pending": "{pending} / {total} pending",
  "merge.resolveSimple": "Resolve Simple ({count})",
  "merge.resolveSimpleHint": "Resolve non-conflicting changes automatically (JetBrains Magic Wand)",
  "merge.prevChange": "Previous change",
  "merge.nextChange": "Next change",
  "merge.acceptLeft": "Accept Left",
  "merge.acceptRight": "Accept Right",
  "merge.saving": "Saving...",
  "merge.applyStage": "Apply & Stage",
  "merge.chipConflict": "Conflict",
  "merge.chipLocal": "Local",
  "merge.chipRemote": "Remote",
  "merge.useLocal": "Use Local",
  "merge.useRemote": "Use Remote",
  "merge.bothLR": "Both (L → R)",
  "merge.bothRL": "Both (R → L)",
  "merge.keepBase": "Keep Base",
  "merge.paneOurs": "Local (Ours)",
  "merge.paneResult": "Result (Editable)",
  "merge.paneEdited": "Edited",
  "merge.paneTheirs": "Remote (Theirs)",
  "merge.msgResolvedSimple": "Resolved all non-conflicting changes",
  "merge.msgAcceptedLeft": "Accepted all Local changes",
  "merge.msgAcceptedRight": "Accepted all Remote changes",
  "merge.msgSavedStaged": "Saved & staged with git add",
  "merge.msgSaved": "Saved to working tree",
  "merge.msgSaveFailed": "Save failed: {error}",
};

const DICTIONARIES: Record<Locale, Record<TranslationKey, string>> = {
  "zh-CN": zhCN,
  en,
};

function detectInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "zh-CN" || saved === "en") return saved;
  } catch {
    // ignore storage errors
  }
  if (typeof navigator !== "undefined") {
    const candidates = [navigator.language, ...(navigator.languages ?? [])].filter(Boolean);
    for (const lang of candidates) {
      if (lang.toLowerCase().startsWith("zh")) return "zh-CN";
      if (lang.toLowerCase().startsWith("en")) return "en";
    }
  }
  return "en";
}

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, locale);
    } catch {
      // ignore storage errors
    }
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = (next: Locale) => setLocaleState(next);
  const toggleLocale = () => setLocaleState((prev) => (prev === "zh-CN" ? "en" : "zh-CN"));

  const t = (key: TranslationKey, params?: Record<string, string | number>): string => {
    let text = DICTIONARIES[locale][key] ?? en[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    return text;
  };

  return (
    <I18nContext.Provider value={{ locale, setLocale, toggleLocale, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return ctx;
}
