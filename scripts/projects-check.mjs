// Offline checks for project grouping: DB-less worktree fallback, hidden tool subfolders, and missing folder flags.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { selfIsolate } from './lib-test-home.mjs';

selfIsolate(import.meta.url);

const { HOME } = await import('../server/util.js');
const { projectRoot, groupProjects, clearProjectRootCache } = await import('../server/projects.js');
const wt = await import('../server/worktrees.js');

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: GIT_ENV }).trim();
const write = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const real = (p) => fs.realpathSync.native(p);

const ws = path.join(HOME, 'workspace');
const baton = path.join(ws, 'baton');
fs.mkdirSync(baton, { recursive: true });
git(baton, 'init', '-q', '-b', 'main');
git(baton, 'config', 'core.autocrlf', 'false');
write(path.join(baton, 'README.md'), '# baton\n');
git(baton, 'add', '.');
git(baton, 'commit', '-qm', 'init');
const BATON = real(baton);

// 1. Deleted Baton worktree with NO DB row still groups into its sibling repo and stays read-only (WORKSPACE_GONE)
const goneWt = path.join(ws, 'baton-worktrees', 'memo-size');
assert.equal(wt.workspaceFor(goneWt), null, 'not in SQLite worktrees table');
assert.equal(wt.projectOf(goneWt), BATON, 'orphaned baton-worktrees/<slug> groups under sibling repo');
assert.equal(wt.projectOf(path.join(goneWt, 'sub', 'dir')), BATON, 'nested path inside orphaned worktree also groups');
assert.equal(wt.groupOf(goneWt), BATON);
const goneView = wt.workspaceView(goneWt);
assert.equal(goneView?.gone, true);
assert.equal(goneView?.branch, 'memo-size');
assert.throws(() => wt.assertWorkspaceUsable(goneWt), (err) => err.code === 'WORKSPACE_GONE');
assert.throws(() => wt.sessionFolder({ cwd: goneWt, project: BATON }), (err) => err.code === 'WORKSPACE_GONE', 'must never fall back to main repo');

// 2. Live manually-created git worktree (not in DB) groups under its main repo and stays usable
const manualWt = path.join(ws, 'manual-side-wt');
git(baton, 'worktree', 'add', '-q', '-b', 'feat/manual-branch', manualWt, 'main');
const MANUAL_WT = real(manualWt);
assert.equal(wt.workspaceFor(MANUAL_WT), null);
assert.equal(wt.projectOf(MANUAL_WT), BATON, 'linked git worktree groups under main repo');
assert.equal(wt.projectOf(path.join(MANUAL_WT, 'nested')), BATON);
const manualView = wt.workspaceView(MANUAL_WT);
assert.equal(manualView?.gone, false);
assert.equal(manualView?.branch, 'feat/manual-branch');
assert.doesNotThrow(() => wt.assertWorkspaceUsable(MANUAL_WT));
assert.equal(wt.sessionFolder({ cwd: path.join(MANUAL_WT, 'deleted-sub'), project: BATON }), MANUAL_WT, 'missing subfolder inside live worktree stays in worktree');

// 3. Independent repo inside a *-worktrees dir without sibling repo is NOT misgrouped
const standalone = path.join(ws, 'unrelated-worktrees', 'solo');
fs.mkdirSync(path.join(standalone, '.git'), { recursive: true });
assert.equal(wt.projectOf(standalone), real(standalone), 'real independent git repo is not folded into missing sibling');

// 4. Git submodule (.git file pointing to .git/modules/...) is NOT treated as a worktree
const subParent = path.join(ws, 'sub-parent');
const subDir = path.join(subParent, 'libs', 'sub');
fs.mkdirSync(path.join(subParent, '.git', 'modules', 'libs', 'sub'), { recursive: true });
fs.mkdirSync(subDir, { recursive: true });
fs.writeFileSync(path.join(subDir, '.git'), 'gitdir: ../../.git/modules/libs/sub\n');
assert.equal(wt.inferWorktree(subDir), null, 'submodule gitfile is not a linked worktree');

// 5. Hidden tool/run subfolders (.kiln/runs/.../ws, .claude/worktrees/...) fold back to owning project
const kiln = path.join(ws, 'kiln');
fs.mkdirSync(path.join(kiln, '.git'), { recursive: true });
const kilnWs1 = path.join(kiln, 'examples', 'code-fix', '.kiln', 'runs', 'run-1', 'ws');
const kilnWs2 = path.join(kiln, 'examples', 'code-fix', '.kiln', 'runs', 'run-2', 'repo');
fs.mkdirSync(path.join(kilnWs1, '.git'), { recursive: true }); // inner git repo inside hidden run dir
write(path.join(kilnWs2, 'package.json'), '{}');
assert.equal(projectRoot(kilnWs1), kiln, 'hidden .kiln run folder folds up to kiln repo');
assert.equal(projectRoot(kilnWs2), kiln, 'multiple hidden .kiln runs collapse to the same repo');

// When the parent project itself was deleted, multiple .kiln runs still collapse into one missing path instead of N `ws` cards
const goneKilnBase = path.join(ws, 'deleted-kiln', 'examples', 'code-fix');
assert.equal(projectRoot(path.join(goneKilnBase, '.kiln', 'runs', 'r1', 'ws')), goneKilnBase);
assert.equal(projectRoot(path.join(goneKilnBase, '.kiln', 'runs', 'r2', 'ws')), goneKilnBase);

// Deleted .claude/worktrees folder still folds into owning project
assert.equal(projectRoot(path.join(baton, '.claude', 'worktrees', 'agent-1')), baton);

// Real dot-projects directly under HOME are preserved (not collapsed into HOME)
const dotfiles = path.join(HOME, '.dotfiles');
const nvim = path.join(HOME, '.config', 'nvim');
fs.mkdirSync(path.join(dotfiles, '.git'), { recursive: true });
fs.mkdirSync(path.join(nvim, '.git'), { recursive: true });
assert.equal(projectRoot(dotfiles), dotfiles, '~/.dotfiles stays its own project');
assert.equal(projectRoot(nvim), nvim, '~/.config/nvim stays its own project');
assert.equal(projectRoot(path.join(nvim, '.kiln', 'runs', '1', 'ws')), nvim, 'hidden run inside ~/.config/nvim folds back to ~/.config/nvim');

// Literal /tmp throwaways remain excluded
assert.equal(projectRoot('/tmp/baton-throwaway-dir'), null);
assert.equal(wt.projectOf('/tmp/baton-throwaway-dir'), null);

// 6. groupProjects flags missing folders and groups orphaned worktree sessions under their repo
clearProjectRootCache();
wt.reloadWorkspaces();
const now = Date.now();
const sessions = [
  { tool: 'claude', id: 's1', project: wt.projectOf(baton), updated: now, created: now, automated: false, title: 'main chat' },
  { tool: 'claude', id: 's2', project: wt.projectOf(goneWt), updated: now - 1000, created: now - 1000, automated: false, title: 'memo-size chat' },
  { tool: 'claude', id: 's3', project: wt.projectOf(path.join(ws, 'baton-worktrees', 'task-1201')), updated: now - 2000, created: now - 2000, automated: false, title: 'task-1201 chat' },
  { tool: 'claude', id: 's4', project: wt.projectOf(path.join(goneKilnBase, '.kiln', 'runs', 'r1', 'ws')), updated: now - 3000, created: now - 3000, automated: false, title: 'kiln run 1' },
  { tool: 'claude', id: 's5', project: wt.projectOf(path.join(goneKilnBase, '.kiln', 'runs', 'r2', 'ws')), updated: now - 4000, created: now - 4000, automated: false, title: 'kiln run 2' },
];
const grouped = groupProjects(sessions, new Map());
assert.equal(grouped.length, 2, 'baton + 1 collapsed missing project, not 5 separate cards');
const pBaton = grouped.find((p) => p.id === BATON);
const pGone = grouped.find((p) => p.id === goneKilnBase);
assert.ok(pBaton, 'baton project present');
assert.equal(pBaton.missing, false);
assert.equal(pBaton.sessions, 3, 'main + 2 orphaned worktree sessions merged into baton');
assert.ok(pGone, 'collapsed deleted kiln project present');
assert.equal(pGone.missing, true, 'deleted directory flagged as missing');
assert.equal(pGone.sessions, 2, 'both .kiln run sessions collapsed into one entry');

console.log('projects-check: OK');
