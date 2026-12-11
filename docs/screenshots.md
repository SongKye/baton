# README screenshots & demo GIF

The README images and demo GIFs show the real UI from `public/`, with fictional
projects, sessions, worktrees, shared memory, and usage numbers. They are
illustrative captures, not a live demo.

English and Korean captures use the Forest light theme:
- `desktop-{en,ko}.png`: 1440 × 1080 (Home dashboard with Needs you inbox & live limits)
- `mobile-{en,ko}.png`: 390 × 844 (Mobile sessions across 4 CLIs with worktree chips)
- `workspace-{en,ko}.png`: 1440 × 900 (Split-pane Claude live tool approval + Codex question card + shared memory)
- `project-{en,ko}.png`: 1440 × 900 (Project view with Git worktrees, changed files, VS Code launch & dev server)
- `demo-{en,ko}.gif`: 920px wide interactive workflow demo (generated with `--demo`; requires `ffmpeg`)

To refresh the PNG screenshots, install Chrome and provide an existing
`playwright-core` installation, as with `scripts/smoke.cjs`:

```bash
node scripts/readme-screenshots.cjs /path/to/playwright-core
```

To also regenerate the animated README GIFs (and optionally export H.264 MP4
videos for social sharing into a directory outside the repo):

```bash
node scripts/readme-screenshots.cjs /path/to/playwright-core --demo --mp4-dir=/tmp/baton-demo
```

The script serves local `public/` files through a temporary loopback mock server
with fixed example API and SSE responses. It never contacts a live Baton server
or reads real sessions, settings, or CLIs. The only external requests allowed
are the UI's font assets on jsDelivr.

Review both languages after capture. The script checks page errors and
horizontal overflow. Keep the example-data captions in both READMEs when
updating images.
