#!/usr/bin/env node
// Regression guard for the 2026-12-02 incident: worktree-check.mjs, run from a PR checkout under /tmp, skipped its
// isolation and deleted the real ~/workspace. Verifies lib-test-home.mjs and that every check touching HOME or
// data/baton.db goes through it. Only creates folders under os.tmpdir(); never reads or writes the real HOME.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_HOME_MARKER, isTestHome, isIsolated, markTestHome, realUserHome, rmInTestHome, testHomeProblem } from './lib-test-home.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'baton-safety-')));
const savedHome = process.env.HOME, savedProfile = process.env.USERPROFILE;
const setHome = (h) => { process.env.HOME = h; process.env.USERPROFILE = h; };

try {
  // ---- 1. what counts as a test HOME
  const user = realUserHome();
  if (user) assert.equal(isTestHome(user), false, 'the real user home is never a test HOME');
  assert.equal(isTestHome(path.parse(tmp).root), false, 'a filesystem root is never a test HOME');
  const unmarked = path.join(tmp, 'unmarked');
  fs.mkdirSync(unmarked);
  assert.match(testHomeProblem(unmarked), new RegExp(TEST_HOME_MARKER.replace('.', '\\.')), 'a temp folder without the marker is not a test HOME');
  const marked = path.join(tmp, 'marked');
  markTestHome(marked);
  assert.equal(isTestHome(marked), true, 'a marked temp folder is a test HOME');
  const outsideTmp = path.join(ROOT, 'node_modules', '.baton-safety-probe');
  if (!fs.realpathSync.native(ROOT).startsWith(fs.realpathSync.native(os.tmpdir()))) {
    fs.mkdirSync(outsideTmp, { recursive: true });
    try {
      markTestHome(outsideTmp);
      assert.equal(isTestHome(outsideTmp), false, 'a marker outside the temp folder does not count');
    } finally { fs.rmSync(outsideTmp, { recursive: true, force: true }); }
  }
  assert.equal(isTestHome(path.join(tmp, 'missing')), false, 'a missing folder is not a test HOME');

  // ---- 2. isIsolated needs both a test HOME and an app copy under the temp folder
  setHome(marked);
  const appScripts = path.join(tmp, 'app', 'scripts');
  fs.mkdirSync(appScripts, { recursive: true });
  fs.writeFileSync(path.join(appScripts, 'x.mjs'), '');
  assert.equal(isIsolated(pathToFileURL(path.join(appScripts, 'x.mjs')).href), true);
  if (user) assert.equal(isIsolated(pathToFileURL(path.join(user, 'not-a-baton-copy', 'scripts', 'x.mjs')).href), false, 'app outside the temp folder is not isolated');
  setHome(unmarked);
  assert.equal(isIsolated(pathToFileURL(path.join(appScripts, 'x.mjs')).href), false, 'code under /tmp alone is NOT isolation (the incident)');

  // ---- 3. rmInTestHome only deletes inside the current test HOME
  const victim = path.join(tmp, 'victim');
  fs.mkdirSync(path.join(victim, 'project'), { recursive: true });
  fs.writeFileSync(path.join(victim, 'project', 'keep.txt'), 'keep');
  setHome(unmarked);
  assert.throws(() => rmInTestHome(path.join(unmarked, 'workspace')), /refusing/, 'no deletes when HOME is not a test HOME');
  setHome(marked);
  assert.throws(() => rmInTestHome(victim), /refusing/, 'no deletes outside the test HOME');
  assert.throws(() => rmInTestHome(path.join(marked, '..', 'victim')), /refusing/, 'no escaping with ..');
  assert.throws(() => rmInTestHome(marked), /refusing/, 'the test HOME itself is not deleted');
  fs.symlinkSync(victim, path.join(marked, 'link-out'), 'junction');
  rmInTestHome(path.join(marked, 'link-out'));
  assert.equal(fs.existsSync(path.join(marked, 'link-out')), false, 'a link inside is removed');
  assert.equal(fs.readFileSync(path.join(victim, 'project', 'keep.txt'), 'utf8'), 'keep', 'but its target outside is untouched');
  fs.mkdirSync(path.join(marked, 'workspace', 'app'), { recursive: true });
  rmInTestHome(path.join(marked, 'workspace'));
  assert.equal(fs.existsSync(path.join(marked, 'workspace')), false, 'fixtures inside the test HOME are removed');
  setHome(savedHome);
  if (savedProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = savedProfile;

  // ---- 4. no check may decide it is isolated from its own location, and every check that touches HOME or
  //         data/baton.db through server modules must self-isolate before importing them
  const scripts = fs.readdirSync(path.join(ROOT, 'scripts')).filter((f) => /-check\.mjs$/.test(f));
  for (const f of scripts) {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8');
    assert.doesNotMatch(src, /startsWith\(\s*os\.tmpdir\(\)\s*\)/, `${f}: never treat "code under the temp folder" as isolation`);
  }
  for (const f of ['worktree-check.mjs', 'memory-check.mjs', 'ask-mcp-check.mjs', 'attention-check.mjs', 'project-git-servers-check.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8');
    const guard = src.search(/^assertIsolated\(import\.meta\.url\);$/m);
    assert.ok(src.search(/^selfIsolate\(import\.meta\.url/m) >= 0 && guard > 0, `${f}: must call selfIsolate() and assertIsolated()`);
    const staticServer = src.search(/^import .* from '\.\.\/server\//m);
    assert.equal(staticServer, -1, `${f}: server modules must be imported after the isolation guard`);
    assert.ok(src.indexOf("import('../server/") === -1 || src.indexOf("import('../server/") > guard, `${f}: server modules load only after assertIsolated()`);
  }
  const wt = fs.readFileSync(path.join(ROOT, 'scripts', 'worktree-check.mjs'), 'utf8');
  assert.doesNotMatch(wt, /fs\.rmSync\(\s*(ws|other|path\.dirname\(remote\))\s*,/, 'worktree-check: HOME-level fixture folders are removed only through rmInTestHome()');

  // ---- 5. the incident itself: worktree-check run from a copy under /tmp with an unmarked HOME that has a project
  //         in ~/workspace. It must re-isolate, pass, and leave that project alone.
  const app = path.join(tmp, 'pr-checkout');
  fs.mkdirSync(app);
  for (const d of ['server', 'public', 'scripts']) fs.cpSync(path.join(ROOT, d), path.join(app, d), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(app, 'package.json'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'), 'junction');
  const userHome = path.join(tmp, 'user-home');
  fs.mkdirSync(path.join(userHome, 'workspace', 'my-project'), { recursive: true });
  fs.writeFileSync(path.join(userHome, 'workspace', 'my-project', 'precious.txt'), 'do not delete');
  const env = { ...process.env, HOME: userHome, USERPROFILE: userHome, BATON_NO_SHELL_ENV: '1', BATON_WT_TEST_ISOLATED: '1' };
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']) delete env[k];
  const r = spawnSync(process.execPath, ['--no-warnings', path.join(app, 'scripts', 'worktree-check.mjs')], { cwd: app, env, encoding: 'utf8', timeout: 180000 });
  assert.equal(r.status, 0, `worktree-check from a /tmp checkout should pass in its own copy:\n${r.stdout}\n${r.stderr}`);
  assert.equal(fs.readFileSync(path.join(userHome, 'workspace', 'my-project', 'precious.txt'), 'utf8'), 'do not delete', '~/workspace survives');
  assert.deepEqual(fs.readdirSync(userHome).sort(), ['workspace'], 'nothing else is written into the user HOME');
  assert.equal(fs.existsSync(path.join(app, 'data')), false, "the checkout's data/baton.db is never opened");

  console.log('PASS: test safety — test HOME marker rules, guarded deletes, every HOME/DB check self-isolates, /tmp checkout no longer deletes ~/workspace');
} finally {
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  fs.rmSync(tmp, { recursive: true, force: true });
}
