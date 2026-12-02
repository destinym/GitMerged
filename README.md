# GitMerged

**Lightweight AI-Native Git Client.**

Built with **Tauri 2 + Rust + React + CodeMirror 6**. Fast, low-memory, 100% free, and cross-platform (macOS / Windows / Linux).

> 详细项目背景、竞品调研、技术选型与演进路线见 [docs/BACKGROUND.md](./docs/BACKGROUND.md)。

## Why GitMerged?

JetBrains IDE 拥有极佳的 Git Log、分支对比与三方合并体验，但依赖重型 JVM 平台；而传统轻量合并工具（Meld / KDiff3）在交互打磨、日常 Git 工作流与 AI 协作上明显落后。

**GitMerged** 旨在提供：
- **极致轻量、跨平台**：Rust 后端 + 系统原生 WebView（无 JVM、无 Electron），启动快、内存占用低。
- **完整的日常 Git 工作流**：多仓库标签页、可拖拽分栏、自动定时 Fetch、分支树、交互式 Rebase、Stash / Tag / Worktree / Reflog 一应俱全。
- **AI 原生协作（非套壳聊天框）**：把 AI 精准嵌入冲突合并、写 Commit、提交前 Code Review、生成 PR 等高频动作，并支持通过标准 **Agent Skills (`SKILL.md`)** 打通内部研发/任务系统。

## Features

### AI & Agent Skills
- **AI Resolve Merge Conflict**：在三栏合并视图中一键由 AI 结合 `Base + Ours + Theirs` 生成推荐合并代码并解释理由。
- **AI Commit Message & Templates**：根据勾选改动自动生成提交信息，内置并支持自定义 Commit 模板。
- **Pre-Commit AI Code Review**：提交前快速扫描潜在 Bug、调试残留与敏感信息泄露。
- **AI PR Description Generator**：在分支对比页基于提交与 diff 自动生成 PR 描述（自动识别 `.github/PULL_REQUEST_TEMPLATE.md`）。
- **Agent Skills (`SKILL.md`) Host**：自动发现 `~/.claude/skills`、`~/.gemini/config/skills`、`~/.agents/skills` 及自定义目录中的 Skill，支持在 AI 动作中注入规范，或委托本机 Agent CLI（如 `claude -p` / `codex`）一键执行内部系统（如 RDM / Jira / Linear）工作流。
- **BYO AI Provider**：支持 OpenAI 兼容接口（OpenAI / DeepSeek / 火山方舟 Ark / 本地 Ollama）、Anthropic Claude API 以及本地 AI CLI。

### Code Diff & 3-Way Merge
- **Aligned Side-by-Side & Unified Diff**：通过块级占位严格逐行对齐左右代码，支持双栏 / 单栏（Unified）切换、字词级高亮、折叠未改动上下文、忽略空白字符、自动换行与字号缩放。
- **Diff Overview Minimap & Navigation**：右侧差异缩略图一键跳转，`F7` / `Shift+F7` 快速定位每一处不同，支持 `Cmd/Ctrl+F` 双栏查找与专注全屏模式。
- **Per-Hunk Revert & Image Preview**：支持按单个改动块撤销工作区修改；支持图片左右对比预览与二进制/超大文件保护。
- **3-Pane Merge Workspace**：`Local (Ours)` | `Result (Editable)` | `Remote (Theirs)` 三栏联动滚动 + **Magic Wand（一键解决无冲突块）**。

### Full Git Workflow & UI
- **Auto-Fetch & Remote Badges**：后台定时静默 `git fetch --all --prune`（默认 3 分钟可调），顶部 Pull 按钮与左侧分支树同步展示落后/领先提交数（`↓N` / `↑M`）。
- **Tree / Filename-First File List**：变更文件支持树形目录（自动折叠单子目录）与文件名优先扁平视图切换。
- **Power Tools**：Multi-Repo Tabs、Force Push（`--force-with-lease`）、单文件历史（`git log --follow`）、逐行 Git Blame、Reflog 误操作找回、Git Worktrees 面板、明暗主题与中英文切换（原生系统菜单栏）。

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

## Support & Community

If GitMerged saves you time, consider supporting its development or joining the community!

### Buy Me a Coffee

[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/your-handle)

### Join the Community (Slack & WeChat)

| Slack | 微信交流群 (WeChat Group) |
| :---: | :---: |
| <img src="./docs/community/slack-qr.png" alt="Slack QR Code" width="180" /> | <img src="./docs/community/wechat-qr.png" alt="WeChat Group QR Code" width="180" /> |
| [Join Slack Workspace](https://join.slack.com/t/your-workspace/shared_invite/your-invite) | 扫码加入微信群（若二维码过期，请提 Issue 提醒更新） |
