// Offline checks for separate work areas (#137, server/worktrees.js): creation from the real default branch with no
// upstream, names (collisions, non-Latin names), git-ignored settings copies (and refusing ones git would commit),
// grouping under the original project (sessions, shared memory, dev servers), the per-work-area server-card boundary,
// and the "removed work area never falls back to the original folder" rule.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { selfIsolate, rmInTestHome } from './lib-test-home.mjs';

// The parent allocates a fresh HOME and checkout for this invocation.
selfIsolate(import.meta.url);

const { HOME, cleanPrompt, shortHome } = await import('../server/util.js');
const { db, getSessionMeta, getKV } = await import('../server/store.js');
const wt = await import('../server/worktrees.js');
const { gitInfo } = await import('../server/projects.js');
const { moveSession } = await import('../server/move.js');
const { CLAUDE_HOME } = await import('../server/env.js');
const { memoryProject, configureMemory, addMemoryItem, withMemory, projectServersFrom } = await import('../server/memory.js');
const { resolveProposalCwd } = await import('../server/servers.js');
const { forceRefresh, findSession } = await import('../server/indexer.js');

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: GIT_ENV }).trim();
const write = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const real = (p) => fs.realpathSync.native(p);
const mmdd = () => { const d = new Date(); return `${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };

const ws = path.join(HOME, 'workspace');
const remote = path.join(HOME, 'remote', 'app.git');
const appDir = path.join(ws, 'app');
const other = path.join(HOME, 'other-clone');
const owned = [];
try {
  // git clone accepts a pre-created empty destination. Claim each directory exclusively
  // so an EEXIST or a later setup failure cannot authorize cleanup of an existing tree.
  for (const dir of [ws, path.dirname(remote), other]) {
    fs.mkdirSync(dir);
    owned.push(dir);
  }
  // ---- fixture: a clone with origin/HEAD, a pushed history, a commit only on the remote and one only local
  execFileSync('git', ['init', '--bare', '-b', 'main', remote], { env: GIT_ENV, stdio: 'ignore' });
  execFileSync('git', ['clone', '-q', remote, appDir], { env: GIT_ENV, stdio: 'ignore' });
  git(appDir, 'config', 'core.autocrlf', 'false'); // keep test git() (GIT_CONFIG_NOSYSTEM) and server git() aligned on Windows
  git(appDir, 'checkout', '-q', '-b', 'main');
  write(path.join(appDir, 'README.md'), '# app\n');
  write(path.join(appDir, '.gitignore'), '.env\nnode_modules/\n');
  write(path.join(appDir, 'web', 'index.js'), 'console.log(1)\n');
  git(appDir, 'add', '.');
  git(appDir, 'commit', '-qm', 'init');
  git(appDir, 'push', '-q', '-u', 'origin', 'main');
  git(appDir, 'remote', 'set-head', 'origin', 'main');
  execFileSync('git', ['clone', '-q', remote, other], { env: GIT_ENV, stdio: 'ignore' });
  write(path.join(other, 'remote.txt'), 'from elsewhere\n');
  git(other, 'add', '.'); git(other, 'commit', '-qm', 'remote only'); git(other, 'push', '-q', 'origin', 'main');
  const remoteTip = git(other, 'rev-parse', 'HEAD');
  write(path.join(appDir, 'local.txt'), 'not pushed\n');
  git(appDir, 'add', '.'); git(appDir, 'commit', '-qm', 'local only');
  const localTip = git(appDir, 'rev-parse', 'HEAD');
  // ignored settings: .env and nested non-ASCII path are ignored by committed .gitignore; .env.local only by uncommitted line
  write(path.join(appDir, '.env'), 'TOKEN=secret\n');
  write(path.join(appDir, 'apps', '한글 폴더', '.env'), 'KO=1\n');
  write(path.join(appDir, '.env.local'), 'LOCAL=1\n');
  write(path.join(appDir, 'node_modules', 'x', 'index.js'), '1\n');
  fs.appendFileSync(path.join(appDir, '.gitignore'), '.env.local\n');
  const APP = real(appDir);
  configureMemory({ projectRootFn: (abs) => (abs === APP || abs.startsWith(APP + path.sep) ? APP : null) });

  // 1. inspect (read only: no fetch, nothing created)
  const info = await wt.inspectFolder(appDir);
  assert.equal(info.git, true);
  assert.equal(info.eligible, true);
  assert.equal(info.base.label, 'origin/main', 'default branch comes from origin/HEAD');
  assert.equal(info.base.remote, true);
  assert.equal(info.current.branch, 'main');
  assert.equal(info.current.sameAsBase, false, 'an unpushed local commit makes "current branch" a different start point');
  assert.equal(info.subdir, null);
  assert.deepEqual([...info.settings].sort(), ['.env', '.env.local', 'apps/한글 폴더/.env'], 'ignored .env files (incl. non-ASCII paths) are offered, node_modules is not');
  assert.equal(info.workspace, null);
  assert.ok(!fs.existsSync(path.join(ws, 'app-worktrees')), 'inspect creates nothing');
  const busy = await wt.inspectFolder(path.join(appDir, 'web'), { liveSessions: [{ live: true, cwd: appDir, tool: 'codex', id: 'x', title: 'busy' }, { live: false, cwd: appDir, tool: 'claude', id: 'y' }] });
  assert.deepEqual(busy.busy.map((b) => b.tool), ['codex'], 'live sessions in the same checkout are reported');
  // Symlinked checkout path (mirrors macOS /var -> /private/var and symlinked ~/workspace)
  const wsLink = path.join(HOME, 'ws-link');
  if (process.platform !== 'win32') {
    fs.symlinkSync(ws, wsLink);
    owned.push(wsLink);
    const busyLink = await wt.inspectFolder(path.join(appDir, 'web'), { liveSessions: [{ live: true, cwd: path.join(wsLink, 'app'), tool: 'codex', id: 'x2', title: 'busy' }] });
    assert.deepEqual(busyLink.busy.map((b) => b.tool), ['codex'], 'live sessions reported across symlinked paths');
  }

  // 2. create from the default branch: fetched first, no upstream, next to the project, settings copied
  const a = await wt.createWorkspace({ cwd: appDir, name: 'Fix login bug!', prompt: '로그인 버그 고쳐줘', prefix: 'feat' });
  const A = path.join(real(ws), 'app-worktrees', 'fix-login-bug');
  assert.equal(a.branch, 'feat/fix-login-bug');
  assert.equal(a.rawPath, A);
  assert.equal(a.name, 'Fix login bug!');
  assert.equal(a.base, 'origin/main');
  assert.equal(git(A, 'rev-parse', 'HEAD'), remoteTip, 'starts from the freshly fetched origin/main');
  assert.ok(fs.existsSync(path.join(A, 'remote.txt')) && !fs.existsSync(path.join(A, 'local.txt')), 'unpushed local commits stay out');
  assert.equal(git(A, 'branch', '--show-current'), 'feat/fix-login-bug');
  assert.throws(() => git(A, 'rev-parse', '--abbrev-ref', '@{u}'), 'no upstream: a plain push can never land on main');
  assert.equal(spawnSync('git', ['config', '--get', 'branch.feat/fix-login-bug.merge'], { cwd: A }).status, 1);
  assert.deepEqual([...a.copied].sort(), ['.env', 'apps/한글 폴더/.env'], '.env and non-ASCII .env copied');
  assert.equal(fs.readFileSync(path.join(A, '.env'), 'utf8'), 'TOKEN=secret\n');
  assert.equal(fs.readFileSync(path.join(A, 'apps', '한글 폴더', '.env'), 'utf8'), 'KO=1\n');
  assert.ok(!fs.existsSync(path.join(A, '.env.local')), '.env.local is not ignored at the start point, so it is not copied');
  assert.ok(a.warnings.some((w) => w.includes('.env.local')), 'and the user is told why');
  assert.ok(!fs.existsSync(path.join(A, 'node_modules')), 'node_modules is never copied');
  assert.equal(git(A, 'status', '--porcelain'), '', 'nothing the copy left behind shows up in git');
  assert.equal(git(appDir, 'branch', '--show-current'), 'main', 'the original checkout is untouched');
  assert.equal(git(appDir, 'rev-parse', 'HEAD'), localTip);

  // 3. names: collision suffix, standard prefixes, explicit prefix/name, non-Latin names + AI auto-rename, sub-folder kept
  const a2 = await wt.createWorkspace({ cwd: appDir, name: 'fix login bug', prefix: 'feat', copySettings: false });
  assert.equal(a2.branch, 'feat/fix-login-bug-2', 'taken name gets -2');
  assert.deepEqual(a2.copied, []);
  assert.ok(!fs.existsSync(path.join(a2.rawPath, '.env')), 'copy switched off');
  const k = await wt.createWorkspace({ cwd: appDir, name: '로그인 버그', copySettings: false });
  assert.equal(k.branch, `task-${mmdd()}`, 'default auto prefix + Korean name gives a neutral temporary branch without forced feat/');
  assert.equal(k.autoNamed, true, 'temporary name is marked for AI auto-rename');
  assert.equal(k.name, '로그인 버그', 'the display name keeps the user words');
  assert.match(wt.workspaceNote(k.rawPath), /Conventional Commits prefix.*refactor\//, 'auto-named work area lists Conventional Commits prefixes for AI');
  // AI renames its temporary placeholder branch -> Baton adopts it cleanly without a "moved" warning
  git(k.rawPath, 'branch', '-m', 'fix/korean-login');
  const kView = wt.workspaceView(k.rawPath);
  assert.equal(kView.branch, 'fix/korean-login', 'AI rename is adopted as the work area branch');
  assert.equal(kView.moved, false, 'adopting an auto-named rename does not trigger a moved warning');
  assert.equal(kView.autoNamed, false);
  // Auto prefix + bare English name: starts on bare slug and asks AI to add a fitting Conventional Commits prefix
  const autoSlug = await wt.createWorkspace({ cwd: appDir, name: 'login-bug', prefix: 'auto', copySettings: false });
  assert.equal(autoSlug.branch, 'login-bug', 'auto prefix + English name starts on bare slug');
  assert.equal(autoSlug.autoNamed, true, 'auto prefix + bare slug is marked so AI can add a prefix');
  assert.match(wt.workspaceNote(autoSlug.rawPath), /was created without a prefix.*git branch -m fix\/login-bug/, 'auto-prefix note states no prefix yet and suggests prefixing the user slug');
  git(autoSlug.rawPath, 'branch', '-m', 'fix/login-bug');
  assert.equal(wt.workspaceView(autoSlug.rawPath).branch, 'fix/login-bug');
  assert.equal(wt.workspaceView(autoSlug.rawPath).moved, false);
  assert.equal(wt.workspaceView(autoSlug.rawPath).autoNamed, false);
  // Fixed prefix + empty/Korean name: keeps chosen prefix in placeholder and instructs AI to keep it
  const fixedTemp = await wt.createWorkspace({ cwd: appDir, name: '', prefix: 'refactor', copySettings: false });
  assert.equal(fixedTemp.branch, `refactor/task-${mmdd()}`, 'explicit Conventional Commits prefix kept on temporary branch');
  assert.equal(fixedTemp.autoNamed, true);
  assert.match(wt.workspaceNote(fixedTemp.rawPath), /keep the `refactor\/` prefix.*git branch -m refactor\/short-topic/, 'fixed-prefix note tells AI to preserve chosen prefix');
  // No prefix + empty name: starts on bare temporary branch and instructs AI to rename without a prefix
  const noneTemp = await wt.createWorkspace({ cwd: appDir, name: '', prefix: '', copySettings: false });
  assert.match(noneTemp.branch, new RegExp(`^task-${mmdd()}(?:-\\d+)?$`), 'no-prefix temporary branch has no prefix');
  assert.equal(noneTemp.autoNamed, true);
  assert.match(wt.workspaceNote(noneTemp.rawPath), /without a prefix.*git branch -m short-topic/, 'no-prefix note tells AI not to add a prefix');
  // Explicit prefix in name wins over selector; empty prefix makes a bare branch name
  const fx = await wt.createWorkspace({ cwd: appDir, name: 'fix/pay-error', prefix: 'feat', copySettings: false });
  assert.equal(fx.branch, 'fix/pay-error', 'explicit prefix in name overrides selector');
  const bare = await wt.createWorkspace({ cwd: appDir, name: 'quick-check', prefix: '', copySettings: false });
  assert.equal(bare.branch, 'quick-check', 'empty prefix produces bare branch name');
  assert.equal(bare.autoNamed, false);
  const e = await wt.createWorkspace({ cwd: path.join(appDir, 'web'), prompt: 'Add dark mode toggle to the settings page', prefix: 'feat', copySettings: false });
  assert.equal(e.branch, 'feat/add-dark-mode-toggle-to');
  assert.equal(e.cwd, path.join(e.rawPath, 'web'), 'the picked sub-folder is kept inside the work area');
  assert.equal(e.name, e.branch, 'the first message is not kept as a name: chips show the branch, not a sentence');
  assert.equal(wt.workspaceView(e.rawPath).name, e.branch);
  const c = await wt.createWorkspace({ cwd: appDir, name: 'from current', base: 'current', prefix: 'feat', copySettings: false });
  assert.equal(git(c.rawPath, 'rev-parse', 'HEAD'), localTip, 'current branch start includes local commits');
  assert.equal(c.base, 'main');
  assert.equal(wt.baseSlug('build'), 'build-work', 'names projectRoot() folds into the parent are avoided');
  assert.equal(wt.baseSlug('', '버그 고쳐줘 server.js'), `task-${mmdd()}`, 'a mostly Korean message does not name the branch');
  const [p1, p2] = await Promise.all([wt.createWorkspace({ cwd: appDir, name: 'race', prefix: 'feat', copySettings: false }), wt.createWorkspace({ cwd: appDir, name: 'race', prefix: 'feat', copySettings: false })]);
  assert.notEqual(p1.branch, p2.branch, 'two creations at once never get the same name');

  // 3b. a work area switched to another branch outside Baton shows the real branch (#137 review)
  git(p1.rawPath, 'checkout', '-q', '-b', 'side-branch');
  assert.deepEqual([wt.workspaceView(p1.rawPath).current, wt.workspaceView(p1.rawPath).moved], ['side-branch', true]);
  assert.equal(wt.workspaceView(p2.rawPath).moved, false);

  // 3c. the picked sub-folder must exist at the start point (never a silent move to the top folder)
  fs.mkdirSync(path.join(appDir, 'scratch'));
  const untracked = await wt.inspectFolder(path.join(appDir, 'scratch'));
  assert.deepEqual(untracked.subdir, { path: 'scratch', inBase: false, inCurrent: false });
  await assert.rejects(wt.createWorkspace({ cwd: path.join(appDir, 'scratch'), copySettings: false }), (err) => err.code === 'SUBDIR_MISSING');
  write(path.join(appDir, 'localpkg', 'a.txt'), 'local package\n');
  git(appDir, 'add', 'localpkg'); git(appDir, 'commit', '-qm', 'local package');
  const localOnly = await wt.inspectFolder(path.join(appDir, 'localpkg'));
  assert.deepEqual(localOnly.subdir, { path: 'localpkg', inBase: false, inCurrent: true });
  await assert.rejects(wt.createWorkspace({ cwd: path.join(appDir, 'localpkg'), name: 'pkg', copySettings: false }), (err) => err.code === 'SUBDIR_MISSING', 'not in origin/main: stop before creating anything');
  const pkg = await wt.createWorkspace({ cwd: path.join(appDir, 'localpkg'), name: 'pkg', base: 'current', prefix: 'feat', copySettings: false });
  assert.equal(pkg.branch, 'feat/pkg', 'the refused attempt left no branch behind');
  assert.equal(pkg.cwd, path.join(pkg.rawPath, 'localpkg'));

  // 3d. settings copies never follow symbolic links (they could point anywhere on the disk)
  if (process.platform !== 'win32') {
    const secret = path.join(HOME, 'outside-secret.txt');
    write(secret, 'TOP SECRET\n');
    fs.appendFileSync(path.join(appDir, '.gitignore'), 'conf/\n.env.link\n');
    git(appDir, 'add', '.gitignore'); git(appDir, 'commit', '-qm', 'ignore conf');
    write(path.join(appDir, 'conf', 'real.txt'), 'real\n');
    fs.symlinkSync(secret, path.join(appDir, 'conf', 'link.txt'));
    fs.symlinkSync(secret, path.join(appDir, '.env.link'));
    write(path.join(appDir, '.worktreeinclude'), '.env.link\nconf\n');
    const lk = await wt.createWorkspace({ cwd: appDir, name: 'links', base: 'current' });
    assert.deepEqual(lk.copied, ['conf'], 'the folder is copied, the linked file is not');
    assert.ok(fs.existsSync(path.join(lk.rawPath, 'conf', 'real.txt')));
    assert.ok(!fs.existsSync(path.join(lk.rawPath, 'conf', 'link.txt')), 'a link inside a copied folder is skipped');
    assert.ok(!fs.existsSync(path.join(lk.rawPath, '.env.link')));
    assert.ok(lk.warnings.some((w) => w.includes('.env.link')));
    fs.rmSync(path.join(appDir, '.worktreeinclude'));
  }

  // 4. refusals: not git, outside home, no commit yet — never a silent fallback
  const plain = path.join(ws, 'plain'); fs.mkdirSync(plain);
  assert.deepEqual(await wt.inspectFolder(plain), { git: false });
  await assert.rejects(wt.createWorkspace({ cwd: plain }), (err) => err.code === 'NOT_GIT');
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-wt-outside-'));
  try {
    git(outside, 'init', '-q', '-b', 'main'); write(path.join(outside, 'a'), '1'); git(outside, 'add', '.'); git(outside, 'commit', '-qm', 'x');
    await assert.rejects(wt.createWorkspace({ cwd: outside }), (err) => err.code === 'NOT_ELIGIBLE');
    assert.equal((await wt.inspectFolder(outside)).eligible, false);
  } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  const empty = path.join(ws, 'empty'); fs.mkdirSync(empty); git(empty, 'init', '-q', '-b', 'main');
  await assert.rejects(wt.createWorkspace({ cwd: empty }), (err) => err.code === 'NO_COMMIT');
  assert.ok(!fs.existsSync(path.join(ws, 'empty-worktrees', 'task-' + mmdd())), 'nothing made on failure');

  // 5. grouping: sessions, memory and servers of a work area belong to the original project
  assert.equal(wt.projectOf(A), APP);
  assert.equal(wt.projectOf(path.join(A, 'web')), APP);
  assert.equal(wt.workspaceFor(APP), null, 'the original folder is not a work area');
  assert.equal(wt.groupOf(A), APP);
  assert.equal(wt.groupOf(APP), APP);
  assert.equal(memoryProject(A), APP, 'a work area shares the project memory');
  assert.equal(memoryProject(path.join(A, 'web')), APP);
  assert.equal(wt.workspaceView(path.join(A, 'web')).branch, 'feat/fix-login-bug');
  assert.ok(wt.hasWorkspaces(APP));

  const slug = A.replace(/[^a-zA-Z0-9]/g, '-');
  const ts = new Date().toISOString();
  write(path.join(HOME, '.claude', 'projects', slug, 'wt-sess.jsonl'), [
    JSON.stringify({ type: 'user', cwd: A, timestamp: ts, isSidechain: false, message: { role: 'user', content: 'fix it' } }),
    JSON.stringify({ type: 'assistant', cwd: A, timestamp: ts, isSidechain: false, message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } }),
  ].join('\n') + '\n');
  await forceRefresh();
  const sess = await findSession('claude', 'wt-sess');
  assert.equal(sess.project, APP, 'a work-area session is listed under the original project');
  assert.equal(sess.cwd, A, 'but keeps its own folder');

  // dev servers: this checkout's are reusable, another work area's are not
  const page = { kind: 'html' };
  const ports = [
    { mine: true, port: 3000, project: APP, page, name: 'node' },
    { mine: true, port: 3001, project: A, page, name: 'node' },
    { mine: true, port: 3002, project: path.join(ws, 'unrelated'), page, name: 'node' },
  ];
  const fromArea = projectServersFrom(ports, APP, A);
  assert.deepEqual(fromArea.map((s) => [s.port, s.elsewhere]), [[3000, 'original folder'], [3001, null]]);
  const fromMain = projectServersFrom(ports, APP, APP);
  assert.deepEqual(fromMain.map((s) => [s.port, s.elsewhere]), [[3000, null], [3001, 'feat/fix-login-bug']]);
  assert.deepEqual(projectServersFrom(ports.slice(0, 1), APP, APP), [{ port: 3000, url: 'http://localhost:3000', phoneUrl: null, who: 'node', elsewhere: null }], 'no work areas: same list as before');

  // chat server cards: the work area is the boundary, never the original checkout
  assert.equal(resolveProposalCwd('web', { sessionCwd: A, projectRoot: APP }).cwd, path.join(A, 'web'));
  assert.throws(() => resolveProposalCwd(APP, { sessionCwd: A, projectRoot: APP }), /밖|outside/i, 'cannot start a server in the original folder from a work area');

  // 6. first-turn note: the branch it owns and how to push; hidden from the chat
  const note = wt.workspaceNote(path.join(A, 'web'), { copied: ['.env'], skipped: ['.env.local'] });
  assert.match(note, /feat\/fix-login-bug/);
  assert.match(note, /git push -u origin feat\/fix-login-bug/);
  assert.match(note, /`\.env`/);
  assert.equal(wt.workspaceNote(APP), '', 'no note outside a work area');
  assert.equal(cleanPrompt(`고쳐줘\n\n${note}\n\n<baton-memory>\nx\n</baton-memory>`), '고쳐줘');
  assert.equal(cleanPrompt(`고쳐줘\n\n<baton-workspace>\ncut off`), '고쳐줘');

  // 7. shared memory inside a work area: files the prompt points to exist there, activity says which branch
  await addMemoryItem(APP, { kind: 'decision', text: 'Use SQLite for local state', pinned: true });
  db.prepare('INSERT INTO project_activity (project, key, tool, branch, ts, seq, line, detail, files) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(APP, 'codex:other-sess', 'codex', 'feat/dark-mode', Date.now(), 999, 'Codex changed the theme', null, '');
  const mem = await withMemory({ tool: 'codex', cwd: A, prompt: 'continue' });
  assert.match(mem.wirePrompt, /Use SQLite for local state/);
  assert.match(mem.wirePrompt, /· feat\/dark-mode\] Codex changed the theme/, 'activity carries its branch once work areas exist');
  assert.ok(fs.existsSync(path.join(A, '.baton', 'memory.md')), 'memory index copied into the work area');
  assert.equal(git(A, 'status', '--porcelain'), '', '.baton/ in the work area is ignored by git');

  // 8. a removed work area: readable, never continued in the original folder
  if (process.platform !== 'win32') {
    const linkedA = path.join(wsLink, 'app-worktrees', 'fix-login-bug');
    assert.equal(wt.workspaceFor(linkedA)?.branch, 'feat/fix-login-bug', 'workspaceFor resolves symlinked paths');
  }
  git(appDir, 'worktree', 'remove', '--force', A);
  assert.ok(wt.isGone(wt.workspaceFor(A)));
  assert.equal(wt.projectOf(A), APP, 'its sessions stay under the project');
  assert.equal(wt.workspaceView(A).gone, true);
  assert.throws(() => wt.assertWorkspaceUsable(A), (err) => err.code === 'WORKSPACE_GONE');
  if (process.platform !== 'win32') {
    const linkedA = path.join(wsLink, 'app-worktrees', 'fix-login-bug');
    assert.throws(() => wt.assertWorkspaceUsable(linkedA), (err) => err.code === 'WORKSPACE_GONE', 'removed-area guard works through symlinks');
  }
  assert.throws(() => wt.sessionFolder({ cwd: A, project: APP }), (err) => err.code === 'WORKSPACE_GONE', 'no fallback to the original project');
  assert.equal(wt.sessionFolder({ cwd: path.join(APP, 'missing'), project: APP }), APP, 'ordinary sessions keep the old fallback');
  const B = a2.rawPath;
  fs.rmSync(path.join(B, 'web'), { recursive: true, force: true });
  assert.equal(wt.sessionFolder({ cwd: path.join(B, 'web'), project: APP }), B, 'a deleted sub-folder falls back to the work area, not the project');
  const inArea = await wt.inspectFolder(path.join(ws, 'app-worktrees', 'race'));
  assert.equal(inArea.workspace?.branch, 'feat/race', 'inspecting a work area says so');
  assert.equal(inArea.project, shortHome(wt.workspaceView(path.join(real(ws), 'app-worktrees', 'race')).repo), 'and points at the original project');
  assert.ok(inArea.settings.includes('.env'), 'settings discovery inside a work area checks the original project');
  const again = await wt.createWorkspace({ cwd: appDir, name: 'fix login bug', prefix: 'feat', copySettings: false });
  assert.equal(again.branch, 'feat/fix-login-bug-3', 'a removed work area name is not reused');

  // 9. phase 2 safe removal: running guard (sessions + activeRuns + lock), ignored-dir .env, post-merge commits,
  //    local FF merge, branch ownership on checkout, locked worktree preservation, server-stop failures
  const rmTarget = fx.rawPath;
  write(path.join(rmTarget, 'feature.txt'), 'uncommitted\n');
  write(path.join(rmTarget, '.env'), 'TOKEN=changed-secret\n');
  // P1 #3: .env inside a git-ignored folder (git ls-files --directory alone would miss private/.env)
  fs.appendFileSync(path.join(rmTarget, '.gitignore'), 'private/\n');
  write(path.join(rmTarget, 'private', '.env'), 'PRIV=1\n');
  wt.setPrStatusFn(async () => null);
  const checkDirty = await wt.inspectWorkspaceForRemoval(rmTarget, {
    liveSessions: [{ live: true, cwd: rmTarget, tool: 'codex', id: 'live-rm', title: 'active' }],
    runningServers: [{ running: true, rawCwd: rmTarget, port: 4321, id: 'srv-1' }],
  });
  assert.equal(checkDirty.safe, false);
  assert.ok(checkDirty.dirty >= 1);
  assert.deepEqual([...checkDirty.uniqueEnvFiles].sort(), ['.env', 'private/.env'], 'detects both modified .env and .env inside git-ignored folders');
  assert.equal(checkDirty.runningSessions.length, 1);
  assert.equal(checkDirty.runningServers.length, 1);
  // P1 #2: activeRuns not yet indexed as a session still block removal
  const checkFreshRun = await wt.inspectWorkspaceForRemoval(rmTarget, {
    liveSessions: [],
    activeRuns: [{ id: 'run-new', tool: 'codex', cwd: rmTarget, status: 'running', title: 'just started' }],
  });
  assert.equal(checkFreshRun.runningSessions.length, 1, 'unindexed active run is detected');
  await assert.rejects(
    wt.removeWorkspace(rmTarget, { force: true, activeRuns: [{ id: 'run-new', tool: 'codex', cwd: rmTarget, status: 'running' }] }),
    (err) => err.code === 'RUNNING',
    'cannot remove while an unindexed run is active even with force',
  );
  await assert.rejects(
    wt.removeWorkspace(rmTarget, { force: false }),
    (err) => err.code === 'NEEDS_CONFIRM',
    'refuses unconfirmed removal when dirty or unique .env exists',
  );
  // P1 #1: squash-merged PR followed by a new local commit must NOT be considered safe
  fs.rmSync(path.join(rmTarget, 'private'), { recursive: true, force: true });
  git(rmTarget, 'checkout', '--', '.gitignore');
  git(rmTarget, 'add', 'feature.txt');
  git(rmTarget, 'commit', '-qm', 'squash-merged work');
  const mergedHead = git(rmTarget, 'rev-parse', 'HEAD');
  write(path.join(rmTarget, '.env'), 'TOKEN=secret\n');
  write(path.join(rmTarget, 'after-merge.txt'), 'extra local commit\n');
  git(rmTarget, 'add', 'after-merge.txt');
  git(rmTarget, 'commit', '-qm', 'local commit after PR merge');
  const postMergeHead = git(rmTarget, 'rev-parse', 'HEAD');
  wt.setPrStatusFn(async (_repo, br) => (br === 'fix/pay-error' ? { state: 'MERGED', number: 99, url: 'https://example.com/pr/99', title: 'fix pay', headRefOid: mergedHead } : null));
  const checkPostMerge = await wt.inspectWorkspaceForRemoval(rmTarget);
  assert.equal(checkPostMerge.prMergedCurrent, false, 'post-merge local commit invalidates PR merge safety');
  assert.equal(checkPostMerge.commitsAfterMerge, 1);
  assert.equal(checkPostMerge.safe, false);
  await assert.rejects(wt.removeWorkspace(rmTarget, { force: false }), (err) => err.code === 'NEEDS_CONFIRM');

  // When HEAD matches the merged PR headRefOid -> safe=true; test server-stop failure & removal lock too
  wt.setPrStatusFn(async (_repo, br) => (br === 'fix/pay-error' ? { state: 'MERGED', number: 99, url: 'https://example.com/pr/99', title: 'fix pay', headRefOid: postMergeHead } : null));
  const checkMerged = await wt.inspectWorkspaceForRemoval(rmTarget);
  assert.equal(checkMerged.safe, true, 'squash-merged PR matching HEAD with clean tree and matching .env is safe');
  assert.equal(checkMerged.prMergedCurrent, true);
  // P2 #8: failed server stop blocks non-forced removal instead of silently succeeding
  await assert.rejects(
    wt.removeWorkspace(rmTarget, {
      force: false,
      runningServers: [{ running: true, rawCwd: rmTarget, port: 4321, id: 'srv-1' }],
      stopServersFn: async (list) => ({ failed: list }),
    }),
    (err) => err.code === 'SERVER_STOP_FAILED',
    'server stop failure stops non-forced removal',
  );
  // P1 #5: locked worktree must not be deleted via fs.rm fallback even with force=true
  git(appDir, 'worktree', 'lock', rmTarget);
  await assert.rejects(wt.removeWorkspace(rmTarget, { force: true }), (err) => err.code === 'REMOVE_FAILED', 'locked worktree is preserved on git refusal');
  assert.ok(fs.existsSync(path.join(rmTarget, '.git')), 'locked worktree folder still exists');
  git(appDir, 'worktree', 'unlock', rmTarget);

  let stoppedPorts = [];
  let blockedDuringRemoval = false;
  const removed = await wt.removeWorkspace(rmTarget, {
    force: false,
    deleteBranch: true,
    runningServers: [{ running: true, rawCwd: rmTarget, port: 4321, id: 'srv-1' }],
    stopServersFn: async (list) => {
      stoppedPorts = list.map((s) => s.port);
      try { wt.assertWorkspaceUsable(rmTarget); } catch (e) { blockedDuringRemoval = e.code === 'WORKSPACE_REMOVING'; }
      return { failed: [] };
    },
  });
  assert.equal(removed.ok, true);
  assert.equal(removed.branchDeleted, true, 'squash-merged owned local branch is deleted');
  assert.deepEqual(stoppedPorts, [4321], 'running server inside work area is stopped before removal');
  assert.equal(blockedDuringRemoval, true, 'new runs are blocked while removal is in progress');
  assert.ok(wt.isGone(wt.workspaceFor(rmTarget)), 'removed work area stays in DB as gone');
  assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', 'refs/heads/fix/pay-error'], { cwd: appDir }).status, 1, 'local branch gone');
  wt.setPrStatusFn(null);

  // P1 #4: checking out an existing branch in an auto-named work area must NOT adopt or delete that branch
  git(appDir, 'branch', 'existing-keep');
  const k2 = await wt.createWorkspace({ cwd: appDir, name: '한글 임시', copySettings: false });
  assert.equal(k2.autoNamed, true);
  const k2OrigBranch = k2.branch;
  git(k2.rawPath, 'checkout', '-q', 'existing-keep');
  const k2Moved = wt.workspaceView(k2.rawPath);
  assert.equal(k2Moved.branch, k2OrigBranch, 'plain checkout keeps original owned branch');
  assert.equal(k2Moved.current, 'existing-keep');
  assert.equal(k2Moved.moved, true);
  const k2Removed = await wt.removeWorkspace(k2.rawPath, { force: true, deleteBranch: true });
  assert.equal(k2Removed.branchDeleted, false, 'never deletes an external checked-out branch');
  assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', 'refs/heads/existing-keep'], { cwd: appDir }).status, 0, 'existing-keep branch is preserved');

  // P2 #7: locally fast-forward merged commits count as 0 unmerged
  const ff = await wt.createWorkspace({ cwd: appDir, name: 'local-ff', base: 'current', copySettings: false });
  write(path.join(ff.rawPath, 'ff.txt'), 'fast-forward\n');
  git(ff.rawPath, 'add', 'ff.txt');
  git(ff.rawPath, 'commit', '-qm', 'ff commit');
  git(appDir, 'merge', '--ff-only', ff.branch);
  const checkFf = await wt.inspectWorkspaceForRemoval(ff.rawPath);
  assert.equal(checkFf.unmergedCommits, 0, 'commits already merged into local main count as 0 unmerged');
  assert.equal(checkFf.safe, true);

  // Review round 2 P1 #1: holdWorkspace blocks removal across async pre-run prep (e.g. handoff summary)
  const releaseHold = wt.holdWorkspace(ff.rawPath, { tool: 'codex', title: 'handoff prep' });
  try {
    const checkHeld = await wt.inspectWorkspaceForRemoval(ff.rawPath);
    assert.equal(checkHeld.runningSessions.length, 1, 'active preparation hold counts as running');
    assert.equal(checkHeld.safe, false);
    await assert.rejects(wt.removeWorkspace(ff.rawPath, { force: true }), (err) => err.code === 'RUNNING', 'held work area cannot be removed');
  } finally {
    releaseHold();
  }
  const checkReleased = await wt.inspectWorkspaceForRemoval(ff.rawPath);
  assert.equal(checkReleased.runningSessions.length, 0, 'releasing hold unblocks removal');
  assert.equal(checkReleased.safe, true);

  // Review round 2 P1 #2: fail-closed when git rev-list or git status fails (never assume 0 unmerged or PR merged)
  const fc = await wt.createWorkspace({ cwd: appDir, name: 'fail-closed', copySettings: false });
  const fcBaseHead = git(fc.rawPath, 'rev-parse', 'HEAD');
  write(path.join(fc.rawPath, 'keep.txt'), 'unmerged work\n');
  git(fc.rawPath, 'add', 'keep.txt');
  git(fc.rawPath, 'commit', '-qm', 'post-merge local commit');
  wt.setPrStatusFn(async (_repo, br) => (br === fc.branch ? { state: 'MERGED', number: 101, url: 'https://example.com/pr/101', title: 'fc', headRefOid: fcBaseHead } : null));
  wt.setGitFn(async (cwd, args, opts, runGit) => {
    if (args[0] === 'rev-list') throw new Error('simulated rev-list failure');
    return runGit(cwd, args, opts);
  });
  try {
    const checkFailRev = await wt.inspectWorkspaceForRemoval(fc.rawPath);
    assert.equal(checkFailRev.gitCheckFailed, true, 'rev-list error marks gitCheckFailed=true');
    assert.equal(checkFailRev.unmergedCommits, null, 'rev-list error yields null instead of 0');
    assert.equal(checkFailRev.prMergedCurrent, false, 'rev-list error must not mark PR as safely merged');
    assert.equal(checkFailRev.safe, false);
    await assert.rejects(wt.removeWorkspace(fc.rawPath, { force: false }), (err) => err.code === 'NEEDS_CONFIRM');
  } finally {
    wt.setGitFn(null);
    wt.setPrStatusFn(null);
  }
  wt.setGitFn(async (cwd, args, opts, runGit) => {
    if (args[0] === 'status') throw new Error('simulated status failure');
    return runGit(cwd, args, opts);
  });
  try {
    const checkFailSt = await wt.inspectWorkspaceForRemoval(fc.rawPath);
    assert.equal(checkFailSt.gitCheckFailed, true, 'status error marks gitCheckFailed=true');
    assert.equal(checkFailSt.dirty, null, 'status error yields dirty=null');
    assert.equal(checkFailSt.safe, false);
  } finally {
    wt.setGitFn(null);
  }

  // Review round 2 P1 #4: tracked source dir named `build` containing ignored `.env` is NOT skipped,
  // while git-ignored `node_modules/` IS skipped.
  write(path.join(fc.rawPath, 'services', 'build', 'README.md'), 'build service\n');
  git(fc.rawPath, 'add', 'services/build/README.md');
  git(fc.rawPath, 'commit', '-qm', 'add services/build');
  write(path.join(fc.rawPath, 'services', 'build', '.env'), 'SERVICE_KEY=1\n');
  write(path.join(fc.rawPath, 'node_modules', 'pkg', '.env'), 'IGNORED_PKG_ENV=1\n');
  const checkBuildEnv = await wt.inspectWorkspaceForRemoval(fc.rawPath);
  assert.ok(checkBuildEnv.uniqueEnvFiles.includes('services/build/.env'), 'detects ignored .env inside tracked services/build directory');
  assert.ok(!checkBuildEnv.uniqueEnvFiles.includes('node_modules/pkg/.env'), 'still skips git-ignored node_modules directory');
  assert.equal(checkBuildEnv.envScanIncomplete, false);
  assert.equal(checkBuildEnv.safe, false);

  // Review round 2 P1 #3: confirmToken rejects force-removal if a new unique .env appears after inspection
  write(path.join(fc.rawPath, 'dirty.txt'), 'dirty\n');
  const checkBeforeChange = await wt.inspectWorkspaceForRemoval(fc.rawPath);
  assert.ok(checkBeforeChange.confirmToken, 'inspection produces a confirmToken');
  write(path.join(fc.rawPath, 'late', '.env'), 'LATE_SECRET=42\n');
  let staleErr = null;
  try {
    await wt.removeWorkspace(fc.rawPath, { force: true, confirmToken: checkBeforeChange.confirmToken });
  } catch (e) {
    staleErr = e;
  }
  assert.equal(staleErr?.code, 'STATE_CHANGED', 'stale confirmToken is rejected with STATE_CHANGED even on force=true');
  assert.ok(staleErr?.check?.uniqueEnvFiles?.includes('late/.env'), 'STATE_CHANGED returns updated check with late .env');
  assert.notEqual(staleErr?.check?.confirmToken, checkBeforeChange.confirmToken);
  assert.ok(fs.existsSync(path.join(fc.rawPath, 'late', '.env')), 'work area and late .env remain intact after STATE_CHANGED');
  const removedWithFreshToken = await wt.removeWorkspace(fc.rawPath, {
    force: true,
    confirmToken: staleErr.check.confirmToken,
  });
  assert.equal(removedWithFreshToken.ok, true, 'removal succeeds once confirmed with fresh confirmToken');

  // Review round 2 P2 #6: work area started from a local slash branch (`feat/parent`) detects local FF merge
  git(appDir, 'checkout', '-qb', 'feat/parent');
  const slashChild = await wt.createWorkspace({ cwd: appDir, name: 'slash-child', base: 'current', copySettings: false });
  assert.equal(slashChild.base, 'feat/parent');
  write(path.join(slashChild.rawPath, 'child.txt'), 'child work\n');
  git(slashChild.rawPath, 'add', 'child.txt');
  git(slashChild.rawPath, 'commit', '-qm', 'child commit');
  git(appDir, 'merge', '--ff-only', slashChild.branch);
  const slashServers = [{ running: true, rawCwd: slashChild.rawPath, port: 4322, id: 'srv-2' }];
  const checkSlash = await wt.inspectWorkspaceForRemoval(slashChild.rawPath, { runningServers: slashServers });
  assert.equal(checkSlash.unmergedCommits, 0, 'commits merged into local slash base branch feat/parent count as 0 unmerged');
  assert.equal(checkSlash.safe, true);
  let holdBlockedDuringRemoval = false;
  const slashRemoved = await wt.removeWorkspace(slashChild.rawPath, {
    force: false,
    confirmToken: checkSlash.confirmToken,
    runningServers: slashServers,
    stopServersFn: async () => {
      try { wt.holdWorkspace(slashChild.rawPath, { tool: 'codex' }); } catch (e) { holdBlockedDuringRemoval = e.code === 'WORKSPACE_REMOVING'; }
      return { failed: [] };
    },
  });
  assert.equal(slashRemoved.ok, true);
  assert.equal(holdBlockedDuringRemoval, true, 'holdWorkspace rejects with WORKSPACE_REMOVING while removal is in progress');
  git(appDir, 'checkout', '-q', 'main');

  // Review round 3 (Claude Code) P1: names with any Korean word start on a temporary branch; a prefix the user wrote stays
  const today = `task-${mmdd()}`;
  assert.deepEqual(wt.resolveNaming({ name: 'fix/로그인 버그', prefix: 'feat' }), { prefix: 'fix', slug: today, autoNamed: true, prefixMode: 'fixed' }, 'explicit prefix kept, Korean rest -> temporary');
  assert.deepEqual(wt.resolveNaming({ name: '로그인 fix', prefix: 'feat' }), { prefix: 'feat', slug: today, autoNamed: true, prefixMode: 'fixed' }, 'mixed Korean/English -> temporary, not feat/fix');
  assert.deepEqual(wt.resolveNaming({ name: '버그 #12', prefix: 'chore' }), { prefix: 'chore', slug: today, autoNamed: true, prefixMode: 'fixed' }, 'no feat/12 from a Korean name');
  assert.deepEqual(wt.resolveNaming({ name: '로그인/버그', prefix: 'feat' }), { prefix: 'feat', slug: today, autoNamed: true, prefixMode: 'fixed' }, 'a Korean "prefix" is not a prefix');
  assert.deepEqual(wt.resolveNaming({ name: 'Café menu', prefix: 'feat' }), { prefix: 'feat', slug: 'cafe-menu', autoNamed: false, prefixMode: 'fixed' }, 'accented Latin is still Latin');
  assert.deepEqual(wt.resolveNaming({ name: 'fix/pay-error', prefix: 'feat' }), { prefix: 'fix', slug: 'pay-error', autoNamed: false, prefixMode: 'fixed' });
  // Auto prefix & Conventional Commits coverage
  assert.deepEqual(wt.resolveNaming({ name: '', prompt: 'Fix login bug on Safari' }), { prefix: '', slug: today, autoNamed: true, prefixMode: 'auto' }, 'auto prefix lets AI pick prefix + topic even for English prompt');
  assert.deepEqual(wt.resolveNaming({ name: 'login-bug', prefix: 'auto' }), { prefix: '', slug: 'login-bug', autoNamed: true, prefixMode: 'auto' }, 'auto prefix + bare slug keeps slug and lets AI add prefix');
  assert.deepEqual(wt.resolveNaming({ name: 'docs/api-guide', prefix: 'auto' }), { prefix: 'docs', slug: 'api-guide', autoNamed: false, prefixMode: 'fixed' }, 'explicit slash overrides auto prefix');
  assert.deepEqual(wt.resolveNaming({ name: '', prefix: 'refactor' }), { prefix: 'refactor', slug: today, autoNamed: true, prefixMode: 'fixed' }, 'fixed Conventional Commits prefix + empty name');
  assert.deepEqual(wt.resolveNaming({ name: '', prefix: '' }), { prefix: '', slug: today, autoNamed: true, prefixMode: 'none' }, 'empty prefix + empty name');
  for (const pre of wt.CONVENTIONAL_PREFIXES) {
    assert.deepEqual(wt.resolveNaming({ name: 'topic', prefix: pre }), { prefix: pre, slug: 'topic', autoNamed: false, prefixMode: 'fixed' }, `supports Conventional Commits prefix ${pre}/`);
    assert.equal(wt.resolveNaming({ name: pre, prefix: 'auto' }).slug, `${pre}-work`, `bare auto slug avoids D/F ref collision with ${pre}/`);
    assert.equal(wt.resolveNaming({ name: pre, prefix: '' }).slug, `${pre}-work`, `bare no-prefix slug avoids D/F ref collision with ${pre}/`);
  }
  assert.deepEqual(wt.resolveNaming({ name: 'docs', prefix: 'feat' }), { prefix: 'feat', slug: 'docs', autoNamed: false, prefixMode: 'fixed' }, 'prefixed feat/docs does not conflict with docs/*');
  assert.deepEqual(wt.resolveNaming({ name: '', prompt: 'docs', prefix: '' }), { prefix: '', slug: 'docs-work', autoNamed: false, prefixMode: 'none' }, 'prompt-derived bare prefix word avoids D/F collision');
  // Real git check: creating `name: 'docs'` in auto mode must not block `docs/api-guide` in the same repo
  const docsAuto = await wt.createWorkspace({ cwd: appDir, name: 'docs', prefix: 'auto', copySettings: false });
  assert.equal(docsAuto.branch, 'docs-work');
  const docsFixed = await wt.createWorkspace({ cwd: appDir, name: 'docs/api-guide', prefix: 'auto', copySettings: false });
  assert.equal(docsFixed.branch, 'docs/api-guide');

  // Review round 3 P1: the sheet sends force (discard the folder) + deleteBranch for an unsafe area. Unpushed, unmerged
  // commits must survive that: only an explicit forceDeleteBranch may use -D.
  wt.setPrStatusFn(async () => null);
  const keep = await wt.createWorkspace({ cwd: appDir, name: 'keep-commits', prefix: 'feat', copySettings: false });
  write(path.join(keep.rawPath, 'precious.txt'), 'precious\n');
  git(keep.rawPath, 'add', 'precious.txt');
  git(keep.rawPath, 'commit', '-qm', 'precious work');
  const precious = git(keep.rawPath, 'rev-parse', 'HEAD');
  const checkKeep = await wt.inspectWorkspaceForRemoval(keep.rawPath);
  assert.equal(checkKeep.safe, false);
  assert.equal(checkKeep.pushed, false, 'nothing of it is on a remote');
  assert.equal(checkKeep.canDeleteBranch, true);
  assert.equal(checkKeep.branchDeleteSafe, false, 'deleting the branch would lose a commit');
  const keepRemoved = await wt.removeWorkspace(keep.rawPath, { force: true, deleteBranch: true, confirmToken: checkKeep.confirmToken });
  assert.equal(keepRemoved.branchDeleted, false, 'force alone never force-deletes an unmerged branch');
  assert.ok(keepRemoved.warnings.some((w) => w.includes(keep.branch)), 'the user is told the branch was kept');
  assert.equal(git(appDir, 'rev-parse', `refs/heads/${keep.branch}`), precious, 'the unpushed commit is still on its branch');

  // a work area whose commits are on a remote branch: not merged, but nothing is lost by cleaning it up
  const pushedWs = await wt.createWorkspace({ cwd: appDir, name: 'pushed-only', copySettings: false });
  write(path.join(pushedWs.rawPath, 'p.txt'), 'pushed\n');
  git(pushedWs.rawPath, 'add', 'p.txt');
  git(pushedWs.rawPath, 'commit', '-qm', 'pushed work');
  git(pushedWs.rawPath, 'push', '-q', '-u', 'origin', pushedWs.branch);
  const checkPushed = await wt.inspectWorkspaceForRemoval(pushedWs.rawPath);
  assert.equal(checkPushed.unmergedCommits, 1, 'still not merged');
  assert.equal(checkPushed.prMergedCurrent, false, 'pushed is not merged');
  assert.equal(checkPushed.pushed, true);
  assert.equal(checkPushed.safe, true, 'clean and backed up on a remote');
  assert.equal(checkPushed.branchDeleteSafe, true);
  const pushedRemoved = await wt.removeWorkspace(pushedWs.rawPath, { force: false, deleteBranch: true, confirmToken: checkPushed.confirmToken });
  assert.equal(pushedRemoved.branchDeleted, true);
  assert.ok(git(appDir, 'rev-parse', `refs/remotes/origin/${pushedWs.branch}`), 'the remote copy remains');

  // Failed inspection must preserve the ref even if its cached upstream would allow git branch -d.
  const gcf = await wt.createWorkspace({ cwd: appDir, name: 'gcf-branch', copySettings: false });
  write(path.join(gcf.rawPath, 'g.txt'), 'g\n');
  git(gcf.rawPath, 'add', 'g.txt');
  git(gcf.rawPath, 'commit', '-qm', 'gcf work');
  const gcfTip = git(gcf.rawPath, 'rev-parse', 'HEAD');
  git(gcf.rawPath, 'push', '-qu', 'origin', gcf.branch);
  git(other, 'push', '-q', 'origin', `:${gcf.branch}`);
  const branchCmds = [];
  wt.setGitFn(async (cwd, args, opts, runGit) => {
    if (args[0] === 'rev-list' && args.includes('--not') && !args.includes('--remotes')) throw new Error('simulated rev-list failure');
    if (args[0] === 'update-ref' || (args[0] === 'branch' && ['-d', '-D'].includes(args[1]))) branchCmds.push(args);
    return runGit(cwd, args, opts);
  });
  try {
    const checkGcf = await wt.inspectWorkspaceForRemoval(gcf.rawPath);
    assert.equal(checkGcf.gitCheckFailed, true);
    assert.equal(checkGcf.branchDeleteSafe, false);
    const gcfRemoved = await wt.removeWorkspace(gcf.rawPath, { force: true, deleteBranch: true, forceDeleteBranch: true, confirmToken: checkGcf.confirmToken });
    assert.equal(checkGcf.canDeleteBranch, false);
    assert.deepEqual(branchCmds, [], 'no branch deletion attempted');
    assert.equal(git(appDir, 'rev-parse', gcf.branch), gcfTip);
    assert.equal(gcfRemoved.branchDeleted, false);
  } finally {
    wt.setGitFn(null);
  }
  // an explicit forceDeleteBranch with a working git check does use -D
  const explicitDel = await wt.createWorkspace({ cwd: appDir, name: 'explicit-del', prefix: 'feat', copySettings: false });
  write(path.join(explicitDel.rawPath, 'x.txt'), 'x\n');
  git(explicitDel.rawPath, 'add', 'x.txt');
  git(explicitDel.rawPath, 'commit', '-qm', 'throwaway');
  const checkExplicit = await wt.inspectWorkspaceForRemoval(explicitDel.rawPath);
  const explicitRemoved = await wt.removeWorkspace(explicitDel.rawPath, { force: true, deleteBranch: true, forceDeleteBranch: true, confirmToken: checkExplicit.confirmToken });
  assert.equal(explicitRemoved.branchDeleted, true, 'the user explicitly chose to drop the unmerged branch');

  // Review round 3 P2: the AI used `git checkout -b` instead of `git branch -m` on its temporary branch (even within the same second)
  const cb = await wt.createWorkspace({ cwd: appDir, name: '체크아웃 테스트', copySettings: false });
  assert.equal(cb.autoNamed, true);
  const cbPlaceholder = cb.branch;
  git(cb.rawPath, 'checkout', '-q', '-b', 'fix/checkout-named');
  const cbView = wt.workspaceView(cb.rawPath);
  assert.equal(cbView.branch, 'fix/checkout-named', 'a branch made off the placeholder is adopted even within the same second');
  assert.equal(cbView.moved, false);
  assert.equal(cbView.autoNamed, false);
  write(path.join(cb.rawPath, 'cb.txt'), 'cb\n');
  git(cb.rawPath, 'add', 'cb.txt');
  git(cb.rawPath, 'commit', '-qm', 'cb work');
  git(cb.rawPath, 'push', '-q', 'origin', 'fix/checkout-named');
  const checkCb = await wt.inspectWorkspaceForRemoval(cb.rawPath);
  assert.equal(checkCb.safe, true);
  const cbRemoved = await wt.removeWorkspace(cb.rawPath, { deleteBranch: false, confirmToken: checkCb.confirmToken });
  assert.equal(cbRemoved.branchDeleted, false, 'the user kept the work branch');
  assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${cbPlaceholder}`], { cwd: appDir }).status, 1, 'the leftover placeholder is cleaned up');
  assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', 'refs/heads/fix/checkout-named'], { cwd: appDir }).status, 0, 'the work branch stays');
  // a pre-existing branch at the exact same commit created right before the work area (even same second) is never adopted
  git(appDir, 'branch', 'made-just-before', 'refs/remotes/origin/main');
  const oldSameSec = await wt.createWorkspace({ cwd: appDir, name: '방금 전 브랜치', copySettings: false });
  git(oldSameSec.rawPath, 'checkout', '-q', 'made-just-before');
  const oldSameSecView = wt.workspaceView(oldSameSec.rawPath);
  assert.equal(oldSameSecView.branch, oldSameSec.branch, 'a branch created right before the work area in the same second is not adopted');
  assert.equal(oldSameSecView.moved, true);
  // an older branch at the very same commit, merely checked out, is never adopted (Codex round 1 P1 #4 still holds)
  const oldAtBase = await wt.createWorkspace({ cwd: appDir, name: '기존 브랜치', copySettings: false });
  git(appDir, 'branch', 'made-before', git(oldAtBase.rawPath, 'rev-parse', 'HEAD'));
  // made-before is younger than the work area here, so date it back: an existing branch the user had all along
  const reflogPath = path.join(appDir, '.git', 'logs', 'refs', 'heads', 'made-before');
  fs.writeFileSync(reflogPath, fs.readFileSync(reflogPath, 'utf8').replace(/> (\d+) /, (_m, ts) => `> ${Number(ts) - 3600} `));
  git(oldAtBase.rawPath, 'checkout', '-q', 'made-before');
  const oldView = wt.workspaceView(oldAtBase.rawPath);
  assert.equal(oldView.branch, oldAtBase.branch, 'an existing branch is not adopted');
  assert.equal(oldView.moved, true);

  // Review round 3 P3: a cleaned-up name frees its branch, but its folder path stays reserved for the old read-only chats
  const reuse = await wt.createWorkspace({ cwd: appDir, name: 'explicit-del', prefix: 'feat', copySettings: false });
  assert.equal(reuse.branch, 'feat/explicit-del', 'the deleted branch name is free again');
  assert.equal(path.basename(reuse.rawPath), 'explicit-del-2', 'the old folder path is not reused');
  assert.ok(wt.isGone(wt.workspaceFor(explicitDel.rawPath)), 'the old row still says gone (old chats stay read-only)');
  const notFreed = await wt.createWorkspace({ cwd: appDir, name: 'keep-commits', prefix: 'feat', copySettings: false });
  assert.equal(notFreed.branch, 'feat/keep-commits-2', 'a branch that still exists is never reused');
  wt.setPrStatusFn(null);

  // Review round 4 P1 #1: a stale local remote-tracking ref after the branch was deleted on origin must NOT count as pushed
  const staleRem = await wt.createWorkspace({ cwd: appDir, name: 'stale-remote', copySettings: false });
  write(path.join(staleRem.rawPath, 'sr.txt'), 'remote then deleted\n');
  git(staleRem.rawPath, 'add', 'sr.txt');
  git(staleRem.rawPath, 'commit', '-qm', 'sr work');
  git(staleRem.rawPath, 'push', '-q', '-u', 'origin', staleRem.branch);
  const checkLiveRem = await wt.inspectWorkspaceForRemoval(staleRem.rawPath);
  assert.equal(checkLiveRem.pushed, true, 'verified on live remote before deletion');
  assert.equal(checkLiveRem.branchDeleteSafe, true);
  // Delete the remote branch from another clone; appDir still keeps its stale refs/remotes/origin/<branch>
  git(other, 'push', '-q', 'origin', `:${staleRem.branch}`);
  const checkGoneRem = await wt.inspectWorkspaceForRemoval(staleRem.rawPath);
  assert.equal(checkGoneRem.pushed, false, 'deleted remote branch is no longer treated as backed up');
  assert.equal(checkGoneRem.branchDeleteSafe, false);
  assert.equal(checkGoneRem.safe, false);
  const staleRemRemoved = await wt.removeWorkspace(staleRem.rawPath, { force: true, deleteBranch: true, confirmToken: checkGoneRem.confirmToken });
  assert.equal(staleRemRemoved.branchDeleted, false, 'local branch is preserved when remote copy is gone');
  assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${staleRem.branch}`], { cwd: appDir }).status, 0);

  // Review round 4 P1 #2: branch created in another folder after work area creation is NEVER auto-deleted
  const ambig = await wt.createWorkspace({ cwd: appDir, name: '모호한 브랜치', copySettings: false });
  git(appDir, 'branch', 'from-main-dir', 'refs/remotes/origin/main');
  git(ambig.rawPath, 'checkout', '-q', 'from-main-dir');
  const checkAmbig = await wt.inspectWorkspaceForRemoval(ambig.rawPath);
  assert.equal(checkAmbig.ambiguousOwner, true, 'placeholder-leftover adoption marks ambiguousOwner');
  assert.equal(checkAmbig.canDeleteBranch, false, 'ambiguous branch is excluded from deletion');
  assert.equal(checkAmbig.branchDeleteSafe, false);
  const ambigRemoved = await wt.removeWorkspace(ambig.rawPath, { force: true, deleteBranch: true, forceDeleteBranch: true, confirmToken: checkAmbig.confirmToken });
  assert.equal(ambigRemoved.branchDeleted, false, 'external branch created in original folder is never deleted');
  assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', 'refs/heads/from-main-dir'], { cwd: appDir }).status, 0);

  // Review round 4 P1 #3: adding a second file inside an untracked directory invalidates confirmToken
  const udir = await wt.createWorkspace({ cwd: appDir, name: 'untracked-dir', copySettings: false });
  write(path.join(udir.rawPath, 'notes', 'one.txt'), 'one\n');
  const checkUdir1 = await wt.inspectWorkspaceForRemoval(udir.rawPath);
  assert.equal(checkUdir1.dirty, 1);
  write(path.join(udir.rawPath, 'notes', 'two.txt'), 'two\n');
  let udirErr = null;
  try {
    await wt.removeWorkspace(udir.rawPath, { force: true, confirmToken: checkUdir1.confirmToken });
  } catch (e) { udirErr = e; }
  assert.equal(udirErr?.code, 'STATE_CHANGED', 'new file inside an untracked directory invalidates confirmToken');
  assert.equal(udirErr?.check?.dirty, 2);
  assert.ok(fs.existsSync(path.join(udir.rawPath, 'notes', 'two.txt')), 'new file remains intact after STATE_CHANGED');

  // Review round 4 P2 #4: detached HEAD local commit is flagged as detached + unpushed + unsafe
  const det = await wt.createWorkspace({ cwd: appDir, name: 'detached-commit', copySettings: false });
  git(det.rawPath, 'checkout', '-q', '--detach', 'HEAD');
  write(path.join(det.rawPath, 'det.txt'), 'detached work\n');
  git(det.rawPath, 'add', 'det.txt');
  git(det.rawPath, 'commit', '-qm', 'detached commit');
  const checkDet = await wt.inspectWorkspaceForRemoval(det.rawPath);
  assert.equal(checkDet.detached, true);
  assert.equal(checkDet.unmergedCommits, 1);
  assert.equal(checkDet.pushed, false);
  assert.equal(checkDet.canDeleteBranch, false);
  assert.equal(checkDet.safe, false);

  // Review round 4 P2 #5: hitting the 100 .env file cap with unvisited subdirectories marks envScanIncomplete=true
  const env100 = await wt.createWorkspace({ cwd: appDir, name: 'env-cap', copySettings: false });
  for (let i = 1; i <= 100; i++) {
    write(path.join(appDir, `.env.cap${i}`), `V=${i}\n`);
    write(path.join(env100.rawPath, `.env.cap${i}`), `V=${i}\n`);
  }
  write(path.join(env100.rawPath, 'subcap', '.env'), 'UNIQUE_SUB=1\n');
  const checkEnv100 = await wt.inspectWorkspaceForRemoval(env100.rawPath);
  assert.equal(checkEnv100.envScanIncomplete, true, '100 .env cap with unvisited subdir marks scan incomplete');
  assert.equal(checkEnv100.safe, false);
  for (let i = 1; i <= 100; i++) fs.unlinkSync(path.join(appDir, `.env.cap${i}`));

  // Review round 4 P2 #6: incoming removal while a handoff hold is active fails with RUNNING without setting WORKSPACE_REMOVING
  const raceWs = await wt.createWorkspace({ cwd: appDir, name: 'hold-race', copySettings: false });
  const releaseRace = wt.holdWorkspace(raceWs.rawPath, { tool: 'codex', title: 'handoff summary' });
  try {
    const rmPromise = wt.removeWorkspace(raceWs.rawPath, { force: true });
    // Synchronously right after calling removeWorkspace, the ongoing hold must NOT see WORKSPACE_REMOVING
    assert.doesNotThrow(() => wt.assertWorkspaceUsable(raceWs.rawPath), 'active hold is not aborted with WORKSPACE_REMOVING by incoming removal');
    await assert.rejects(rmPromise, (err) => err.code === 'RUNNING');
  } finally {
    releaseRace();
  }

  wt.setPrStatusFn(async () => null);

  // An originally copied file or directory stays covered even after editing the source include list.
  fs.appendFileSync(path.join(appDir, '.git', 'info', 'exclude'), '\nsettings.local.json\nprivate-settings/\n');
  write(path.join(appDir, '.worktreeinclude'), 'settings.local.json\nprivate-settings\n');
  write(path.join(appDir, 'settings.local.json'), 'original');
  write(path.join(appDir, 'private-settings', 'nested', 'settings.ini'), 'original');
  const configWs = await wt.createWorkspace({ cwd: appDir, name: 'copied-config', base: 'current' });
  assert.deepEqual(configWs.copied.sort(), ['private-settings', 'settings.local.json']);
  fs.unlinkSync(path.join(appDir, '.worktreeinclude'));
  assert.equal((await wt.inspectWorkspaceForRemoval(configWs.rawPath)).safe, true);
  write(path.join(configWs.rawPath, 'settings.local.json'), 'modified');
  write(path.join(configWs.rawPath, 'private-settings', 'nested', 'new.ini'), 'new');
  const configCheck = await wt.inspectWorkspaceForRemoval(configWs.rawPath);
  assert.deepEqual(configCheck.uniqueEnvFiles.sort(), ['private-settings/nested/new.ini', 'settings.local.json']);
  assert.equal(configCheck.dirty, 0);
  await assert.rejects(wt.removeWorkspace(configWs.rawPath), { code: 'NEEDS_CONFIRM' });
  assert.equal(fs.readFileSync(path.join(configWs.rawPath, 'settings.local.json'), 'utf8'), 'modified');

  db.prepare('UPDATE worktrees SET copied_paths = NULL WHERE path = ?').run(configWs.rawPath);
  wt.reloadWorkspaces();
  write(path.join(configWs.rawPath, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
  const legacyConfig = await wt.inspectWorkspaceForRemoval(configWs.rawPath);
  assert.equal(legacyConfig.safe, false, 'old rows retain settings protection after the include file is removed');
  assert.equal(legacyConfig.envScanIncomplete, false, 'old rows still skip ignored heavy dirs like node_modules');
  assert.deepEqual(legacyConfig.uniqueEnvFiles.sort(), configCheck.uniqueEnvFiles);

  // Renaming the placeholder then switching to a different existing branch does not transfer ownership.
  git(appDir, 'branch', 'existing-unrelated');
  const renamed = await wt.createWorkspace({ cwd: appDir, name: '이름 변경 후 전환', copySettings: false });
  git(renamed.rawPath, 'branch', '-m', 'fix/intended-name');
  git(renamed.rawPath, 'checkout', '-q', 'existing-unrelated');
  const switched = await wt.inspectWorkspaceForRemoval(renamed.rawPath);
  assert.equal(switched.moved, true);
  assert.equal(switched.canDeleteBranch, false);
  await wt.removeWorkspace(renamed.rawPath, { force: true, forceDeleteBranch: true, confirmToken: switched.confirmToken });
  assert.ok(git(appDir, 'rev-parse', '--verify', 'refs/heads/existing-unrelated'));
  assert.ok(git(appDir, 'rev-parse', '--verify', 'refs/heads/fix/intended-name'));

  // A shutdown hook creates a clean commit after the user confirmed the previous HEAD.
  const stopping = await wt.createWorkspace({ cwd: appDir, name: 'stop-commit', base: 'current', copySettings: false });
  const runningServers = [{ running: true, rawCwd: stopping.rawPath, port: 4323 }];
  const beforeStop = await wt.inspectWorkspaceForRemoval(stopping.rawPath, { runningServers });
  assert.equal(beforeStop.safe, true);
  await assert.rejects(wt.removeWorkspace(stopping.rawPath, {
    confirmToken: beforeStop.confirmToken, runningServers,
    stopServersFn: async () => {
      git(stopping.rawPath, 'commit', '--allow-empty', '-qm', 'during shutdown');
      return { failed: [] };
    },
  }), (e) => e.code === 'STATE_CHANGED' && e.check.unmergedCommits === 1 && e.check.runningServers.length === 0);
  assert.equal(git(stopping.rawPath, 'log', '-1', '--format=%s'), 'during shutdown');

  // Also protect the very last interval after folder removal by comparing the ref within Git's own transaction.
  const late = await wt.createWorkspace({ cwd: appDir, name: 'late-ref', base: 'current', copySettings: false });
  const newTip = git(stopping.rawPath, 'rev-parse', 'HEAD');
  wt.setGitFn(async (cwd, args, opts, runGit) => {
    if (args[0] === 'update-ref' && args.includes(`refs/heads/${late.branch}`)) {
      git(appDir, 'update-ref', `refs/heads/${late.branch}`, newTip);
    }
    return runGit(cwd, args, opts);
  });
  try {
    const result = await wt.removeWorkspace(late.rawPath);
    assert.equal(result.branchDeleted, false);
    assert.ok(result.warnings.some((msg) => msg.includes(late.branch)));
    assert.equal(git(appDir, 'rev-parse', late.branch), newTip);
  } finally { wt.setGitFn(null); }

  // A worktree opened after folder removal can reserve this branch for a bisect while HEAD is detached.
  const bisect = await wt.createWorkspace({ cwd: appDir, name: 'late-bisect', base: 'current', copySettings: false });
  const bisectPath = path.join(ws, 'bisect');
  wt.setGitFn(async (cwd, args, opts, runGit) => {
    const out = await runGit(cwd, args, opts);
    if (args[0] === 'worktree' && args[1] === 'remove') {
      git(appDir, 'worktree', 'add', '--quiet', bisectPath, bisect.branch);
      git(bisectPath, 'bisect', 'start', 'HEAD', 'HEAD~3');
    }
    return out;
  });
  try {
    const result = await wt.removeWorkspace(bisect.rawPath);
    assert.equal(result.branchDeleted, false);
    git(bisectPath, 'bisect', 'reset');
    assert.equal(git(bisectPath, 'branch', '--show-current'), bisect.branch);
  } finally { wt.setGitFn(null); }

  // Even when the cached default ref and the original starting SHA contain the commit,
  // rewinding the live default from another clone removes the remote guarantee.
  git(other, 'commit', '--allow-empty', '-qm', 'temporary default tip');
  git(other, 'push', '-q', 'origin', 'main');
  const rewound = await wt.createWorkspace({ cwd: appDir, name: 'rewound-default', copySettings: false });
  const formerTip = git(rewound.rawPath, 'rev-parse', 'HEAD');
  assert.equal((await wt.inspectWorkspaceForRemoval(rewound.rawPath)).unmergedCommits, 0);
  git(other, 'push', '-q', '--force-with-lease', 'origin', `${remoteTip}:refs/heads/main`);
  assert.equal(git(appDir, 'rev-parse', 'refs/remotes/origin/main'), formerTip);
  const rewindCheck = await wt.inspectWorkspaceForRemoval(rewound.rawPath);
  assert.equal(rewindCheck.unmergedCommits, 1);
  assert.equal(rewindCheck.branchDeleteSafe, false);
  assert.equal(rewindCheck.safe, false);
  await assert.rejects(wt.removeWorkspace(rewound.rawPath), { code: 'NEEDS_CONFIRM' });
  assert.equal(git(appDir, 'rev-parse', rewound.branch), formerTip);

  // Conversely, when origin/main advances with a new commit from elsewhere (unfetched locally), an untouched
  // work area started from origin/main still reports 0 unmerged commits and safe=true.
  const untouched = await wt.createWorkspace({ cwd: appDir, name: 'untouched-advanced', copySettings: false });
  git(other, 'commit', '--allow-empty', '-qm', 'teammate push on main');
  git(other, 'push', '-q', 'origin', 'main');
  const advancedCheck = await wt.inspectWorkspaceForRemoval(untouched.rawPath);
  assert.equal(advancedCheck.unmergedCommits, 0, 'unfetched advance on origin/main does not mark an untouched work area as unmerged');
  assert.equal(advancedCheck.safe, true);

  // ---- Phase 3 (#137): merge badges, original-folder sync, opt-in node_modules link, session split ----

  // 1. mergedStatesOf: untouched work area is NOT "merged", squash-merged PR IS "merged" (invalidated by extra commit)
  const mEmpty = await wt.createWorkspace({ cwd: appDir, name: 'merge-empty', copySettings: false });
  const mPr = await wt.createWorkspace({ cwd: appDir, name: 'merge-pr', copySettings: false });
  write(path.join(mPr.rawPath, 'pr.txt'), 'pr work\n');
  git(mPr.rawPath, 'add', 'pr.txt');
  git(mPr.rawPath, 'commit', '-qm', 'pr commit');
  const mPrSha = git(mPr.rawPath, 'rev-parse', 'HEAD');
  wt.setPrListFn(async () => [{ headRefName: mPr.branch, headRefOid: mPrSha, number: 201, url: 'https://example.com/pr/201' }]);
  try {
    const mMap = await wt.mergedStatesOf(appDir, [wt.workspaceFor(mEmpty.rawPath), wt.workspaceFor(mPr.rawPath)], { fresh: true });
    assert.equal(mMap.get(mEmpty.rawPath)?.merged, false, 'untouched empty work area is never marked merged');
    assert.equal(mMap.get(mPr.rawPath)?.merged, true, 'squash-merged PR matching HEAD is marked merged');
    assert.equal(mMap.get(mPr.rawPath)?.pr?.number, 201);
    write(path.join(mPr.rawPath, 'pr2.txt'), 'extra\n');
    git(mPr.rawPath, 'add', 'pr2.txt');
    git(mPr.rawPath, 'commit', '-qm', 'extra after pr');
    const mMap2 = await wt.mergedStatesOf(appDir, [wt.workspaceFor(mPr.rawPath)], { fresh: true });
    assert.equal(mMap2.get(mPr.rawPath)?.merged, false, 'post-merge local commit clears merged badge');
  } finally {
    wt.setPrListFn(null);
  }

  // 1b. a work area the AI moved onto a new branch (named branch -> switch -c) whose PR merged: badge + safe cleanup,
  // the moved branch itself is never deleted
  const mMove = await wt.createWorkspace({ cwd: appDir, name: '옮겨간 작업', copySettings: false });
  git(mMove.rawPath, 'branch', '-m', 'feat/move-orig');
  assert.equal(wt.workspaceView(mMove.rawPath).branch, 'feat/move-orig', 'first AI rename is adopted');
  git(mMove.rawPath, 'switch', '-qc', 'feat/move-next');
  write(path.join(mMove.rawPath, 'next.txt'), 'next work\n');
  git(mMove.rawPath, 'add', 'next.txt');
  git(mMove.rawPath, 'commit', '-qm', 'next commit');
  const mMoveSha = git(mMove.rawPath, 'rev-parse', 'HEAD');
  assert.equal(wt.workspaceView(mMove.rawPath).moved, true, 'switching a named work area keeps the moved warning');
  const movePr = { headRefName: 'feat/move-next', headRefOid: mMoveSha, number: 202, url: 'https://example.com/pr/202' };
  wt.setPrListFn(async () => [movePr]);
  wt.setPrStatusFn(async (_repo, br) => (br === 'feat/move-next' ? { state: 'MERGED', number: 202, url: movePr.url, title: 'next', headRefOid: mMoveSha } : null));
  try {
    const mvMap = await wt.mergedStatesOf(appDir, [wt.workspaceFor(mMove.rawPath)], { fresh: true });
    assert.equal(mvMap.get(mMove.rawPath)?.merged, true, 'moved work area whose current branch PR merged is marked merged');
    assert.equal(mvMap.get(mMove.rawPath)?.pr?.number, 202);
    const mvCheck = await wt.inspectWorkspaceForRemoval(mMove.rawPath);
    assert.equal(mvCheck.moved, true);
    assert.equal(mvCheck.prMergedCurrent, true);
    assert.equal(mvCheck.safe, true, 'merged moved work area can be cleaned up without force');
    assert.equal(mvCheck.canDeleteBranch, false, 'the moved-to branch is never offered for deletion');
    git(mMove.rawPath, 'commit', '--allow-empty', '-qm', 'after merge');
    const mvMap2 = await wt.mergedStatesOf(appDir, [wt.workspaceFor(mMove.rawPath)], { fresh: true });
    assert.equal(mvMap2.get(mMove.rawPath)?.merged, false, 'a commit after the merge clears the moved badge');
    const mvCheck2 = await wt.inspectWorkspaceForRemoval(mMove.rawPath);
    assert.equal(mvCheck2.prMergedCurrent, false);
    assert.equal(mvCheck2.safe, false, 'moved work area with commits after the merge still needs confirmation');
    const mvRemoved = await wt.removeWorkspace(mMove.rawPath, { force: true, deleteBranch: true, confirmToken: mvCheck2.confirmToken });
    assert.equal(mvRemoved.branchDeleted, false);
    assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', 'refs/heads/feat/move-next'], { cwd: appDir }).status, 0, 'moved-to branch is kept');
  } finally {
    wt.setPrListFn(null);
    wt.setPrStatusFn(null);
  }

  // 2. inspectRepoSync & syncRepoFastForward: safe --ff-only sync allows non-conflicting untracked files,
  // blocks on RUNNING / tracked DIRTY / colliding untracked MERGE_FAILED / DIVERGED
  const syncClone = path.join(ws, 'sync-clone');
  execFileSync('git', ['clone', '-q', remote, syncClone], { env: GIT_ENV, stdio: 'ignore' });
  git(syncClone, 'config', 'core.autocrlf', 'false');
  assert.equal(wt.hasGitDir(syncClone), true, 'hasGitDir detects git root');
  assert.equal(wt.hasGitDir(path.join(syncClone, 'nested', 'dir')), true, 'hasGitDir detects subdirectory inside git repo');
  const nonGitDir = path.join(ws, 'plain-folder');
  fs.mkdirSync(nonGitDir, { recursive: true });
  assert.equal(wt.hasGitDir(nonGitDir), false, 'hasGitDir returns false for non-git folder');
  assert.equal(wt.hasGitDir(HOME), false, 'hasGitDir returns false for HOME');

  git(other, 'commit', '--allow-empty', '-qm', 'sync-target commit');
  git(other, 'push', '-q', 'origin', 'main');
  // Untracked local files do not block fast-forward sync when they do not collide with incoming commits
  write(path.join(syncClone, 'local-notes.txt'), 'untracked note\n');
  const syncInfo = await wt.inspectRepoSync(syncClone, { fetch: true });
  assert.equal(syncInfo.behind, 1);
  assert.equal(syncInfo.ahead, 0);
  assert.equal(syncInfo.dirty, 0, 'untracked files do not mark repo dirty for --ff-only');
  assert.equal(syncInfo.canFastForward, true);
  await assert.rejects(
    wt.syncRepoFastForward(syncClone, { liveSessions: [{ live: true, cwd: syncClone, tool: 'codex', id: 's1' }] }),
    { code: 'RUNNING' },
  );
  // Tracked uncommitted edit blocks fast-forward sync with DIRTY
  const origReadme = fs.readFileSync(path.join(syncClone, 'README.md'), 'utf8');
  write(path.join(syncClone, 'README.md'), `${origReadme}local edit\n`);
  assert.equal((await wt.inspectRepoSync(syncClone, { fetch: false })).canFastForward, false);
  await assert.rejects(wt.syncRepoFastForward(syncClone), { code: 'DIRTY' });
  write(path.join(syncClone, 'README.md'), origReadme);

  const synced = await wt.syncRepoFastForward(syncClone);
  assert.equal(synced.ok, true);
  assert.equal(synced.pulled, 1);
  assert.equal(synced.alreadyUpToDate, false);
  assert.equal(fs.readFileSync(path.join(syncClone, 'local-notes.txt'), 'utf8'), 'untracked note\n', 'non-conflicting untracked file survives --ff-only');
  fs.unlinkSync(path.join(syncClone, 'local-notes.txt'));

  // Colliding untracked file at the same path as an incoming remote file is refused by Git (MERGE_FAILED)
  write(path.join(other, 'incoming-collide.txt'), 'from remote\n');
  git(other, 'add', 'incoming-collide.txt');
  git(other, 'commit', '-qm', 'add incoming-collide.txt');
  git(other, 'push', '-q', 'origin', 'main');
  write(path.join(syncClone, 'incoming-collide.txt'), 'local untracked\n');
  await assert.rejects(wt.syncRepoFastForward(syncClone), { code: 'MERGE_FAILED' });
  assert.equal(fs.readFileSync(path.join(syncClone, 'incoming-collide.txt'), 'utf8'), 'local untracked\n', 'colliding untracked file is never overwritten');
  fs.unlinkSync(path.join(syncClone, 'incoming-collide.txt'));
  assert.equal((await wt.syncRepoFastForward(syncClone)).pulled, 1);

  const syncedAgain = await wt.syncRepoFastForward(syncClone);
  assert.equal(syncedAgain.alreadyUpToDate, true);
  git(syncClone, 'commit', '--allow-empty', '-qm', 'local ahead');
  git(other, 'commit', '--allow-empty', '-qm', 'remote diverged');
  git(other, 'push', '-q', 'origin', 'main');
  await assert.rejects(wt.syncRepoFastForward(syncClone), { code: 'DIVERGED' });
  git(syncClone, 'reset', '--hard', 'HEAD~1');
  await wt.syncRepoFastForward(syncClone);

  // 2b. listSwitchBranches & switchRepoBranch: the original folder only switches when nothing could be mid-work there
  git(other, 'switch', '-q', '-c', 'feature-remote');
  git(other, 'commit', '--allow-empty', '-qm', 'remote feature');
  git(other, 'push', '-q', 'origin', 'feature-remote');
  git(other, 'switch', '-q', 'main');
  git(syncClone, 'fetch', '-q', 'origin');
  git(syncClone, 'branch', 'local-only');
  let sw = await wt.listSwitchBranches(syncClone);
  assert.equal(sw.current, 'main');
  assert.equal(sw.blocker, null, 'clean original folder can switch');
  assert.equal(sw.branches[0].name, 'main', 'current branch first');
  assert.equal(sw.branches[0].current, true);
  assert.equal(sw.branches.find((b) => b.name === 'feature-remote')?.remote, true, 'remote-only branch listed');
  assert.equal(sw.branches.find((b) => b.name === 'local-only')?.remote, false);
  assert.equal(sw.branches.filter((b) => b.name === 'main').length, 1, 'origin/main is not listed twice');
  // a running AI session in the original folder blocks the switch (and its re-check right before switching)
  const liveHere = { liveSessions: [{ live: true, cwd: path.join(syncClone, 'sub'), tool: 'claude', id: 's2' }] };
  assert.equal((await wt.listSwitchBranches(syncClone, liveHere)).blocker.code, 'RUNNING');
  await assert.rejects(wt.switchRepoBranch(syncClone, 'local-only', liveHere), { code: 'RUNNING' });
  await assert.rejects(wt.switchRepoBranch(syncClone, 'local-only', { activeRuns: [{ status: 'running', cwd: syncClone }] }), { code: 'RUNNING' });
  // same running session present in liveSessions + activeRuns + routine step counts once (not 2x/3x)
  const dupRun = {
    liveSessions: [{ live: true, running: true, cwd: syncClone, tool: 'claude', id: 's-dup', key: 'claude:s-dup' }],
    activeRuns: [
      { status: 'running', cwd: syncClone, tool: 'claude', sessionId: 's-dup', id: 'run-1' },
      { status: 'running', cwd: syncClone, id: 'routine:r1', sessionKey: 'claude:s-dup' },
    ],
  };
  const dupBlocker = (await wt.listSwitchBranches(syncClone, dupRun)).blocker;
  assert.equal(dupBlocker.code, 'RUNNING');
  assert.ok(dupBlocker.message.includes('1'), `duplicate active run should count as 1, got: ${dupBlocker.message}`);
  // getActivity callback is evaluated inside serialize right before switching
  let actCalls = 0;
  await assert.rejects(wt.switchRepoBranch(syncClone, 'local-only', {
    getActivity: async () => { actCalls++; return liveHere; },
  }), { code: 'RUNNING' });
  assert.equal(actCalls, 1, 'getActivity callback invoked inside switchRepoBranch');
  // any change blocks it: an untracked file too, not only tracked edits
  write(path.join(syncClone, 'scratch.txt'), 'wip\n');
  sw = await wt.listSwitchBranches(syncClone);
  assert.equal(sw.blocker.code, 'DIRTY');
  assert.equal(sw.blocker.untracked, 1);
  await assert.rejects(wt.switchRepoBranch(syncClone, 'local-only'), { code: 'DIRTY' });
  assert.equal(fs.readFileSync(path.join(syncClone, 'scratch.txt'), 'utf8'), 'wip\n', 'refused switch leaves files alone');
  fs.unlinkSync(path.join(syncClone, 'scratch.txt'));
  const readmeNow = fs.readFileSync(path.join(syncClone, 'README.md'), 'utf8');
  write(path.join(syncClone, 'README.md'), `${readmeNow}edit\n`);
  await assert.rejects(wt.switchRepoBranch(syncClone, 'local-only'), { code: 'DIRTY' });
  write(path.join(syncClone, 'README.md'), readmeNow);
  // a merge/rebase in progress blocks it
  const mergeHead = path.join(syncClone, '.git', 'MERGE_HEAD');
  fs.writeFileSync(mergeHead, `${git(syncClone, 'rev-parse', 'HEAD')}\n`);
  assert.equal((await wt.listSwitchBranches(syncClone)).blocker.code, 'GIT_BUSY');
  await assert.rejects(wt.switchRepoBranch(syncClone, 'local-only'), { code: 'GIT_BUSY' });
  fs.unlinkSync(mergeHead);
  // unknown / option-looking / HEAD names never reach git switch
  await assert.rejects(wt.switchRepoBranch(syncClone, 'no-such-branch'), { code: 'NO_BRANCH' });
  await assert.rejects(wt.switchRepoBranch(syncClone, '--orphan'), { code: 'NO_BRANCH' });
  await assert.rejects(wt.switchRepoBranch(syncClone, 'HEAD'), { code: 'NO_BRANCH' });
  // a branch checked out in another worktree can't be taken, and non-DB linked worktrees are also refused as WORKSPACE
  const busyWt = path.join(ws, 'sync-clone-busy');
  git(syncClone, 'worktree', 'add', '-q', '-b', 'busy-elsewhere', busyWt);
  sw = await wt.listSwitchBranches(syncClone);
  assert.ok(sw.branches.find((b) => b.name === 'busy-elsewhere')?.usedBy, 'branch used by another worktree is marked');
  assert.equal(sw.branches.find((b) => b.name === 'busy-elsewhere').canPreview, false, 'a local-only branch has no remote preview');
  await assert.rejects(wt.switchRepoBranch(syncClone, 'busy-elsewhere'), { code: 'IN_USE' });
  await assert.rejects(wt.switchRepoBranch(syncClone, 'busy-elsewhere', { preview: true }), { code: 'NO_BRANCH' });
  await assert.rejects(wt.listSwitchBranches(busyWt), { code: 'WORKSPACE' });
  await assert.rejects(wt.switchRepoBranch(busyWt, 'main'), { code: 'WORKSPACE' });
  await assert.rejects(wt.switchRepoBranch(busyWt, 'feature-remote', { preview: true }), { code: 'WORKSPACE' });

  const previewFile = 'preview.txt';
  write(path.join(busyWt, previewFile), 'published\n');
  git(busyWt, 'add', previewFile);
  git(busyWt, 'commit', '-qm', 'published version');
  git(busyWt, 'push', '-q', 'origin', 'busy-elsewhere');
  const published = git(busyWt, 'rev-parse', 'HEAD');
  write(path.join(busyWt, previewFile), 'local commit\n');
  git(busyWt, 'commit', '-qam', 'local version');
  const localBusyCommit = git(busyWt, 'rev-parse', 'HEAD');
  write(path.join(busyWt, previewFile), 'uncommitted\n');
  sw = await wt.listSwitchBranches(syncClone);
  assert.equal(sw.branches.filter((b) => b.name === 'busy-elsewhere').length, 1, 'preview belongs to the existing row');
  assert.equal(sw.branches.find((b) => b.name === 'busy-elsewhere').canPreview, true);
  await assert.rejects(wt.switchRepoBranch(syncClone, 'busy-elsewhere'), { code: 'IN_USE' });
  await assert.rejects(wt.switchRepoBranch(syncClone, 'busy-elsewhere', { ...liveHere, preview: true }), { code: 'RUNNING' });
  write(path.join(syncClone, previewFile), 'untracked original work\n');
  await assert.rejects(wt.switchRepoBranch(syncClone, 'busy-elsewhere', { preview: true }), { code: 'DIRTY' });
  fs.unlinkSync(path.join(syncClone, previewFile));
  write(path.join(syncClone, '.git', 'info', 'exclude'), `${previewFile}\n`);
  write(path.join(syncClone, previewFile), 'ignored original work\n');
  await assert.rejects(wt.switchRepoBranch(syncClone, 'busy-elsewhere', { preview: true }), { code: 'SWITCH_FAILED' });
  assert.equal(fs.readFileSync(path.join(syncClone, previewFile), 'utf8'), 'ignored original work\n');
  fs.unlinkSync(path.join(syncClone, previewFile));

  git(syncClone, 'switch', '-q', 'local-only');
  assert.deepEqual(await wt.switchRepoBranch(syncClone, 'busy-elsewhere', { preview: true }), { ok: true, preview: 'origin/busy-elsewhere' });
  assert.equal(git(syncClone, 'branch', '--show-current'), '');
  assert.equal(git(syncClone, 'rev-parse', 'HEAD'), published);
  assert.equal(fs.readFileSync(path.join(syncClone, previewFile), 'utf8'), 'published\n');
  assert.equal(git(busyWt, 'branch', '--show-current'), 'busy-elsewhere');
  assert.equal(git(busyWt, 'rev-parse', 'HEAD'), localBusyCommit);
  assert.equal(fs.readFileSync(path.join(busyWt, previewFile), 'utf8'), 'uncommitted\n');
  const preview = { branch: 'origin/busy-elsewhere', returnBranch: 'local-only' };
  assert.deepEqual((await wt.listSwitchBranches(syncClone, { query: 'busy' })).preview, preview);
  assert.deepEqual((await gitInfo(syncClone, { fresh: true })).preview, preview);
  assert.equal((await wt.switchRepoBranch(syncClone, 'busy-elsewhere', { preview: true })).unchanged, true);
  assert.equal((await wt.switchRepoBranch(syncClone, 'feature-remote', { preview: true })).preview, 'origin/feature-remote');
  assert.deepEqual((await wt.listSwitchBranches(syncClone)).preview, { branch: 'origin/feature-remote', returnBranch: 'local-only' });
  git(syncClone, 'update-ref', '-d', 'refs/remotes/origin/feature-remote');
  await wt.switchRepoBranch(syncClone, 'local-only');
  assert.equal(git(syncClone, 'branch', '--show-current'), 'local-only');
  assert.equal((await gitInfo(syncClone, { fresh: true })).preview, undefined);
  assert.equal(fs.existsSync(path.join(syncClone, previewFile)), false);
  git(syncClone, 'switch', '-q', 'main');
  git(syncClone, 'fetch', '-q', 'origin');
  await wt.switchRepoBranch(syncClone, 'busy-elsewhere', { preview: true });
  git(syncClone, 'commit', '--allow-empty', '-qm', 'commit made while previewing');
  sw = await wt.listSwitchBranches(syncClone);
  assert.equal(sw.preview, null);
  assert.equal(sw.blocker.code, 'DETACHED_COMMITS');
  await assert.rejects(wt.switchRepoBranch(syncClone, 'main'), { code: 'DETACHED_COMMITS' });
  git(syncClone, 'switch', '-q', 'main');
  git(busyWt, 'restore', previewFile);
  git(syncClone, 'worktree', 'remove', busyWt);
  // a session inside an inferred nested worktree (e.g. .claude/worktrees/<slug>) does not block switching the original folder
  const claudeWt = path.join(syncClone, '.claude', 'worktrees', 'nested-wt');
  fs.mkdirSync(path.dirname(claudeWt), { recursive: true });
  git(syncClone, 'worktree', 'add', '-q', '-b', 'nested-wt-br', claudeWt);
  // ignore .claude/ so the original folder stays clean for this blocker check
  const gitExclude = path.join(syncClone, '.git', 'info', 'exclude');
  const prevExclude = fs.existsSync(gitExclude) ? fs.readFileSync(gitExclude, 'utf8') : '';
  fs.writeFileSync(gitExclude, `${prevExclude}\n.claude/\n`);
  assert.equal((await wt.listSwitchBranches(syncClone, { liveSessions: [{ live: true, cwd: claudeWt, tool: 'claude', id: 's-wt' }] })).blocker, null, 'inferred nested worktree session does not block original folder');
  git(syncClone, 'worktree', 'remove', claudeWt);
  fs.rmSync(path.join(syncClone, '.claude'), { recursive: true, force: true });
  fs.writeFileSync(gitExclude, prevExclude);
  // query filtering & explicit remote fetch
  const filtered = await wt.listSwitchBranches(syncClone, { query: 'REMOTE' });
  assert.deepEqual(filtered.branches.map((b) => b.name), ['feature-remote'], 'query filters case-insensitively');
  assert.equal(filtered.hasRemote, true);
  git(other, 'switch', '-q', '-c', 'feature-fetched');
  git(other, 'commit', '--allow-empty', '-qm', 'fetched feature');
  git(other, 'push', '-q', 'origin', 'feature-fetched');
  git(other, 'switch', '-q', 'main');
  assert.equal((await wt.listSwitchBranches(syncClone)).branches.some((b) => b.name === 'feature-fetched'), false, 'no implicit fetch on list');
  const fetched = await wt.listSwitchBranches(syncClone, { fetch: true });
  assert.equal(fetched.fetchError, null);
  assert.equal(fetched.branches.find((b) => b.name === 'feature-fetched')?.remote, true, 'explicit fetch discovers new remote branch');
  // switching: local branch, remote-only branch (makes a tracking branch), already-current branch
  assert.deepEqual(await wt.switchRepoBranch(syncClone, 'local-only'), { ok: true, branch: 'local-only', from: 'main', created: false });
  assert.equal(git(syncClone, 'branch', '--show-current'), 'local-only');
  const sr = await wt.switchRepoBranch(syncClone, 'feature-remote');
  assert.equal(sr.created, true);
  assert.equal(git(syncClone, 'branch', '--show-current'), 'feature-remote');
  assert.equal(git(syncClone, 'rev-parse', '--abbrev-ref', 'feature-remote@{upstream}'), 'origin/feature-remote', 'remote branch is tracked');
  assert.equal((await wt.switchRepoBranch(syncClone, 'feature-remote')).unchanged, true);
  // a detached commit no branch holds would be stranded: refused
  git(syncClone, 'switch', '-q', '--detach');
  assert.equal((await wt.listSwitchBranches(syncClone)).blocker, null, 'detached on a branch commit is fine');
  git(syncClone, 'commit', '--allow-empty', '-qm', 'stray detached commit');
  assert.equal((await wt.listSwitchBranches(syncClone)).blocker.code, 'DETACHED_COMMITS');
  await assert.rejects(wt.switchRepoBranch(syncClone, 'main'), { code: 'DETACHED_COMMITS' });
  git(syncClone, 'switch', '-q', 'main');
  // a Baton work area keeps its own branch
  const swWs = await wt.createWorkspace({ cwd: appDir, name: 'switch-guard', copySettings: false });
  await assert.rejects(wt.listSwitchBranches(swWs.rawPath), { code: 'WORKSPACE' });
  await assert.rejects(wt.switchRepoBranch(swWs.rawPath, 'main'), { code: 'WORKSPACE' });
  await wt.removeWorkspace(swWs.rawPath, { force: true });

  // 3. legacy/manual node_modules symlink protection on removal (original node_modules stays untouched, restored on failed removal)
  assert.equal((await wt.inspectFolder(appDir)).hasNodeModules, undefined);
  const depWs = await wt.createWorkspace({ cwd: appDir, name: 'linked-deps', copySettings: false });
  assert.equal(fs.existsSync(path.join(depWs.rawPath, 'node_modules')), false, 'node_modules is not auto-linked');
  fs.symlinkSync(path.join(appDir, 'node_modules'), path.join(depWs.rawPath, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  // Locked worktree keeps its node_modules link intact when git worktree remove refuses
  git(appDir, 'worktree', 'lock', depWs.rawPath);
  await assert.rejects(wt.removeWorkspace(depWs.rawPath, { force: true }), { code: 'REMOVE_FAILED' });
  assert.ok(fs.lstatSync(path.join(depWs.rawPath, 'node_modules')).isSymbolicLink(), 'link restored when removal fails');
  git(appDir, 'worktree', 'unlock', depWs.rawPath);
  const depRemoved = await wt.removeWorkspace(depWs.rawPath, { force: true });
  assert.equal(depRemoved.ok, true);
  assert.equal(fs.readFileSync(path.join(appDir, 'node_modules', 'x', 'index.js'), 'utf8'), '1\n', 'original node_modules is untouched');

  // 4. prepareSplitWorkspace: move staged + unstaged + binary + delete + rename + untracked safely,
  // guard BUSY_ORIGINAL, GIT_IN_PROGRESS, concurrent edits during split, and beforeCleanup (moveSession) rollback
  assert.equal((await wt.inspectFolder(syncClone)).dirty, undefined, 'inspectFolder skips dirty scan unless includeDirty=true');
  write(path.join(syncClone, 'to-delete.txt'), 'bye\n');
  write(path.join(syncClone, 'to-rename.txt'), 'rename me\n');
  git(syncClone, 'add', 'to-delete.txt', 'to-rename.txt');
  git(syncClone, 'commit', '-qm', 'setup split files');

  write(path.join(syncClone, 'README.md'), '# edited for split\n');
  write(path.join(syncClone, 'staged-new.txt'), 'staged content\n');
  git(syncClone, 'add', 'staged-new.txt');
  const binBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10, 0x20]);
  fs.writeFileSync(path.join(syncClone, 'staged.bin'), binBytes);
  git(syncClone, 'add', 'staged.bin');
  git(syncClone, 'rm', '-q', 'to-delete.txt');
  git(syncClone, 'mv', 'to-rename.txt', 'renamed.txt');
  write(path.join(syncClone, 'draft', 'note.txt'), 'untracked note\n');
  assert.ok((await wt.inspectFolder(syncClone, { includeDirty: true })).dirty >= 5, 'includeDirty=true reports dirty count');

  // Guard: merge/rebase in progress rejects moving changes without touching MERGE_HEAD or files
  const mergeHeadFile = path.join(syncClone, '.git', 'MERGE_HEAD');
  fs.writeFileSync(mergeHeadFile, `${git(syncClone, 'rev-parse', 'HEAD')}\n`);
  await assert.rejects(
    wt.prepareSplitWorkspace({ cwd: syncClone, name: 'split-merge', moveChanges: true }),
    { code: 'GIT_IN_PROGRESS' },
    'refuses to move changes while a merge is in progress',
  );
  fs.unlinkSync(mergeHeadFile);

  // Guard: another AI active in original folder blocks moving changes
  await assert.rejects(
    wt.prepareSplitWorkspace({ cwd: syncClone, name: 'split-busy', moveChanges: true, liveSessions: [{ live: true, cwd: syncClone, tool: 'claude', id: 'other-ai' }] }),
    { code: 'BUSY_ORIGINAL' },
    'refuses to move changes while another AI is active in original folder',
  );
  assert.equal(fs.readFileSync(path.join(syncClone, 'README.md'), 'utf8'), '# edited for split\n');

  // Guard: beforeCleanup (moveSession) failure rolls back the new work area and leaves original folder 100% intact
  let rolledBackPath = null;
  let rolledBackBranch = null;
  await assert.rejects(
    wt.prepareSplitWorkspace({
      cwd: syncClone, name: 'split-rollback', moveChanges: true, copySettings: false,
      beforeCleanup: async (wsCreated) => {
        rolledBackPath = wsCreated.rawPath;
        rolledBackBranch = wsCreated.branch;
        throw new Error('simulated moveSession failure');
      },
    }),
    /simulated moveSession failure/,
  );
  assert.equal(fs.existsSync(rolledBackPath), false, 'failed moveSession rolls back new work area folder');
  assert.equal(wt.workspaceFor(rolledBackPath), null, 'failed moveSession removes DB row');
  assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${rolledBackBranch}`], { cwd: syncClone }).status, 1, 'failed moveSession deletes new branch');
  assert.equal(fs.readFileSync(path.join(syncClone, 'README.md'), 'utf8'), '# edited for split\n', 'original folder untouched on rollback');
  assert.equal(fs.readFileSync(path.join(syncClone, 'draft', 'note.txt'), 'utf8'), 'untracked note\n');

  // Guard: concurrent edit to an untracked file during split preserves the newer edit in the original folder
  const splitRes = await wt.prepareSplitWorkspace({
    cwd: syncClone, name: 'split-work', moveChanges: true, copySettings: false,
    beforeCleanup: async () => {
      // Simulate a concurrent edit to the untracked file right before original cleanup runs
      write(path.join(syncClone, 'draft', 'note.txt'), 'edited concurrently\n');
    },
  });
  assert.equal(splitRes.movedChanges, true);
  assert.ok(splitRes.movedFilesCount >= 4, 'cleaned tracked changes counted in movedFilesCount');
  assert.equal(splitRes.keptInOriginalCount, 1, 'concurrently edited untracked file counted in keptInOriginalCount');
  assert.equal(splitRes.originalCleaned, false);
  assert.equal(fs.readFileSync(path.join(splitRes.workspace.rawPath, 'README.md'), 'utf8'), '# edited for split\n');
  assert.equal(fs.readFileSync(path.join(splitRes.workspace.rawPath, 'staged-new.txt'), 'utf8'), 'staged content\n');
  assert.ok(fs.readFileSync(path.join(splitRes.workspace.rawPath, 'staged.bin')).equals(binBytes), 'binary staged file transferred intact');
  assert.equal(fs.existsSync(path.join(splitRes.workspace.rawPath, 'to-delete.txt')), false, 'deleted file removed in new work area');
  assert.equal(fs.readFileSync(path.join(splitRes.workspace.rawPath, 'renamed.txt'), 'utf8'), 'rename me\n', 'renamed file transferred');
  assert.equal(fs.readFileSync(path.join(splitRes.workspace.rawPath, 'draft', 'note.txt'), 'utf8'), 'untracked note\n');
  assert.equal(fs.readFileSync(path.join(syncClone, 'draft', 'note.txt'), 'utf8'), 'edited concurrently\n', 'concurrently edited untracked file is preserved in original folder');
  assert.ok(splitRes.workspace.warnings.some((w) => w.includes('draft/note.txt')), 'user is warned about preserved concurrently edited file');
  fs.rmSync(path.join(syncClone, 'draft'), { recursive: true, force: true });
  assert.equal(git(syncClone, 'status', '--porcelain'), '', 'original folder tracked changes are cleanly reverted');

  // Guard: concurrent edit to a tracked file during split skips `git reset --hard` and preserves the newer edit
  write(path.join(syncClone, 'README.md'), '# tracked before split\n');
  write(path.join(syncClone, 'clean-untracked.txt'), 'will be moved cleanly\n');
  const splitTrackedRace = await wt.prepareSplitWorkspace({
    cwd: syncClone, name: 'split-tracked-race', moveChanges: true, copySettings: false,
    beforeCleanup: async () => {
      write(path.join(syncClone, 'README.md'), '# tracked edited mid-split\n');
    },
  });
  assert.equal(splitTrackedRace.movedFilesCount, 1, 'only the cleaned untracked file counts as moved');
  assert.equal(splitTrackedRace.keptInOriginalCount, 1, 'tracked file kept in original counts separately');
  assert.equal(splitTrackedRace.originalCleaned, false);
  assert.equal(fs.readFileSync(path.join(splitTrackedRace.workspace.rawPath, 'README.md'), 'utf8'), '# tracked before split\n');
  assert.equal(fs.readFileSync(path.join(syncClone, 'README.md'), 'utf8'), '# tracked edited mid-split\n', 'concurrent tracked edit is NOT wiped by reset --hard');
  assert.equal(fs.existsSync(path.join(syncClone, 'clean-untracked.txt')), false, 'unchanged untracked file is moved cleanly');
  assert.equal(fs.readFileSync(path.join(splitTrackedRace.workspace.rawPath, 'clean-untracked.txt'), 'utf8'), 'will be moved cleanly\n');
  assert.ok(splitTrackedRace.workspace.warnings.length >= 1, 'user is warned that tracked changes were kept in original folder');

  // Guard: cleanup failure (e.g. .git/index.lock) after beforeCleanup returns success + warning instead of throwing
  const indexLock = path.join(syncClone, '.git', 'index.lock');
  const splitLockRes = await wt.prepareSplitWorkspace({
    cwd: syncClone, name: 'split-lock-warn', moveChanges: true, copySettings: false,
    beforeCleanup: async () => {
      fs.writeFileSync(indexLock, 'locked\n');
    },
  });
  fs.unlinkSync(indexLock);
  assert.equal(splitLockRes.originalCleaned, false, 'index.lock cleanup failure marks originalCleaned=false');
  assert.equal(splitLockRes.movedFilesCount, 0);
  assert.equal(splitLockRes.keptInOriginalCount, 1);
  assert.ok(splitLockRes.workspace.warnings.length >= 1, 'cleanup failure emits warning instead of 400 error');
  assert.equal(fs.readFileSync(path.join(splitLockRes.workspace.rawPath, 'README.md'), 'utf8'), '# tracked edited mid-split\n');
  git(syncClone, 'reset', '--hard', 'HEAD');

  // Guard: moveSession failure inside moveClaudeFile leaves cwd_override and moved_note completely untouched
  const claudeSid = 'split-move-atomic-1';
  const claudeSrcDir = path.join(CLAUDE_HOME, 'projects', path.resolve(syncClone).replace(/[^a-zA-Z0-9]/g, '-'));
  const claudeFile = path.join(claudeSrcDir, `${claudeSid}.jsonl`);
  write(claudeFile, `${JSON.stringify({ type: 'user', cwd: syncClone, message: { role: 'user', content: 'hello atomic move' }, timestamp: new Date().toISOString() })}\n`);
  await forceRefresh();
  assert.ok(await findSession('claude', claudeSid), 'fixture claude session is indexed');
  let blockedDest = null;
  let failedWsPath = null;
  await assert.rejects(
    wt.prepareSplitWorkspace({
      cwd: syncClone, name: 'split-move-fail', moveChanges: false, copySettings: false,
      beforeCleanup: async (wsCreated) => {
        failedWsPath = wsCreated.rawPath;
        blockedDest = path.join(CLAUDE_HOME, 'projects', path.resolve(wsCreated.cwd).replace(/[^a-zA-Z0-9]/g, '-'));
        write(blockedDest, 'block mkdir\n');
        await moveSession({ tool: 'claude', id: claudeSid, cwd: wsCreated.cwd, live: false });
      },
    }),
  );
  if (blockedDest) fs.unlinkSync(blockedDest);
  assert.equal(fs.existsSync(failedWsPath), false, 'work area rolled back when moveClaudeFile fails');
  assert.equal(getSessionMeta(`claude:${claudeSid}`)?.cwd_override || null, null, 'cwd_override stays untouched when moveSession fails');
  assert.equal(getKV(`moved_note:claude:${claudeSid}`, null), null, 'moved_note stays untouched when moveSession fails');
  assert.ok(fs.existsSync(claudeFile), 'original claude transcript remains intact');

  // Clean split reports movedFilesCount accurately with originalCleaned=true
  write(path.join(syncClone, 'README.md'), '# clean split tracked\n');
  write(path.join(syncClone, 'clean-split-untracked.txt'), 'clean split untracked\n');
  const cleanSplit = await wt.prepareSplitWorkspace({ cwd: syncClone, name: 'split-clean', moveChanges: true, copySettings: false });
  assert.equal(cleanSplit.movedChanges, true);
  assert.equal(cleanSplit.movedFilesCount, 2);
  assert.equal(cleanSplit.keptInOriginalCount, 0);
  assert.equal(cleanSplit.originalCleaned, true);
  assert.equal(git(syncClone, 'status', '--porcelain'), '');

  // Guard: if HEAD changes in the original folder mid-split, skip `git reset --hard HEAD` even if diff text matches
  write(path.join(syncClone, 'README.md'), '# head-move-guard\n');
  const headMoveSplit = await wt.prepareSplitWorkspace({
    cwd: syncClone, name: 'split-head-moved', moveChanges: true, copySettings: false,
    beforeCleanup: async () => {
      git(syncClone, 'commit', '--allow-empty', '-qm', 'concurrent commit mid-split');
    },
  });
  assert.equal(headMoveSplit.originalCleaned, false, 'HEAD change mid-split skips git reset --hard HEAD');
  assert.equal(fs.readFileSync(path.join(syncClone, 'README.md'), 'utf8'), '# head-move-guard\n');
  git(syncClone, 'reset', '--hard', 'HEAD~1');

  await assert.rejects(
    wt.prepareSplitWorkspace({ cwd: splitRes.workspace.rawPath, name: 'nested-split' }),
    { code: 'ALREADY_WORKSPACE' },
  );

  // ---------------- existing worktree / existing branch targeting (#193) ----------------
  const targetRemote = path.join(ws, 'target-remote.git');
  const targetSeed = path.join(ws, 'target-seed');
  const targetRepo = path.join(ws, 'target-app');
  fs.mkdirSync(targetRemote, { recursive: true });
  git(targetRemote, 'init', '--bare', '-b', 'main');
  fs.mkdirSync(targetSeed, { recursive: true });
  git(targetSeed, 'init', '-b', 'main');
  git(targetSeed, 'config', 'user.email', 'test@baton.local');
  git(targetSeed, 'config', 'user.name', 'Test');
  write(path.join(targetSeed, '.gitignore'), '.env\n');
  write(path.join(targetSeed, 'README.md'), '# target app\n');
  write(path.join(targetSeed, 'pkg', 'index.js'), 'export const v = 1;\n');
  git(targetSeed, 'add', '.');
  git(targetSeed, 'commit', '-qm', 'init');
  git(targetSeed, 'remote', 'add', 'origin', targetRemote);
  git(targetSeed, 'push', '-qu', 'origin', 'main');
  // Create a remote-only branch on origin
  git(targetSeed, 'checkout', '-qb', 'feat/remote-pr');
  write(path.join(targetSeed, 'remote.txt'), 'remote pr change\n');
  git(targetSeed, 'add', 'remote.txt');
  git(targetSeed, 'commit', '-qm', 'add remote pr');
  git(targetSeed, 'push', '-qu', 'origin', 'feat/remote-pr');
  git(targetSeed, 'checkout', '-q', 'main');

  git(ws, 'clone', '-q', targetRemote, targetRepo);
  git(targetRepo, 'config', 'user.email', 'test@baton.local');
  git(targetRepo, 'config', 'user.name', 'Test');
  write(path.join(targetRepo, '.env'), 'SECRET=from-root\n');
  // Local-only unchecked-out branch
  git(targetRepo, 'checkout', '-qb', 'feat/local-existing');
  write(path.join(targetRepo, 'local.txt'), 'local work\n');
  git(targetRepo, 'add', 'local.txt');
  git(targetRepo, 'commit', '-qm', 'local existing branch commit');
  git(targetRepo, 'checkout', '-q', 'main');

  // Create one Baton auto-named worktree AND one nested manual/Claude worktree inside targetRepo
  const autoWt = await wt.createWorkspace({ cwd: targetRepo, name: '', prefix: 'auto', copySettings: false });
  const nestedWtPath = path.join(targetRepo, '.claude', 'worktrees', 'manual-nested');
  fs.mkdirSync(path.dirname(nestedWtPath), { recursive: true });
  git(targetRepo, 'worktree', 'add', '-b', 'feat/manual-nested', nestedWtPath, 'main');

  // 1. inspectFolder & listWorkspaceTargets: busy session in nested .claude worktree must NOT leak to main repo
  const liveNested = [
    { live: true, cwd: nestedWtPath, tool: 'claude', id: 'nested-1', title: 'nested task', running: true },
    { live: true, cwd: autoWt.rawPath, tool: 'codex', id: 'auto-1', title: 'auto task', running: true },
  ];
  const targetInspect = await wt.inspectFolder(targetRepo, { liveSessions: liveNested });
  assert.equal(targetInspect.workAreasCount, 2, 'counts both Baton and manually created linked worktrees');
  assert.equal(targetInspect.busy.length, 0, 'nested .claude worktree session is not counted as busy in main checkout');

  const targets = await wt.listWorkspaceTargets(targetRepo, { liveSessions: liveNested });
  assert.equal(targets.git, true);
  assert.equal(targets.worktrees.length, 3, 'lists main repo + Baton worktree + nested manual worktree');
  assert.equal(targets.worktrees[0].isMain, true);
  assert.equal(targets.worktrees[0].busy.length, 0, 'main checkout has no busy session');
  const nestedEntry = targets.worktrees.find((w) => w.branch === 'feat/manual-nested');
  assert.ok(nestedEntry && nestedEntry.managed === false && nestedEntry.busy.length === 1, 'nested manual worktree gets its own busy session');
  const autoEntry = targets.worktrees.find((w) => w.branch === autoWt.branch);
  assert.ok(autoEntry && autoEntry.managed === true && autoEntry.busy.length === 1, 'Baton worktree gets its own busy session');
  // Checked-out branches (main, autoWt.branch, feat/manual-nested) must not appear in unchecked-out branches list
  const brNames = new Set(targets.branches.map((b) => b.name));
  assert.ok(brNames.has('feat/local-existing'), 'local unchecked-out branch is listed');
  assert.ok(brNames.has('feat/remote-pr'), 'remote-only unchecked-out branch is listed');
  assert.equal(brNames.has('main'), false, 'checked-out main branch is excluded from branches list');
  assert.equal(brNames.has('feat/manual-nested'), false, 'checked-out linked branch is excluded from branches list');
  assert.equal(targets.branches.find((b) => b.name === 'feat/local-existing').kind, 'local');
  const remoteEntry = targets.branches.find((b) => b.name === 'feat/remote-pr');
  assert.equal(remoteEntry.kind, 'remote');
  assert.equal(remoteEntry.remote, 'origin');

  // Remote fetch refresh discovers a newly pushed branch
  git(targetSeed, 'checkout', '-qb', 'feat/remote-fresh');
  write(path.join(targetSeed, 'fresh.txt'), 'fresh\n');
  git(targetSeed, 'add', 'fresh.txt');
  git(targetSeed, 'commit', '-qm', 'fresh remote branch');
  git(targetSeed, 'push', '-qu', 'origin', 'feat/remote-fresh');
  git(targetSeed, 'checkout', '-q', 'main');
  const targetsFetched = await wt.listWorkspaceTargets(targetRepo, { fetch: true });
  assert.equal(targetsFetched.fetched, true);
  assert.ok(targetsFetched.branches.some((b) => b.name === 'feat/remote-fresh' && b.kind === 'remote'), 'fetch=true picks up new remote branch');

  // 2. openBranchWorkspace: invalid inputs & missing branches/subdirs fail cleanly
  await assert.rejects(wt.openBranchWorkspace({ cwd: targetRepo, branch: '-bad' }), { code: 'INVALID_BRANCH' });
  await assert.rejects(wt.openBranchWorkspace({ cwd: targetRepo, branch: 'bad..branch' }), { code: 'INVALID_BRANCH' });
  await assert.rejects(wt.openBranchWorkspace({ cwd: targetRepo, branch: 'feat/does-not-exist' }), { code: 'BRANCH_NOT_FOUND' });

  // 3. openBranchWorkspace on existing local branch -> creates external_branch worktree & copies .env
  const openedLocal = await wt.openBranchWorkspace({ cwd: path.join(targetRepo, 'pkg'), branch: 'feat/local-existing' });
  assert.equal(openedLocal.reused, false);
  assert.equal(openedLocal.externalBranch, true);
  assert.equal(openedLocal.branch, 'feat/local-existing');
  assert.equal(openedLocal.autoNamed, false);
  assert.equal(git(openedLocal.rawPath, 'branch', '--show-current'), 'feat/local-existing');
  assert.ok(openedLocal.cwd.endsWith(path.join(path.sep, 'pkg')), 'preserves monorepo subdir when opening existing branch');
  assert.equal(fs.readFileSync(path.join(openedLocal.rawPath, '.env'), 'utf8'), 'SECRET=from-root\n', 'copies .env into opened branch worktree');

  // 4. openBranchWorkspace on remote-only branch -> checks out with upstream tracking & externalBranch=true
  const openedRemote = await wt.openBranchWorkspace({
    cwd: targetRepo,
    branch: 'feat/remote-pr',
    ref: 'refs/remotes/origin/feat/remote-pr',
    copySettings: false,
  });
  assert.equal(openedRemote.reused, false);
  assert.equal(openedRemote.externalBranch, true);
  assert.equal(git(openedRemote.rawPath, 'branch', '--show-current'), 'feat/remote-pr');
  assert.equal(git(openedRemote.rawPath, 'config', '--get', 'branch.feat/remote-pr.remote'), 'origin', 'remote-only branch tracks origin');
  assert.equal(fs.readFileSync(path.join(openedRemote.rawPath, 'remote.txt'), 'utf8'), 'remote pr change\n');

  // 5. openBranchWorkspace on already checked-out branch -> seamlessly reuses existing checkout (no error, no duplicate)
  const reusedLinked = await wt.openBranchWorkspace({ cwd: targetRepo, branch: 'feat/local-existing' });
  assert.equal(reusedLinked.reused, true);
  assert.equal(reusedLinked.rawPath, openedLocal.rawPath, 'reuses already checked-out linked worktree');
  const packageBranch = { cwd: path.join(targetRepo, 'pkg'), branch: 'feat/local-existing' };
  const reusedPkg = await wt.openBranchWorkspace(packageBranch);
  assert.equal(reusedPkg.cwd, path.join(openedLocal.rawPath, 'pkg'), 'preserves the selected subdirectory when reusing a worktree');
  git(openedLocal.rawPath, 'rm', '-r', 'pkg');
  await assert.rejects(wt.openBranchWorkspace(packageBranch), { code: 'SUBDIR_MISSING' }, 'fails when the reused worktree lacks the selected subdirectory');
  write(path.join(openedLocal.rawPath, 'pkg'), 'file in place of the package');
  await assert.rejects(wt.openBranchWorkspace(packageBranch), { code: 'SUBDIR_MISSING' }, 'requires a directory at the selected path');
  fs.unlinkSync(path.join(openedLocal.rawPath, 'pkg'));
  git(openedLocal.rawPath, 'restore', '--source=HEAD', '--staged', '--worktree', 'pkg');
  git(targetRepo, 'checkout', '-qb', 'feat/pkg-as-file');
  git(targetRepo, 'rm', '-r', 'pkg');
  write(path.join(targetRepo, 'pkg'), 'file in place of the package');
  git(targetRepo, 'add', 'pkg');
  git(targetRepo, 'commit', '-qm', 'replace package with a file');
  git(targetRepo, 'checkout', '-q', 'main');
  await assert.rejects(wt.openBranchWorkspace({ ...packageBranch, branch: 'feat/pkg-as-file' }), { code: 'SUBDIR_MISSING' });
  assert.ok(!git(targetRepo, 'worktree', 'list', '--porcelain').includes('branch refs/heads/feat/pkg-as-file'), 'rejects a non-directory before creating a worktree');
  const reusedMain = await wt.openBranchWorkspace({ cwd: targetRepo, branch: 'main' });
  assert.equal(reusedMain.reused, true);
  assert.equal(reusedMain.isMain, true);
  assert.equal(reusedMain.rawPath, fs.realpathSync.native(targetRepo), 'reuses main checkout when main is already checked out there');

  // 6. workspaceNote guards: joining existing auto-named worktree or read-only or external-branch never tells AI to rename
  assert.match(wt.workspaceNote(autoWt.rawPath), /git branch -m/, 'primary writable session on auto-named worktree still gets rename note');
  const joinNote = wt.workspaceNote(autoWt.rawPath, { existing: true });
  assert.doesNotMatch(joinNote, /git branch -m/, 'joining an existing auto-named worktree must NOT tell second CLI to rename branch');
  assert.match(joinNote, /joining an existing separate work area.*do not check out, switch, or rename/s, 'joining note warns not to rename/switch branch');
  const roNote = wt.workspaceNote(autoWt.rawPath, { readOnly: true });
  assert.doesNotMatch(roNote, /git branch -m/, 'read-only session must NOT be told to rename branch');
  assert.doesNotMatch(roNote, /git push/, 'read-only session must NOT be told to push');
  const extNote = wt.workspaceNote(openedLocal.rawPath);
  assert.doesNotMatch(extNote, /git branch -m/, 'external-branch worktree must NOT tell AI to rename branch');
  assert.match(extNote, /opened for existing branch `feat\/local-existing`.*do not check out, switch, or rename/s, 'external-branch note protects branch name');

  // 7. Cleanup protection for external_branch worktree: canDeleteBranch=false and branch is NEVER deleted even if forced
  const extCheck = await wt.inspectWorkspaceForRemoval(openedLocal.rawPath);
  assert.equal(extCheck.externalBranch, true);
  assert.equal(extCheck.canDeleteBranch, false, 'external branch cannot be auto-deleted on cleanup');
  assert.equal(extCheck.branchDeleteSafe, false);
  const extRm = await wt.removeWorkspace(openedLocal.rawPath, {
    force: true, deleteBranch: true, forceDeleteBranch: true, confirmToken: extCheck.confirmToken,
  });
  assert.equal(extRm.ok, true);
  assert.equal(extRm.branchDeleted, false, 'external branch is preserved even when deleteBranch+forceDeleteBranch are requested');
  assert.equal(fs.existsSync(openedLocal.rawPath), false, 'worktree folder is removed');
  assert.ok(git(targetRepo, 'rev-parse', '--verify', 'refs/heads/feat/local-existing'), 'pre-existing local branch still exists in git');

  // 8. PR #195 review regressions:
  // (a) verifyExistingWorkspace: rejects switched branch, detached mismatch, or deleted manual worktree
  const manualVerifyPath = path.join(ws, 'target-app-manual-verify');
  git(targetRepo, 'worktree', 'add', '-b', 'feat/verify-orig', manualVerifyPath, 'main');
  const verifiedOk = await wt.verifyExistingWorkspace({ cwd: targetRepo, path: manualVerifyPath, branch: 'feat/verify-orig', detached: false });
  assert.equal(verifiedOk.branch, 'feat/verify-orig');
  assert.equal(verifiedOk.reused, true);
  assert.equal(wt.workspaceView(manualVerifyPath).detached, false);
  // Switch branch inside that manual worktree -> must reject with WORKSPACE_CHANGED
  git(manualVerifyPath, 'checkout', '-qb', 'feat/verify-other');
  await assert.rejects(
    wt.verifyExistingWorkspace({ cwd: targetRepo, path: manualVerifyPath, branch: 'feat/verify-orig', detached: false }),
    { code: 'WORKSPACE_CHANGED' },
    'verifyExistingWorkspace rejects when selected worktree switched branches',
  );
  // Detach HEAD -> must reject with WORKSPACE_CHANGED
  git(manualVerifyPath, 'checkout', '--detach', '-q', 'HEAD');
  const detachedShortcut = wt.workspaceView(manualVerifyPath);
  assert.equal(detachedShortcut.detached, true);
  assert.equal(detachedShortcut.current, git(manualVerifyPath, 'rev-parse', 'HEAD').slice(0, 7));
  assert.equal((await wt.verifyExistingWorkspace({
    cwd: targetRepo, path: manualVerifyPath, branch: detachedShortcut.current, detached: true,
  })).cwd, verifiedOk.cwd);
  await assert.rejects(
    wt.verifyExistingWorkspace({ cwd: targetRepo, path: manualVerifyPath, branch: 'feat/verify-other', detached: false }),
    { code: 'WORKSPACE_CHANGED' },
    'verifyExistingWorkspace rejects when selected worktree became detached',
  );
  // Remove manual worktree -> must reject with WORKSPACE_CHANGED (not NO_DIR)
  git(targetRepo, 'worktree', 'remove', '--force', manualVerifyPath);
  await assert.rejects(
    wt.verifyExistingWorkspace({ cwd: targetRepo, path: manualVerifyPath, branch: 'feat/verify-orig', detached: false }),
    { code: 'WORKSPACE_CHANGED' },
    'verifyExistingWorkspace rejects when selected worktree was removed',
  );

  // (b) Multi-remote fetch (origin + upstream) & explicit remote ref conflict protection
  const upstreamRemote = path.join(ws, 'target-upstream.git');
  const upstreamSeed = path.join(ws, 'target-upstream-seed');
  fs.mkdirSync(upstreamRemote, { recursive: true });
  git(upstreamRemote, 'init', '--bare', '-b', 'main');
  git(ws, 'clone', '-q', targetRemote, upstreamSeed);
  git(upstreamSeed, 'config', 'user.email', 'test@baton.local');
  git(upstreamSeed, 'config', 'user.name', 'Test');
  git(upstreamSeed, 'remote', 'add', 'upstream', upstreamRemote);
  git(upstreamSeed, 'push', '-qu', 'upstream', 'main');
  git(targetRepo, 'remote', 'add', 'upstream', upstreamRemote);
  git(targetRepo, 'fetch', '-q', 'upstream');

  // Push a brand-new branch ONLY to upstream (not origin) -> fetch=true must discover it
  git(upstreamSeed, 'checkout', '-qb', 'feat/upstream-only');
  write(path.join(upstreamSeed, 'upstream.txt'), 'from upstream\n');
  git(upstreamSeed, 'add', 'upstream.txt');
  git(upstreamSeed, 'commit', '-qm', 'upstream only commit');
  git(upstreamSeed, 'push', '-qu', 'upstream', 'feat/upstream-only');
  const multiTargets = await wt.listWorkspaceTargets(targetRepo, { fetch: true });
  assert.equal(multiTargets.fetched, true);
  assert.equal(multiTargets.fetchWarning, null);
  const upEntry = multiTargets.branches.find((b) => b.name === 'feat/upstream-only' && b.remote === 'upstream');
  assert.ok(upEntry && upEntry.ref === 'refs/remotes/upstream/feat/upstream-only', 'fetch=true refreshes upstream remote in addition to origin');

  // Create a local branch with the SAME name at a DIFFERENT commit -> explicit remote ref must fail with BRANCH_CONFLICT
  git(targetRepo, 'branch', 'feat/upstream-only', 'main');
  await assert.rejects(
    wt.openBranchWorkspace({ cwd: targetRepo, branch: 'feat/upstream-only', ref: 'refs/remotes/upstream/feat/upstream-only', copySettings: false }),
    { code: 'BRANCH_CONFLICT' },
    'explicit remote ref does not silently open a colliding local branch at a different commit',
  );
  // Even when that colliding local branch is checked out in a worktree -> must STILL fail with BRANCH_CONFLICT (not reuse!)
  const collideWtPath = path.join(ws, 'target-app-collide');
  git(targetRepo, 'worktree', 'add', collideWtPath, 'feat/upstream-only');
  await assert.rejects(
    wt.openBranchWorkspace({ cwd: targetRepo, branch: 'feat/upstream-only', ref: 'refs/remotes/upstream/feat/upstream-only', copySettings: false }),
    { code: 'BRANCH_CONFLICT' },
    'explicit remote ref does not silently reuse a checked-out local branch at a different commit',
  );
  git(targetRepo, 'worktree', 'remove', '--force', collideWtPath);
  git(targetRepo, 'branch', '-D', 'feat/upstream-only');
  // Once local conflict is gone, opening the explicit upstream ref works and tracks upstream
  const openedUp = await wt.openBranchWorkspace({ cwd: targetRepo, branch: 'feat/upstream-only', ref: 'refs/remotes/upstream/feat/upstream-only', copySettings: false });
  assert.equal(openedUp.reused, false);
  assert.equal(git(openedUp.rawPath, 'config', '--get', 'branch.feat/upstream-only.remote'), 'upstream');
  assert.equal(fs.readFileSync(path.join(openedUp.rawPath, 'upstream.txt'), 'utf8'), 'from upstream\n');

  // (c) Trailing-space worktree directory name (POSIX) is preserved by listGitWorktrees / verifyExistingWorkspace
  if (process.platform !== 'win32') {
    const trailingSpacePath = path.join(ws, 'worktree QA ');
    git(targetRepo, 'worktree', 'add', '-b', 'feat/trailing-space', trailingSpacePath, 'main');
    const spTargets = await wt.listWorkspaceTargets(targetRepo);
    const spWt = spTargets.worktrees.find((w) => w.branch === 'feat/trailing-space');
    assert.ok(spWt && spWt.rawPath.endsWith('worktree QA '), 'preserves trailing space in worktree path');
    assert.equal(spTargets.branches.some((b) => b.name === 'feat/trailing-space'), false, 'trailing-space worktree branch is excluded from unchecked-out branches');
    const spVerified = await wt.verifyExistingWorkspace({ cwd: targetRepo, path: spWt.rawPath, branch: 'feat/trailing-space', detached: false });
    assert.equal(spVerified.rawPath, spWt.rawPath, 'verifyExistingWorkspace succeeds for trailing-space worktree path');
    git(targetRepo, 'worktree', 'remove', '--force', trailingSpacePath);
  }

  const branchTip = git(targetRepo, 'rev-parse', 'HEAD');
  const branchRefs = Array.from({ length: 205 }, (_, i) => `create refs/heads/search-fixture-${i} ${branchTip}\n`);
  execFileSync('git', ['update-ref', '--stdin'], { cwd: targetRepo, input: branchRefs.join(''), env: GIT_ENV });
  const largeTargets = await wt.listWorkspaceTargets(targetRepo);
  assert.equal(largeTargets.branches.filter((b) => b.name.startsWith('search-fixture-')).length, 205, 'supplies all branch refs to the branch search');

  // ---------------------------------------------------------------- moved work-area resolution (adopt / revert / split / owned-branch cleanup)
  // Keep `prStatusOf` mocked offline across the entire block so slow Windows CI never spawns real `gh.exe` processes.
  wt.setPrStatusFn(async () => null);
  try {
  // (1) Adopt when 1st branch PR is merged: deletes 1st branch cleanly, adopts 2nd branch as owned, and supports chaining to a 3rd branch
  const res1 = await wt.createWorkspace({ cwd: appDir, name: 'moved-res-first', prefix: 'feat', copySettings: false });
  write(path.join(res1.rawPath, 'first.txt'), 'first work\n');
  git(res1.rawPath, 'add', 'first.txt');
  git(res1.rawPath, 'commit', '-qm', 'first commit');
  const firstSha = git(res1.rawPath, 'rev-parse', 'HEAD');
  // Create 2nd branch inside the same worktree after 1st
  git(res1.rawPath, 'checkout', '-qb', 'feat/moved-res-second');
  write(path.join(res1.rawPath, 'second.txt'), 'second work\n');
  git(res1.rawPath, 'add', 'second.txt');
  git(res1.rawPath, 'commit', '-qm', 'second commit');
  const secondSha = git(res1.rawPath, 'rev-parse', 'HEAD');
  assert.equal(wt.workspaceView(res1.rawPath).moved, true);

  wt.setPrStatusFn(async (_repo, br) => (br === res1.branch ? { state: 'MERGED', number: 701, url: 'https://example/pr/701', title: 'first', headRefOid: firstSha } : null));
  try {
    const mc1 = await wt.inspectMovedWorkspace(res1.rawPath);
    assert.equal(mc1.moved, true);
    assert.equal(mc1.owned.branch, res1.branch);
    assert.equal(mc1.owned.prMergedCurrent, true);
    assert.equal(mc1.owned.deleteSafe, true, 'merged 1st branch is safe to delete during adopt');
    assert.equal(mc1.current.branch, 'feat/moved-res-second');
    assert.equal(mc1.current.bornHere, true, '2nd branch created after worktree is recognized as born here');
    assert.equal(mc1.canAdopt, true);
    assert.equal(mc1.canRevert, true);
    assert.equal(mc1.canSplitCurrent, true);

    // Stale confirmToken check: dirtying the tree invalidates confirmToken
    write(path.join(res1.rawPath, 'temp.txt'), 'dirty\n');
    await assert.rejects(
      wt.adoptCurrentBranch(res1.rawPath, { deleteOwnedBranch: true, confirmToken: mc1.confirmToken }),
      (err) => err.code === 'STATE_CHANGED' && err.check?.current?.dirty === 1,
      'adoptCurrentBranch rejects stale confirmToken with fresh check',
    );
    fs.unlinkSync(path.join(res1.rawPath, 'temp.txt'));

    const mc1Fresh = await wt.inspectMovedWorkspace(res1.rawPath);
    const adopted = await wt.adoptCurrentBranch(res1.rawPath, { deleteOwnedBranch: true, confirmToken: mc1Fresh.confirmToken });
    assert.equal(adopted.ok, true);
    assert.equal(adopted.branch, 'feat/moved-res-second');
    assert.equal(adopted.previousBranch, res1.branch);
    assert.equal(adopted.previousBranchDeleted, true, 'merged 1st local branch is deleted on adopt');
    assert.equal(adopted.externalBranch, false, 'newly created 2nd branch is owned (not external)');
    assert.equal(wt.workspaceView(res1.rawPath).moved, false, 'moved warning clears after adopt');
    assert.equal(wt.workspaceView(res1.rawPath).branch, 'feat/moved-res-second');
    assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${res1.branch}`], { cwd: appDir }).status, 1, '1st local branch ref is gone');

    // Chain to a 3rd branch: now 2nd branch is properly tracked as owned (never silently lost!)
    git(res1.rawPath, 'checkout', '-qb', 'feat/moved-res-third');
    const mc3 = await wt.inspectMovedWorkspace(res1.rawPath);
    assert.equal(mc3.moved, true);
    assert.equal(mc3.owned.branch, 'feat/moved-res-second', 'after adopting 2nd, moving to 3rd tracks 2nd as owned');
    assert.equal(mc3.owned.deleteSafe, false, 'unmerged/unpushed 2nd branch is NOT deleteSafe');
    assert.equal(mc3.owned.unmergedCommits > 0, true);

    // Adopting 3rd with deleteOwnedBranch=true must STILL preserve unmerged 2nd branch!
    const adopt3 = await wt.adoptCurrentBranch(res1.rawPath, { deleteOwnedBranch: true, confirmToken: mc3.confirmToken });
    assert.equal(adopt3.ok, true);
    assert.equal(adopt3.branch, 'feat/moved-res-third');
    assert.equal(adopt3.previousBranchDeleted, false, 'unmerged 2nd branch is never deleted on adopt');
    assert.ok(adopt3.warnings.length > 0, 'warns user that unmerged 2nd branch was kept');
    assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', 'refs/heads/feat/moved-res-second'], { cwd: appDir }).status, 0, '2nd local branch is preserved');
    assert.equal(git(appDir, 'rev-parse', 'refs/heads/feat/moved-res-second'), secondSha);
  } finally {
    wt.setPrStatusFn(async () => null);
  }
  await wt.removeWorkspace(res1.rawPath, { force: true, deleteBranch: true, forceDeleteBranch: true });
  git(appDir, 'branch', '-D', 'feat/moved-res-second');

  // (2) Adopt pre-existing external branch -> sets externalBranch=true; default branch & detached HEAD block adopt
  git(appDir, 'branch', 'feat/preexisting-ext', 'origin/main');
  const res2 = await wt.createWorkspace({ cwd: appDir, name: 'moved-res-ext', prefix: 'feat', copySettings: false });
  // Ensure pre-existing branch existed before worktree (or detached / default tests)
  git(res2.rawPath, 'checkout', '-q', '--detach', 'HEAD');
  const mcDetached = await wt.inspectMovedWorkspace(res2.rawPath);
  assert.equal(mcDetached.moved, true);
  assert.equal(mcDetached.detached, true);
  assert.equal(mcDetached.canAdopt, false, 'detached HEAD cannot be adopted');
  assert.equal(mcDetached.canSplitCurrent, false, 'detached HEAD cannot be split');
  await assert.rejects(
    wt.adoptCurrentBranch(res2.rawPath, { confirmToken: mcDetached.confirmToken }),
    (err) => err.code === 'CANNOT_ADOPT',
  );
  // Switch to pre-existing external branch (force timestamp earlier by using origin/main branch created at fixture start)
  git(res2.rawPath, 'checkout', '-q', 'feat/preexisting-ext');
  // Make sure worktree created is strictly later than branch birth in case both fell in the same second
  db.prepare('UPDATE worktrees SET created = ? WHERE path = ?').run(Date.now() + 5000, res2.rawPath);
  wt.reloadWorkspaces();
  const mcExt = await wt.inspectMovedWorkspace(res2.rawPath);
  assert.equal(mcExt.canAdopt, true);
  assert.equal(mcExt.current.bornHere, false, 'branch born before worktree is marked external');
  const adoptedExt = await wt.adoptCurrentBranch(res2.rawPath, { deleteOwnedBranch: true, confirmToken: mcExt.confirmToken });
  assert.equal(adoptedExt.externalBranch, true, 'adopting pre-existing branch preserves external_branch protection');
  assert.equal(adoptedExt.previousBranchDeleted, true, 'untouched 1st branch is safely deleted');
  const rmCheckExt = await wt.inspectWorkspaceForRemoval(res2.rawPath);
  assert.equal(rmCheckExt.canDeleteBranch, false, 'adopted pre-existing branch is never auto-deleted on cleanup');
  await wt.removeWorkspace(res2.rawPath, { force: true, deleteBranch: true });
  git(appDir, 'branch', '-D', 'feat/preexisting-ext');

  // (3) Revert (+ dirty blocker + splitCurrent opening 2nd branch in its own worktree)
  const res3 = await wt.createWorkspace({ cwd: appDir, name: 'moved-res-revert', prefix: 'feat', copySettings: false });
  write(path.join(res3.rawPath, 'r1.txt'), 'r1\n');
  git(res3.rawPath, 'add', 'r1.txt');
  git(res3.rawPath, 'commit', '-qm', 'r1');
  git(res3.rawPath, 'checkout', '-qb', 'feat/moved-res-split');
  write(path.join(res3.rawPath, 'r2.txt'), 'r2\n');
  git(res3.rawPath, 'add', 'r2.txt');
  git(res3.rawPath, 'commit', '-qm', 'r2');

  // Dirty file blocks revert
  write(path.join(res3.rawPath, 'uncommitted.txt'), 'dirty\n');
  const mcDirty = await wt.inspectMovedWorkspace(res3.rawPath);
  assert.equal(mcDirty.canRevert, false, 'dirty working tree blocks revert');
  assert.equal(mcDirty.canSplitCurrent, false);
  await assert.rejects(
    wt.revertMovedBranch(res3.rawPath, { confirmToken: mcDirty.confirmToken }),
    (err) => err.code === 'CANNOT_REVERT',
  );
  fs.unlinkSync(path.join(res3.rawPath, 'uncommitted.txt'));

  // Clean revert WITH splitCurrent=true: original worktree returns to 1st branch AND 2nd branch gets its own worktree!
  const mcSplit = await wt.inspectMovedWorkspace(res3.rawPath);
  assert.equal(mcSplit.canRevert, true);
  assert.equal(mcSplit.canSplitCurrent, true);
  const revSplit = await wt.revertMovedBranch(res3.rawPath, { splitCurrent: true, confirmToken: mcSplit.confirmToken });
  assert.equal(revSplit.ok, true);
  assert.equal(revSplit.branch, res3.branch);
  assert.equal(revSplit.previousCurrent, 'feat/moved-res-split');
  assert.equal(wt.workspaceView(res3.rawPath).moved, false, 'original worktree is back on 1st branch');
  assert.equal(git(res3.rawPath, 'branch', '--show-current'), res3.branch);
  assert.ok(revSplit.splitWorkspace && !revSplit.splitWorkspace.reused, '2nd branch opened in a brand-new worktree');
  assert.equal(revSplit.splitWorkspace.branch, 'feat/moved-res-split');
  assert.equal(wt.workspaceView(revSplit.splitWorkspace.rawPath).moved, false);
  assert.equal(fs.readFileSync(path.join(revSplit.splitWorkspace.rawPath, 'r2.txt'), 'utf8'), 'r2\n');
  await wt.removeWorkspace(res3.rawPath, { force: true, deleteBranch: true, forceDeleteBranch: true });
  await wt.removeWorkspace(revSplit.splitWorkspace.rawPath, { force: true, deleteBranch: true, forceDeleteBranch: true });

  // (4) Removal of moved worktree with deleteOwnedBranch=true deletes merged 1st branch while keeping 2nd branch,
  //     and refuses to delete unmerged 1st branch
  const res4 = await wt.createWorkspace({ cwd: appDir, name: 'moved-rm-owned', prefix: 'feat', copySettings: false });
  write(path.join(res4.rawPath, 'o1.txt'), 'o1\n');
  git(res4.rawPath, 'add', 'o1.txt');
  git(res4.rawPath, 'commit', '-qm', 'o1');
  const o1Sha = git(res4.rawPath, 'rev-parse', 'HEAD');
  git(res4.rawPath, 'checkout', '-qb', 'feat/moved-rm-second');
  write(path.join(res4.rawPath, 'o2.txt'), 'o2\n');
  git(res4.rawPath, 'add', 'o2.txt');
  git(res4.rawPath, 'commit', '-qm', 'o2');
  const o2Sha = git(res4.rawPath, 'rev-parse', 'HEAD');
  wt.setPrStatusFn(async (_repo, br) => {
    if (br === res4.branch) return { state: 'MERGED', number: 702, url: 'https://example/pr/702', title: 'o1', headRefOid: o1Sha };
    if (br === 'feat/moved-rm-second') return { state: 'MERGED', number: 703, url: 'https://example/pr/703', title: 'o2', headRefOid: o2Sha };
    return null;
  });
  try {
    const rmChk = await wt.inspectWorkspaceForRemoval(res4.rawPath);
    assert.equal(rmChk.moved, true);
    assert.equal(rmChk.safe, true);
    assert.equal(rmChk.ownedBranchCheck?.prMergedCurrent, true);
    assert.equal(rmChk.ownedBranchCheck?.deleteSafe, true);
    const rmRes = await wt.removeWorkspace(res4.rawPath, { deleteBranch: true, deleteOwnedBranch: true, confirmToken: rmChk.confirmToken });
    assert.equal(rmRes.ok, true);
    assert.equal(rmRes.branchDeleted, false, '2nd moved-to branch stays untouched');
    assert.equal(rmRes.ownedBranchDeleted, true, 'merged 1st owned branch is cleanly deleted');
    assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${res4.branch}`], { cwd: appDir }).status, 1, '1st branch ref deleted');
    assert.equal(spawnSync('git', ['show-ref', '--verify', '--quiet', 'refs/heads/feat/moved-rm-second'], { cwd: appDir }).status, 0, '2nd branch ref kept');
  } finally {
    wt.setPrStatusFn(async () => null);
  }
  git(appDir, 'branch', '-D', 'feat/moved-rm-second');

  // (5) PR #244 review regression checks:
  //   (5a) --no-overwrite-ignore protects ignored local files on revert
  const res5 = await wt.createWorkspace({ cwd: appDir, name: 'moved-ignore-guard', prefix: 'feat', copySettings: false });
  write(path.join(res5.rawPath, 'local.cfg'), 'tracked-in-A\n');
  git(res5.rawPath, 'add', 'local.cfg');
  git(res5.rawPath, 'commit', '-qm', 'track local.cfg on A');
  git(res5.rawPath, 'checkout', '-qb', 'feat/moved-ignore-b');
  git(res5.rawPath, 'rm', '-q', 'local.cfg');
  fs.appendFileSync(path.join(res5.rawPath, '.gitignore'), '\nlocal.cfg\n');
  git(res5.rawPath, 'add', '.gitignore');
  git(res5.rawPath, 'commit', '-qm', 'ignore local.cfg on B');
  write(path.join(res5.rawPath, 'local.cfg'), 'user-custom-in-B\n');
  const mcIgn = await wt.inspectMovedWorkspace(res5.rawPath);
  assert.equal(mcIgn.current.dirty, 0, 'ignored local.cfg is clean in git status');
  assert.equal(mcIgn.canRevert, true);
  await assert.rejects(
    wt.revertMovedBranch(res5.rawPath, { confirmToken: mcIgn.confirmToken }),
    (err) => err.code === 'SWITCH_FAILED',
    '--no-overwrite-ignore blocks overwriting ignored file when reverting',
  );
  assert.equal(fs.readFileSync(path.join(res5.rawPath, 'local.cfg'), 'utf8'), 'user-custom-in-B\n', 'ignored local file is untouched');
  assert.equal(git(res5.rawPath, 'branch', '--show-current'), 'feat/moved-ignore-b');
  await wt.removeWorkspace(res5.rawPath, { force: true, deleteBranch: true });
  git(appDir, 'branch', '-D', res5.branch, 'feat/moved-ignore-b');

  //   (5b) Detached HEAD with unheld commit blocks revert (while held detached commit allows revert)
  const res6 = await wt.createWorkspace({ cwd: appDir, name: 'moved-detached-guard', prefix: 'feat', copySettings: false });
  write(path.join(res6.rawPath, 'base.txt'), 'a\n');
  git(res6.rawPath, 'add', 'base.txt');
  git(res6.rawPath, 'commit', '-qm', 'a');
  git(res6.rawPath, 'checkout', '-q', '--detach', 'HEAD');
  const mcDetHeld = await wt.inspectMovedWorkspace(res6.rawPath);
  assert.equal(mcDetHeld.detachedCommitsUnheld, false, 'detached HEAD at branch tip is held');
  assert.equal(mcDetHeld.canRevert, true);
  write(path.join(res6.rawPath, 'orphan.txt'), 'orphan\n');
  git(res6.rawPath, 'add', 'orphan.txt');
  git(res6.rawPath, 'commit', '-qm', 'unheld detached commit');
  const mcDetUnheld = await wt.inspectMovedWorkspace(res6.rawPath);
  assert.equal(mcDetUnheld.detachedCommitsUnheld, true, 'unreferenced detached commit is flagged');
  assert.equal(mcDetUnheld.canRevert, false, 'unheld detached commit blocks revert');
  await assert.rejects(
    wt.revertMovedBranch(res6.rawPath, { confirmToken: mcDetUnheld.confirmToken }),
    (err) => err.code === 'CANNOT_REVERT',
  );
  await wt.removeWorkspace(res6.rawPath, { force: true, deleteBranch: true });
  git(appDir, 'branch', '-D', res6.branch);

  //   (5c) Foreign branch created in original folder AFTER worktree creation stays external (bornHere=false)
  const res7 = await wt.createWorkspace({ cwd: appDir, name: 'moved-foreign-guard', prefix: 'feat', copySettings: false });
  git(appDir, 'branch', 'feat/foreign-after-wt');
  git(res7.rawPath, 'switch', '-q', 'feat/foreign-after-wt');
  const mcForeign = await wt.inspectMovedWorkspace(res7.rawPath);
  assert.equal(mcForeign.current.bornHere, false, 'branch created in original repo after worktree is NOT bornHere');
  const adoptedForeign = await wt.adoptCurrentBranch(res7.rawPath, { deleteOwnedBranch: true, confirmToken: mcForeign.confirmToken });
  assert.equal(adoptedForeign.externalBranch, true, 'foreign branch is marked external_branch=1');
  const rmForeign = await wt.inspectWorkspaceForRemoval(res7.rawPath);
  assert.equal(rmForeign.canDeleteBranch, false, 'adopted foreign branch is never auto-deleted on cleanup');
  await wt.removeWorkspace(res7.rawPath, { force: true, deleteBranch: true });
  git(appDir, 'branch', '-D', 'feat/foreign-after-wt');

  //   (5d) Mutual exclusion: holdWorkspace is rejected while revert/adopt is running, and late-starting runs block switch
  const res8 = await wt.createWorkspace({ cwd: appDir, name: 'moved-race-guard', prefix: 'feat', copySettings: false });
  write(path.join(res8.rawPath, 'r.txt'), '1\n');
  git(res8.rawPath, 'add', 'r.txt');
  git(res8.rawPath, 'commit', '-qm', '1');
  git(res8.rawPath, 'checkout', '-qb', 'feat/moved-race-b');
  let activeRunsMid = [];
  let holdBlocked = false;
  wt.setPrStatusFn(async () => {
    try { wt.holdWorkspace(res8.rawPath); } catch (e) { if (e.code === 'WORKSPACE_SWITCHING') holdBlocked = true; }
    activeRunsMid = [{ id: 'late-run', tool: 'claude', status: 'running', cwd: res8.rawPath, title: 'late' }];
    return null;
  });
  try {
    await assert.rejects(
      wt.revertMovedBranch(res8.rawPath, { getActiveRuns: () => activeRunsMid }),
      (err) => err.code === 'RUNNING',
      'late-starting run during inspection blocks revert before git switch',
    );
    assert.equal(holdBlocked, true, 'holdWorkspace is rejected with WORKSPACE_SWITCHING during branch switch');
    assert.equal(git(res8.rawPath, 'branch', '--show-current'), 'feat/moved-race-b', 'branch was not switched while run was active');
  } finally {
    wt.setPrStatusFn(async () => null);
  }
  await wt.removeWorkspace(res8.rawPath, { force: true, deleteBranch: true });
  git(appDir, 'branch', '-D', res8.branch, 'feat/moved-race-b');

  //   (5e) Split inherits customized .env from the moved worktree, and PR merged with post-merge commits is NOT flagged prMergedCurrent
  const res9 = await wt.createWorkspace({ cwd: appDir, name: 'moved-env-split', prefix: 'feat', copySettings: true });
  write(path.join(res9.rawPath, 'e1.txt'), 'e1\n');
  git(res9.rawPath, 'add', 'e1.txt');
  git(res9.rawPath, 'commit', '-qm', 'e1');
  git(res9.rawPath, 'checkout', '-qb', 'feat/moved-env-b');
  write(path.join(res9.rawPath, 'e2.txt'), 'e2\n');
  git(res9.rawPath, 'add', 'e2.txt');
  git(res9.rawPath, 'commit', '-qm', 'e2');
  const mergedOidB = git(res9.rawPath, 'rev-parse', 'HEAD');
  write(path.join(res9.rawPath, 'e3.txt'), 'after-merge\n');
  git(res9.rawPath, 'add', 'e3.txt');
  git(res9.rawPath, 'commit', '-qm', 'commit after merge on B');
  write(path.join(res9.rawPath, '.env'), 'TOKEN=custom-b-value\n');
  wt.setPrStatusFn(async (_repo, br) => (br === 'feat/moved-env-b' ? { state: 'MERGED', number: 709, url: 'https://example/pr/709', title: 'b', headRefOid: mergedOidB } : null));
  try {
    const mcEnv = await wt.inspectMovedWorkspace(res9.rawPath);
    assert.deepEqual(mcEnv.uniqueEnvFiles, ['.env'], 'modified .env in moved worktree is surfaced');
    assert.equal(mcEnv.current.prMergedCurrent, false, 'post-merge commit on current branch clears prMergedCurrent');
    assert.equal(mcEnv.current.commitsAfterMerge, 1, 'reports exact commitsAfterMerge count');
    const revEnv = await wt.revertMovedBranch(res9.rawPath, { splitCurrent: true, confirmToken: mcEnv.confirmToken });
    assert.ok(revEnv.splitWorkspace, 'split worktree created');
    assert.equal(fs.readFileSync(path.join(revEnv.splitWorkspace.rawPath, '.env'), 'utf8'), 'TOKEN=custom-b-value\n', 'split worktree inherits modified .env from active worktree');
    await wt.removeWorkspace(revEnv.splitWorkspace.rawPath, { force: true, deleteBranch: true, forceDeleteBranch: true });
  } finally {
    wt.setPrStatusFn(async () => null);
  }
  await wt.removeWorkspace(res9.rawPath, { force: true, deleteBranch: true, forceDeleteBranch: true });

  //   (5f) Nested .env inside an ignored directory (e.g. apps/local/.env) shown in uniqueEnvFiles IS actually copied on split
  const res10 = await wt.createWorkspace({ cwd: appDir, name: 'moved-nested-env', prefix: 'feat', copySettings: false });
  write(path.join(res10.rawPath, 'n1.txt'), 'n1\n');
  git(res10.rawPath, 'add', 'n1.txt');
  git(res10.rawPath, 'commit', '-qm', 'n1');
  git(res10.rawPath, 'checkout', '-qb', 'feat/moved-nested-b');
  fs.appendFileSync(path.join(res10.rawPath, '.gitignore'), '\napps/local/\n');
  git(res10.rawPath, 'add', '.gitignore');
  git(res10.rawPath, 'commit', '-qm', 'ignore apps/local/');
  write(path.join(res10.rawPath, 'apps', 'local', '.env'), 'NESTED=ok\n');
  const mcNested = await wt.inspectMovedWorkspace(res10.rawPath);
  assert.ok(mcNested.uniqueEnvFiles.includes('apps/local/.env'), 'nested .env in ignored dir is reported in uniqueEnvFiles');
  const revNested = await wt.revertMovedBranch(res10.rawPath, { splitCurrent: true, confirmToken: mcNested.confirmToken });
  assert.ok(revNested.splitWorkspace, 'split worktree created for nested .env test');
  assert.equal(fs.readFileSync(path.join(revNested.splitWorkspace.rawPath, 'apps', 'local', '.env'), 'utf8'), 'NESTED=ok\n', 'nested .env inside ignored dir is copied to split worktree');
  await wt.removeWorkspace(revNested.splitWorkspace.rawPath, { force: true, deleteBranch: true, forceDeleteBranch: true });
  await wt.removeWorkspace(res10.rawPath, { force: true, deleteBranch: true, forceDeleteBranch: true });

  //   (5g) Custom repo default branch (origin/HEAD -> origin/trunk) blocks adopt/split even when worktree started from `topic`
  const trunkRemote = path.join(ws, 'trunk-app.git');
  const trunkRepo = path.join(ws, 'trunk-app');
  fs.mkdirSync(trunkRemote, { recursive: true });
  git(trunkRemote, 'init', '--bare', '-b', 'trunk');
  git(ws, 'clone', '-q', trunkRemote, trunkRepo);
  git(trunkRepo, 'config', 'user.email', 'test@baton.local');
  git(trunkRepo, 'config', 'user.name', 'Test');
  write(path.join(trunkRepo, 'README.md'), '# trunk\n');
  git(trunkRepo, 'add', 'README.md');
  git(trunkRepo, 'commit', '-qm', 'init trunk');
  git(trunkRepo, 'push', '-qu', 'origin', 'trunk');
  git(trunkRepo, 'remote', 'set-head', 'origin', 'trunk');
  git(trunkRepo, 'checkout', '-qb', 'topic');
  const trunkWt = await wt.createWorkspace({ cwd: trunkRepo, name: 'from-topic', prefix: 'feat', base: 'current', copySettings: false });
  assert.equal(trunkWt.base, 'topic');
  git(trunkWt.rawPath, 'checkout', '-q', 'trunk');
  const mcTrunk = await wt.inspectMovedWorkspace(trunkWt.rawPath);
  assert.equal(mcTrunk.current.isDefault, true, 'repo default branch trunk is recognized even when w.base is topic');
  assert.equal(mcTrunk.canAdopt, false, 'custom default branch trunk cannot be adopted');
  assert.equal(mcTrunk.canSplitCurrent, false, 'custom default branch trunk cannot be split');
  await wt.removeWorkspace(trunkWt.rawPath, { force: true, deleteBranch: true });

  //   (5h) Detached commit created during settings scan is caught by the post-scan HEAD guard before `git switch`
  const res11 = await wt.createWorkspace({ cwd: appDir, name: 'moved-scan-race', prefix: 'feat', copySettings: false });
  write(path.join(res11.rawPath, 's1.txt'), 's1\n');
  git(res11.rawPath, 'add', 's1.txt');
  git(res11.rawPath, 'commit', '-qm', 's1');
  git(res11.rawPath, 'checkout', '-qb', 'feat/moved-scan-b');
  const mcRace = await wt.inspectMovedWorkspace(res11.rawPath);
  let injectedDetached = false;
  wt.setGitFn(async (cwd, args, opts, runGit) => {
    const out = await runGit(cwd, args, opts);
    if (!injectedDetached && cwd === res11.rawPath && args[0] === 'ls-files' && args.includes('--ignored')) {
      injectedDetached = true;
      git(res11.rawPath, 'checkout', '-q', '--detach', 'HEAD');
      write(path.join(res11.rawPath, 'late.txt'), 'late\n');
      git(res11.rawPath, 'add', 'late.txt');
      git(res11.rawPath, 'commit', '-qm', 'late detached commit');
    }
    return out;
  });
  try {
    await assert.rejects(
      wt.revertMovedBranch(res11.rawPath, { splitCurrent: true, confirmToken: mcRace.confirmToken }),
      (err) => err.code === 'STATE_CHANGED' && err.check?.detachedCommitsUnheld === true,
      'detached commit created during settings scan is caught before git switch',
    );
    assert.equal(injectedDetached, true);
    assert.equal(git(res11.rawPath, 'branch', '--show-current'), '', 'still on detached HEAD (did not switch away from unheld commit)');
  } finally {
    wt.setGitFn(null);
  }
  await wt.removeWorkspace(res11.rawPath, { force: true, deleteBranch: true });
  git(appDir, 'branch', '-D', res11.branch, 'feat/moved-scan-b');
  } finally {
    wt.setPrStatusFn(null);
  }

  console.log('PASS: work areas — default-branch start without upstream, standard prefixes & AI auto-rename, settings copies, grouping (sessions/memory/servers), server-card boundary, first-turn note, safe removal, removed-area guard, moved-branch resolution & existing worktree/branch targeting');
} finally {
  for (const target of owned.reverse()) rmInTestHome(target, import.meta.url);
}
