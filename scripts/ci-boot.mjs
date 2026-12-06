#!/usr/bin/env node
// CI smoke test: boot the real server on this OS and check the main API endpoints answer.
// Works on Linux, macOS and Windows (no CLIs need to be installed).
//   node scripts/ci-boot.mjs
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selfIsolate } from './lib-test-home.mjs';

selfIsolate(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 7499;
const BASE = `http://127.0.0.1:${PORT}`;
// Routines are a beta (#184): off unless BATON_BETA_ROUTINES=1, so a normal boot must not serve their API.
const BETA_OFF = ['/api/routines', '/api/routines/context?cwd=~', '/api/routine-runs'];
const ENDPOINTS = ['/api/instance', '/api/state', '/api/home', '/api/sessions', '/api/projects', '/api/setup', '/api/ports', '/api/ports?again=1', '/api/servers', '/api/repos', '/api/skills', '/api/workspaces/inspect?cwd=~', '/api/workspaces/targets?cwd=~', '/api/mcp', '/api/mcp/effective?cwd=~', '/api/mcp/presets', '/api/mcp/targets?tools=codex,opencode', '/api/mention?tool=claude&cwd=~', '/api/usage', '/api/limits', '/api/settings', '/api/trash', '/api/cleanup', '/api/events/after/0', '/i18n.js', '/'];

const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], {
  cwd: ROOT, env: { ...process.env, BATON_PORT: String(PORT), BATON_NO_SHELL_ENV: '1', BATON_BETA_ROUTINES: '' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (c) => { log += c; });
server.stderr.on('data', (c) => { log += c; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(500);
    try { up = (await fetch(`${BASE}/api/settings`)).ok; } catch { /* not yet */ }
  }
  if (!up) throw new Error('server did not start');
  for (const ep of ENDPOINTS) {
    const t0 = Date.now();
    let status = 0;
    try {
      const response = await fetch(BASE + ep, { signal: AbortSignal.timeout(90_000) });
      status = response.status;
      if (ep === '/api/state' && (await response.json()).features?.routines !== false) throw new Error('routines beta is on by default');
      if (ep === '/api/setup' || ep === '/api/instance') {
        const body = await response.json();
        if (body.port !== PORT) throw new Error(`wrong runtime port: ${body.port}`);
      }
    } catch (e) { status = `ERR ${e.message}`; }
    const ok = status === 200;
    if (!ok) failed++;
    console.log(`${ok ? '✓' : '✗'} ${ep} ${status} ${Date.now() - t0}ms`);
  }
  for (const ep of BETA_OFF) {
    let status = 0;
    try { status = (await fetch(BASE + ep, { signal: AbortSignal.timeout(30_000) })).status; } catch (e) { status = `ERR ${e.message}`; }
    const ok = status === 404;
    if (!ok) failed++;
    console.log(`${ok ? '✓' : '✗'} ${ep} ${status} (beta off → 404)`);
  }
} catch (e) {
  failed++;
  console.log(`✗ ${e.message}`);
} finally {
  if (server.exitCode === null && !server.killed) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await Promise.race([exited, sleep(5000)]);
  }
}
if (failed) { console.log('\n--- server log ---\n' + log.slice(-4000)); process.exit(1); }
console.log('\nall endpoints OK');
