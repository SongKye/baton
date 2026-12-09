#!/usr/bin/env node
// Verifies the "Needs you" attention inbox: priority ordering, live/persisted states,
// stale-card expiry when continued outside Baton, hidden/stale exclusion, and HTTP endpoints.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { selfIsolate } from './lib-test-home.mjs';

// server/indexer.js opens data/baton.db: never run against the real one (lib-test-home.mjs).
selfIsolate(import.meta.url);
const { attentionOf, compareAttention, continuedOutside } = await import('../server/indexer.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- 1. Pure unit tests for attentionOf & compareAttention ----
{
  const now = Date.now();
  const base = { key: 'claude:1', updated: now };

  // Live blocking ask
  const liveQ = attentionOf(base, {
    run: { startedAt: now, pendingAsk: { input: { questions: [{ question: 'Deploy to staging?' }] } } },
    outcome: { kind: 'error', error: 'old', at: now - 10_000 },
  });
  assert.equal(liveQ?.kind, 'question');
  assert.equal(liveQ?.live, true);
  assert.equal(liveQ?.detail, 'Deploy to staging?');

  // Live deferred MCP ask
  const defQ = attentionOf(base, {
    run: { startedAt: now, deferredAsk: { questions: [{ question: 'Choose a database' }] } },
  });
  assert.equal(defQ?.kind, 'question');
  assert.equal(defQ?.live, true);
  assert.equal(defQ?.detail, 'Choose a database');

  // Live Claude tool approval
  const liveAppr = attentionOf(base, {
    run: {
      startedAt: now - 5000,
      pendingApprovals: new Map([['req-1', { tool: 'Bash', summary: 'git push --force origin main', at: now - 500 }]]),
    },
    outcome: { kind: 'error', error: 'old', at: now - 10_000 },
  });
  assert.equal(liveAppr?.kind, 'permission');
  assert.equal(liveAppr?.live, true);
  assert.equal(liveAppr?.detail, 'Bash: git push --force origin main');
  assert.equal(liveAppr?.at, now - 500);

  // Active run without ask or approval hides previous outcome
  assert.equal(attentionOf(base, {
    run: { startedAt: now, pendingApprovals: new Map() },
    outcome: { kind: 'denied', denied: ['Bash'], at: now - 1000 },
  }), null);

  // Persisted question beats outcome
  const pq = attentionOf(base, {
    pendingAsk: { requestId: 'r1', questions: [{ question: 'Keep old API?' }], at: now - 1000 },
    outcome: { kind: 'error', error: 'boom', at: now - 1000 },
  });
  assert.equal(pq?.kind, 'question');
  assert.equal(pq?.live, false);
  assert.equal(pq?.detail, 'Keep old API?');

  // Denied -> permission, limited -> limit, error -> error
  const perm = attentionOf(base, { outcome: { kind: 'denied', denied: ['Bash', 'Write'], at: now - 1000 } });
  assert.equal(perm?.kind, 'permission');
  assert.equal(perm?.detail, 'Bash, Write');
  assert.equal(perm?.fullBlocked, false);

  const permDetailed = attentionOf(base, {
    outcome: {
      kind: 'denied',
      denied: ['Bash'],
      deniedDetails: [{ tool: 'Bash', summary: 'git push --force', reason: 'Protected branch' }],
      perm: 'full',
      at: now - 1000,
    },
  });
  assert.equal(permDetailed?.kind, 'permission');
  assert.equal(permDetailed?.detail, 'Bash: git push --force');
  assert.equal(permDetailed?.fullBlocked, true);

  // Legacy run_outcome without perm falls back to session lastPerm
  const legacyFull = attentionOf(base, {
    outcome: { kind: 'denied', denied: ['Bash'], perm: null, at: now - 1000 },
    lastPerm: 'full',
  });
  assert.equal(legacyFull?.kind, 'permission');
  assert.equal(legacyFull?.fullBlocked, true);

  const lim = attentionOf(base, { outcome: { kind: 'limited', error: '5h limit reached', at: now - 1000 } });
  assert.equal(lim?.kind, 'limit');
  assert.equal(lim?.detail, '5h limit reached');

  const err = attentionOf(base, { outcome: { kind: 'error', error: 'Network error', at: now - 1000 } });
  assert.equal(err?.kind, 'error');
  assert.equal(err?.detail, 'Network error');

  // Stale expiry when the conversation was continued outside Baton (> 5s after ask/outcome)
  let expiredAsk = false, expiredOutcome = false;
  const stale = attentionOf({ key: 'opencode:s', tool: 'opencode', updated: now + 10_000 }, {
    pendingAsk: { requestId: 'r-old', questions: [{ question: 'Old Q' }], at: now },
    outcome: { kind: 'error', error: 'Old err', at: now },
    onExpireAsk: () => { expiredAsk = true; },
    onExpireOutcome: () => { expiredOutcome = true; },
  });
  assert.equal(stale, null, 'stale ask and outcome must expire');
  assert.equal(expiredAsk, true);
  assert.equal(expiredOutcome, true);

  // Claude/Codex: only new conversation messages count — a title change (file updated, no new message) keeps the cards
  for (const tool of ['claude', 'codex']) {
    const renamed = { key: `${tool}:r`, tool, updated: now + 60_000, progress: now - 2000 };
    const never = () => assert.fail(`${tool}: a metadata-only update must not expire cards`);
    assert.equal(attentionOf(renamed, { pendingAsk: { requestId: 'r', questions: [{ question: 'Q?' }], at: now }, onExpireAsk: never })?.kind, 'question');
    assert.equal(attentionOf(renamed, { outcome: { kind: 'error', error: 'x', at: now }, onExpireOutcome: never })?.kind, 'error');
    assert.equal(continuedOutside(renamed, now), false);
    assert.equal(continuedOutside({ ...renamed, progress: now + 60_000 }, now), true, `${tool}: a real follow-up expires them`);
  }

  // Opened in the chat after it happened: blocked / limited / failed runs leave the inbox, questions stay
  for (const kind of ['denied', 'limited', 'error']) {
    assert.equal(attentionOf(base, { outcome: { kind, error: 'x', denied: ['Bash'], at: now - 1000 }, lastSeen: now }), null, `${kind} seen`);
    assert.ok(attentionOf(base, { outcome: { kind, error: 'x', denied: ['Bash'], at: now - 1000 }, lastSeen: now - 5000 }), `${kind} not yet seen`);
  }
  assert.equal(attentionOf(base, { pendingAsk: { requestId: 'r', questions: [{ question: 'Q?' }], at: now - 1000 }, lastSeen: now })?.kind, 'question');

  // A live question is dated when it was asked, not when the run started
  assert.equal(attentionOf(base, { run: { startedAt: now - 600_000, pendingAsk: { at: now - 1000, input: { questions: [{ question: 'Q?' }] } } } })?.at, now - 1000);

  // Priority & recency sorting
  const rows = [
    { key: 'e1', attention: { kind: 'error', at: now } },
    { key: 'l1', attention: { kind: 'limit', at: now } },
    { key: 'p1', attention: { kind: 'permission', at: now - 5000 } },
    { key: 'p2', attention: { kind: 'permission', at: now } },
    { key: 'q1', attention: { kind: 'question', at: now - 9000 } },
  ].sort(compareAttention);
  assert.deepEqual(rows.map((r) => r.key), ['q1', 'p2', 'p1', 'l1', 'e1']);
}

// ---- 2. Isolated HTTP integration test for /api/home, /api/state, and dismiss ----
async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'baton-attn-'));
let child = null;
try {
  const home = path.join(tmp, 'home');
  const app = path.join(tmp, 'app');
  const proj = path.join(home, 'workspace', 'demo');
  await fs.mkdir(proj, { recursive: true });
  await fs.mkdir(app, { recursive: true });
  for (const d of ['server', 'public']) await fs.cp(path.join(ROOT, d), path.join(app, d), { recursive: true });
  await fs.copyFile(path.join(ROOT, 'package.json'), path.join(app, 'package.json'));
  await fs.symlink(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'), 'junction');

  // Seed synthetic Codex session files
  const codexDir = path.join(home, '.codex', 'sessions', '2026', '11', '30');
  await fs.mkdir(codexDir, { recursive: true });
  const now = Date.now();
  const seedSession = async (id, prompt, mtimeMs = now, extraMeta = {}, { metaOnlyAt = null } = {}) => {
    const file = path.join(codexDir, `rollout-2026-11-30T10-00-00-${id}.jsonl`);
    const ts = new Date(mtimeMs).toISOString();
    const lines = [
      JSON.stringify({ timestamp: new Date(mtimeMs - 1000).toISOString(), type: 'session_meta', payload: { id, cwd: proj, timestamp: new Date(mtimeMs - 1000).toISOString(), ...extraMeta } }),
      JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'user_message', message: prompt } }),
      JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'agent_message', message: 'Working on it.' } }),
      // bookkeeping only (token counts): the file changes but the conversation doesn't
      ...(metaOnlyAt ? [JSON.stringify({ timestamp: new Date(metaOnlyAt).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: null } })] : []),
    ];
    await fs.writeFile(file, lines.join('\n') + '\n');
    const sec = mtimeMs / 1000;
    await fs.utimes(file, sec, sec);
  };

  await seedSession('s-ask', 'Ask question session', now - 4000);
  await seedSession('s-perm', 'Permission blocked session', now - 3000);
  await seedSession('s-limit', 'Limit hit session', now - 2000);
  await seedSession('s-err', 'Error session', now - 1000);
  await seedSession('s-hidden', 'Hidden error session', now - 1000);
  await seedSession('s-normal', 'Normal recent session', now - 500);
  await seedSession('s-stale', 'Continued outside session', now + 20_000);
  await seedSession('s-meta', 'Bookkeeping-only update session', now - 1500, {}, { metaOnlyAt: now + 20_000 });
  await seedSession('s-seen', 'Already opened error session', now - 1200);
  await seedSession('s-auto', 'External script session', now - 400, { source: 'exec' });

  // Seed Baton DB records directly inside isolated app copy
  const env = { ...process.env, HOME: home, USERPROFILE: home, BATON_NO_SHELL_ENV: '1', BATON_HOST: '127.0.0.1' };
  for (const k of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'BATON_ALLOWED_LOGINS']) delete env[k];

  const seedScript = `
    import * as store from './server/store.js';
    store.setKV('baton_codex_ids', ['s-ask', 's-perm', 's-limit', 's-err', 's-hidden', 's-normal', 's-stale', 's-meta', 's-seen']);
    store.setPendingAsk('codex:s-ask', { requestId: 'req-1', questions: [{ question: 'Use SQLite or Postgres?' }] });
    store.setRunOutcome('codex:s-perm', { kind: 'denied', denied: ['Bash'], deniedDetails: [{ tool: 'Bash', summary: 'git push', reason: 'Protected branch' }], perm: 'full' });
    store.setRunOutcome('codex:s-limit', { kind: 'limited', error: 'Quota exceeded' });
    store.setRunOutcome('codex:s-err', { kind: 'error', error: 'Process exited 1' });
    store.setRunOutcome('codex:s-hidden', { kind: 'error', error: 'Should stay hidden' });
    store.patchSessionMeta('codex:s-hidden', { hidden: true });
    store.setRunOutcome('codex:s-stale', { kind: 'error', error: 'Old error' });
    store.setRunOutcome('codex:s-meta', { kind: 'error', error: 'Still unresolved' });
    store.setRunOutcome('codex:s-seen', { kind: 'error', error: 'Seen already' });
    store.patchSessionMeta('codex:s-seen', { last_seen: Date.now() + 60_000 });
  `;
  await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', seedScript], { cwd: app, env, stdio: 'inherit' });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`seed exited ${code}`))));
    p.on('error', reject);
  });

  const port = await freePort();
  let log = '';
  child = spawn(process.execPath, ['--no-warnings', 'server/index.js'], {
    cwd: app,
    env: { ...env, BATON_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 40 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 150));
    try { ready = (await fetch(`${base}/api/state`)).ok; } catch { /* booting */ }
  }
  assert.ok(ready, `isolated server failed to boot:\n${log.slice(-1000)}`);

  const st1 = await (await fetch(`${base}/api/state`)).json();
  assert.equal(st1.attention.count, 5, `expected 5 attention sessions, got ${st1.attention.count}`);

  const home1 = await (await fetch(`${base}/api/home`)).json();
  assert.deepEqual(
    home1.attention.map((s) => `${s.id}:${s.attention.kind}`),
    ['s-ask:question', 's-perm:permission', 's-limit:limit', 's-meta:error', 's-err:error'],
    'home.attention must be ordered by priority and exclude hidden/stale/already-seen sessions',
  );
  assert.equal(home1.attentionSig, st1.attention.sig, 'badge and Home list describe the same items');
  assert.equal(home1.attention[0].attention.detail, 'Use SQLite or Postgres?');
  assert.equal(home1.attention[1].attention.detail, 'Bash: git push');
  assert.equal(home1.attention[1].attention.fullBlocked, true);
  const permDetail = await (await fetch(`${base}/api/sessions/codex/s-perm?seen=0`)).json();
  assert.equal(permDetail.outcome?.perm, 'full');
  assert.equal(permDetail.outcome?.deniedDetails?.[0]?.summary, 'git push');
  assert.equal(permDetail.outcome?.deniedDetails?.[0]?.reason, 'Protected branch');

  // Attention sessions must not duplicate in home.live or home.recent
  const attnKeys = new Set(home1.attention.map((s) => s.key));
  assert.equal(home1.live.some((s) => attnKeys.has(s.key)), false, 'attention sessions should not duplicate in live');
  assert.equal(home1.recent.some((s) => attnKeys.has(s.key)), false, 'attention sessions should not duplicate in recent');
  assert.ok(home1.recent.some((s) => s.id === 's-normal'), 'normal session remains in recent');
  assert.ok(home1.recent.some((s) => s.id === 's-stale'), 'expired stale session moves back to recent');

  // Dismiss ask + permission outcome -> immediately reflected in /api/home and /api/state
  assert.equal((await fetch(`${base}/api/sessions/codex/s-ask/ask?requestId=req-1`, { method: 'DELETE', headers: { 'content-type': 'application/json' } })).status, 200);
  assert.equal((await fetch(`${base}/api/sessions/codex/s-perm/outcome`, { method: 'DELETE', headers: { 'content-type': 'application/json' } })).status, 200);

  const st2 = await (await fetch(`${base}/api/state`)).json();
  assert.equal(st2.attention.count, 3, 'attention count drops immediately after dismiss');
  assert.notEqual(st2.attention.sig, st1.attention.sig, 'signature changes so an open Home redraws');

  const home2 = await (await fetch(`${base}/api/home`)).json();
  assert.deepEqual(home2.attention.map((s) => s.id), ['s-limit', 's-meta', 's-err']);
  assert.equal(home2.attentionSig, st2.attention.sig);

  // A bookkeeping-only update must not delete the card when the chat is opened
  const metaDetail = await (await fetch(`${base}/api/sessions/codex/s-meta?seen=0`)).json();
  assert.equal(metaDetail.outcome?.kind, 'error', 'metadata-only update keeps the outcome card');

  // Stale session's outcome was also expired cleanly on GET /api/sessions/codex/s-stale
  const staleDetail = await (await fetch(`${base}/api/sessions/codex/s-stale`)).json();
  assert.equal(staleDetail.outcome, null, 'stale outcome must be cleared');

  console.log('attention-check: ok');
} finally {
  if (child) {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
}
