// Regression tests for the workspace deletion incident. Every writable fixture lives under tmp.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createTestEnv } from './lib-test-home.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'baton-safety-')));
const run = (script, cwd, env, ...args) => {
  const result = spawnSync(process.execPath, ['--no-warnings', script, ...args], { cwd, env, encoding: 'utf8', timeout: 240000 });
  if (result.error) throw result.error;
  return result;
};
const passed = (result) => assert.equal(result.status, 0, result.stdout + result.stderr);
const refused = (result) => {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /REFUSED:/);
};

try {
  const app = path.join(tmp, 'app');
  for (const dir of ['server', 'scripts', 'public']) fs.cpSync(path.join(root, dir), path.join(app, dir), { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(app, 'package.json'));
  fs.symlinkSync(fs.realpathSync.native(path.join(root, 'node_modules')), path.join(app, 'node_modules'), 'junction');

  const probe = path.join(app, 'scripts', 'probe.mjs');
  fs.writeFileSync(probe, `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { assertIsolated, rmInTestHome } from './lib-test-home.mjs';
    const home = assertIsolated(import.meta.url);
    const remove = (p) => rmInTestHome(p, import.meta.url);
    const group = path.join(home, 'group');
    const item = path.join(group, 'item');
    const victim = path.join(home, '..', 'victim');
    fs.mkdirSync(item, { recursive: true });
    fs.writeFileSync(path.join(group, 'sibling'), 'keep');
    fs.mkdirSync(victim);
    fs.writeFileSync(path.join(victim, 'outside'), 'keep');
    assert(!fs.existsSync(path.join(home, 'unavailable-bin')), 'test HOME must stay clean of CLI shims');
    assert.throws(() => remove(home), /refusing/);
    assert.throws(() => remove(victim), /refusing/);
    assert.throws(() => remove(path.join(victim, 'missing', 'nested')), /refusing/);
    assert.throws(() => remove(group + path.sep + '..'), /refusing/);
    remove(path.join(home, 'missing', 'nested'));
    remove(item + path.sep + '.');
    assert(!fs.existsSync(item));
    assert.equal(fs.readFileSync(path.join(group, 'sibling'), 'utf8'), 'keep');
    const link = path.join(group, 'link');
    fs.symlinkSync(victim, link, 'junction');
    assert.throws(() => remove(path.join(link, 'outside')), /refusing/);
    remove(link);
    assert(!fs.existsSync(link));
    assert.equal(fs.readFileSync(path.join(victim, 'outside'), 'utf8'), 'keep');
  `);
  const env = createTestEnv(tmp, pathToFileURL(probe));
  assert.throws(() => createTestEnv(tmp, pathToFileURL(probe)), { code: 'EEXIST' });
  const fakeUser = path.join(tmp, 'user');
  const project = path.join(fakeUser, 'workspace', 'my-project');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'precious.txt'), 'keep');

  for (const badHome of [fakeUser, os.userInfo().homedir, path.parse(tmp).root]) {
    refused(run(probe, app, { ...env, HOME: badHome, USERPROFILE: badHome }));
  }
  refused(run(probe, tmp, env));
  refused(run(probe, app, { ...env, BATON_TEST_RUN: 'stale' }));
  const unrelated = path.join(tmp, 'other', 'scripts');
  fs.mkdirSync(unrelated, { recursive: true });
  for (const name of ['probe.mjs', 'lib-test-home.mjs', 'lib-check-clis.mjs']) fs.copyFileSync(path.join(app, 'scripts', name), path.join(unrelated, name));
  refused(run(path.join(unrelated, 'probe.mjs'), path.dirname(unrelated), env));
  passed(run(probe, app, env));

  // Direct launches, even with stale flags/paths, must leave the caller's checkout,
  // working projects, Git index, MCP callback file and CLI settings untouched.
  const index = path.join(fakeUser, 'index');
  const callback = path.join(fakeUser, 'callback');
  const auth = path.join(fakeUser, 'auth.json');
  for (const file of [index, callback, auth]) fs.writeFileSync(file, 'keep');
  const caller = {
    ...env, HOME: fakeUser, USERPROFILE: fakeUser, GIT_INDEX_FILE: index, BATON_ASK_FILE: callback,
    CODEX_HOME: fakeUser, BATON_WT_TEST_ISOLATED: '1',
  };
  for (const name of ['worktree', 'ask-mcp', 'skill-create']) {
    passed(run(path.join(app, 'scripts', name + '-check.mjs'), app, caller));
  }
  refused(run(path.join(app, 'scripts', 'server-card-check.mjs'), app, caller, '--baton-test-child'));
  // Internal modes may be entered only by their own launcher.
  for (const name of ['codex-fallback', 'live-cache', 'opencode-live', 'opencode-models', 'opencode-storage', 'pi-models', 'pi-storage', 'session-restore', 'runner', 'compat-remote']) {
    refused(run(path.join(app, 'scripts', name + '-check.mjs'), app, caller, '--child'));
  }
  // compat-smoke --child and unsafe BATON_COMPAT_HOME must also be refused before touching DB or real HOME.
  refused(run(path.join(app, 'scripts', 'compat-smoke.mjs'), app, caller, '--child', 'codex'));
  for (const badCompatHome of [os.userInfo().homedir, path.parse(tmp).root]) {
    refused(run(path.join(app, 'scripts', 'compat-smoke.mjs'), app, { ...caller, BATON_COMPAT_HOME: badCompatHome }, 'codex'));
  }
  for (const file of [index, callback, auth, path.join(project, 'precious.txt')]) assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(fakeUser).sort(), ['auth.json', 'callback', 'index', 'workspace']);
  assert(!fs.existsSync(path.join(app, 'data')), 'standalone checks must not open the caller’s database or backups');

  // A setup failure half way through claiming fixture directories must preserve the collision.
  const collision = fs.mkdtempSync(path.join(tmp, 'collision-'));
  const collisionApp = path.join(collision, 'app');
  fs.renameSync(app, collisionApp);
  const worktree = path.join(collisionApp, 'scripts', 'worktree-check.mjs');
  const collisionEnv = createTestEnv(collision, pathToFileURL(worktree));
  const existing = path.join(collisionEnv.HOME, 'remote');
  fs.mkdirSync(existing);
  fs.writeFileSync(path.join(existing, 'project'), 'keep');
  const result = run(worktree, collisionApp, collisionEnv, '--baton-test-child');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /EEXIST/);
  assert.equal(fs.readFileSync(path.join(existing, 'project'), 'utf8'), 'keep');
  assert(!fs.existsSync(path.join(collisionEnv.HOME, 'workspace')), 'only newly claimed directories are removed');

  // New offline entry points must guard their test body or be explicitly reviewed as fixture-only.
  const exceptions = new Set([
    'access', 'chat-images', 'choice-parser', 'compat-contracts', 'compat-weekly', 'folder', 'i18n', 'listener',
    'test-safety', 'browser-run', // fixture-only tests and an imported browser helper
    'compat', 'release', // explicit live compatibility and release commands
  ]);
  const badTmpGuard = new RegExp('startsWith\\(\\s*(?:os\\.)?tmpdir\\(\\)');
  for (const file of fs.readdirSync(path.join(root, 'scripts'))) {
    if (!/\.(?:m?js|cjs)$/.test(file)) continue;
    const src = fs.readFileSync(path.join(root, 'scripts', file), 'utf8');
    assert.doesNotMatch(src, badTmpGuard, file + ' must not infer isolation from tmpdir prefix');
    const isGuardedEntry = file === 'ci-boot.mjs' || (file.endsWith('-check.mjs') && !exceptions.has(file.slice(0, -'-check.mjs'.length)));
    if (!isGuardedEntry) continue;
    const guardMatch = src.match(/^(?!\s*\/\/).*?\b(?:selfIsolate|assertIsolated)\(import\.meta\.url\b/m);
    assert.ok(guardMatch, file + ' must guard its test body');
    assert.doesNotMatch(src, /^import\s+(?:[^;'"]*?\s+from\s+)?['"]\.\.\/server\//m, file + ' must defer server imports');
    const dynamicServer = src.match(/import\(\s*(?:['"]\.\.\/server\/|pathToFileURL\([^)]*['"]server['"])/);
    if (dynamicServer) assert.ok(guardMatch.index < dynamicServer.index, file + ' must call isolation guard before importing server modules');
  }
  console.log('PASS: isolated entry points, owned deletes, and preservation of caller files');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
