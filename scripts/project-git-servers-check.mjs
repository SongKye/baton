#!/usr/bin/env node
// Verifies Git diff/commit inspection (including non-git & path-traversal safety)
// and explicit dev server pinning / ghost-server pruning.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gitInfo, gitWorkingDiff, gitCommitDiff } from '../server/projects.js';
import { isTempScriptCmd, looksLikeDevServer, observe, pruneBrokenAutoServers, removeServer } from '../server/servers.js';
import { getKV, setKV } from '../server/store.js';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'baton-git-srv-'));
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' } });

try {
  // 1. Non-git directory returns null and rejects diff calls
  const plainDir = path.join(tmp, 'plain');
  await fs.mkdir(plainDir);
  assert.equal(await gitInfo(plainDir, { fresh: true }), null, 'non-git dir returns null');
  await assert.rejects(() => gitWorkingDiff(plainDir), /Git/);

  // 2. Git repo: commits, modified, staged, untracked, diffs, path traversal guard
  const repoDir = path.join(tmp, 'repo');
  await fs.mkdir(repoDir);
  git(repoDir, ['init', '-b', 'main']);
  await fs.writeFile(path.join(repoDir, 'a.txt'), 'hello\nworld\n');
  await fs.writeFile(path.join(repoDir, 'b.txt'), 'line1\n');
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'Initial commit']);
  const firstHash = git(repoDir, ['rev-parse', '--short', 'HEAD']).trim();

  await fs.writeFile(path.join(repoDir, 'a.txt'), 'hello\nbaton\n');
  await fs.writeFile(path.join(repoDir, 'new.txt'), 'fresh file\nsecond line\n');

  const info = await gitInfo(repoDir, { fresh: true });
  assert.ok(info, 'gitInfo returns object');
  assert.equal(info.branch, 'main');
  assert.equal(info.dirty, 2);
  assert.equal(info.commits.length, 1);
  assert.equal(info.commits[0].subject, 'Initial commit');
  const modFile = info.files.find((f) => f.path === 'a.txt');
  const newFile = info.files.find((f) => f.path === 'new.txt');
  assert.ok(modFile && modFile.code === 'M' && modFile.additions === 1 && modFile.deletions === 1, 'modified file stats');
  assert.ok(newFile && newFile.code === '?' && newFile.untracked, 'untracked file entry');

  const fileDiff = await gitWorkingDiff(repoDir, 'a.txt');
  assert.equal(fileDiff.untracked, false);
  assert.match(fileDiff.diff, /-world/);
  assert.match(fileDiff.diff, /\+baton/);

  const untrackedDiff = await gitWorkingDiff(repoDir, 'new.txt');
  assert.equal(untrackedDiff.untracked, true);
  assert.match(untrackedDiff.diff, /\+fresh file/);

  const allDiff = await gitWorkingDiff(repoDir, null);
  assert.match(allDiff.diff, /\+baton/);

  await assert.rejects(() => gitWorkingDiff(repoDir, '../plain'), /경로|path/i);
  await assert.rejects(() => gitCommitDiff(repoDir, '--help'), /해시|hash/i);

  const commitDiff = await gitCommitDiff(repoDir, firstHash);
  assert.equal(commitDiff.subject, 'Initial commit');
  assert.equal(commitDiff.files.length, 2);
  assert.match(commitDiff.diff, /\+hello/);

  const singleCommitFile = await gitCommitDiff(repoDir, firstHash, 'b.txt');
  assert.equal(singleCommitFile.file, 'b.txt');
  assert.match(singleCommitFile.diff, /\+line1/);
  assert.doesNotMatch(singleCommitFile.diff, /\+hello/);

  // 3. Dev server filtering, no auto-register, and broken auto-server pruning
  assert.equal(isTempScriptCmd('node /tmp/oc2-tools/fake-openai.cjs'), true);
  assert.equal(isTempScriptCmd('npx vite --host --port 5210'), false);

  const sampleDir = process.platform === 'win32' ? 'C:\\workspace\\sample-app' : '/opt/workspace/sample-app';
  const mockPort = {
    mine: true,
    baton: false,
    dir: sampleDir,
    project: sampleDir,
    port: 48123,
    cmd: 'node /tmp/oc2-tools/fake-openai.cjs',
    argv: ['node', '/tmp/oc2-tools/fake-openai.cjs'],
    name: 'node',
    page: { kind: 'web', title: 'Mock' },
    startedAt: Date.now() - 120_000,
  };
  assert.equal(looksLikeDevServer(mockPort), false, 'rejects /tmp script even with project cwd');

  const flickeringPort = {
    ...mockPort,
    port: 5173,
    cmd: 'npx vite --host --port 5173',
    argv: ['npx', 'vite', '--host', '--port', '5173'],
    startedAt: Date.now() - 1000, // < 5s grace window
  };
  assert.equal(looksLikeDevServer(flickeringPort), false, 'ignores 1s flickering test port');

  const realDevPort = {
    ...flickeringPort,
    startedAt: Date.now() - 10_000, // >= 5s grace window
  };
  assert.equal(looksLikeDevServer(realDevPort), true, 'accepts live dev server after short grace window');

  const prevServers = getKV('servers', []);
  const prevMigrated = getKV('servers_auto_migrated_v1', false);
  try {
    setKV('servers_auto_migrated_v1', false);
    setKV('servers', [
      { id: 'ghost1', cwd: repoDir, port: 48123, cmd: 'node /tmp/oc2-tools/fake-openai.cjs', enabled: true, auto: true, added: 1 },
      { id: 'valid1', cwd: repoDir, port: 5210, cmd: 'npx vite --port 5210', enabled: true, auto: false, added: 1 },
      { id: 'valid2', cwd: repoDir, port: 8000, cmd: 'python web_app.py', enabled: true, auto: true, added: 1 },
    ]);
    pruneBrokenAutoServers();
    const afterPrune = getKV('servers', []);
    assert.deepEqual(afterPrune.map((s) => s.id), ['valid1', 'valid2'], 'prunes only broken /tmp auto entry');
    assert.equal(afterPrune.find((s) => s.id === 'valid1').enabled, true, 'keeps manual server enabled');
    assert.equal(afterPrune.find((s) => s.id === 'valid2').enabled, false, 'disables auto-boot on legacy auto server once');

    await observe([realDevPort]);
    const afterObserve = getKV('servers', []);
    assert.deepEqual(afterObserve.map((s) => s.id), ['valid1', 'valid2'], 'observe never auto-registers transient servers');

    await removeServer('valid2', { stop: false });
    assert.deepEqual(getKV('servers', []).map((s) => s.id), ['valid1'], 'unpin removes entry without killing process');
  } finally {
    setKV('servers', prevServers);
    setKV('servers_auto_migrated_v1', prevMigrated);
  }

  console.log('project-git-servers-check: ok');
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}
