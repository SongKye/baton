// Persistent state for Baton (pins, hides, project metadata, push subscriptions, settings).
// Uses node:sqlite (built into Node 22.5+).
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { DATA_DIR } from './util.js';
import { PERMS, PERM_UI_MODES, isValidPerm } from './permissions.js';

export const db = new DatabaseSync(path.join(DATA_DIR, 'baton.db'));
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS session_meta (
  key TEXT PRIMARY KEY,           -- "<tool>:<id>"
  pinned INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  title TEXT,                     -- user override
  last_seen INTEGER               -- last time opened in Baton
);
CREATE TABLE IF NOT EXISTS project_meta (
  id TEXT PRIMARY KEY,            -- project root path
  name TEXT,                      -- user override
  status TEXT NOT NULL DEFAULT 'active',  -- active | paused | done | archived
  pinned INTEGER NOT NULL DEFAULT 0,
  snooze_until INTEGER,
  last_nudged INTEGER,
  note TEXT
);
CREATE TABLE IF NOT EXISTS briefs (
  project TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  created INTEGER NOT NULL,
  json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,             -- run_done | run_error | nudge
  title TEXT NOT NULL,
  body TEXT,
  url TEXT,
  read INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS run_outcome (
  key TEXT PRIMARY KEY,           -- "<tool>:<id>"
  kind TEXT NOT NULL,             -- limited | denied | error
  error TEXT,
  denied TEXT,                    -- JSON array of blocked tools
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pending_ask (
  key TEXT PRIMARY KEY,           -- "<tool>:<id>"
  request_id TEXT NOT NULL,
  questions TEXT NOT NULL,        -- JSON array of normalized questions from MCP ask_user
  at INTEGER NOT NULL
);
`);

const q = (sql) => db.prepare(sql);
// migrations
try { db.exec('ALTER TABLE session_meta ADD COLUMN notify INTEGER NOT NULL DEFAULT 0'); } catch { /* exists */ }
try { db.exec('ALTER TABLE session_meta ADD COLUMN cwd_override TEXT'); } catch { /* exists */ }
try { db.exec('ALTER TABLE session_meta ADD COLUMN ask_mcp_at INTEGER'); } catch { /* exists */ }
try { db.exec('ALTER TABLE session_meta ADD COLUMN last_perm TEXT'); } catch { /* exists */ }
try { db.exec('ALTER TABLE project_meta ADD COLUMN muted INTEGER NOT NULL DEFAULT 0'); } catch { /* exists */ }
try { db.exec('ALTER TABLE project_meta ADD COLUMN memory_off INTEGER NOT NULL DEFAULT 0'); } catch { /* exists */ }
try { db.exec('ALTER TABLE events ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0'); } catch { /* exists */ } // inbox only, no pop-up
try { db.exec('ALTER TABLE run_outcome ADD COLUMN perm TEXT'); } catch { /* exists */ }
try { db.exec('ALTER TABLE run_outcome ADD COLUMN denied_details TEXT'); } catch { /* exists */ }
// Notifications are on for every session by default now: session_meta.notify -1 = muted, 0 = default.
// The old opt-in values (1 = next time only, 2 = every time) mean "on", which is the default.
if (!getKVRaw('notify_v2')) { db.exec('UPDATE session_meta SET notify = 0 WHERE notify > 0'); db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('notify_v2', 'true')").run(); }
function getKVRaw(k) { return db.prepare('SELECT v FROM kv WHERE k = ?').get(k); }

// ---------- kv / settings ----------
const DEFAULT_SETTINGS = {
  lang: 'en',                   // UI language: 'en' (default) or 'ko'
  setupDone: false,             // onboarding finished or skipped
  sharedMemory: true,
  memoryTool: 'claude',
  memoryModel: 'haiku',
  defaultPerm: 'auto',
  permUiMode: 'simple',         // 'simple' (vibe coder 3-level) or 'developer' (CLI-native options + config status)
  toolPerms: {},                // optional per-CLI default permission overrides (e.g. { codex: 'sandbox-offline' })
  notifyOnRunDone: true,
  updateCheck: false,           // reserved for compatibility; new-version alerts cannot be enabled
  workspaceRoots: ['~/workspace'],
  defaultCwd: '',
  terminalAck: false,           // the user confirmed the web terminal's warning once (#164)
};

export function getKV(k, fallback = null) {
  const row = q('SELECT v FROM kv WHERE k = ?').get(k);
  if (!row) return fallback;
  try { return JSON.parse(row.v); } catch { return fallback; }
}
export function setKV(k, v) {
  q('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
}
export function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(getKV('settings', {}) || {}), updateCheck: false };
}
export function updateSettings(patch) {
  const next = { ...getSettings() };
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in DEFAULT_SETTINGS)) continue;
    if (k === 'defaultPerm') {
      if (typeof v === 'string' && PERMS.includes(v)) next.defaultPerm = v;
      continue;
    }
    if (k === 'permUiMode') {
      if (typeof v === 'string' && PERM_UI_MODES.includes(v)) next.permUiMode = v;
      continue;
    }
    if (k === 'toolPerms') {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const clean = {};
        for (const [tool, perm] of Object.entries(v)) {
          if (typeof perm === 'string' && perm && isValidPerm(tool, perm)) clean[tool] = perm;
        }
        next.toolPerms = clean;
      }
      continue;
    }
    if (typeof v === typeof DEFAULT_SETTINGS[k]) next[k] = v;
  }
  next.updateCheck = false; // Ignore attempts to re-enable alerts from older clients.
  setKV('settings', next);
  return next;
}

// ---------- session meta ----------
export function allSessionMeta() {
  const map = new Map();
  for (const r of q('SELECT * FROM session_meta').all()) map.set(r.key, r);
  return map;
}
export function getSessionMeta(key) {
  return q('SELECT * FROM session_meta WHERE key = ?').get(key) || null;
}
/** Name to show for a session: the user's rename in Baton wins over the title the CLI gave it. */
export function sessionTitle(key, fallback) {
  return getSessionMeta(key)?.title || fallback;
}
/** Same patch for many sessions in one transaction (bulk hide from the list or the cleanup page). */
export function patchSessionMetaMany(keys, patch) {
  db.exec('BEGIN');
  try { for (const key of keys) patchSessionMeta(key, patch); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}
export function patchSessionMeta(key, patch) {
  const cur = q('SELECT * FROM session_meta WHERE key = ?').get(key) || { key, pinned: 0, hidden: 0, title: null, last_seen: null, notify: 0, cwd_override: null, ask_mcp_at: null, last_perm: null };
  const next = { ...cur, ...patch };
  q(`INSERT INTO session_meta (key, pinned, hidden, title, last_seen, notify, cwd_override, ask_mcp_at, last_perm) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET pinned=excluded.pinned, hidden=excluded.hidden, title=excluded.title, last_seen=excluded.last_seen, notify=excluded.notify, cwd_override=excluded.cwd_override, ask_mcp_at=excluded.ask_mcp_at, last_perm=excluded.last_perm`)
    .run(key, next.pinned ? 1 : 0, next.hidden ? 1 : 0, next.title ?? null, next.last_seen ?? null, Number(next.notify) || 0, next.cwd_override ?? null, next.ask_mcp_at ?? null, next.last_perm ?? null);
  return next;
}

// ---------- how the last run of a session ended (so the chat can keep showing it) ----------
function parseRunOutcomeRow(r) {
  let denied = [];
  let deniedDetails = [];
  try { denied = JSON.parse(r.denied || '[]'); } catch { /* keep empty */ }
  try {
    const parsed = JSON.parse(r.denied_details || '[]');
    if (Array.isArray(parsed)) deniedDetails = parsed;
  } catch { /* keep empty */ }
  return { kind: r.kind, error: r.error || null, denied, deniedDetails, perm: r.perm || null, at: r.at };
}
export function allRunOutcomes() {
  const map = new Map();
  for (const r of q('SELECT * FROM run_outcome').all()) map.set(r.key, parseRunOutcomeRow(r));
  return map;
}
export function getRunOutcome(key) {
  const r = q('SELECT * FROM run_outcome WHERE key = ?').get(key);
  return r ? parseRunOutcomeRow(r) : null;
}
export function setRunOutcome(key, { kind, error = null, denied = [], deniedDetails = [], perm = null }) {
  q('INSERT OR REPLACE INTO run_outcome (key, kind, error, denied, denied_details, perm, at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    key,
    kind,
    error,
    JSON.stringify(denied || []),
    JSON.stringify(deniedDetails || []),
    perm || null,
    Date.now(),
  );
}
export function clearRunOutcome(key) { q('DELETE FROM run_outcome WHERE key = ?').run(key); }

// ---------- pending structured questions from non-blocking MCP ask_user (until user replies or dismisses) ----------
function parsePendingAskRow(r) {
  try {
    const questions = JSON.parse(r.questions || '[]');
    if (!Array.isArray(questions) || !questions.length) return null;
    return { requestId: r.request_id, questions, at: r.at };
  } catch { return null; }
}
export function allPendingAsks() {
  const map = new Map();
  for (const r of q('SELECT * FROM pending_ask').all()) {
    const parsed = parsePendingAskRow(r);
    if (parsed) map.set(r.key, parsed);
  }
  return map;
}
export function getPendingAsk(key) {
  const r = q('SELECT * FROM pending_ask WHERE key = ?').get(key);
  return r ? parsePendingAskRow(r) : null;
}
export function setPendingAsk(key, { requestId, questions }) {
  q('INSERT OR REPLACE INTO pending_ask (key, request_id, questions, at) VALUES (?, ?, ?, ?)').run(key, String(requestId || ''), JSON.stringify(questions || []), Date.now());
}
export function clearPendingAsk(key, expectedRequestId = null) {
  if (expectedRequestId) {
    const cur = getPendingAsk(key);
    if (!cur) return { ok: true, cleared: false };
    if (cur.requestId !== expectedRequestId) return { ok: false, stale: true, currentRequestId: cur.requestId };
  }
  const r = q('DELETE FROM pending_ask WHERE key = ?').run(key);
  return { ok: true, cleared: (r?.changes || 0) > 0 };
}

// ---------- project meta ----------
export function allProjectMeta() {
  const map = new Map();
  for (const r of q('SELECT * FROM project_meta').all()) map.set(r.id, r);
  return map;
}
export function getProjectMeta(id) {
  return q('SELECT * FROM project_meta WHERE id = ?').get(id) || null;
}
export function patchProjectMeta(id, patch) {
  const cur = getProjectMeta(id) || { id, name: null, status: 'active', pinned: 0, snooze_until: null, last_nudged: null, note: null, muted: 0, memory_off: 0 };
  const next = { ...cur, ...patch };
  q(`INSERT INTO project_meta (id, name, status, pinned, snooze_until, last_nudged, note, muted, memory_off) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, status=excluded.status, pinned=excluded.pinned,
       snooze_until=excluded.snooze_until, last_nudged=excluded.last_nudged, note=excluded.note, muted=excluded.muted, memory_off=excluded.memory_off`)
    .run(id, next.name ?? null, next.status || 'active', next.pinned ? 1 : 0, next.snooze_until ?? null, next.last_nudged ?? null, next.note ?? null, next.muted ? 1 : 0, next.memory_off ? 1 : 0);
  return next;
}

// ---------- push subscriptions ----------
export function listPushSubs() {
  return q('SELECT json FROM push_subs').all().map((r) => JSON.parse(r.json));
}
export function addPushSub(sub) {
  q('INSERT INTO push_subs (endpoint, json, created) VALUES (?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET json=excluded.json')
    .run(sub.endpoint, JSON.stringify(sub), Date.now());
}
export function removePushSub(endpoint) {
  q('DELETE FROM push_subs WHERE endpoint = ?').run(endpoint);
}

// ---------- notification inbox ----------
export function addEvent(kind, title, body, url, { quiet = false } = {}) {
  q('INSERT INTO events (ts, kind, title, body, url, quiet) VALUES (?, ?, ?, ?, ?, ?)').run(Date.now(), kind, title, body || null, url || null, quiet ? 1 : 0);
  q('DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 200)').run();
}
export function listEvents(limit = 50) {
  return q('SELECT * FROM events ORDER BY id DESC LIMIT ?').all(limit);
}
export function markEventsRead() {
  q('UPDATE events SET read = 1 WHERE read = 0').run();
}
export function lastEventId() {
  return q('SELECT MAX(id) AS id FROM events').get().id || 0;
}
export function eventsAfter(id, limit = 10) {
  return q('SELECT * FROM events WHERE id > ? ORDER BY id ASC LIMIT ?').all(id, limit);
}
export function unreadCount() {
  return q('SELECT COUNT(*) AS n FROM events WHERE read = 0').get().n;
}

/** Sessions moved to another working folder in Baton: key -> folder. */
export function cwdOverrides() {
  const map = new Map();
  for (const r of q('SELECT key, cwd_override FROM session_meta WHERE cwd_override IS NOT NULL').all()) map.set(r.key, r.cwd_override);
  return map;
}

/** Should a "finished" / "asks you" ping go out for this session? On by default; muted per session or per project. */
export function notifyAllowed(key, { project, cwd } = {}) {
  if (getSettings().notifyOnRunDone === false) return false;
  if (key && (q('SELECT notify FROM session_meta WHERE key = ?').get(key)?.notify || 0) < 0) return false;
  for (const { id } of q('SELECT id FROM project_meta WHERE muted = 1').all()) {
    if (project === id || (cwd && (cwd === id || cwd.startsWith(id.endsWith('/') ? id : `${id}/`)))) return false;
  }
  return true;
}
