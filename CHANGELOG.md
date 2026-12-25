# Changelog

All notable changes to Baton are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed
- Verified with Claude Code 2.1.352, Codex 0.180.0, Antigravity 1.6.4 on Linux (weekly automatic check).
- Verified with Claude Code 2.1.345, Codex 0.179.0, Antigravity 1.6.0 on Linux (weekly automatic check).

## [0.20.0] - 2026-12-16

### Added
- **Wrap up work areas that switched branches (#244).** When a Baton work area ends up on a second or third branch, you no longer get just a yellow `⚠` warning. The chat banner (**Resolve branch**), the project's Git tab and the session **⋯ → Resolve branch switch** menu open one **Resolve Work Area Branch** sheet. From there you can **Switch to current branch** (the previous branch is deleted only when it is merged, or has no new commits and is already pushed; unpushed work is always kept), or **Revert to original branch** and optionally open the new branch in a separate work area. Adopting `main`/`master` or a detached HEAD is blocked.
- **Merged-PR banner in work-area chats (#244).** Once a work area's PR is merged, the chat says "PR #N is merged. Start your next task in a new work area." with **Remove work area** and **New work area** buttons, and the project's Git tab makes cleanup the main button for that work area. The **Remove work area** sheet also shows the original branch's status and can delete it along with the work area when that is safe.

### Changed
- **"Continue in another CLI" takes your own message (#245).** The message box now opens empty instead of pre-filled with "Please continue". Type a new question or a different direction, or leave it empty to just continue. The receiving CLI is no longer told the switch happened because of usage limits.
- **Shorter branch chip on mobile session cards (#244).** A work area that changed branches shows `⚠ <current branch>` instead of `⚠ A → B`, so the current branch is no longer cut off. The original branch is in the tooltip and the banner.
- **Bilingual, low-friction issue templates (#248).** Bug reports and feature requests on GitHub accept Korean or English, and only one field is required. Environment details are optional.

### Fixed
- **The "New session" button stays visible above the terminal (#253).** On desktop, the `+ New session` button was partly or fully hidden behind the bottom terminal, whether open or folded. On mobile, the running-sessions pill now also moves above the terminal.
- **No more 1px scroll jitter on desktop (#252).** Viewport workarounds meant for iPhone/iPad Safari also ran on desktop browsers, which caused a 1px scroll twitch when switching screens, focusing inputs, clicking buttons or returning to the tab. They now run on mobile browsers only.

### Docs
- **Revamped README (#247)** with a comparison table, refreshed screenshots and an interactive demo GIF (English and Korean).
- **Five new architecture guides (#246)** on the docs site: system design map, CLI runtime, routines, security & remote access, and MCP & skills.

## [0.19.0] - 2026-12-10

### Added
- **Live tool approval cards for Claude Code (#237, #241).** When Claude Code needs permission mid-turn (including protected paths or safety rules in Full access mode), Baton now pauses and shows an interactive approval card right in the chat instead of immediately denying the tool. Review the full command, file diff (`replace_all` scope included), protected path, reason, and exact allow patterns, then choose **Allow once**, **Allow for this response**, **Always allow** (scoped by settings destination when permitted), or **Deny** with an optional reason. Long inputs require loading the full content before allowing, withdrawn requests (`control_cancel_request`) close automatically, and background runs send the same push/desktop/inbox notifications and Home "Needs you" / Routine waiting banners as questions.
- **Terminal MCP installation entry point & streamlined direct-input tab (#240).** Open **Tools → MCP** to install MCP servers straight from Baton's built-in terminal, or switch directly to the **Direct input** form when adding a server manually without extra intermediate steps.

### Changed
- **Clearer permission-denied banners with blocked commands, reasons, and honest retry actions (#237, #238).** When a turn finishes with blocked tools across Claude, Codex, Antigravity or OpenCode, Baton now preserves and displays the actual blocked command/target and reason (`deniedDetails`) instead of just a tool name, records the run's permission level (`perm`), and shows accurate CLI policy guidance + a **View global CLI settings** shortcut when a Full access turn was blocked rather than a misleading "Retry with Full access" button. Non-full blocks also offer **Keep Full access for this session** alongside one-turn retry, and Home's "Needs you" inbox reflects detailed summaries and `Execution blocked` badges.

### Fixed
- **OpenCode permission-denial false positives (#238).** Ordinary shell, OS (`EACCES` / `Errno 13`), and SSH `Permission denied` errors are no longer mistaken for OpenCode permission-engine refusals.
- **MCP Add flow reliability and navigation (#239).** Fixed the stuck completion screen when registering an MCP server, improved back/reset behavior, guarded stale async responses on screen exit or paste edits, and handled Windows paths cleanly via `fileURLToPath`.

## [0.18.1] - 2026-12-07

### Changed
- **Unified extension API wrapper (`api.interceptApi`).** Extensions can now wrap any core `/api/*` JSON endpoint (for example `/api/limits`, `/api/mcp/presets`, `/api/settings`, or `/api/runs`) with a single `api.interceptApi(method, pattern, handler)` primitive—supporting request body inspection/rewriting, response overrides, and policy blocking—while removing redundant feature-specific hooks (`registerMcpPresets`, `registerConnectPresets`, `registerSkillCatalog`, `prepareRun`). Core behavior with no extensions installed is unchanged. See `docs/extensions.md`.

## [0.18.0] - 2026-12-06

### Added
- **Routines (Beta) — PC visual flow builder & natural-language drafting.** Open **Tools → Routines (Beta)** to create multi-CLI workflows from plain language (AI generates the steps, inputs, repeat loops, and human approval checkpoints) or edit them in a two-column visual flow editor with automatic previous-step output handoff and automatic loop verdict instructions. Launch saved routines or starters (including PR cross-review, work doc & upload, and Jira/issue → MCP report → upload) directly from chat via `@` mention (`Routines` tab) or **⋯ → Run routine**, with one-click CLI/model swapping before running and a two-column live run workspace.
- **A terminal inside Baton.** Open a real terminal along the bottom of the page from **Tools → Skills → Install skills from a terminal**, **⋯ → Open a terminal in this folder** in a chat or project, or the **Terminal** button above Usage & limits in the sidebar (click again to fold it), and run skill or plugin install commands (`npx skills add …`, `claude plugin install …`) without leaving Baton. Arrow-key menus, prompts and Ctrl+C work as in a normal terminal, phones get Esc, Tab, Ctrl+C and arrow-key buttons, and terminals keep running across pages and reloads. Installed skills and MCP servers show up in Tools right away. Baton asks to confirm the first time. Works on Linux, WSL and macOS.
- **Optional extensions for company or self-hosted setups.** Baton can load add-ons from `extensions/<id>/` (custom sign-in, API routes, CLI overrides, offline mode, catalog presets and UI slots) without touching core files. With no extensions present, nothing changes. See `docs/extensions.md`.
- **Edit each CLI's permission files inside Baton.** Settings → **CLI permission files** opens Claude, Codex, Antigravity and OpenCode config files in an editor with syntax checks and a `.bak` backup, or starts a chat where the AI explains your active rules and helps change them.

### Changed
- **Simpler permission picker.** The Simple/Developer split and per-CLI default dropdowns are gone from Settings. Chats offer Read-only, Auto, Use my CLI settings (Claude, Codex, Antigravity) and Full access; OpenCode keeps three options because Auto already follows `opencode.json`.

### Security
- **Other websites can no longer reach Baton through your browser.** Baton now answers only under its own name (`localhost`, `127.0.0.1` or your `*.ts.net` address), refuses requests sent from other sites, and accepts changes only as JSON. Before, only the terminal had these checks. If you open Baton under another name, add it with `BATON_ALLOWED_HOSTS`.

### Fixed
- **Claude Code skill requests stay in chat history.** The text you typed after `/skill-name` no longer disappears when you reopen the chat.
- **OpenCode JSONC configs are supported.** Baton can install or remove MCP servers and connect custom model providers in existing `opencode.jsonc` files while keeping your comments and settings.
- **Merged work areas that moved to a new branch now offer cleanup.** If the AI started a new branch inside a work area and that branch's PR was merged, the Git tab now marks it **Merged** and suggests cleaning it up, like any other merged work area. Cleanup removes only the folder and keeps that branch. The ⚠ branch-switched badge stays as before.

## [0.17.0] - 2026-12-06

### Added
- **Preview a remote branch in the original folder.** When another work area is using the local branch, open its last fetched remote commit from the branch picker. The project shows the preview source and offers a shortcut back to the previous branch when available.
- **Open a work area in VS Code.** On the PC running Baton, a chat's ⋯ menu has **Open work area in VS Code** (or **Open project in VS Code** for a chat in the original folder), and the Git tab has a **VS Code** button next to the selected work area. The folder opens as its own VS Code window, or VS Code switches to the window that already has it open. When Baton runs in WSL, the folder opens through VS Code's WSL extension. If VS Code or the WSL extension seems to be missing, Baton shows what to install instead of a button that does nothing. These options are hidden when you open Baton from a phone or another computer.
- **Refresh from the desktop header.** Use the refresh icon on list pages and in chat to fetch the latest data in Baton.
- **Search a project's sessions and narrow them to one branch.** The project page's session list has a search box (title, chat text, branch) and a branch picker listing the original folder and every work-area branch with its session count, so a session from a past work area is easy to find again. The search and branch stay set when you come back from a chat.
- **Switch the original folder's branch from the project page.** Tap the branch chip (e.g. `main`) at the top left of a project to pick another branch, including one that only exists on the remote, and switch without a terminal. Baton refuses while anything could be mid-work there: a running AI session or terminal CLI in that folder, any uncommitted change (new untracked files too), a merge or rebase in progress, a detached commit no branch holds, or a branch another work area already uses.

### Fixed
- **Chat settings stay with each session.** Changing the model, reasoning effort, or permissions in one chat no longer changes another chat you already used, and each chat keeps its settings when you reopen it. The values shown under the message box are the ones Baton sends, and your latest choice is still the starting point for new chats.
- **Links in chat replies open in a new tab.** A regular click keeps your Baton conversation open, including when you follow a link from a reply that is still streaming.
- **No more false "open in a PC terminal" warning on OpenCode chats.** An OpenCode chat run only from Baton (for example in a split pane next to another OpenCode chat in the same folder) could show "This session is also open in a PC terminal" right after its reply finished. Baton now recognizes OpenCode's own helper processes and its own runs, matches a terminal to the session it continues, and drops the warning on its own once it no longer applies.
- **Mobile rename dialog stays above the keyboard.** The name field and Save and Cancel buttons stay visible when iOS moves the viewport to open the keyboard.

## [0.16.0] - 2026-12-02

### Added
- **Run several AIs on one project in separate work areas (git worktrees).** Start a new session in a **New work area** to create a separate folder (`<project>-worktrees/<name>`) and branch (`feat/`, `fix/`, `chore/`, custom `prefix/name`, or no prefix, with automatic AI branch renaming when left blank or written in non-ASCII text) from the latest default branch or current branch. Git-ignored `.env` files (and `.worktreeinclude` entries) are copied automatically when safe (never ones git would commit), and the work area's sessions, shared memory and dev servers stay grouped under the original project. Deleted work areas stay readable as read-only instead of falling back to the original folder.
- **Work area management in the Git tab and mid-chat splitting.** Switch between the original folder and each work area right inside the project's Git tab, pull fast-forward updates into the original folder, inspect merged PR status, remove single or multiple finished work areas safely (checking PR merge state, uncommitted changes, active runs/servers and unique `.env` files plus optional branch deletion), and split an ongoing chat from the original folder into a new work area with optional safe transfer of uncommitted changes.
- **Ask the AI about a change straight from the Git tab.** The diff viewer (one file, all changes, or a commit) has an **Ask AI** button, and each changed file in the Git tab has a small chat icon. Pick an open pane, a recent chat in the project, or a new chat, and Baton puts the file path and a short diff excerpt in that chat's message box, so you only type the request ("undo this", "explain why"). Long diffs are not pasted; the AI gets the `git diff` / `git show` command to read them itself. In the desktop split view, open panes are listed first and the text goes into their message box without replacing anything.
- **"Needs you" inbox on Home.** Conversations waiting on you (a question, a blocked permission, a usage limit or a failed run) are gathered at the top of Home, with a count on the Home tab, so you can jump straight to them when several AIs run at once. It updates while Home is open; blocked, limited and failed runs leave the list once you've opened that chat, and questions stay until you answer or dismiss them.
- **Remaining token/limit popover in the desktop sidebar.** Hover the bottom of the desktop sidebar to inspect live CLI usage limits at a glance without leaving the current conversation.

### Changed
- **Easier split-pane session picking.** "Open session in split pane" now lists the newest sessions first (pinned sessions no longer crowd the top), adds a search box, and offers a new session in another project.
- **Switch projects from the project panel.** Click the project name at the top of the side panel to show another project's sessions, memory and environment, even when none of its sessions are open.
- **Simplified Settings and new work area options.** Removed the advanced/company environment settings UI and company-account connection form (Baton picks up terminal CLI configurations automatically), and removed the redundant `node_modules` link and `.env` copy checkboxes from new work area creation (`.env` files copy automatically with an inline note).

### Fixed
- **Test isolation and deletion boundary guards.** Enforced per-run app/HOME isolation for offline checks and `compat-smoke`, guarded trash purge paths (`server/trash.js`) against out-of-bounds directories and path traversal while still cleaning up OpenCode archive records, and verified `HEAD` OID invariance before `git reset --hard` during workspace splits.
- **Bigger memo editor.** The project memo box (and the other multi-line message boxes, like handing off to another AI or scheduling a message) is now much larger: on desktop the dialog is wider and the text area takes about half the screen height, so long memos are easy to read and edit.
- **Renamed sessions keep their name in alerts.** The "responding" pill, reply/question alerts, scheduled-message alerts and alerts for sessions continued in a PC terminal now use the name you gave the session in Baton (even when renamed mid-run), not the CLI's own title.
- **Long Antigravity chats no longer turn into "(untitled)".** Antigravity clears its saved first message on very long conversations (around 700 steps); Baton now reads the first message from the conversation itself, so the title stays.
- **"Send when the limit resets" shows up again for Claude Code.** Claude Code changed its limit message to "You've hit your 5-hour limit · resets …", so Baton treated it as a plain error and only showed the error card without the schedule button. Limit detection now covers this wording (plus weekly limits and Google-style `RESOURCE_EXHAUSTED` messages), and the "limit 100% used" banner also has a **Schedule** button in case a future wording slips through.
- **Work area chips show the real branch name.** A work area started without a name used to be labelled with the first words of your message, so the branch chip in the session list, chat header and Git tab read like a sentence. The chip now always shows the branch (a name you typed yourself stays in the tooltip), and new work areas no longer store the message as a name.

## [0.15.0] - 2026-11-29

### Added
- **Split chat workspace on desktop.** Open multiple conversations side by side, resize panes, and view project context alongside a chat. Collapse the sidebar to make room.
- **Structured questions in Codex and OpenCode 2.** Supported runs can show question cards in chat as the AI asks for input.
- **Edit and test MCP settings inside Baton.** Update an existing server or add one from a preset, a pasted configuration, a command, or a URL. Test the connection before saving.
- **Start a development server from chat.** When the AI proposes a way to start your server, open it from the chat card. Baton keeps it running independently, detects the actual port if it changes (for example, Vite moving from 5173 to 5174), and offers remote access over Tailscale. The card shows recovery actions if startup or remote access fails.
- **Actionable Git tab with working-tree and commit diff viewer.** Projects backed by Git now show a dedicated `Git` tab (on mobile, desktop, and the docked project drawer) with branch sync status (`ahead/behind`), changed files with `+add/-del` stats, and clickable diffs for modified files, untracked files, and recent commits. Non-Git projects omit the Git tab and chips completely.

### Changed
- **Simpler Skills and MCP lists.** Your own configurations appear first. Built-in and automatically managed entries are grouped together and expand when they match a search.
- **Running development servers appear automatically.** Detected HTTP servers appear after running for five seconds. Pin the ones you want Baton to restart. Old automatic registrations have startup disabled and can be unpinned without stopping a running server. Baton removes stale automatic entries for temporary projects. The setup sheet can ask the AI to find an existing startup command and keeps manual setup under **Advanced**.
- **Project detail screen redesigned with tabs and compact shared memory.** Added a top summary & quick-action bar (Git branch/dirty state, dev server status, repo link, and `+ New session` / `Open latest session` / `Split view`). On mobile and narrow screens (`< 1100px`), project sections are organized into `Work` (sessions, memo, dev servers, and a 3-item shared memory preview), `Memory`, and `Env & Git` tabs. On desktop (`>= 1100px`), the 2-column layout keeps sessions, dev servers, and Git on the left while balancing the right column with a persistent memo above `Memory` / `Env & Git` tabs and a scrollable memory list. Shared memory now supports 8-item pagination, line clamping, pinned/auto filtering, and preserved search focus; empty linked services, skills, and MCP sections render as compact single-row cards.
- **Shared memory stays small and keeps your preferences in front.** Memory now has an *archived* tier: items that are still true but no longer needed day to day stop being sent to the AI by default, yet come back when a request matches, and never show up as "revoked" in other running sessions. Baton now holds the size in code: past 25 active items the consolidation pass runs early (30 minutes instead of 6 hours), past 30 the oldest items are archived, and at most 5 work-in-progress notes stay active (notes linked to an open issue are kept; closed-issue or 14-day-old ones are archived). Your feedback (style rules and conventions) is sent first, then memories matching your request, then the newest of the rest. Each extraction adds at most 2 items, and undecided proposals are no longer stored as decisions. The memory list gains an **Archived** filter with **Archive** / **Restore** buttons.
- **See what shared memory was sent with each message.** Tapping the memory note under a chat message now opens the exact sections Baton attached to the prompt (your preferences, recalled memories, decisions, work in progress, other sessions' activity, running dev servers). The brain emoji is replaced with a brain line icon that matches Baton's icon set.

### Removed
- **Project status bar, dozing-project nudges, and AI project briefings.** Removed the 4-state segmented bar (`Active / Paused / Done / Archived`), daily dozing-project reminders (`server/nudge.js`, tab badge, Home cards, and Settings reminder options), and one-shot AI project briefings (`server/brief.js` and the top "Where was I?" card). Opening a project now jumps straight to its sessions, git log, memo, and shared memory. Old folders can still be hidden via **Hide from list (archive)** in the project `⋯` menu, with an **Archived** filter shown only when archived projects exist; previously paused/done projects stay visible as normal projects.

### Fixed
- **Fewer false question cards.** Explanations formatted like FAQs stay as ordinary chat text.
- **No more "finished" notifications for chats that weren't running.** The session watcher treated any touch of a session file as work. Antigravity's empty `-wal` file changes whenever the database is merely opened, and a session id that appeared in several folders kept resetting the watcher, so pings arrived for long-finished chats, often two at once. A ping now needs new messages in the transcript.
- **Shared memory keeps fewer, better items.** Merged items are no longer cut off mid-sentence at 260 characters (the limit is now 400 and cuts at a sentence end). The extractor and the Dream cleanup now drop plain work history that git already records (PRs opened or merged, reviews posted, releases) and keep only the reason or lesson behind it. Turns with nothing to remember, such as a small edit with no explanation, no longer trigger a background extraction call.

## [0.14.0] - 2026-11-28

### Added
- **Project shared memory across AI CLIs.** Conversations in Baton chat now share decisions, conventions, gotchas, active state, recent cross-CLI activity, and live dev servers within the same project without repeating context. Uses a 3-speed lifecycle (instant zero-token activity bridge + session reference logs, debounced lightweight AI extraction, and periodic "Dream" consolidation), Korean+English smart recall, delta-only injection after turn 1 (preserving prompt caches), a single **Save to shared memory** action in the chat `⋯` menu for on-demand summarization, per-project toggles, and Settings controls for the extractor tool/model.

### Changed
- Verified on Linux with Claude Code 2.1.326, Codex 0.172.0, Antigravity 1.5.13 and OpenCode 2.3.2.
- **Desktop notifications now use the system notification center.** On PC, Baton shows notifications through the browser's Notification API (Windows taskbar corner, Ubuntu/GNOME banner, macOS banner) instead of in-page cards; allow notifications via Settings → Notifications → Push. The white "Response complete" in-app toast is gone (phones keep their push notification).

### Fixed
- **Antigravity plans show up in the chat again.** In plan mode Antigravity now writes the plan to a file (`implementation_plan.md`) and replies with only a `file://` link, which can't be opened from a phone. Baton now shows those plan files inline after the reply, live and when reopening the conversation.
- Compatibility checks keep pinned CLI versions from updating themselves mid-check (Antigravity replaced its pinned test binary, so checks silently tested a newer version), and the weekly job restores or re-downloads a test copy that already did (maintainer-only).
- **Phone: the bottom tab bar stays anchored at the bottom while scrolling, and opening a chat from a notification no longer leaves a large blank gap.** On phones (`<= 759px`), Baton now uses a locked flex app shell with inner scrolling (`main.view`) instead of a `position: fixed` tab bar over a scrolling document, and chat views fill `100%` of the shell whenever no keyboard is open while re-syncing and flushing the viewport on notification launch/resume.
- **Shared memory skips temporary folders on Windows too.** `/tmp` paths were not recognized as temporary on Windows.
- **Scrolling no longer snaps back to the top after coming back to the app.** The "reset the displaced viewport" step could fire on every scroll when the browser kept a leftover viewport offset, so each scroll down jumped straight back up until the app was restarted. The reset now waits while you are scrolling and runs at most once every 5 seconds.

## [0.13.0] - 2026-11-21

### Changed
- Verified on Linux with Claude Code 2.1.318, Codex 0.171.0, Antigravity 1.5.13 and OpenCode 2.3.2.
- The weekly compatibility check now says which CLIs it skipped and why (maintainer-only).
- **OpenCode 2 is now the version Baton supports (verified with 2.3.2 on Linux).** OpenCode 2 is a new package (`@opencode/cli`) that keeps sessions in new tables, takes the reasoning level as part of the model name and runs a shared background server. Baton now reads OpenCode 2's sessions (including the ones it carries over from OpenCode 1), shows its models with their reasoning levels, and gives every run its own short-lived OpenCode server, so restarting Baton never stops the OpenCode you use in a terminal. Briefs and drafts made with OpenCode no longer show up in OpenCode's own session list. New installs from Settings get OpenCode 2.

### Removed
- **OpenCode 1 is no longer supported.** If you still have it, chatting with OpenCode in Baton tells you to update, and Settings → Get started has an Update button. It runs OpenCode's own `opencode upgrade --major`, which replaces OpenCode 1 with the newest OpenCode 2 however you installed it. Your sessions are moved over the first time OpenCode 2 starts.

## [0.12.0] - 2026-11-14

### Added
- **Boxes: collect sessions by keyword, like mail folders.** Tap the box icon next to "Select" in the Sessions tab, make a box with a name and keywords (type one, tap Add, repeat), and every session whose title or first message contains a keyword shows up in it, whether you started it or a script did. Each box shows how many sessions it holds, how many came in today, a 14-day chart of how many arrived per day, and the sessions grouped by day with their latest reply, so you can check now and then that a recurring job ran and what it came back with. Boxes only collect: nothing is hidden anywhere else.

### Changed
- **Sessions you didn't start yourself get their own spot on Home.** Sessions labelled "Auto" or "External run" no longer fill up "Continue" or count toward "this week". They show in a separate "Automated & external runs" section below it, with today's count and an "All" link. Sessions that are running right now and pinned ones still show at the top.
- **The "Delegated" label is now "External run".** The old name suggested someone handed the task over on purpose, but Baton only knows that a session was run outside Baton and actually worked with tools (not that anyone delegated it). The new name says just that.

### Fixed
- **The memo editor no longer jumps up when you start typing or deleting.** Resizing the editor to fit the text briefly shortened the page, so the browser pulled the scroll position up on the first keystroke. The page height and your place are now held while it resizes.
- **Tapping a session in a project no longer does nothing.** If you started a new chat, left before the reply finished, and later tapped that same session, Baton ignored the tap (the address changed but the screen stayed), and only a refresh opened it. Baton now forgets its "skip the next redraw" note as soon as you navigate.

## [0.11.1] - 2026-11-14

### Fixed
- **Tapping the project memo now opens the editor right where you were reading.** Before, a long memo jumped the page away and the cursor ended up off-screen. The cursor now lands on the line you tapped and the page scrolls so that line stays under your finger.
- **Scrolling on Home, Projects, Sessions, Tools and Settings is smooth again.** Coming back to the app (switching windows, tapping a notification) threw a scrolled page back to the top, because the "fix the viewport" step mistook "the page is scrolled" for "the keyboard left the screen offset". The repaint workaround no longer nudges the page while you are scrolling, restoring your place after a refresh yields as soon as you touch, scroll or press a key, and refreshing a screen keeps your scroll position instead of flashing to the top. The top and bottom bars are no longer blurred (a blur over moving content flickered), and pull-to-refresh no longer slows every scroll down.
- **OpenCode sessions run from a temporary folder (`/tmp`) now get the "Auto" label**, like Claude, Codex and Antigravity already did. Before, OpenCode only tagged sub-sessions, so throwaway runs from scripts and tests looked like your own sessions. Sessions started from Baton are never tagged.
- **No more brief "working on the PC" flash when a reply you started in Baton finishes.** For a second or so after a run ended, Baton still remembered the finished process as busy and labelled the session as open in a PC terminal. It now drops a process the moment it has exited.
- **OpenCode sessions now show "working in the background" while a reply is in progress**, and the chat follows along on its own. Before, an `opencode run` started by a script or dashboard never showed as running and the conversation only updated after a manual refresh. Baton reads the unfinished reply from OpenCode's database and checks that an `opencode` process is still there to finish it, so abandoned runs don't stay "working".
- **"Finished" notifications now fire for OpenCode sessions.** The watcher looked for a file that doesn't exist for OpenCode 1.x (its sessions live in a database), so it never saw them working.

## [0.11.0] - 2026-11-14

### Changed
- **"Auto" permission means the same on every CLI**: everyday work inside the project (edit files, run the project's tools, commit with git, install packages, use the network) runs without "Full"; work outside the project and destructive actions stay blocked. Before, each CLI read "Auto" differently. **Codex** now runs with network access, and the repository's git folder and package caches are writable, inside its sandbox, so commits, pushes and installs work. Before, all three failed. **Antigravity** now runs common development tools (git, npm, node, python, …) through allow rules added on top of your own. Before, it couldn't run any shell command and the reply ended empty. The permission picker shows what "Auto" covers for the selected CLI.
- Version checks now verify the permission levels too: `compat:check` requires the flags and values Baton passes and runs a model-free Codex sandbox probe, and `compat:smoke` adds a required "everyday work (auto)" step (git commit + network from a command) for every CLI. See docs/compatibility.md → Permission levels.

### Fixed
- **Phone: the tab bar no longer rides up the screen after coming back to Baton**, and tapping a notification while Baton is open goes to that chat inside the page. After a keyboard or app switch, iOS could keep a shifted viewport so the fixed tab bar floated mid-screen and moved with every scroll; Baton now resets it when the app returns.
- **OpenCode "Full" permission really approves everything** (`--auto`). It used to pass the same arguments as "Auto".
- **Codex shows "🔒 blocked by permissions"** with **Retry with full permissions** when its sandbox stops a command. Codex reports these as ordinary failed commands, so the card never appeared.
- **Chat warnings stay in view**: the usage-limit warning, the "hit the limit" card, the "blocked by permissions" card, errors and the "also open in a PC terminal" warning now sit just above the message box instead of at the top or in the middle of the conversation, so you see them without scrolling.
- **"Hit the limit" no longer disappears**: how a session's last run ended (limit, blocked tools, error) is remembered until you send again or close the card with ✕. Switching apps, leaving and coming back no longer wipes it.
- The near-limit warning shows when the limit resets and appears even when only one CLI is installed (then without the hand-off buttons). Its button now says **Other CLI** instead of the vague "Hand off", and the two buttons sit together.
- Loading older messages no longer pushes the "continued from…" banner into the middle of the conversation.
- **Baton's own background calls no longer show up as your sessions**: project summaries, skill / MCP drafts and connection checks used to run inside Baton's own folder, and OpenCode and Antigravity keep every such call as a real session, so stray sessions appeared under the "baton" project. These calls now run in one dedicated temporary folder outside every project, their sessions are hidden, and anything recorded in that folder (or left over in `~/baton/data` by earlier versions) is never listed.

## [0.10.0] - 2026-11-14

### Added
- **Fold long project memos**: a memo longer than about seven lines folds to a short preview with a fade; **Expand / Collapse** next to the Memo heading opens it, and Baton remembers your choice per project.
- Live compatibility checks now include trash/restore of the generated test session. Offline fixtures cover old/current Claude, Codex and Antigravity histories alongside existing OpenCode DB/JSON tests; Chromium tests cover reconnect, question recovery and two-tab answers in desktop/mobile viewports.
- Stronger live CLI compatibility checks: random-context resume, ordered transcripts, file reads/edits, command execution, Claude question/answer and concrete model catalogs, with exact binary/version evidence and typed output-shape reports.
- An isolated `npm test` suite shared by CI and automatic fixes, including four CLI protocol doubles, stop/concurrency and HTTP stream replay, compatibility policy checks and previously unconnected access/folder/Codex-index regressions.
- **Create skills by describing them**: Tools → Skills → **New skill**. Say what you want in plain words, choose everywhere (global) or one project, and which CLIs should use it. An AI CLI writes the SKILL.md (plus helper scripts when they help); you review, edit or ask for changes, then Baton saves it into every folder the chosen CLIs read — one copy per shared folder, so nothing shows up twice. After saving, try it straight away in a new chat with suggested prompts.
- Your own skills can now be edited (by hand or with AI), copied to other CLIs and deleted from the skill page. Overwritten and deleted skills are backed up in `data/skill-backups` for 30 days.
- **Skills on the project page**: each project now lists its own skills (one row per skill, with the CLIs that read it and how often it was used there), plus a **New skill for this project** button. Global skills are folded away underneath.
- **Add an MCP server from what its developer gave you, tested before it's added**: Tools → MCP servers → **＋** (also from Get started and a project page). Paste the URL and token, an install command (`claude|codex|agy mcp add …`), a README excerpt or a config snippet for another client: snippets and commands are read directly, anything else by an AI CLI with token-looking values masked first. The review screen shows exactly what goes into each CLI, in that CLI's own format, checked by re-reading it. Well-known servers moved to **Pick a well-known MCP**. Baton then starts the server itself and checks `initialize` + `tools/list` (stdio, streamable HTTP and legacy SSE), writes it into each chosen CLI in that CLI's own format, and asks each CLI whether it sees it (`claude mcp get`, `codex mcp get`, `agy mcp list`, or the config file). A failed test writes nothing; the AI can read the (secret-free) log and propose a fix.
- **Project-only MCP servers**: add a server for one project instead of globally — Claude Code local scope (or a shared `.mcp.json`), the project's `.codex/config.toml` (with an opt-in to mark the folder trusted, which Codex requires), an Antigravity workspace plugin, the project's `opencode.json` and `.cursor/mcp.json`. Warns when a token would go into a file git doesn't ignore.
- MCP server page: **Test connection** for an existing server; **Add to other CLIs** keeps a project server in its project (or copies it globally); project servers of Codex, Antigravity, OpenCode and Cursor can be deleted too.
- **Supported AI tool versions**: Settings → Supported AI tool versions (and each tool card in Get started) shows your installed CLI version next to the version this Baton release was verified with on your OS: Claude Code 2.1.318, Codex 0.169.0, Antigravity 1.5.8, OpenCode 1.19.5 (Cursor is unverified). Baton depends on each CLI's flags, output and session files, so a newer CLI can break a feature; see docs/compatibility.md for what each integration relies on.
- `npm run compat:smoke` (for maintainers): a live test of each supported CLI through Baton's own code: new session, resume, session list, transcript, one-shot, limits and model list. It also flags renamed or removed fields in the CLI's output and session files. It runs on your subscriptions in a separate test home, so your everyday sessions and sign-ins are untouched.
- **Weekly CLI auto-check** (for maintainers, Linux): `npm run compat:schedule` turns on a Saturday 00:00 job. It tests each CLI's new stable release on your subscriptions without touching your everyday CLIs. When the test passes, it opens a PR that bumps the verified version and merges it once CI is green. When the test fails, Claude Code tries a fix and opens it as a PR for you to review. A push notification tells you when something needs a look; nothing about it appears in users' Settings.
- **Update buttons for AI tools**: if your CLI is older than the version this Baton verified, **Update to vX** installs exactly that version, the same way the CLI was installed. If your CLI is newer and a newer Baton release verified it, **Update Baton** appears. The verified versions you see are always those of your Baton release, re-tested with its code before release.
- **Verified per OS**: the compatibility table records which CLI version was verified on Linux, Windows and macOS. Settings shows the version verified **on your OS** ("Verified (Windows): vX"), says so when your OS wasn't checked yet, and lists the other OSes only when they have something yours doesn't. Maintainers record Windows or macOS with `npm run compat:smoke -- --report`; the weekly job records Linux; `npm run compat:release` re-verifies before each release.

### Changed
- Automatic compatibility fixes explicitly use medium reasoning effort with the configured Claude model (Opus 5.5 by default).
- Manual compatibility reports must match the recording checkout's revision, OS and architecture and come from a clean worktree before they can update verified versions.
- Weekly compatibility checks also exercise unchanged CLI versions. Authentication/quota/environment failures do not trigger code fixes; network failures are retried once. Ready fix PRs require both exact old/new binaries and the full offline regression suite. Modified verifier files are restored before re-testing. Schema drift and missing/untyped baselines block auto-merge on all OS report paths.
- **OpenCode is no longer beta**: verified with OpenCode 1.19.5 on a live install (free models, no sign-in): chat, resume, session list, transcript, briefs and the model picker.
- The project page's MCP section shows only servers set up for that project; global servers are folded underneath. Folded sections remember whether you left them open.
- The project page's session list shows 4 sessions per page with previous / next buttons instead of growing with "Show more". Sessions picked in select mode stay picked across pages.
- Reorganized the English and Korean READMEs around product benefits, desktop/mobile screenshots and a three-step quick start; moved detailed setup and feature instructions into linked user guides.
- Clarified that Cursor integration is unverified, not officially supported, and has no current plans for official support; removed it from the README supported-tools list.

### Fixed
- Phone: the screen no longer goes black after leaving a chat (it used to stay black until you dragged it). Leaving a chat now closes the keyboard and stops the message list first, and each screen change asks the phone to repaint. (#71)
- Stopping or restarting Baton (Ctrl+C, a macOS service restart, closing the terminal) now also ends the AI replies still running, instead of leaving them running in the background.
- Antigravity sessions whose conversation files have been permanently deleted no longer reappear from stale summary database entries.
- Restoring a session preserves its Trash backup when the destination already exists or a backup file is missing, and rolls back files already moved if a later move fails.
- Delayed tool failures update the live chat display immediately, and completed replies no longer regain the typing cursor on a pending render frame.
- Long chat runs retain increasing event ids and archive older events for lossless replay during the server process lifetime; reconnects no longer use a truncated array offset.
- CLI output without a final newline is parsed, incomplete/nonzero exits cannot be reported as successful chat completion, and Stop terminates the Unix process group including tool descendants.
- Large compatibility reports are written to a temporary file before process exit instead of being truncated in a stdout pipe.
- CLI child processes receive a `PWD` matching their requested working directory, so OpenCode does not use the server's original directory for a new project.
- OpenCode configs in the newer `mcp.servers` layout are read correctly (and written in that layout); remote servers with header keys set `"oauth": false`. Cursor stdio entries include `"type": "stdio"`.
- Antigravity skills in `~/.gemini/config/skills` and a project's `.agents/skills`, and OpenCode / Cursor skills in their own folders, now appear on the Skills page and in the @ picker.
- Skill descriptions written as YAML block scalars (`description: >-`) no longer show a stray `>-`.

## [0.9.0] - 2026-11-08

### Added
- **Start Baton again without a terminal command or the port**: setup adds a **Baton** shortcut to the Windows Start menu and desktop, and a `baton` command on macOS / Linux / WSL (`~/.local/bin`). Both start Baton and open the dashboard, or just open the dashboard when Baton is already running. Run the installer again to get them on an existing install.

## [0.8.8] - 2026-11-08

### Fixed
- **Updating works from a branch that was already merged**: if Baton's folder is on a branch whose commits are all in `main` (e.g. after a merged PR), the update switches back to `main` and pulls instead of staying on the old branch. Other branches get the right manual command (`git checkout main && git pull`).

### Changed
- **Settings → Baton version card**: shows the current version and "Latest version: vX.Y.Z" with an Update button that is only enabled when a newer release exists. Opening Settings checks GitHub (at most every 5 minutes).
- **New-version alerts are disabled**: automatic release checks, Home banners, inbox and push alerts are off and cannot be re-enabled, including through saved settings or the API. Manual checks and updates remain available in Settings.

## [0.8.7] - 2026-11-08

### Added
- **Update and restart Baton from Settings**: a new "Baton version · Updates" card at the bottom of Settings shows the current version and any new release (update in one tap; Baton restarts and reloads on its own), plus a "Restart Baton" button so you never need a terminal just to restart.

### Fixed
- **The update sheet no longer offers a zip download on git installs**: if the new version is already on disk (pulled by hand) it just offers to restart; if Baton can't update itself (another branch, edited files) it shows the command plus a restart button. The zip link is only for zip installs.

## [0.8.6] - 2026-11-08

### Fixed
- **No more "MCP connection problem" note on every message for unused claude.ai connectors**: connectors that come attached to your claude.ai account (e.g. Google Calendar) but were never authorized no longer show "Needs auth" in the chat. The MCP panel still shows their status, and real connection failures are still reported.
- **OpenCode on Windows shows readable model names and effort levels**: Windows prints `opencode models --verbose` with CRLF line endings, so Baton couldn't read it and fell back to raw model ids with no effort choice. The list now parses the same as on WSL/macOS/Linux.
- **OpenCode models appear right after installing or signing in, without restarting Baton**: a missing CLI was remembered until restart and the model list was cached for hours. Baton now notices a newly installed CLI within seconds, refetches the list when an install/sign-in finishes, and also when OpenCode's sign-in (`auth.json`) or `opencode.json` changes from the user's own terminal.

## [0.8.5] - 2026-11-08

### Fixed
- **Claude Code no longer shows "Ready" with an old, expired sign-in**: a leftover `~/.claude/.credentials.json` from an earlier install counted as signed in. Baton now checks the saved login, and shows "Login expired" with the sign-in button (like Codex) when it was rejected or has been expired for over a week. A credentials file without a Claude login is no longer treated as signed in.
- **Deleting an OpenCode session from its database now works safely**: the session is archived in place and restored or purged together with the trash, and old JSON copies of a migrated session can't bring it back.

## [0.8.4] - 2026-11-08

### Fixed
- **Windows installation no longer fails with an unterminated-string error**: install and setup scripts use ASCII text so Windows PowerShell 5.1 can read them regardless of the system encoding. Windows CI now checks their encoding and parses them with Windows PowerShell.
- **Windows setup reports failures instead of continuing as if installation succeeded**: invoke `npm.cmd` explicitly, stop on dependency installation errors, and propagate setup/server failures to the installer. Existing files are described as downloaded files, not a completed installation. Windows CI exercises fresh installs, retries, release upgrades, and failure handling.

## [0.8.3] - 2026-11-08

### Fixed
- **Windows and WSL can run independent Baton installations without choosing ports manually**: native Windows defaults to 7421 and Linux/WSL to 7420, with separate fallback port ranges. Baton remembers the selected port across restarts and auto-start, checks installation identity before reusing a running server, and uses the actual port for setup and phone sharing.

## [0.8.2] - 2026-11-08

### Fixed
- **Claude Code and Codex show a sign-in button right after installing**: a fresh install was mistaken for "already connected with an API key", so the account sign-in button was hidden.
- **You can tell whether an install or sign-in is running**: the button turns into "Installing…" and can't be tapped twice, a timer and status line show progress, and the end says clearly whether it worked — with the reason and a "Try again" button if it didn't. Tapping again (or from another device) joins the running job instead of starting a second one, and the progress comes back if you leave and reopen the page.

### Changed
- **Sign in with your account, per tool**: "Sign in with Claude / ChatGPT / Google / Cursor" buttons with a short how-to — no API key needed.
- **Line icons instead of emoji** in the setup page, folder picker, MCP lists, session and project menus, and chat tool summaries, so they match the rest of the app.

## [0.8.1] - 2026-11-08

### Added
- **Step-by-step WSL guide in the README**: turning on WSL, installing, starting Baton again, auto-start (and enabling systemd), updating and removing.

### Fixed
- **Installing on a fresh Ubuntu / WSL no longer stops at `unzip … Missing!`**: setup installs `unzip` (with `apt-get`) before installing Node.js, so Baton actually starts.
- **`node` is found in new terminals after setup installs it**: fnm is now added to your shell's config, so `cd ~/baton && npm start` works later.
- **The install line works for private forks**: when the repository needs a sign-in, `install.sh` downloads it with the GitHub CLI (`gh`) if you're signed in.

## [0.8.0] - 2026-11-08

### Added
- **One-line install of the latest release**: `curl -fsSL https://raw.githubusercontent.com/SongKye/baton/main/scripts/install.sh | bash` on macOS, Linux and WSL, or `irm https://raw.githubusercontent.com/SongKye/baton/main/scripts/install.ps1 | iex` in Windows PowerShell. It installs the newest release into `~/baton` (or `BATON_DIR`) and starts it. Running it again moves to the newest release.

### Changed
- **Update now installs releases, not the latest code on `main`**: installs from the install line switch to the new release tag. A checkout of the `main` branch still pulls `main`. To move an older `git clone` install to releases, run `git fetch --tags && git checkout v0.8.0` in its folder once.

## [0.7.0] - 2026-11-08

### Added
- **Type @ in the chat box to pick files, folders, skills and MCP servers**: Baton searches the chat's folder (following `.gitignore` in git repos) and shows the skills and MCP servers the chosen CLI loads there, including project-level ones from parent folders. Picking an item writes it into your message: `@path` for files and folders, `/skill` for Claude Code, `$skill` for Codex, and a short phrase for the other CLIs. Skills from other CLIs are listed too; picking one asks the agent to read that skill's `SKILL.md`. Baton only lists names and never sends file contents.

## [0.6.0] - 2026-11-07

### Added
- **Dev servers stay listed and come back**: Baton remembers each project's dev servers (folder, command, port). Servers that agents or terminals start are added automatically. Turn one off and it stays in the list so you can start it again with one tap; remove it to drop it from the list. Servers left on are started again after a reboot or a Baton restart. See **Tools → Served ports** and each project page. Other programs with an open port (remote desktop, adb…) are collapsed under **Other programs**.
- **Linked services on project pages**: Baton shows the GitHub repo and hosting and backend services a project is set up for, such as Vercel, Firebase, Supabase, Netlify, Cloudflare, Fly.io and itch.io. Each has a link to its dashboard. Baton only reads the project's config files and never reads secret values.
- **Tools → Git repositories**: every git remote used by your projects, with the projects (folders, worktrees) that use it. Repos are marked as yours or external. Projects that use git without a remote are listed separately. "Yours" means the repo belongs to the account signed in to the GitHub CLI (`gh`) or to one of its organizations. Without `gh`, Baton falls back to `github.user` in your git config, and shows no badge if neither is set.
- **Add your own links to a project**: use **+ Add link** under Linked services to keep dashboards Baton can't detect on the project page, such as a live site, an admin console or a planning doc. Known services get their logo automatically.
- Linked services and repositories now show each service's real logo (from Simple Icons, CC0).

### Changed
- **Tools icons**: the Tools screen uses line icons that match the tab bar instead of emoji.

### Fixed
- **Updating or restarting Baton no longer stops dev servers**: servers Baton starts now run in their own systemd user unit on Linux, or as a detached process elsewhere, so they no longer share Baton's process group.

## [0.5.0] - 2026-11-07

### Added
- **Pull to refresh**: on a phone, pull down from the top of any screen (or the top of a chat) to reload it.

### Changed
- Updated DOMPurify from 3.2.6 to 3.4.17 and marked from 15.0.12 to 18.1.3 for security hardening and Markdown fixes.
- Updated the CI and release workflows to actions/checkout v7 and actions/setup-node v7.

### Fixed
- **Claude chat image history**: attached photos remain visible after replies, refreshes and reopening a chat. Images load lazily from the session transcript; tap a preview to open the full image.
- **Sessions no longer vanish when the first message has a large screenshot**: Baton could treat such a Claude session as empty, drop it from the list, and show "Session not found" when you opened it.
- **Phone notifications no longer get dropped on a network hiccup**: if sending a push fails because of a brief connection problem, Baton retries twice before giving up, and logs the real error instead of an empty `[push] failed`.
- **Notifications show on a locked iPhone**: the app no longer waits on a suspended Baton window before showing a push notification on phones.

## [0.4.0] - 2026-11-06

### Added
- **Desktop chat input**: on a mouse + keyboard computer, Enter sends and Shift+Enter starts a new line (Ctrl/Cmd+Enter still works; phones keep Enter as a new line). Paste an image or drag it onto the chat to attach it.
- **Open a local server in one click**: on *Serving ports*, web servers get an *Open ↗* button (`http://localhost:port`) when you're using Baton on that PC.
- **Esc closes sheets** (only the top one when several are open).
- **Show more on the project page**: projects with more than 40 sessions now page through all of them; *Select all* covers every row on screen.
- **OpenCode and Cursor filters** on the Sessions and Skills tabs (every installed tool gets a chip).

### Changed
- **Automated sessions are listed like any other** (tagged *Auto*) instead of being hidden by default — scripts, `codex exec`, another tool's `claude -p`, subagents. Hide what you don't want: *Select* → **Hide** on the Sessions tab or a project page (hides many at once; *Unhide* from the *Hidden* filter), or *Cleanup* → tick *Automated* → **Hide** to clear them all in one go. The *Show automated sessions* setting, the *Include automated* chip and the project page's *Show automated* button are gone.

### Fixed
- Leaving a chat before it finished loading no longer lets the old session's late reply overwrite the screen you moved to (or show a stray "Couldn't load" error).
- **Background runs show up while they're running**: when another tool hands work to a CLI in the background (e.g. Antigravity running `claude -p`, or a script running `codex exec`), the session now appears in *Running now* with a *Working in background* tag, and its page follows along live. Once it finishes, a delegated Claude session that actually did work (used tools) stays in your list tagged *Delegated*; one-shot script calls are still hidden as automated.
- Desktop home: the update banner stays at the top instead of dropping to the bottom of the side column; the duplicate *New session* button and logo are gone; the usage card shows every installed tool without overflowing; sleeping projects stack as cards instead of a hidden-scrollbar strip.
- Desktop chat: header, new-session bar, messages and input share one width; the sidebar keeps *Sessions* highlighted; the running-reply pill for other sessions stays visible.
- Two-column port cards on wide screens no longer sit 10px out of line or overflow.
- Desktop notification cards and their setting now work from 760px, matching the desktop layout.
- *Original layout* and *Compare layouts* pages have a link back to the default screen.
- A missing script, style or image now returns 404 instead of the app page, and notifications use the new Baton icon.

## [0.3.0] - 2026-11-06

### Added
- **Session menu from any list**: every session row (Home, Sessions, project page) has a ⋯ button that opens the session menu — rename, pin, move, trash… — without opening the chat. Long-press / right-click now works on the project page too.
- **Bulk trash on the project page**: *Select* next to the session list, tick sessions (or *Select all*), then *Move to trash*.
- **Mute a session or a project**: ⋯ → *Mute this session* / *Mute this project*. Muted sessions still show up in the inbox, just without a phone or desktop alert. 🔕 marks them in lists.
- **Edit the project note in place**: tap the note to edit it right there (Ctrl+Enter saves, Esc cancels); an empty project shows a *Leave a note* button.

### Changed
- **New icon and calmer default colors**: a new Baton mark (two hand-off strokes on warm paper) for the app icon, home-screen icon, notifications, the Home title and the desktop sidebar. The default theme moves from orange to warm neutrals with a muted green accent; the desktop sidebar is now charcoal. Reinstall or re-add Baton to your home screen if the old icon sticks around.
- **Agent questions, one per page**: when an agent asks several questions, you now see one at a time — tap a choice (single-choice questions turn the page by themselves) or type your own, step back with *Back*, check everything on a review page and *Submit*. A single single-choice question is still one tap.
- **Notifications are on for every session by default**: you get a ping each time any session finishes, whether it ran in Baton or in a PC terminal (sessions active in the last 3 hours are followed; automated runs are skipped). The old per-session "notify me once / every time" opt-in is gone; mute instead. The *Reply finished* switch in Settings still turns all of it off.
- Codex, Antigravity, OpenCode and Cursor ask in plain text (their question tools don't reach Baton): a reply that ends with several numbered questions, each with options, now gets the same paged card, and your answers go back as one message.

### Fixed
- Dragging inside a bottom sheet no longer scrolls the page behind it on phones.
- Bottom sheets (note, rename, …) no longer slide down when you drag inside a text field to select or scroll text; swipe down from the handle or title still closes them.

## [0.2.1] - 2026-11-06

### Added
- **Update notices**: Baton checks GitHub Releases a few times a day (falling back to `git ls-remote --tags` for private forks or rate limits) and tells you once per new version — a banner on Home, the inbox and a push notification. **Update now** runs `git pull --ff-only` and `npm ci --omit=dev`, then restarts Baton (systemd / launchd / plain process) and reloads the page. Zip installs and git checkouts with local changes or another branch get instructions instead. Turn it off in Settings → Notifications (*New version alerts*).

### Fixed
- Project page: the folder path under the title no longer repeats after each edit, and pins, renames, notes and status changes show up right away.

## [0.2.0] - 2026-11-05

### Added
- **Guided setup**: Get started is now five numbered steps with a progress bar (computer → connect AI → add tools → phone → auto-start), and adapts when opened from a phone.
  - **Connect AI by how you use it**: subscription, API key, company account, or models on your own computer. Paste an API key and Baton recognizes it (Anthropic, OpenAI, OpenRouter, Groq) and connects the right CLI. Model servers running locally (Ollama, LM Studio, vLLM, LiteLLM, llama.cpp, Jan) are found automatically. Gateway / server forms load the model list from the address you enter.
  - **Phone, step by step**: Tailscale on the computer, Tailscale on the phone (detected on your tailnet), share, then scan a QR code instead of typing the address. QR codes are generated locally.
- **MCP servers** (Tools → MCP servers): every MCP server Claude Code, Codex, Antigravity, OpenCode and Cursor can see, by scope (global / project / local / plugin / managed / claude.ai connectors). Shows on/off, approval and override state, call counts and tools from Claude Code and Codex transcripts, and connection status (`claude mcp list`, plus status recorded by Baton-started runs). Project pages and a 🔌 chip in chat show what each CLI loads in that folder. Secrets are never shown.
- **MCP quick setup**: one-tap presets (Context7, Playwright, Chrome DevTools, GitHub, Filesystem, Memory, Sequential Thinking, Fetch, Notion, Linear, Sentry, Supabase, Figma) or your own command / URL, added to several CLIs at once. On a server's page: **Add to other CLIs** (copies the config, secrets included, server-side) and **Delete**. Each CLI's own config is written, with a `.baton-backup` copy.
- **The agent can ask you questions in chat** (Claude Code): AskUserQuestion shows up as a card with the options, multi-select and free text. Tap to answer and the reply continues; Skip lets it decide. If you're not looking, your phone gets a notification.
- **Quick replies** (every CLI): when a reply ends with a question and a short list of choices, the choices become buttons; tapping one sends it as your next message. Covers Codex and Antigravity, whose question tools don't reach headless runs.
- **Scheduled messages**: queue a message for a session to be sent as soon as its CLI's usage limit resets (re-checked live, postponed if still exhausted, retried if it hits the limit again) or at a chosen time. From the limit-reached card, the chat ⋯ menu, and Tools → Scheduled messages.
- **Desktop notification cards**: on a desktop browser, new notifications (reply finished, watched session done, scheduled message sent, nudges) pop up as cards in the bottom-right corner. Click to open the session; hover to keep them. When push is on and the Baton tab is focused, the card replaces the OS notification so you don't get both. Toggle per computer in Settings → Notifications.
- **Studio layout and themes**: wide screens get a sidebar layout; color palettes (Default, Forest, Nord, Dracula, Tokyo Night, Monokai, Rosé Pine) with light / dark / system brightness in Settings → Appearance & language.
- **Folder browsing**: browse subfolders when starting a session or moving its working folder, search projects by name or path, and choose a default working folder (Settings → Working folders).
- MIT license.

### Changed
- **Remote access uses your Tailscale identity** instead of a Baton password and device cookies. Restrict it to specific accounts with `BATON_ALLOWED_LOGINS`. Requests that don't come through the local Tailscale proxy with an identity are rejected. See SECURITY.md.
- Notifications say who answered: the title is "From Claude Code - Opus 5.5" (CLI and model), the body shows the session and the reply.
- Claude Code runs use the CLI's control protocol (`--input-format stream-json --permission-prompt-tool stdio`) so questions reach Baton; other approval prompts are still declined, as before.
- Settings are grouped (Appearance & language, Workspace & sessions, Notifications & reminders, AI briefs, Advanced).
- Antigravity models are grouped by model with their effort levels instead of one entry per variant.

### Fixed
- Codex sessions whose first message sits far into the transcript (large images, long setup messages) no longer disappear from the list.

## [0.1.0] - 2026-11-05

First public preview.

### Sessions & chat
- One list of every session from **Claude Code, Codex, Antigravity, OpenCode and Cursor**, with titles, previews, search, pin/hide and live "running" state (including sessions open in a terminal).
- Continue any session or start a new one from the browser: streaming replies, collapsible tool calls, photo attachments, and per-message model / effort / permission choice (with the real default shown).
- Start a new session in the same project with any CLI, or **hand a session over to another CLI** when one runs low on tokens (handoff note with an optional compact-style summary written by the source agent).
- **Move a session** to the folder it really works in (Claude Code's `claude --resume` list follows).
- Push notifications when a reply finishes — per session, even for terminal sessions.

### Projects
- Sessions grouped into projects with an AI "where was I?" brief (what's done, what's next, ready-to-send prompts) and a daily nudge for projects you forgot.

### Tools
- Live subscription limits (Claude, Codex, Antigravity) and token usage per CLI and model.
- Served ports: which dev servers run, from which project and agent session; share one to your phone over Tailscale.
- Skills: every skill/command each CLI can see, where it lives and when it was actually used.
- Cleanup: trash test / automated / one-line sessions in bulk; restorable for 30 days.

### Setup & platforms
- **Get started** screen: environment check, one-click install and sign-in for all five CLIs, phone access via Tailscale, start on login (systemd / launchd / Windows Startup).
- **Any backend**: subscription, API keys, Amazon Bedrock, Google Vertex, LLM gateways and self-hosted servers — connect from the setup screen (writes the CLI's own config) and test the connection. Login-shell environment and extra variables are passed to every CLI; `CLAUDE_CONFIG_DIR` / `CODEX_HOME` honored.
- Linux, macOS, Windows and WSL; mobile and desktop layouts; English and Korean.

### Security
- Listens on `127.0.0.1` only. Other devices need a password once (default `0000` — change it) and are remembered for 30 days; failed attempts are rate-limited.

[Unreleased]: https://github.com/SongKye/baton/compare/v0.15.0...HEAD
[0.15.0]: https://github.com/SongKye/baton/compare/v0.14.0...v0.15.0
[0.6.0]: https://github.com/SongKye/baton/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/SongKye/baton/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/SongKye/baton/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/SongKye/baton/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/SongKye/baton/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/SongKye/baton/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/SongKye/baton/releases/tag/v0.1.0
