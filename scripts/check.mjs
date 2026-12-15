#!/usr/bin/env node
// The same offline suite runs in CI and before accepting an automated compatibility fix.
// Use an isolated installation and home so local runs never open the user's Baton database.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createTestEnv } from './lib-test-home.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'baton-check-'));
let failed = false;
try {
  const app = path.join(tmp, 'app');
  await fs.mkdir(app);
  for (const dir of ['server', 'scripts', 'public']) await fs.cp(path.join(root, dir), path.join(app, dir), { recursive: true });
  for (const f of ['package.json', 'package-lock.json']) await fs.copyFile(path.join(root, f), path.join(app, f));
  await fs.symlink(path.join(root, 'node_modules'), path.join(app, 'node_modules'), 'junction');
  const env = createTestEnv(tmp, import.meta.url);
  const run = (args) => {
    const result = spawnSync(process.execPath, args, { cwd: app, env, stdio: 'inherit', timeout: 180000 });
    if (result.status !== 0 || result.error) { failed = true; console.error(`FAILED: ${args.join(' ')}${result.error ? `: ${result.error.message}` : ''}`); }
  };
  for (const dir of ['server', 'server/sources', 'public', 'scripts']) {
    for (const file of await fs.readdir(path.join(app, dir))) if (/\.(?:m?js|cjs)$/.test(file)) run(['--check', path.join(dir, file)]);
  }
  const checks = ['test-safety', 'i18n', 'permissions', 'choice-parser', 'ask-mcp', 'attention', 'update-alerts', 'windows-install', 'chat-images', 'opencode-storage', 'opencode-live', 'live-cache', 'opencode-models', 'pi-storage', 'pi-models', 'codex-fallback', 'access', 'extensions', 'codex-index', 'agy-index', 'skill-create', 'mcp-install', 'listener', 'compat-remote', 'compat-contracts', 'compat-weekly', 'session-restore', 'runner', 'routines', 'memory', 'projects', 'worktree', 'watch', 'project-git-servers', 'server-card', 'push', 'terminal'];
  if (process.platform !== 'win32') checks.push('mention', 'folder'); // creating symlinks requires Windows privileges
  for (const name of checks) run(['--no-warnings', `scripts/${name}-check.mjs`]);
  run(['--no-warnings', 'scripts/ci-boot.mjs']);
} finally { await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }); }
process.exitCode = failed ? 1 : 0;
