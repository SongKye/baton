<div align="center">

<img src="public/baton-mark.svg" width="64" height="64" alt="Baton logo">

# Baton

### One workspace for all your AI coding CLIs — from vibe coding to parallel shipping.

**Claude Code · Codex · Antigravity · OpenCode**

Bring your AI coding sessions together with **shared project memory**, **parallel Git worktrees**,<br>
**live tool approvals**, **multi-CLI routines**, and **mobile control** — all in one local browser workspace.

[![CI](https://github.com/SongKye/baton/actions/workflows/ci.yml/badge.svg)](https://github.com/SongKye/baton/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/SongKye/baton?include_prereleases)](https://github.com/SongKye/baton/releases)
[![Node](https://img.shields.io/badge/node-22.13%2B-339933)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Quick start](#quick-start) · [Why Baton?](#why-baton) · [Compare](#how-baton-compares) · [Supported CLIs](#supported-clis) · [On your phone](#on-your-phone) · [Architecture](https://songkye.github.io/baton/)

**English** · [한국어](README.ko.md)

</div>

---

Baton is a **local-first, zero-build AI coding workspace** that runs on your computer. It reads the native sessions your CLIs already write, runs those same CLIs when you continue or branch a conversation, and gives **vibe coders** a friction-free cockpit while packing the **parallel workflows pro developers need**.

[![Baton interactive demo: Home Needs-you inbox, split-pane Claude live tool approval and Codex question cards, project shared memory, Git worktrees and diff viewer](docs/images/demo-en.gif)](docs/images/demo-en.gif)

<sub>Real Baton UI with fictional example data (Forest theme): Home "Needs you" inbox → Split-pane live Claude tool approval & Codex question card → Project shared memory, Git worktrees & diff viewer.</sub>

---

## Built for Vibe Coders. Ready for Pro Developers.

Baton started with a simple goal: make it effortless to install and use multiple AI coding CLIs together without wrestling with terminals and config files. As workflows grew, it evolved into a full multi-agent workspace that scales to parallel engineering.

| If you want to move fast (Vibe Coding) | When your project scales (Pro Engineering) |
|---|---|
| **1-click CLI setup** — install CLIs, sign in, or plug in API keys & local models without hunting commands | **Parallel Git worktrees** — run multiple AIs on the same repo in isolated work areas with automatic `.env` copying & mid-chat splitting |
| **Unified chat UI** — continue terminal or background sessions with rich diffs, photos, and structured question cards | **Cross-CLI shared memory** — decisions, conventions, and active dev servers stay synced across Claude Code, Codex, Antigravity & OpenCode |
| **Effortless MCP & Skills** — add MCP servers with connection tests, copy configs across CLIs, or generate Skills from plain English | **Live approvals & safety rails** — review exact commands and file diffs before allowing Claude Code tools, with full-access policy visibility |
| **Keep going from your phone** — get push alerts when an agent finishes or needs input, reply, and preview dev servers remotely | **Multi-CLI routines & extensions** — visual flow builder with loops & commit-pinned approval gates, plus zero-core-edit `extensions/` hooks |

---

## Supported CLIs

Use your existing subscriptions, **API keys, AWS Bedrock, Google Vertex AI, Azure OpenAI, corporate gateways, or local models** (Ollama, LM Studio, vLLM, LiteLLM). Company setups configured in your login shell are picked up automatically.

| CLI | Existing sessions · chat · new sessions | Photos | Live limits | Token usage | Interactive cards | Backends |
|---|:---:|:---:|:---:|:---:|---|---|
| **Claude Code** | ✓ | ✓ | ✓ | ✓ | Live tool approvals & questions | Subscription · API key · Bedrock · Vertex · gateway / custom |
| **Codex** | ✓ | ✓ | ✓ | ✓ | Structured questions | ChatGPT · API key · Azure OpenAI · gateway / custom |
| **Antigravity** | ✓ | ✓ | ✓ | ✓ | Inline plans | Google account |
| **OpenCode** | ✓ | ✓ | — | ✓ | Structured questions | Free models · OpenAI-compatible & local servers |

<sub>Capabilities depend on the CLI and backend (OpenCode has no subscription limits to show). See [verified CLI versions](docs/compatibility.md#supported-versions) and [backend setup](docs/guide.md#bring-your-own-model).</sub>

---

## How Baton Compares

Multi-agent coding tools approach the same problem from very different angles. Here is how **Baton** compares with [**Orca**](https://github.com/stablyai/orca) and [**Herdr**](https://herdr.dev):

| Capability | **Baton** | **Orca** | **Herdr** |
|---|---|---|---|
| **Interface & runtime** | Local Node.js server + Browser UI (no Electron, zero-build) | Native desktop app (WebGL terminal splits) | Rust TUI multiplexer (`tmux`-style) + clients |
| **Core strength** | All-in-one visual workspace & cross-CLI context layer | Worktree-native desktop ADE & terminal splits | Persistent agent-aware `tmux` & socket orchestration |
| **1-click CLI install & onboarding** | **Built-in wizard** (CLI install, sign-in, API & local models) | Bring pre-installed CLIs | Bring pre-installed CLIs |
| **Existing CLI session hub** | **Reads & resumes** native CLI sessions in a rich chat UI | Terminal-first + transcript view | Terminal-first (TUI panes) |
| **Cross-CLI shared project memory** | **Automatic 3-speed memory** (BM25 recall, cache-safe deltas, Dream cleanup) | Per-agent / manual markdown files | Left to individual CLIs |
| **Parallel Git worktrees & diff UI** | **Work areas**, `.env` copy, mid-chat split, **Ask AI** on diffs, safe cleanup | **Worktree-native** parallel branches & diff review | **Built-in** worktree commands |
| **Live usage limits & auto-handoff** | **Live limits**, auto-schedule on reset, cross-CLI context handoff | — | — |
| **Cross-CLI MCP & Skills manager** | **Add, test & copy MCP** across CLIs; AI Skill generator & deduped sync | Dispatch / CLI config | Managed per CLI |
| **Multi-CLI workflows / routines** | **Visual flow editor**, repeat loops, commit-pinned approval gates (Beta) | CLI scripting | Agent-to-agent CLI / socket API |
| **Interactive approval & question UI** | **Live Claude approval cards** (diff/command) & structured Q&A cards | Terminal prompts | Terminal prompts + blocked-state sidebar |
| **Mobile access & notifications** | **PWA over Tailscale** (no app store install, web push, photo upload) | **Mobile companion app** (iOS / Android) | **Mobile apps** / SSH |
| **Built-in terminal & dev servers** | **Built-in web terminal** (mobile keys) + auto-detected dev servers | **WebGL terminal splits** + browser preview | **Persistent terminal panes** |
| **License & footprint** | **MIT** · Zero-build, 5 runtime deps | MIT · Desktop app | Apache 2.0 · Single Rust binary |

<sub>Based on publicly documented features of Orca and Herdr. Pick **Orca** if you prefer a desktop terminal-heavy ADE, **Herdr** if you live in `tmux` and want Rust-speed TUI multiplexing, or **Baton** if you want a visual, browser-based hub that unites setup, shared memory, limits, MCP/Skills, worktrees, and mobile control across CLIs.</sub>

---

## Why Baton?

### 1. Split-Pane Multi-Agent Workspace, Live Approvals & Shared Memory
Run Claude Code, Codex, Antigravity, and OpenCode side by side on desktop. Baton extracts **decisions, preferences, gotchas, active work, and running dev servers** per project and shares them across CLIs via BM25 smart recall and cache-preserving deltas (with periodic **Dream** cleanup). When Claude Code needs permission mid-turn, Baton pauses with an interactive **approval card** (exact command, diff, and scope)—while Codex and OpenCode surface **structured question cards**.

[![Baton split-pane workspace: Claude Code live permission approval card with cross-CLI shared memory alongside Codex structured question card](docs/images/workspace-en.png)](docs/images/workspace-en.png)

<sub>Real Baton UI with fictional example data. Click the image for a closer look.</sub>

### 2. Parallel Git Worktrees, Diff Viewer & Dev Servers by Project
Start any session in an isolated **work area** (`<project>-worktrees/<name>`) with safe `.env` auto-copying, or **split an ongoing chat** out of the main folder mid-conversation. Switch worktrees in the **Git tab**, inspect diffs and click **Ask AI** on any changed file, open any work area in **VS Code**, manage running dev servers, and safely clean up merged worktrees.

[![Baton project workspace: parallel Git worktrees, changed files with Ask AI, VS Code launch, dev server controls and project note](docs/images/project-en.png)](docs/images/project-en.png)

<sub>Real Baton UI with fictional example data. Click the image for a closer look.</sub>

### 3. Home "Needs You" Inbox, Live Limits & Auto-Handoff
When several agents run at once, Home's **Needs you** inbox gathers every waiting question, live permission request, rate limit, or failed run in one spot alongside live subscription limits across CLIs. Hit a limit? **Schedule** the message for the exact reset time, or **hand off** the conversation to another CLI with a tailored context summary.

[![Baton desktop dashboard showing Needs you inbox, active sessions, usage limits across four CLIs and recent projects](docs/images/desktop-en.png)](docs/images/desktop-en.png)

<sub>Real Baton UI with fictional example data. Forest theme · desktop view. Click the image for a closer look.</sub>

### 4. Multi-CLI Routines (Beta)
Draft multi-step workflows in plain language or edit them in a **visual flow builder**—complete with automatic step handoff, conditional repeat loops, and commit-pinned human approval gates (e.g., PR cross-review across different CLIs). Trigger routines directly from chat with `@` mentions.

### 5. Unified MCP, Skills, Permissions & Web Terminal
- **MCP**: Add servers from presets, pasted config, URL, or terminal, test connections before saving, and copy setups across CLIs.
- **Skills**: Describe a skill in plain language—Baton generates `SKILL.md` and places it across your chosen CLIs without duplicates.
- **Built-in Terminal & Config Editor**: Pop open a real persistent terminal at the bottom of Baton (with mobile Esc/Tab/Ctrl+C/arrow keys) or edit each CLI's permission config with syntax checks and backups.

---

## Quick start

**One install command → connect your AI in the browser → start working.** No build step or separate database to install.

### 1. Install

**macOS · Linux · WSL** — paste into your terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/SongKye/baton/main/scripts/install.sh | bash
```

**Windows** — paste into PowerShell:

```powershell
irm https://raw.githubusercontent.com/SongKye/baton/main/scripts/install.ps1 | iex
```

Requires Git and **Node.js 22.13+**. The setup script can help install Node.js. On macOS, Linux and WSL, install Git first; on Windows, the installer offers to install Git if `winget` is available. [Installation help · WSL · ZIP](docs/guide.md#quick-start)

### 2. Connect your AI tools with a click

In **Get started → Connect AI**, pick a CLI and press **Install**. Baton uses each tool's official installer and walks you through sign-in and connection testing. You can also connect an API key or local model, and company setups in your terminal (Bedrock, Vertex, corporate gateways) are recognized automatically.

Already using a CLI? Its existing sessions appear immediately.

### 3. Pick up your work

Open an existing conversation in **Sessions**, start a **New session** (in the main folder or a fresh isolated work area), or open multiple chats side by side in **Split view**.

| Open it again | How |
|---|---|
| macOS · Linux · WSL | Type `baton` in a terminal |
| Windows | Click **Baton** in the Start menu or on the desktop |
| Start automatically | Enable **Get started → Start on login** |

<sub>Installs into <code>~/baton</code>. Default address: <a href="http://localhost:7420">localhost:7420</a> on macOS/Linux/WSL and <a href="http://localhost:7421">localhost:7421</a> on Windows (picks another free port if busy). Using Codex or Antigravity on Windows? See the <a href="docs/guide.md#windows-install-in-wsl-step-by-step">WSL setup guide</a>.</sub>

---

## On your phone

<table>
<tr>
<td width="300" align="center">
<img src="docs/images/mobile-en.png" width="280" alt="Baton on a phone: search sessions across CLIs and see their running status">
</td>
<td valign="top">
<h3>Your desktop agents, within reach.</h3>
<p>Approve tool permissions, answer agent questions, send photos, preview local dev servers, or open the built-in terminal from anywhere—with web push alerts when an agent needs you.</p>
<ol>
<li>Install <b>Tailscale</b> on your computer and phone and sign in with the same account.</li>
<li>Open <b>Get started → Phone → Share to my devices</b> and scan the QR code.</li>
<li><b>Add to Home Screen</b> and enable push notifications.</li>
</ol>
<p>Traffic stays inside your private Tailscale network. <b>Your computer and Baton must stay running.</b> On iOS, push notifications require adding Baton to your Home Screen.</p>
<p><a href="docs/guide.md#use-it-from-your-phone">Phone setup details →</a></p>
<sub>Real mobile UI · fictional example data</sub>
</td>
</tr>
</table>

---

## Architecture, Security & Extensibility

- **Zero-build & lightweight**: A plain Node.js server + vanilla browser UI with just 5 runtime dependencies and a single local SQLite database (`data/baton.db`) for settings, pins, shared memory, worktree metadata, and routines. No cloud relay; AI requests go directly through your chosen CLI and provider.
- **Local-first security**: Listens on `127.0.0.1` by default, enforces strict Host/Origin/CSRF request gates on every API endpoint, and uses private Tailscale networking for phone access. [Security model →](SECURITY.md)
- **Optional extensions**: Add custom auth, API overrides (`api.interceptApi`), catalog presets, or UI slots inside `extensions/<id>/` without modifying Baton core files. [Extensions guide →](docs/extensions.md)
- **Visual architecture docs**: Explore interactive diagrams covering the runtime, shared memory, worktrees, routines, security, MCP/Skills, and extensions at the [**Baton Docs Hub**](https://songkye.github.io/baton/).

---

## Find out more

| Looking for… | Read |
|---|---|
| Installation · WSL · ZIP · reopening | [User guide — Quick start](docs/guide.md#quick-start) |
| Shared memory · BYO models · MCP · terminal | [User guide](docs/guide.md) |
| Verified CLI versions & compatibility | [CLI compatibility](docs/compatibility.md) |
| Architecture diagrams & deep dives | [Baton Docs Hub](https://songkye.github.io/baton/) |
| Custom extensions & self-hosted setups | [Extensions guide](docs/extensions.md) |
| Updates · troubleshooting | [Updates](docs/guide.md#updates) · [Troubleshooting](docs/guide.md#troubleshooting) |
| Contributing · release history | [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) |

[MIT licensed](LICENSE) · Free to use, modify and share. Keep the copyright notice.
