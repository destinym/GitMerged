# GitMerged 项目背景与设计文档

## 1. 背景与痛点

在日常 Git 协作中，**JetBrains IDE**（以及将 JetBrains Git 模块单独剥离出来的 [DetachHead/rebased](https://github.com/DetachHead/rebased)）提供了业界公认最好用的三方代码合并（3-way merge）与冲突解决体验。

但目前市面上的工具存在明显的“不可能三角”：

| 工具 | 内存占用 | 合并体验 | 授权方式 | 核心问题 |
| :--- | :--- | :--- | :--- | :--- |
| **JetBrains IDE / Rebased** | 高（JVM，500MB–1.5GB+） | 顶级 | Rebased 免费 / IDE 付费 | 底层依赖 IntelliJ 平台（JVM），内存占用大 |
| **Sublime Merge** | 极低（C++ 原生） | 极佳 | 商业闭源（无限试用弹窗） | 非完全免费开源 |
| **VS Code Merge Editor** | 较高（Electron） | 良好 | 免费 | Electron 内存开销大 |
| **Fork / Beyond Compare** | 低（原生） | 良好 | 付费 | 非免费 |
| **Meld / KDiff3** | 极低（GTK / Qt） | 一般 | 免费开源 | 交互与视觉打磨落后，macOS 体验割裂 |
| **GitUp / Lazygit** | 极低（原生 / TUI） | 冲突解决较弱 | 免费开源 | 缺少类 JetBrains 的三栏可视化编辑合并器 |

**结论**：目前不存在一款 **「完全免费开源 + 低内存占用 + 跨平台 + 类 JetBrains 三方合并体验」** 的桌面工具。**GitMerged** 正是为了填补这一空白。

---

## 2. 项目定位与命名

* **命名**：**GitMerged**
  * 呼应 `Rebased` 的 Git 动词完成态命名风格，直观传达“Git 代码合并”定位。
  * 定位为**纯桌面图形界面应用**（不占用系统 `PATH` 中的 `git-merged` 命令行名，避免与 `git-toolbelt` 的 `git-merged` 脚本产生命令冲突）。
* **平台支持**：跨平台桌面端（macOS / Windows / Linux）。

---

## 3. 核心体验目标（对标 JetBrains 合并器）

1. **三栏合并视图**：`Local (Ours)` | `Result (可实时编辑)` | `Remote (Theirs)`。
2. **Magic Wand（一键解决简单冲突）**：基于 Git 共同祖先（`:1:` Base）做三方 diff，一键自动合入所有非重叠改动，仅保留真正冲突块。
3. **精细化的冲突操作**：
   * 块级快捷操作：`Use Local`（`>>`）、`Use Remote`（`<<`）、`Both (L→R / R→L)`、`Keep Base` / 忽略（`×`）。
   * 支持在中间 `Result` 栏随时手动编辑，并具备完整的撤销 / 重做（Undo / Redo）。
   * 行内词级（word-level）diff 高亮。
4. **视觉与滚动联动**：三栏同步滚动，并用栏间梯形 / 贝塞尔曲线连接带直观呈现变更块对应关系。
5. **完整合并工作流**：不仅支持打开已有冲突的仓库，还应支持在界面中直接选择分支发起 Merge / Rebase 并在产生冲突时无缝进入三栏合并。

---

## 4. 技术选型与权衡

采用 **Tauri 2 + Rust + React + CodeMirror 6**：

* **为什么不用 Electron / JVM**：Electron 自带 Chromium 实例、JVM 内存底噪高；Tauri 2 复用操作系统原生 WebView（macOS WKWebView / Windows WebView2 / Linux WebKitGTK），内存目标控制在 **80–150 MB** 左右，安装包体积小。
* **为什么不直接用纯 Rust UI（GPUI / egui）或 Swift**：
  * Swift/AppKit 仅支持 macOS，无法跨平台。
  * GPUI / egui 做高质量代码编辑器（语法高亮、多光标、IME 输入法、撤销栈）成本高；**CodeMirror 6** 成熟轻量，能最快复刻出接近 IDE 的编辑手感。
* **Rust 后端职责**：
  * 封装原生 `git` 命令（零 `libgit2` 编译负担，完全兼容用户本地 Git 配置、worktree、submodule）。
  * 承担三方 diff 与冲突块分类计算（基于 `similar` / `imara-diff`），毫秒级响应。

---

## 5. 演进路线图

* **Phase 1（MVP 骨架，已完成）**
  * 打开本地 Git 仓库、扫描冲突文件列表（`git status --porcelain=v1`）。
  * 读取 Git 3 个 stage（`:1:` Base / `:2:` Ours / `:3:` Theirs）并在 Rust 侧计算三方 diff。
  * CodeMirror 6 三栏合并视图 + Magic Wand（`Resolve Simple`）+ 逐块采纳 + 保存并 `git add`。
  * 内置 3-Way Demo 模式，无冲突仓库也可直接体验。
* **Phase 2（核心体验补齐）**
  * 在界面中列出本地/远程分支，支持直接发起 `Merge` / `Rebase` / `Abort`。
  * 栏间 SVG 贝塞尔连接带与行旁嵌入式 `>>` / `<<` / `×` 按钮。
  * 行内词级（word-level）diff 高亮与完整键盘快捷键。
* **Phase 3（进阶能力与发布）**
  * 轻量提交图谱与可视化 Interactive Rebase。
  * 跨平台自动构建与 GitHub Release 发布。
