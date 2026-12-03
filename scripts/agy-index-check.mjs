// Regression tests for Antigravity (agy) session indexing under concurrent runs and stale caches.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { selfIsolate } from './lib-test-home.mjs';

selfIsolate(import.meta.url);

const { listAgy, parseAgyTime } = await import('../server/sources/agy.js');
const { setKV } = await import('../server/store.js');

const varint = (n) => {
  const b = [];
  let v = BigInt(n);
  do {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    b.push(v > 0n ? (byte | 0x80) : byte);
  } while (v > 0n);
  return Buffer.from(b);
};
const ldField = (num, data) => {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  return Buffer.concat([varint(num * 8 + 2), varint(buf.length), buf]);
};
const viField = (num, val) => Buffer.concat([varint(num * 8), varint(val)]);
const metaWithSec = (sec) => ldField(1, viField(1, sec));
const userStepPayload = (text) => ldField(19, ldField(2, text));
const trajMetaWithCwd = (cwd) => ldField(1, ldField(1, pathToFileURL(cwd).href));

// 1. parseAgyTime rejects Go zero-time and Unix epoch, accepts valid strings and ns/ms/s numbers.
assert.equal(parseAgyTime('0001-01-01 00:00:00+00:00'), null);
assert.equal(parseAgyTime('0001-01-01T00:00:00+09:00'), null);
assert.equal(parseAgyTime('1970-01-01 00:00:00+00:00'), null);
assert.equal(parseAgyTime('1970-01-01T00:00:00-08:00'), null);
assert.equal(parseAgyTime(0), null);
assert.equal(parseAgyTime(-62135596800000), null);
assert.equal(parseAgyTime(''), null);
assert.equal(parseAgyTime(null), null);
assert.equal(parseAgyTime('2026-12-03 04:37:13.539593358+00:00'), Date.parse('2026-12-03T04:37:13.539Z'));
assert.equal(parseAgyTime(1796271659749585100), 1796271659749);
assert.equal(parseAgyTime(1796271659749), 1796271659749);
assert.equal(parseAgyTime(1796271659), 1796271659000);
assert.equal(parseAgyTime(1796271659749585), 1796271659749, 'microseconds are not mistaken for nanoseconds');

const agyRoot = path.join(os.homedir(), '.gemini', 'antigravity-cli');
const convDir = path.join(agyRoot, 'conversations');
await fs.mkdir(convDir, { recursive: true });
const projDir = path.join(os.homedir(), 'workspace', 'demo-proj');
await fs.mkdir(projDir, { recursive: true });

function makeConvDb(id, { steps = [], cwd = null, hasParent = false, trajBlob = null } = {}) {
  const file = path.join(convDir, `${id}.db`);
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB, metadata BLOB);
    CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
    CREATE TABLE parent_references (parent_id TEXT);
  `);
  const ins = db.prepare('INSERT INTO steps (idx, step_type, step_payload, metadata) VALUES (?, ?, ?, ?)');
  steps.forEach((s, idx) => ins.run(idx, s.type, s.payload || null, s.sec ? metaWithSec(s.sec) : null));
  const blob = trajBlob || (cwd ? trajMetaWithCwd(cwd) : null);
  if (blob) db.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)").run(blob);
  if (hasParent) db.prepare('INSERT INTO parent_references (parent_id) VALUES (?)').run('parent-conv');
  db.close();
  return file;
}

const summaryPath = path.join(agyRoot, 'conversation_summaries.db');
const sumDb = new DatabaseSync(summaryPath);
sumDb.exec(`
  CREATE TABLE conversation_summaries (
    conversation_id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    preview TEXT NOT NULL DEFAULT '',
    step_count INTEGER NOT NULL DEFAULT 0,
    last_modified_time TEXT NOT NULL,
    workspace_uris TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    agent_name TEXT NOT NULL DEFAULT '',
    nesting_depth INTEGER NOT NULL DEFAULT 0,
    parent_conversation_id TEXT NOT NULL DEFAULT '',
    last_user_input_time TEXT NOT NULL,
    not_fully_idle INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE conversations_fts (
    conversation_id TEXT,
    last_modified_time INTEGER,
    step_count INTEGER,
    last_step_created_at INTEGER,
    title TEXT
  );
`);

const insSum = sumDb.prepare(`
  INSERT INTO conversation_summaries
    (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source, agent_name, nesting_depth, parent_conversation_id, last_user_input_time, not_fully_idle)
  VALUES (?, ?, ?, ?, ?, ?, ?, '', '', 0, '', ?, 0)
`);
const insFts = sumDb.prepare('INSERT INTO conversations_fts (conversation_id, last_modified_time, step_count, last_step_created_at, title) VALUES (?, ?, ?, ?, ?)');

const wsJson = JSON.stringify([pathToFileURL(projDir).href]);
const ZERO_TIME = '0001-01-01 00:00:00+00:00';
const T_OLD = Math.floor(Date.parse('2026-11-10T01:00:00Z') / 1000);
const T_TURN1 = Math.floor(Date.parse('2026-12-03T03:00:00Z') / 1000);
const T_TURN2 = Math.floor(Date.parse('2026-12-03T04:25:00Z') / 1000);
const T_FTS_MS = Date.parse('2026-12-03T04:21:36.280Z');
const T_FTS_NS = BigInt(T_FTS_MS) * 1000000n;
const T_LIVE_FIRST = Math.floor(Date.parse('2026-12-03T05:13:44Z') / 1000);
const T_LIVE_LAST = Math.floor(Date.parse('2026-12-03T05:18:15Z') / 1000);

// Case A: Concurrent agy stub (0001-01-01, 0 steps, empty preview), with FTS holding real ns timestamp & steps.
makeConvDb('zero-with-fts', {
  cwd: projDir,
  steps: [
    { type: 14, payload: userStepPayload('이슈 185 검토 요청'), sec: Math.floor(T_FTS_MS / 1000) - 90 },
    { type: 15, sec: Math.floor(T_FTS_MS / 1000) },
  ],
});
insSum.run('zero-with-fts', '', '', 0, ZERO_TIME, wsJson, 'CASCADE_RUN_STATUS_IDLE', ZERO_TIME);
insFts.run('zero-with-fts', T_FTS_NS, 32, T_FTS_NS, '이슈 185 검토 요청');
insFts.run('zero-with-fts', 0, 0, 0, ''); // second chunk with 0s, just like real agy FTS

// Case B: Running first-turn stub (0001-01-01, 0 steps, empty preview, NOT in FTS yet).
makeConvDb('zero-no-fts', {
  cwd: projDir,
  steps: [
    { type: 14, payload: userStepPayload('세션이 왜 안 보이지?'), sec: T_LIVE_FIRST },
    { type: 15, sec: T_LIVE_LAST },
  ],
});
insSum.run('zero-no-fts', '', '', 0, ZERO_TIME, wsJson, 'CASCADE_RUN_STATUS_RUNNING', ZERO_TIME);

// Case C: Multi-turn session whose summary rolled back to Turn 1, while transcript DB already has Turn 2.
makeConvDb('stale-summary', {
  cwd: projDir,
  steps: [
    { type: 14, payload: userStepPayload('첫 턴'), sec: T_TURN1 },
    { type: 15, sec: T_TURN1 + 10 },
    { type: 14, payload: userStepPayload('둘째 턴'), sec: T_TURN2 - 30 },
    { type: 15, sec: T_TURN2 },
  ],
});
insSum.run('stale-summary', '', '첫 턴', 2, '2026-12-03 03:00:10+00:00', wsJson, 'CASCADE_RUN_STATUS_IDLE', '2026-12-03 03:00:00+00:00');

// Case D: Old session whose .db file mtime was recently touched (simulating agy startup checkpoint).
// Its updated timestamp must stay at T_OLD, NOT jump to Date.now().
const oldFile = makeConvDb('touched-old', {
  cwd: projDir,
  steps: [
    { type: 14, payload: userStepPayload('한 달 전 작업'), sec: T_OLD },
    { type: 15, sec: T_OLD + 5 },
  ],
});
insSum.run('touched-old', '', '한 달 전 작업', 2, '2026-11-10 01:00:05+00:00', wsJson, 'CASCADE_RUN_STATUS_IDLE', '2026-11-10 01:00:00+00:00');
const futureTouch = new Date('2026-12-03T05:08:45Z');
await fs.utimes(oldFile, futureTouch, futureTouch);

// Case E: Malformed workspace URI in one row must not crash listAgy() or drop other rows.
makeConvDb('bad-uri', {
  cwd: projDir,
  steps: [{ type: 14, payload: userStepPayload('깨진 URI 테스트'), sec: T_OLD + 100 }],
});
insSum.run('bad-uri', '', '깨진 URI 테스트', 1, '2026-11-10 01:01:40+00:00', JSON.stringify(['file://%ZZinvalid']), 'CASCADE_RUN_STATUS_IDLE', '2026-11-10 01:01:40+00:00');

// Case F: Orphan .db file completely missing from conversation_summaries (e.g. dropped during reconciliation).
makeConvDb('orphan-session', {
  cwd: projDir,
  steps: [
    { type: 14, payload: userStepPayload('요약 DB에서 누락된 세션'), sec: T_TURN2 + 60 },
    { type: 15, sec: T_TURN2 + 90 },
  ],
});

// Case G: Empty non-Baton orphan stub should be ignored.
makeConvDb('empty-orphan', { steps: [] });

// Case K: Top-level session (summary nesting_depth 0) whose transcript has parent_references (resumed/forked)
// and whose file mtime was touched. It must stay top-level, and keep agy's own step_count (2) instead of
// flipping to COUNT(*) (3) just because this call inspected the file.
const T_MID = Math.floor(Date.parse('2026-11-20T01:00:00Z') / 1000);
const forkFile = makeConvDb('top-with-parent', {
  cwd: projDir,
  hasParent: true,
  steps: [
    { type: 14, payload: userStepPayload('이어서 작업'), sec: T_MID },
    { type: 15, sec: T_MID + 5 },
    { type: 15, sec: T_MID + 10 },
  ],
});
insSum.run('top-with-parent', '', '이어서 작업', 2, '2026-11-20 01:00:10+00:00', wsJson, 'CASCADE_RUN_STATUS_IDLE', '2026-11-20 01:00:00+00:00');
await fs.utimes(forkFile, futureTouch, futureTouch);

// Case L: trajectory_metadata_blob field 1.1 holds a non-URI string; it must not become the cwd.
makeConvDb('junk-cwd', {
  trajBlob: ldField(1, Buffer.concat([ldField(1, '8f1c2d3e-not-a-path'), ldField(2, pathToFileURL(projDir).href)])),
  steps: [{ type: 14, payload: userStepPayload('폴더 칸에 잡음'), sec: T_MID + 20 }],
});
insSum.run('junk-cwd', '', '폴더 칸에 잡음', 1, '2026-11-20 01:00:20+00:00', '[]', 'CASCADE_RUN_STATUS_IDLE', '2026-11-20 01:00:20+00:00');
makeConvDb('junk-cwd-only', {
  trajBlob: ldField(1, ldField(1, 'gemini-model-name')),
  steps: [{ type: 14, payload: userStepPayload('폴더 없음'), sec: T_MID + 30 }],
});
insSum.run('junk-cwd-only', '', '폴더 없음', 1, '2026-11-20 01:00:30+00:00', '[]', 'CASCADE_RUN_STATUS_IDLE', '2026-11-20 01:00:30+00:00');

// Case M: Stub recovered from FTS with several titled chunks: the newest chunk's title wins, not MAX(title).
makeConvDb('multi-title', { cwd: projDir, steps: [{ type: 15, sec: T_MID + 40 }] });
insSum.run('multi-title', '', '', 0, ZERO_TIME, wsJson, 'CASCADE_RUN_STATUS_IDLE', ZERO_TIME);
insFts.run('multi-title', BigInt(T_MID + 40) * 1000000000n, 5, BigInt(T_MID + 40) * 1000000000n, 'Add tests');
insFts.run('multi-title', BigInt(T_MID) * 1000000000n, 3, BigInt(T_MID) * 1000000000n, '이전 제목');

// Case N: A real (non-stub) RUNNING row stays busy; the stale RUNNING stub (Case B) does not.
makeConvDb('running-real', { cwd: projDir, steps: [{ type: 14, payload: userStepPayload('실행 중'), sec: T_MID + 50 }] });
insSum.run('running-real', '', '실행 중', 1, '2026-11-20 01:00:50+00:00', wsJson, 'CASCADE_RUN_STATUS_RUNNING', '2026-11-20 01:00:50+00:00');

sumDb.close();

let rows = await listAgy();
const byId = new Map(rows.map((r) => [r.id, r]));

// Verify Case A (FTS recovery + no RangeError on int64 ns)
const a = byId.get('zero-with-fts');
assert(a, 'zero-with-fts must be listed');
assert.equal(a.updated, T_FTS_MS);
assert.equal(a.steps, 32);
assert.equal(a.title, '이슈 185 검토 요청');
assert.equal(a.cwd, projDir);
assert.equal(a.automated, true);
assert.equal(a.background, true);
assert.equal(a.created, (Math.floor(T_FTS_MS / 1000) - 90) * 1000, 'created comes from the first transcript step, not the FTS update time');

// Verify Case B (transcript DB fallback when FTS has no row yet)
const b = byId.get('zero-no-fts');
assert(b, 'zero-no-fts must be listed');
assert.equal(b.updated, T_LIVE_LAST * 1000);
assert.equal(b.created, T_LIVE_FIRST * 1000);
assert.equal(b.steps, 2);
assert.equal(b.title, '세션이 왜 안 보이지?');
assert.equal(b.busy, false, 'a zero-time stub with no WAL activity is not trusted as running');

// Verify Case C (stale summary upgraded from newer transcript DB)
const c = byId.get('stale-summary');
assert(c, 'stale-summary must be listed');
assert.equal(c.updated, T_TURN2 * 1000);
assert.equal(c.steps, 4);

// Verify Case D (touched old .db keeps its real timestamp)
const d = byId.get('touched-old');
assert(d, 'touched-old must be listed');
assert.equal(d.updated, (T_OLD + 5) * 1000);

// Verify Case E (bad URI recovers cwd from trajectory_metadata_blob without crashing)
const e = byId.get('bad-uri');
assert(e, 'bad-uri must be listed');
assert.equal(e.cwd, projDir);

// Verify Case F & G (orphan discovery + empty orphan filtering)
const f = byId.get('orphan-session');
assert(f, 'orphan-session missing from conversation_summaries must still be listed');
assert.equal(f.cwd, projDir);
assert.equal(f.title, '요약 DB에서 누락된 세션');
assert.equal(f.steps, 2);
assert.equal(f.updated, (T_TURN2 + 90) * 1000);
assert.equal(byId.has('empty-orphan'), false, 'empty non-Baton orphan must be excluded');

// Verify Case K-N
const k = byId.get('top-with-parent');
assert.equal(k.sub, false, 'summary says top-level; parent_references must not override it');
assert.equal(k.steps, 2, "agy's step_count is kept when the summary is not behind the transcript");
assert.equal(byId.get('junk-cwd').cwd, projDir, 'non-URI field 1.1 is skipped, field 1.2 file URI is used');
assert.equal(byId.get('junk-cwd-only').cwd, null, 'a non-path string never becomes the cwd');
assert.equal(byId.get('multi-title').title, 'Add tests');
assert.equal(byId.get('running-real').busy, true);

// Verify sorting order puts recent recovered sessions above touched-old.
rows.sort((x, y) => (y.updated || 0) - (x.updated || 0));
assert.equal(rows[0].id, 'zero-no-fts');
assert.equal(rows[1].id, 'orphan-session');
assert.equal(rows[2].id, 'stale-summary');
assert.equal(rows[3].id, 'zero-with-fts');
assert.equal(rows[rows.length - 1].id, 'touched-old');

// Case H: Registering baton_agy_ids immediately clears automated/background even without touching summary DB.
setKV('baton_agy_ids', ['zero-with-fts', 'orphan-session']);
rows = await listAgy();
const byIdAfter = new Map(rows.map((r) => [r.id, r]));
assert.equal(byIdAfter.get('zero-with-fts').automated, false);
assert.equal(byIdAfter.get('zero-with-fts').background, false);
assert.equal(byIdAfter.get('orphan-session').automated, false);
assert.equal(byIdAfter.get('orphan-session').background, false);

// Case I: Missing conversation_summaries.db still discovers conversation .db files.
await fs.rm(summaryPath);
rows = await listAgy();
assert(rows.some((r) => r.id === 'zero-no-fts'), 'sessions still discovered if summary DB is absent');

// Case J: Cross-source baton_*_ids cache-hit refresh (Codex, Claude, OpenCode).
const { listCodex } = await import('../server/sources/codex.js');
const { listClaude } = await import('../server/sources/claude.js');
const { listOpencode, OPENCODE_DB } = await import('../server/sources/opencode.js');

const codexFile = path.join(os.homedir(), '.codex', 'sessions', '2026', '12', '03', 'rollout-cx-1.jsonl');
await fs.mkdir(path.dirname(codexFile), { recursive: true });
await fs.writeFile(codexFile, [
  JSON.stringify({ type: 'session_meta', timestamp: '2026-12-03T04:00:00Z', payload: { id: 'cx-1', cwd: projDir, source: 'exec' } }),
  JSON.stringify({ type: 'event_msg', timestamp: '2026-12-03T04:00:01Z', payload: { type: 'user_message', message: 'hello codex' } }),
].join('\n') + '\n');
let cx = (await listCodex()).find((s) => s.id === 'cx-1');
assert.equal(cx.automated, true);
assert.equal(cx.background, true);
setKV('baton_codex_ids', ['cx-1']);
cx = (await listCodex()).find((s) => s.id === 'cx-1');
assert.equal(cx.automated, false);
assert.equal(cx.background, false);

const claudeFile = path.join(os.homedir(), '.claude', 'projects', 'demo', 'cl-1.jsonl');
await fs.mkdir(path.dirname(claudeFile), { recursive: true });
await fs.writeFile(claudeFile, [
  JSON.stringify({ type: 'user', cwd: projDir, entrypoint: 'sdk-cli', isSidechain: false, timestamp: '2026-12-03T04:00:00Z', message: { content: 'hello claude' } }),
  JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: '2026-12-03T04:00:01Z', message: { content: [{ type: 'text', text: 'hi' }] } }),
].join('\n') + '\n');
let cl = (await listClaude()).find((s) => s.id === 'cl-1');
assert.equal(cl.automated, true);
assert.equal(cl.background, true);
setKV('baton_claude_ids', ['cl-1']);
cl = (await listClaude()).find((s) => s.id === 'cl-1');
assert.equal(cl.automated, false);
assert.equal(cl.background, false);

await fs.mkdir(path.dirname(OPENCODE_DB), { recursive: true });
const ocDb = new DatabaseSync(OPENCODE_DB);
ocDb.exec(`
  CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, time_busy INTEGER, time_idle INTEGER);
  CREATE TABLE session_message (session_id TEXT, seq INTEGER, type TEXT, data TEXT);
`);
ocDb.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL)').run('oc-1', 'parent-oc', projDir, 'hello oc', 1796271600000, 1796271601000);
ocDb.prepare('INSERT INTO session_message VALUES (?, 0, ?, ?)').run('oc-1', 'user', JSON.stringify({ text: 'hello oc' }));
ocDb.close();
let oc = (await listOpencode()).find((s) => s.id === 'oc-1');
assert.equal(oc.automated, true);
setKV('baton_opencode_ids', ['oc-1']);
oc = (await listOpencode()).find((s) => s.id === 'oc-1');
assert.equal(oc.automated, false);

console.log('PASS: agy zero-time/FTS/transcript recovery, orphan discovery, bad-URI guard, touched-file stability, and cross-CLI baton_*_ids cache refresh');
