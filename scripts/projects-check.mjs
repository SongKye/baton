// Offline checks for project grouping: DB-less worktree fallback, hidden tool subfolders, symlink consistency,
// missing folder flags, and fast cached lookup.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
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
const BATON_LOGICAL = path.resolve(baton);
const BATON_REAL = real(baton);

// 1. Deleted Baton worktree with NO DB row still groups into its sibling repo and stays read-only (WORKSPACE_GONE)
const goneWt = path.join(ws, 'baton-worktrees', 'memo-size');
assert.equal(wt.workspaceFor(goneWt), null, 'not in SQLite worktrees table');
assert.equal(wt.projectOf(goneWt), BATON_LOGICAL, 'orphaned baton-worktrees/<slug> groups under sibling repo');
assert.equal(wt.projectOf(path.join(goneWt, 'sub', 'dir')), BATON_LOGICAL, 'nested path inside orphaned worktree also groups');
assert.equal(wt.groupOf(goneWt), BATON_LOGICAL);
const goneView = wt.workspaceView(goneWt);
assert.equal(goneView?.gone, true);
assert.equal(goneView?.inferred, true);
assert.equal(goneView?.branch, 'memo-size');
assert.throws(() => wt.assertWorkspaceUsable(goneWt), (err) => err.code === 'WORKSPACE_GONE');
assert.throws(() => wt.sessionFolder({ cwd: goneWt, project: BATON_LOGICAL }), (err) => err.code === 'WORKSPACE_GONE', 'must never fall back to main repo');

// 1b. Negative tests: plain existing folders inside `*-worktrees/` must NEVER be misidentified as gone worktrees
const plainNoSibling = path.join(ws, 'design-worktrees', 'notes');
write(path.join(plainNoSibling, 'package.json'), '{"name":"notes"}\n');
assert.equal(wt.inferWorktree(plainNoSibling), null, 'existing plain folder without sibling repo is not a worktree');
assert.doesNotThrow(() => wt.assertWorkspaceUsable(plainNoSibling), 'plain folder under design-worktrees must remain usable');
assert.equal(wt.projectOf(plainNoSibling), path.resolve(plainNoSibling), 'plain folder stays its own project');

const plainWithSibling = path.join(ws, 'baton-worktrees', 'scratch');
fs.mkdirSync(plainWithSibling, { recursive: true });
assert.equal(wt.inferWorktree(plainWithSibling), null, 'existing non-git folder next to real repo is not a gone worktree');
assert.doesNotThrow(() => wt.assertWorkspaceUsable(plainWithSibling), 'existing plain folder under baton-worktrees must remain usable');
assert.doesNotThrow(() => wt.assertWorkspaceUsable(path.join(plainWithSibling, 'new-sub')), 'mkdir under existing plain folder must remain usable');
assert.equal(wt.projectOf(plainWithSibling), path.resolve(plainWithSibling));

const newNoSibling = path.join(ws, 'design-worktrees', 'new-dir');
assert.equal(wt.inferWorktree(newNoSibling), null, 'non-existent folder without sibling git repo is not a gone worktree');
assert.doesNotThrow(() => wt.assertWorkspaceUsable(newNoSibling));

// 2. Live manually-created git worktree (not in DB) groups under its main repo, stays usable, and is marked inferred
const manualWt = path.join(ws, 'manual-side-wt');
git(baton, 'worktree', 'add', '-q', '-b', 'feat/manual-branch', manualWt, 'main');
assert.equal(wt.workspaceFor(manualWt), null);
assert.equal(wt.projectOf(manualWt), BATON_LOGICAL, 'linked git worktree groups under main repo');
assert.equal(wt.projectOf(path.join(manualWt, 'nested')), BATON_LOGICAL);
const manualView = wt.workspaceView(manualWt);
assert.equal(manualView?.gone, false);
assert.equal(manualView?.inferred, true, 'inferred flag hides DB-only remove action in UI');
assert.equal(manualView?.branch, 'feat/manual-branch');
assert.doesNotThrow(() => wt.assertWorkspaceUsable(manualWt));
assert.equal(wt.sessionFolder({ cwd: path.join(manualWt, 'deleted-sub'), project: BATON_LOGICAL }), path.resolve(manualWt), 'missing subfolder inside live worktree stays in worktree');

// 2b. Claude Code worktrees: live is inferred (no DB cleanup), deleted throws WORKSPACE_GONE (no main-repo fallback)
const claudeLiveWt = path.join(baton, '.claude', 'worktrees', 'agent-live');
git(baton, 'worktree', 'add', '-q', '-b', 'claude/agent-live', claudeLiveWt, 'main');
assert.equal(wt.projectOf(claudeLiveWt), BATON_LOGICAL);
assert.equal(wt.workspaceView(claudeLiveWt)?.inferred, true);
assert.equal(wt.workspaceView(claudeLiveWt)?.gone, false);
assert.doesNotThrow(() => wt.assertWorkspaceUsable(claudeLiveWt));

const claudeGoneWt = path.join(baton, '.claude', 'worktrees', 'agent-gone');
assert.equal(wt.projectOf(claudeGoneWt), BATON_LOGICAL);
assert.equal(wt.workspaceView(claudeGoneWt)?.gone, true);
assert.equal(wt.workspaceView(claudeGoneWt)?.inferred, true);
assert.throws(() => wt.assertWorkspaceUsable(claudeGoneWt), (err) => err.code === 'WORKSPACE_GONE');
assert.throws(() => wt.sessionFolder({ cwd: claudeGoneWt, project: BATON_LOGICAL }), (err) => err.code === 'WORKSPACE_GONE', 'deleted .claude/worktrees session must never fall back to main repo');

// 3. Independent repo inside a *-worktrees dir without sibling repo is NOT misgrouped
const standalone = path.join(ws, 'unrelated-worktrees', 'solo');
fs.mkdirSync(path.join(standalone, '.git'), { recursive: true });
assert.equal(wt.projectOf(standalone), path.resolve(standalone), 'real independent git repo is not folded into missing sibling');

// 4. Git submodule (.git file pointing to .git/modules/...) is NOT treated as a worktree
const subParent = path.join(ws, 'sub-parent');
const subDir = path.join(subParent, 'libs', 'sub');
fs.mkdirSync(path.join(subParent, '.git', 'modules', 'libs', 'sub'), { recursive: true });
fs.mkdirSync(subDir, { recursive: true });
fs.writeFileSync(path.join(subDir, '.git'), 'gitdir: ../../.git/modules/libs/sub\n');
assert.equal(wt.inferWorktree(subDir), null, 'submodule gitfile is not a linked worktree');

// 5. Hidden tool/run subfolders (.kiln, .claude, .codex) fold back to owning project; user dot-projects stay intact
const kiln = path.join(ws, 'kiln');
fs.mkdirSync(path.join(kiln, '.git'), { recursive: true });
const kilnWs1 = path.join(kiln, 'examples', 'code-fix', '.kiln', 'runs', 'run-1', 'ws');
const kilnWs2 = path.join(kiln, 'examples', 'code-fix', '.kiln', 'runs', 'run-2', 'repo');
fs.mkdirSync(path.join(kilnWs1, '.git'), { recursive: true });
write(path.join(kilnWs2, 'package.json'), '{}');
assert.equal(projectRoot(kilnWs1), kiln, 'hidden .kiln run folder folds up to kiln repo');
assert.equal(projectRoot(kilnWs2), kiln, 'multiple hidden .kiln runs collapse to the same repo');

const goneKilnBase = path.join(ws, 'deleted-kiln', 'examples', 'code-fix');
assert.equal(projectRoot(path.join(goneKilnBase, '.kiln', 'runs', 'r1', 'ws')), goneKilnBase);
assert.equal(projectRoot(path.join(goneKilnBase, '.kiln', 'runs', 'r2', 'ws')), goneKilnBase);

const dotfiles = path.join(HOME, '.dotfiles');
const nvim = path.join(HOME, '.config', 'nvim');
const codeDotfiles = path.join(HOME, 'code', '.dotfiles');
const srcArchiveProj = path.join(HOME, 'src', '.archive', 'oldproj');
for (const d of [dotfiles, nvim, codeDotfiles, srcArchiveProj]) fs.mkdirSync(path.join(d, '.git'), { recursive: true });
assert.equal(projectRoot(dotfiles), dotfiles, '~/.dotfiles stays its own project');
assert.equal(projectRoot(nvim), nvim, '~/.config/nvim stays its own project');
assert.equal(projectRoot(path.join(nvim, '.kiln', 'runs', '1', 'ws')), nvim, 'hidden tool dir inside ~/.config/nvim folds back to ~/.config/nvim');
assert.equal(projectRoot(codeDotfiles), codeDotfiles, '~/code/.dotfiles is NOT collapsed into ~/code');
assert.equal(projectRoot(srcArchiveProj), srcArchiveProj, '~/src/.archive/oldproj is NOT collapsed into ~/src');

// Literal /tmp throwaways remain excluded
assert.equal(projectRoot('/tmp/baton-throwaway-dir'), null);
assert.equal(wt.projectOf('/tmp/baton-throwaway-dir'), null);

// 6. Symlinked workspace container keeps main checkout and inferred worktrees on ONE logical project card
if (process.platform !== 'win32') {
  const realRoot = path.join(HOME, 'data', 'ws');
  const linkRoot = path.join(HOME, 'lws');
  const realProj = path.join(realRoot, 'proj');
  fs.mkdirSync(realProj, { recursive: true });
  git(realProj, 'init', '-q', '-b', 'main');
  write(path.join(realProj, 'a.txt'), '1\n');
  git(realProj, 'add', '.');
  git(realProj, 'commit', '-qm', 'init');
  fs.symlinkSync(realRoot, linkRoot);
  const linkProj = path.join(linkRoot, 'proj');
  const linkSideWt = path.join(linkRoot, 'side-wt');
  git(linkProj, 'worktree', 'add', '-q', '-b', 'feat/link', linkSideWt, 'main');
  const linkGoneWt = path.join(linkRoot, 'proj-worktrees', 'old-wt');

  assert.equal(wt.projectOf(linkProj), linkProj);
  assert.equal(wt.projectOf(linkSideWt), linkProj, 'linked worktree under symlinked parent resolves to logical project path');
  assert.equal(wt.projectOf(linkGoneWt), linkProj, 'gone worktree under symlinked parent resolves to logical project path');
  const symGrouped = groupProjects([
    { tool: 'claude', id: 'l1', project: wt.projectOf(linkProj), updated: 2, created: 1, automated: false, title: 'main' },
    { tool: 'claude', id: 'l2', project: wt.projectOf(linkSideWt), updated: 3, created: 1, automated: false, title: 'wt' },
    { tool: 'claude', id: 'l3', project: wt.projectOf(linkGoneWt), updated: 4, created: 1, automated: false, title: 'gone' },
  ], new Map());
  assert.equal(symGrouped.length, 1, 'symlinked main + worktrees collapse into a single project card');
  assert.equal(symGrouped[0].id, linkProj);
  assert.equal(symGrouped[0].sessions, 3);
}

// 7. groupProjects flags missing folders and groups orphaned worktree sessions under their repo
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
const pBaton = grouped.find((p) => p.id === BATON_LOGICAL || p.id === BATON_REAL);
const pGone = grouped.find((p) => p.id === goneKilnBase);
assert.ok(pBaton, 'baton project present');
assert.equal(pBaton.missing, false);
assert.equal(pBaton.sessions, 3, 'main + 2 orphaned worktree sessions merged into baton');
assert.ok(pGone, 'collapsed deleted kiln project present');
assert.equal(pGone.missing, true, 'deleted directory flagged as missing');
assert.equal(pGone.sessions, 2, 'both .kiln run sessions collapsed into one entry');

// 7b. A live worktree removed outside Baton is refused right away, even while its live lookup is still cached
const staleWt = path.join(ws, 'baton-worktrees', 'stale-check');
git(baton, 'worktree', 'add', '-q', '-b', 'stale-check', staleWt, 'main');
assert.equal(wt.workspaceView(staleWt)?.gone, false, 'live before removal (now cached)');
git(baton, 'worktree', 'remove', '--force', staleWt);
assert.throws(() => wt.assertWorkspaceUsable(staleWt), (err) => err.code === 'WORKSPACE_GONE', 'cached live entry must not hide a removal');
assert.throws(() => wt.sessionFolder({ cwd: staleWt, project: BATON_LOGICAL }), (err) => err.code === 'WORKSPACE_GONE');

// 8. Performance check: 2,000 distinct session folders (1,000 existing + 1,000 deleted) — distinct paths so the cold
// pass really walks the disk instead of hitting the cache after the first lookup.
wt.reloadWorkspaces();
const benchDirs = [];
for (let i = 0; i < 1000; i++) { const d = path.join(baton, 'bench', `pkg-${i}`); fs.mkdirSync(d, { recursive: true }); benchDirs.push(d); }
for (let i = 0; i < 1000; i++) benchDirs.push(path.join(ws, `gone-proj-${i}`, 'sub'));
const t0 = performance.now();
for (const d of benchDirs) wt.workspaceView(d);
const coldMs = performance.now() - t0;
const t1 = performance.now();
for (const d of benchDirs) wt.workspaceView(d);
const warmMs = performance.now() - t1;
assert.ok(warmMs < 50, `cached workspaceView x2000 too slow: ${warmMs.toFixed(2)}ms (cold ${coldMs.toFixed(2)}ms)`);

console.log(`projects-check: OK (bench 2000 sessions: cold ${coldMs.toFixed(2)}ms, cached ${warmMs.toFixed(2)}ms)`);
