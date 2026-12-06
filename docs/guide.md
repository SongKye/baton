# Baton user guide

[← README](../README.md) · [한국어](guide.ko.md)

## Contents

- [Install and reopen Baton](#quick-start) · [Windows / WSL](#windows-install-in-wsl-step-by-step)
- [Supported CLIs](#supported-clis) · [Models and company accounts](#bring-your-own-model)
- [MCP servers](#mcp-servers) · [Terminal](#terminal) · [Phone access](#use-it-from-your-phone)
- [Agent questions](#questions-from-the-agent) · [Working folders](#working-folders) · [Appearance](#look-and-feel)
- [Updates](#updates) · [How it works](#how-it-works) · [Troubleshooting](#troubleshooting)

## Quick start

You need **Git and Node.js 22.13+**. Setup can help install Node.js. Install Git first on macOS, Linux and WSL; on Windows, the installer offers Git installation when `winget` is available.

<table>
<tr><th>macOS · Linux · WSL</th><th>Windows (PowerShell)</th></tr>
<tr><td>

```bash
curl -fsSL https://raw.githubusercontent.com/SongKye/baton/main/scripts/install.sh | bash
```

</td><td>

```powershell
irm https://raw.githubusercontent.com/SongKye/baton/main/scripts/install.ps1 | iex
```

</td></tr>
</table>

This installs the **latest release** into `~/baton` (set `BATON_DIR` to choose another folder) and starts it. Run the same line again any time to move to the newest release. Prefer a zip? Download `baton-vX.Y.Z.zip` from [Releases](https://github.com/SongKye/baton/releases), unzip it, and run `scripts/setup.sh` (or `scripts\setup.ps1`) — zip installs can't update themselves. Working on Baton itself? See [CONTRIBUTING.md](../CONTRIBUTING.md).

Baton opens its dashboard automatically: **http://localhost:7420** on Linux/macOS/WSL, **http://localhost:7421** on native Windows. If a port is busy, it selects another port and remembers it in the installation’s `data/listener-<platform>.json`, including for auto-start. The terminal prints the actual address. Windows and WSL can be installed independently in their own home folders; keep their installation/data folders separate.

The **Get started** screen walks you through:

1. **Your computer** — OS, Node.js, Git (one-click Git install on Windows/macOS)
2. **Connect AI** — pick how you use AI:
   - *Subscription* — one-click install of each CLI with its vendor's official installer, then sign in (sign-in link, device code and code paste are handled in the page)
   - *API key* — paste it; Baton recognizes Anthropic, OpenAI, OpenRouter and Groq keys and connects the right CLI
   - *Models on your computer* — Ollama, LM Studio, vLLM, LiteLLM, llama.cpp and Jan are found automatically
   - Company setups (Bedrock, Vertex, corporate gateways, proxies): configure the CLI in your terminal as usual and Baton automatically picks it up
3. **Add tools (MCP)** (optional) — pick one; Baton tests the connection and adds it to each CLI in its own format
4. **Phone** (optional) — step by step with Tailscale, then scan a QR code
5. **Start on login** (optional) — systemd / launchd / Windows Startup

Every step shows whether it's done, and each connection can be checked with **Test connection**.

Existing sessions show up as soon as a CLI is installed.

**Closed the dashboard or stopped Baton?** You don't need to remember the port or the folder:

- **Windows** — click **Baton** in the Start menu (or the Baton icon on the desktop). It starts Baton in a minimized window (close that window to stop it), or just opens the dashboard when Baton is already running.
- **macOS · Linux · WSL** — open a terminal and type `baton`. Same behavior; **Ctrl+C** stops it. (The installer adds this command to `~/.local/bin`; if it isn't found, run `~/baton/scripts/baton`.)

### Windows: install in WSL, step by step

Codex and Antigravity work best when Baton runs inside WSL (Linux on Windows). You use it from your normal Windows browser.

1. **Turn on WSL** (once). Open PowerShell **as administrator**, run `wsl --install`, and restart Windows. Ubuntu opens and asks you to make a Linux user name and password.
2. **Install Baton.** In the Ubuntu window, paste the install line:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/SongKye/baton/main/scripts/install.sh | bash
   ```
   It asks before installing Node.js, then starts Baton and opens **http://localhost:7420** in your Windows browser. Keep the Ubuntu window open while you use Baton; **Ctrl+C** stops it.
3. **Start it again later.** Open Ubuntu and type:
   ```bash
   baton
   ```
   This starts Baton and opens the dashboard, or just opens the dashboard if Baton is already running.
   Or turn on **Start on login** in Get started so you never need the terminal. In WSL this starts Baton whenever WSL starts (opening Ubuntu once after a reboot is enough). It needs systemd, which new Ubuntu installs have. If Get started says auto-start isn't available, add these two lines to `/etc/wsl.conf` with `sudo nano /etc/wsl.conf`, then run `wsl --shutdown` in PowerShell and open Ubuntu again:
   ```ini
   [boot]
   systemd=true
   ```
4. **Update.** Check for a new version at the bottom of Settings and press **Update now**, or run the install line again.
5. **Remove.** Turn off Start on login in Get started, then run `rm -rf ~/baton ~/.local/bin/baton`. Your CLIs and their sessions stay.

To change Baton's own code, use a `git clone` of `main` instead. See [CONTRIBUTING.md](../CONTRIBUTING.md).

## Supported CLIs

| | Sessions | Chat & new sessions | Photos | Live limits | Token usage | Backends |
|---|:-:|:-:|:-:|:-:|:-:|---|
| **Claude Code** | ✅ | ✅ | ✅ | ✅ | ✅ | Subscription · API key · Bedrock · Vertex · gateway / own server |
| **Codex** | ✅ | ✅ | ✅ | ✅ | ✅ | ChatGPT · API key · Azure OpenAI · gateway / own server |
| **Antigravity** | ✅ | ✅ | ✅ | ✅ | ✅ | Google account |
| **OpenCode** | ✅ | ✅ | ✅ | — | ✅ | Free models · any OpenAI-compatible server |

**Verified versions** per CLI and OS are listed in [CLI compatibility](compatibility.md#supported-versions). Baton depends on each CLI's flags, output and session files, so a newer CLI release can break a feature. **Settings → Supported AI tool versions** compares these with what you have installed. See [CLI compatibility](compatibility.md) for what each integration relies on.

## Bring your own model

Not everyone uses a subscription. In **Get started → Connect AI**, choose *API key* or *Models on your computer*:

| You have… | Use | Baton writes |
|---|---|---|
| An Anthropic API key | API key → Claude Code | `~/.claude/settings.json` (`env`) |
| A self-hosted model / gateway with the **Anthropic Messages API** (e.g. LiteLLM) | Models on your computer → Claude Code | `ANTHROPIC_BASE_URL`, token, model |
| An OpenAI API key | API key → Codex | `codex login --with-api-key` |
| A self-hosted / compatible server with the **OpenAI Responses API** | Models on your computer → Codex | `~/.codex/config.toml` provider |
| Ollama, vLLM, LM Studio… (**chat completions** only) | Models on your computer → OpenCode | `opencode.json` or `opencode.jsonc` provider |

Every write backs up the existing file first, and the CLI behaves the same in your terminal.
Forms that take a server address load its model list (`/v1/models`) so you can pick a model instead of typing it. After connecting, Baton sends a one-line prompt through it to test.

> Codex only speaks the Responses API (`wire_api = "chat"` was removed). For chat-only servers use OpenCode, or put a Responses-capable proxy such as LiteLLM in front.

### Company machines

- **Your terminal setup is used as-is.** Configure Bedrock, Vertex, Azure OpenAI, company gateways or proxies in your CLI config or login shell (`~/.bashrc`, `~/.zshrc`). Baton reads your login shell at startup and passes it to every CLI, so `AWS_PROFILE`, `HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`, etc. work automatically even when Baton runs as a background service.
- Relocated configs (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`) are followed.
- Bedrock / Vertex / API / gateway setups are detected automatically: they show "no subscription limits" instead of errors, and the model picker offers what that backend understands.

## MCP servers

### Add, test, done

Start from **＋** on **Tools → MCP servers**, **Get started → Add tools**, or **Add an MCP for this project** on a project page.

1. **Paste what you were given** — whatever the MCP server's developer handed you: a server URL and token, an install command (`claude mcp add …`, `codex mcp add …`), part of a README, a config JSON for another tool (Claude, VS Code, OpenCode) or Codex TOML. Config JSON / TOML and install commands are read directly, without AI; anything else is read by an AI CLI. Token-looking values are masked before the AI sees them and only filled into the form. Well-known servers (Context7, Playwright, GitHub, Notion …) are under **Pick a well-known MCP**.
2. **Where** — **every folder (global)** or **only this project**, and which CLIs.
3. **Check the values and each CLI's config** — tokens and keys stay on that screen until they're written into the config files. Below, each CLI's config is shown in that CLI's own format exactly as it will be written (file, and for Claude Code the command), and Baton re-reads it to check the format.
4. **Add and test** — Baton runs the server itself (or calls its URL) and checks it connects and lists its tools; if it does, Baton writes it into each CLI in that CLI's own format and asks each CLI whether it sees it (`claude mcp get`, `codex mcp get`, `agy mcp list`, otherwise by reading the config file). A failed test writes nothing; **Ask the AI to fix it** sends it the log (secrets masked) and it proposes a corrected config.

| CLI | Global | Only this project |
|---|---|---|
| Claude Code | `claude mcp add-json -s user` | `-s local` (just you, not in git) · or, if you choose to share with the team, `.mcp.json` (approved the first time you open it) |
| Codex | `~/.codex/config.toml` | `<project>/.codex/config.toml` — Codex reads it only in **trusted folders** (Baton can mark the folder trusted if you tick it) |
| Antigravity | `~/.gemini/config/mcp_config.json` | the `<project>/.agents/plugins/baton-mcp/` workspace plugin |
| OpenCode | `~/.config/opencode/opencode.json` or `opencode.jsonc` | `opencode.json` or `opencode.jsonc` in the project root or `.opencode/` (using `mcp.servers` when the file already uses it) |

The previous file is kept as `.baton-backup`. You're warned when a token would land in a project file git doesn't ignore.
On a server's page, **Test connection** checks an existing server the same way, **Add to other CLIs** copies it as is — into the same project or globally (keys included — they stay on your computer) — and **Delete** removes it.

### See what's loaded and used

**Tools → MCP servers** lists every MCP server your CLIs can see, grouped by where it's configured:

| CLI | Global | Per project |
|---|---|---|
| Claude Code | `~/.claude.json` (user), plugins, `managed-mcp.json`, claude.ai connectors | `.mcp.json` (shared, needs approval) · `~/.claude.json` → `projects` (local, just you) |
| Codex | `~/.codex/config.toml` `[mcp_servers.*]` | `.codex/config.toml` |
| Antigravity | `~/.gemini/config/mcp_config.json`, plugins | `.agents/plugins/*/mcp_config.json` |
| OpenCode | `mcp` in `opencode.json` or `opencode.jsonc` under `~/.config/opencode/` | `opencode.json` or `opencode.jsonc` |

- **What does the agent load here?** A project page and the 🔌 chip in a chat show the servers that apply in that folder. The closest scope wins (local > project > global), and servers that are off, not yet approved, or overridden are marked.
- **What did it actually use?** Calls are read from Claude Code and Codex transcripts: count, tools, last used, and which sessions used them. Servers nobody calls just cost context.
- **Is it connected?** ↻ / *Check connections* runs `claude mcp list` in that folder. Sessions started from Baton also record each server's status, and a failed or unauthenticated server is flagged while the reply streams.
- Environment variables and header values are never shown in the browser, and token-looking arguments and URL parameters are masked.

## Terminal

Open a real terminal along the bottom of Baton. Run a skill or plugin install command (`npx skills add …`, `claude plugin install …`, `codex plugin add …`) or a quick check without going to a terminal on the PC.

- **Where** — **Tools → Skills → Install skills from a terminal** (your default folder), **⋯ → Open a terminal in this folder** in a chat, or the same item in a project's **⋯** menu. Baton asks to confirm only the first time.
- It works like a terminal on the PC: arrow-key menus, answering prompts, Ctrl+C and sign-in screens. On a phone, the buttons on top send Esc, Tab, Ctrl+C and the arrow keys.
- Terminals keep running when you go to another page or reload, and come back folded at the bottom. `+` opens another terminal in the same folder, and `×` on a tab ends that terminal and anything running in it. Drag the top edge to change the height.
- Skills and MCP servers you install show up in Tools right away.
- It runs on the computer running Baton, with your account's permissions. It also works from devices connected remotely, such as your phone, so only run commands from sources you trust. Requests another website tries to send through your browser are refused. Restarting Baton ends open terminals.
- Works on Linux, WSL and macOS (with `python3` the terminal follows the panel size; without it, Baton uses the `script` command). Not available yet when Baton runs on Windows without WSL.

## Use it from your phone

Baton listens on `127.0.0.1` only. **Get started → Phone** walks you through it:

1. Install [Tailscale](https://tailscale.com/download) on your computer and sign in.
2. Install Tailscale on your phone (scan the QR code) and sign in with the same account. Baton notices when your phone joins.
3. Press **Share to my devices**, then scan the QR code with your phone camera. It's reachable only inside your own tailnet, never the public internet.
4. **Add to Home Screen** and turn on notifications in Settings (iOS allows web push only for home-screen apps).

There is no password: Baton trusts the Tailscale identity of the request. To allow only specific accounts, start Baton with `BATON_ALLOWED_LOGINS=me@example.com`. If you open Baton under a name other than `localhost` or `*.ts.net`, it refuses for safety; add the name with `BATON_ALLOWED_HOSTS=devbox.lan`. See [SECURITY.md](../SECURITY.md).

## Project shared memory

When you switch between Claude Code, Codex, Antigravity and OpenCode on the same project in Baton chat, Baton shares project decisions, feedback/conventions, gotchas, active state, recent cross-CLI activity and running dev servers automatically:

- **Automatic by default:** After each finished Baton chat turn, Baton records a zero-token activity bridge + neutral session reference log (`.baton/sessions/*.md`) right away, extracts durable memories with a lightweight AI after a short debounce, and periodically consolidates ("Dream") older or duplicate notes while keeping user-pinned rules untouched.
- **Prompt-cache friendly:** New sessions receive compact working memory (up to 4,000 chars, including smart recall matched to your request); continuing sessions receive only changes from *other* sessions (0 extra tokens when nothing changed).
- **Stay in control:** Baton organizes categories automatically behind the scenes. Tap **Save to shared memory** in the chat's `⋯` menu whenever you want AI to summarize the conversation so far immediately, or tap the `🧠` indicator / open the project page to view, search, edit, consolidate (`✨`), or turn shared memory off per project. Choose the extractor tool/model in **Settings → AI Briefing · Shared Memory**.

## Questions from the agent

When an agent needs you to choose, you answer in the chat:

- **Claude Code** — its question tool (AskUserQuestion) shows up as a card with the options, multi-select and your own text — one question per page, then a review page and Submit. The reply continues once you answer. If you're not looking, your phone gets a notification.
- **Every CLI** — when a reply ends with a question and a short list of choices, the choices become buttons. Tapping one sends it as your next message. Several numbered questions with choices get the same one-per-page card, and your answers go back as one message.

## Working folders

Browse subfolders when starting a session or moving its working folder, and search projects by name or path. The default working folder is `workspace` under the **home of the account running Baton**, if that directory exists; otherwise it is the home folder. Baton does not create `workspace` automatically. Choose a different folder in **Settings → Working folders → Default working folder → Change** to use it for new sessions. On a phone, the browser still shows folders inside the home directory of the computer running Baton.

**New work area (several AIs at once):** When you start a session in a Git project, choose **New work area** instead of **In this folder**. Baton makes a separate folder next to the project (`<project>-worktrees/<name>`) on its own branch (`feat/<name>`, `fix/<name>`, etc.) and starts the AI there (a git worktree). Your folder stays as it is, so another AI changing the same project never mixes files with it, and each task becomes its own PR. If another AI is already working in the folder, Baton recommends a new work area.

- **Start point:** the repository's default branch, freshly fetched when it has a remote, or the current working branch. Uncommitted changes don't move over.
- **Branch:** the new branch doesn't track the remote `main`. Prefix defaults to **Auto**, or you can pick any of the 11 Conventional Commits prefixes (`feat/`, `fix/`, `refactor/`, `chore/`, `docs/`, `test/`, `perf/`, `style/`, `ci/`, `build/`, `revert/`), **No prefix**, or type one directly like `fix/login-bug`. With **Auto** and no name (or non-ASCII text), it starts on a temporary branch (`task-MMDD`) and the AI renames it with a fitting prefix and topic before pushing; if you pick a specific prefix and leave the name blank, the AI keeps that prefix.
- **Settings files:** git-ignored `.env` files are copied automatically, except files git wouldn't ignore in the new folder (they could be committed). List other files in a `.worktreeinclude` file (one path per line). `node_modules` is never copied; the AI asks before installing.
- **One place:** a work area's sessions, shared memory and dev servers appear under the original project, labelled with the branch. In the project's **Git tab**, switch between the original folder and each work area to inspect files, diffs and commits or ask the AI.
- **Removing:** once a PR is merged, use the **Remove** button in the project's Git tab to clean up the folder and local branch safely (Baton checks PR merge state, uncommitted changes and unique `.env` files first). Past chats stay readable under the original project and are never continued in the original folder.

## Look and feel

Wide screens get a studio layout with a sidebar; phones keep the compact one. Pick a color palette (Default, Forest, Nord, Dracula, Tokyo Night, Monokai, Rosé Pine) and light / dark / system brightness in **Settings → Appearance & language**.

## Updates

Automatic release checks and new-version alerts (Home banner, inbox and push) are disabled and cannot be enabled. **Update now** switches to the new release, installs its packages and restarts Baton — sessions and settings stay. Installs from the install line only ever move between releases; a checkout of the `main` branch pulls `main` instead. If you installed from a zip, or the Baton folder has local changes, you get the steps instead. Installed with `git clone` before 0.8? Run `git fetch --tags && git checkout v0.8.0` in the Baton folder once, and from then on it follows releases. Check manually any time from **Settings → Baton version · Updates**.

## How it works

```
 your CLIs ──write──▶ session files (~/.claude, ~/.codex, …) ──read──▶ Baton ──▶ browser / phone
                                                       ▲                 │
                                                       └── claude -p --resume, codex exec resume, … ◀── you send a message
```

Baton is a small Node.js server with no build step. It reads the CLIs' own session files and runs the CLIs themselves. AI requests use the provider configured for each CLI. Its own state (pins, briefs, settings) lives in `data/` on your computer.

## Troubleshooting

| Problem | Fix |
|---|---|
| A CLI shows *Not installed* right after installing | Press ↻ on Get started. On Windows, restart Baton so it sees the new PATH. |
| Works in my terminal, fails from Baton | Export the needed variables in your login shell config (`~/.bashrc`, `~/.zshrc`) and restart Baton. |
| Port is taken | Baton automatically selects and remembers a free port. If you explicitly set `BATON_PORT`, unset it to restore automatic selection. |
| Windows: Codex / Antigravity misbehave | They work best inside WSL. See [Windows: install in WSL](#windows-install-in-wsl-step-by-step). |
| A dev server won't open on the phone | Vite and friends block unknown hosts — set `server.allowedHosts`. |
