# GitMerged

Lightweight, cross-platform, 100% free 3-way Git merge GUI inspired by JetBrains' merge experience — built with **Tauri 2 + Rust + React + CodeMirror 6**.

> 详细项目背景、竞品调研、技术选型与演进路线见 [docs/BACKGROUND.md](./docs/BACKGROUND.md)。

## Why GitMerged?

JetBrains IDE（以及独立版 [Rebased](https://github.com/DetachHead/rebased)）拥有极佳的三方合并与冲突解决体验，但底层依赖 **JVM / IntelliJ 平台**，内存占用高；而现有的免费轻量工具（如 Meld / KDiff3）在交互与视觉打磨上差距明显。

**GitMerged** 旨在提供：
- **低内存、跨平台**：Rust 后端 + 系统原生 WebView（无 JVM、无 Electron），支持 macOS / Windows / Linux。
- **类 JetBrains 三方合并体验**：`Local (Ours)` | `Result (可编辑)` | `Remote (Theirs)` 三栏布局、同步滚动、语法高亮与 **Magic Wand（一键解决简单冲突）**。
- **纯桌面 GUI**：不占用 `PATH` 中的 `git-merged` 子命令，避免与其他 Git 工具链冲突。

## Features (MVP)

- **3-Pane Merge View**: `Local (Ours)` | `Result (Editable)` | `Remote (Theirs)` with synchronized scrolling and syntax highlighting.
- **Magic Wand (`Resolve Simple`)**: Automatically resolves all non-conflicting changes based on Git's 3-way stages (`:1:` base, `:2:` ours, `:3:` theirs).
- **Flexible Conflict Resolution**: Use Local, Use Remote, Both (`L → R` or `R → L`), Keep Base, or edit the Result pane directly.
- **Git Integration**: Open any local Git repository, inspect unmerged files, save resolved content, and stage with `git add`.
- **Built-in 3-Way Demo**: Try the merge workflow immediately without setting up a conflicted repository.

## Installation

Download the latest installer for macOS (Apple Silicon / Intel) or Windows from the [Releases](https://github.com/destinym/gitmerged/releases) page.

> **macOS 首次打开提示**：由于目前尚未进行 Apple 公证，如果安装后提示「已损坏，无法打开」或「无法验证开发者」，在将应用拖入 `Applications` 后执行以下命令即可：
> ```bash
> xattr -cr /Applications/GitMerged.app
> ```

## Development

```bash
bun install
bun run tauri dev
```

## Build

```bash
bun run tauri build
```
