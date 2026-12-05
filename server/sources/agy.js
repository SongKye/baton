// Antigravity CLI (agy) conversations.
// Index: ~/.gemini/antigravity-cli/conversation_summaries.db (sqlite)
// Transcript: ~/.gemini/antigravity-cli/conversations/<id>.db -> table steps(step_payload protobuf)
// The protobuf schema is not public, so we decode the wire format generically and pick known field paths:
//   step_type 14 (user input):      field 19.2  -> user text
//   step_type 15 (agent response):  field 20.1  -> reply text, 20.3 -> thinking, 20.7.{2,3} -> tool call name/args
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, clip, oneLine, statSafe, cleanPrompt, eachJsonl } from '../util.js';
import { summarizeTool } from './common.js';
import { getKV } from '../store.js';
import { tr } from '../i18n.js';
import { isTempCwd } from '../projects.js';

const ROOT = path.join(HOME, '.gemini', 'antigravity-cli');
const SUMMARY_DB = path.join(ROOT, 'conversation_summaries.db');
const CONV_DIR = path.join(ROOT, 'conversations');
const HISTORY = path.join(ROOT, 'history.jsonl');

// Plan mode writes the plan into ~/.gemini/antigravity-cli/brain/<conversation>/*.md and the reply only
// links to it — a file:// link nobody can open from a phone. Baton shows those artifact files inline.
const BRAIN = path.join(ROOT, 'brain');
const ARTIFACT_MAX = 64 * 1024;
/** Absolute path if `p` (a path or file:// URL) is a markdown artifact inside agy's brain folder, else null. */
export function agyArtifactPath(p) {
  if (typeof p !== 'string' || !p) return null;
  let abs;
  try { abs = path.resolve(p.startsWith('file://') ? fileURLToPath(p) : p); } catch { return null; }
  return abs.startsWith(BRAIN + path.sep) && /\.md$/i.test(abs) ? abs : null;
}
/** Artifact paths named in a tool call's arguments (object or JSON string). */
export function agyArtifactsInArgs(args) {
  let a = args;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return []; } }
  if (!a || typeof a !== 'object') return [];
  return Object.values(a).map(agyArtifactPath).filter(Boolean);
}
/** Markdown block showing an artifact file's current contents, or '' if it can't be read. */
export function agyArtifactBlock(abs) {
  let body;
  try {
    const fd = fs.openSync(abs, 'r');
    try {
      const buf = Buffer.alloc(ARTIFACT_MAX + 1);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      body = buf.subarray(0, Math.min(n, ARTIFACT_MAX)).toString('utf8') + (n > ARTIFACT_MAX ? '\n\n…' : '');
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
  if (!body.trim()) return '';
  return `\n\n---\n\n**📋 ${path.basename(abs)}**\n\n${body.trim()}\n`;
}

// Conversations the user typed into interactively (headless `agy -p` runs never appear here).
let histCache = { stamp: '', ids: new Set() };
async function interactiveIds() {
  const st = await statSafe(HISTORY);
  if (!st) return new Set();
  const stamp = `${st.mtimeMs}:${st.size}`;
  if (stamp === histCache.stamp) return histCache.ids;
  const ids = new Set();
  await eachJsonl(HISTORY, (e) => { if (e.conversationId) ids.add(e.conversationId); });
  histCache = { stamp, ids };
  return ids;
}

// No busy_timeout on purpose: DatabaseSync is synchronous, so waiting on a lock agy holds would freeze the
// whole server (HTTP, SSE, runners). Fail fast instead; callers fall back to cached rows and retry next rebuild.
function openRO(file) {
  return new DatabaseSync(file, { readOnly: true });
}
const isLockError = (e) => /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(String(e?.message || e));

// Go's zero time.Time serializes as "0001-01-01 00:00:00+00:00" (-62135596800000 ms, truthy!),
// which sinks affected sessions to the very bottom of every list ("2027 years ago"). Reject anything
// before 2000-01-01 (covers Go zero-time and Unix epoch 0 regardless of timezone offset).
const MIN_VALID_TS = Date.UTC(2000, 0, 1);

export function parseAgyTime(s) {
  if (s == null || s === '') return null;
  if (typeof s === 'number') {
    if (!Number.isFinite(s) || s <= 0) return null;
    // ns (~1.8e18), µs (~1.8e15), ms (~1.8e12), s (~1.8e9)
    const ms = s > 1e17 ? Math.floor(s / 1e6) : s > 1e14 ? Math.floor(s / 1e3) : s > 1e11 ? Math.floor(s) : s > 1e8 ? Math.floor(s * 1000) : 0;
    return ms >= MIN_VALID_TS ? ms : null;
  }
  const str = String(s).trim();
  if (!str) return null;
  // "2026-10-24 12:02:20.526228752+00:00"
  const m = str.match(/^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(\.\d+)?(.*)$/);
  const ms = m
    ? Date.parse(`${m[1]}T${m[2]}${m[3] ? m[3].slice(0, 4) : ''}${m[4] && m[4] !== '' ? m[4] : 'Z'}`)
    : Date.parse(str);
  return Number.isFinite(ms) && ms >= MIN_VALID_TS ? ms : null;
}

/** Local path for a file: URI or absolute path; anything else (ids, titles, model names) is not a cwd. */
function uriToPath(u) {
  if (typeof u !== 'string' || !u) return null;
  if (u.startsWith('file:')) { try { return fileURLToPath(u); } catch { return null; } }
  return path.isAbsolute(u) ? u : null;
}

/**
 * Fallback index stored inside conversation_summaries.db (`conversations_fts`).
 * Concurrent `agy` processes can overwrite `conversation_summaries` back to an initial zero-time / 0-step stub
 * while `conversations_fts` still holds the real timestamp, step count and prompt.
 * Timestamps there are int64 nanoseconds (> Number.MAX_SAFE_INTEGER), so convert to ms in SQL.
 */
function readFtsSummaries(db) {
  const map = new Map();
  const toMs = (col) => `CASE WHEN typeof(${col}) NOT IN ('integer', 'real') THEN 0
      WHEN ${col} > 100000000000000000 THEN CAST(${col} / 1000000 AS INTEGER)
      WHEN ${col} > 100000000000000 THEN CAST(${col} / 1000 AS INTEGER)
      WHEN ${col} > 100000000000 THEN CAST(${col} AS INTEGER)
      WHEN ${col} > 100000000 THEN CAST(${col} * 1000 AS INTEGER)
      ELSE 0 END`;
  try {
    // One row per chunk (only the small columns). agy writes title/step_count/time on the first chunk and
    // zero-fills the rest, so the title comes from the newest chunk that has one, not from MAX(title).
    const rows = db.prepare(`SELECT conversation_id, ${toMs('last_modified_time')} AS lmt_ms,
        ${toMs('last_step_created_at')} AS lsc_ms, step_count, title FROM conversations_fts`).all();
    for (const r of rows) {
      if (!r.conversation_id) continue;
      const t = Math.max(parseAgyTime(r.lmt_ms) || 0, parseAgyTime(r.lsc_ms) || 0);
      let e = map.get(r.conversation_id);
      if (!e) map.set(r.conversation_id, e = { updated: null, steps: 0, title: '', titleTs: -1 });
      if (t && t > (e.updated || 0)) e.updated = t;
      e.steps = Math.max(e.steps, Number(r.step_count) || 0);
      if (r.title && t > e.titleTs) { e.title = cleanPrompt(r.title); e.titleTs = t; }
    }
  } catch { /* FTS table absent or older agy schema */ }
  return map;
}

let summaryCache = { stamp: '', rows: [] };

async function readSummaryRows() {
  const st = await statSafe(SUMMARY_DB);
  if (!st) {
    summaryCache = { stamp: '', rows: [] };
    return [];
  }
  const wal = await statSafe(SUMMARY_DB + '-wal');
  const walStamp = wal?.size > 0 ? `${wal.mtimeMs}:${wal.size}` : '';
  const stamp = `${st.mtimeMs}:${st.size}:${walStamp}`;
  if (stamp === summaryCache.stamp) return summaryCache.rows;
  let db;
  try { db = openRO(SUMMARY_DB); } catch { return summaryCache.rows; }
  const rows = [];
  try {
    const ftsById = readFtsSummaries(db);
    for (const r of db.prepare(`SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris,
        status, source, agent_name, nesting_depth, parent_conversation_id, last_user_input_time, not_fully_idle
        FROM conversation_summaries`).all()) {
      if (!r.conversation_id) continue;
      let ws = [];
      try { ws = JSON.parse(r.workspace_uris || '[]'); } catch { /* ignore */ }
      const cwd = uriToPath(ws[0]);
      const fts = ftsById.get(r.conversation_id);
      const ownUpdated = parseAgyTime(r.last_modified_time);
      const updated = Math.max(ownUpdated || 0, fts?.updated || 0) || null;
      // null when unknown, so listAgy can use the transcript's first step instead of the latest activity
      const created = parseAgyTime(r.last_user_input_time);
      const steps = Math.max(Number(r.step_count) || 0, fts?.steps || 0);
      const preview = cleanPrompt(r.preview || '') || fts?.title || '';
      const isSub = (r.nesting_depth || 0) > 0 || Boolean(r.parent_conversation_id);
      rows.push({
        id: r.conversation_id,
        title: r.title || '',
        preview,
        cwd,
        created,
        updated,
        steps,
        busy: Boolean(r.not_fully_idle) || Boolean(r.status && !/IDLE/.test(r.status)),
        // Row was reset to agy's initial zero-time stub by a concurrent run: its status/nesting may be stale too.
        stub: !ownUpdated,
        isSub,
        agentName: r.agent_name || null,
        runStatus: r.status || null,
      });
    }
  } catch {
    return summaryCache.rows;
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
  summaryCache = { stamp, rows };
  return rows;
}

async function presentConversationFiles() {
  const present = new Map();
  let names = [];
  try { names = await fsp.readdir(CONV_DIR); } catch { return present; }
  const dbNames = names.filter((n) => n.endsWith('.db'));
  const stats = await Promise.all(dbNames.map(async (name) => {
    const file = path.join(CONV_DIR, name);
    const [st, wal] = await Promise.all([statSafe(file), statSafe(`${file}-wal`)]);
    if (!st?.isFile()) return null;
    // Opening a WAL-mode DB touches an empty -wal; only count WAL activity when it holds bytes.
    const hasWal = Boolean(wal?.size > 0);
    const fileMtime = hasWal ? Math.max(st.mtimeMs, wal.mtimeMs) : st.mtimeMs;
    const fileCreated = st.birthtimeMs >= MIN_VALID_TS ? st.birthtimeMs : fileMtime;
    const fileStamp = `${st.mtimeMs}:${st.size}:${hasWal ? `${wal.mtimeMs}:${wal.size}` : ''}`;
    return { id: name.slice(0, -3), file, fileMtime, fileCreated, fileStamp, walActive: hasWal };
  }));
  for (const item of stats) if (item) present.set(item.id, item);
  return present;
}

// agy startup touches every conversation .db (mtime jumps to now), so a bare mtime would float month-old
// sessions to the top. Trust it only while the WAL holds unflushed writes; otherwise use the creation time.
const fallbackTime = (info) => (info.walActive ? info.fileMtime : info.fileCreated) || info.fileMtime;

export async function listAgy() {
  const [present, summaryRows, typed] = await Promise.all([
    presentConversationFiles(),
    readSummaryRows(),
    interactiveIds(),
  ]);
  // Prune transcript cache entries whose files were removed or trashed.
  const presentFiles = new Set();
  for (const info of present.values()) presentFiles.add(info.file);
  for (const file of transcriptCache.keys()) if (!presentFiles.has(file)) transcriptCache.delete(file);

  const batonIds = new Set(getKV('baton_agy_ids', []) || []);
  const rows = [];
  const seenIds = new Set();

  for (const r of summaryRows) {
    const info = present.get(r.id);
    if (!info) continue; // deleted or trashed transcript
    seenIds.add(r.id);
    // Inspect the transcript DB itself when the summary is incomplete (e.g. concurrent agy runs left a
    // 0001-01-01 / 0-step stub, or agy cleared preview on a long conversation) or when the transcript file
    // appears newer than the summary (cached by file+WAL stamp, so unchanged DBs cost zero opens).
    const needsInspect = !r.updated || !r.steps || (!r.title && !r.preview) || !r.cwd || info.fileMtime > r.updated + 5000;
    const meta = needsInspect ? inspectTranscript(info.file, info.fileStamp) : null;
    // agy's step_count and COUNT(*) of steps differ (e.g. 209 vs 216), so only switch to the transcript
    // count when the summary is missing it or is clearly behind the transcript; otherwise the number
    // would flip depending on whether this call happened to inspect the file.
    const summaryBehind = !r.steps || Boolean(meta?.lastTs && meta.lastTs > (r.updated || 0) + 5000);
    const steps = summaryBehind ? Math.max(r.steps || 0, meta?.steps || 0) : r.steps;
    const updated = Math.max(r.updated || 0, meta?.lastTs || 0) || fallbackTime(info);
    const created = r.created || meta?.firstTs || updated;
    const cwd = r.cwd || meta?.cwd || null;
    const preview = r.preview || meta?.firstPrompt || '';
    // Trust the summary's nesting_depth/parent_conversation_id; parent_references only decides for stubs
    // (whose nesting columns were reset) — a resumed/forked top-level session must not turn into a sub.
    const isSub = r.isSub || Boolean(r.stub && meta?.hasParent);
    // A stub may keep RUNNING after the run ended; only believe it while the transcript WAL holds writes.
    const busy = r.busy && (!r.stub || info.walActive);
    const automated = !batonIds.has(r.id) && (isSub || isTempCwd(cwd) || !typed.has(r.id));
    rows.push({
      tool: 'agy',
      id: r.id,
      title: r.title || clip(oneLine(preview), 80) || (r.agentName ? `${r.agentName} ${tr('서브에이전트')}` : tr('(제목 없음)')),
      cwd,
      created,
      busy,
      updated,
      firstPrompt: clip(oneLine(preview), 240),
      steps,
      lastPrompt: null,
      lastReply: null,
      model: null,
      automated,
      sub: isSub,
      background: automated && !isSub,
      agentName: r.agentName,
      runStatus: r.runStatus,
      file: info.file,
    });
  }

  // Also surface orphan conversation DBs missing from conversation_summaries (e.g. concurrent reconciliation
  // dropped a newly created row, or conversation_summaries.db was temporarily unavailable).
  // Deleted conversations don't come back through here: agy removes the .db and leaves the summary row
  // (checked on a real install, 2026-12-03: 378 summary rows, 50 .db files, 0 orphans).
  for (const [id, info] of present) {
    if (seenIds.has(id)) continue;
    const meta = inspectTranscript(info.file, info.fileStamp);
    const isBaton = batonIds.has(id);
    if (!meta && !isBaton) continue;
    if (meta && !meta.steps && !meta.firstPrompt && !meta.cwd && !isBaton) continue;
    const cwd = meta?.cwd || null;
    const preview = meta?.firstPrompt || '';
    const updated = meta?.lastTs || fallbackTime(info);
    const created = meta?.firstTs || info.fileCreated || updated;
    const isSub = Boolean(meta?.hasParent);
    const automated = !isBaton && (isSub || isTempCwd(cwd) || !typed.has(id));
    rows.push({
      tool: 'agy',
      id,
      title: clip(oneLine(preview), 80) || tr('(제목 없음)'),
      cwd,
      created,
      busy: false,
      updated,
      firstPrompt: clip(oneLine(preview), 240),
      steps: meta?.steps || 0,
      lastPrompt: null,
      lastReply: null,
      model: null,
      automated,
      sub: isSub,
      background: automated && !isSub,
      agentName: null,
      runStatus: null,
      file: info.file,
    });
  }

  return rows;
}

// ---------- generic protobuf wire decoding ----------
const transcriptCache = new Map(); // file -> { stamp, meta }

function metadataTs(buf) {
  if (!buf) return null;
  const sec = firstNum(leaves(Buffer.from(buf)), '1.1');
  return parseAgyTime(sec);
}

/**
 * Read lightweight metadata directly from a conversation's SQLite transcript (cached by file+WAL stamp).
 * Every query is guarded independently so older schemas or minimal test fixtures still return what is present.
 */
function inspectTranscript(file, stamp) {
  const cached = transcriptCache.get(file);
  if (cached && cached.stamp === stamp) return cached.meta;
  let db;
  try { db = openRO(file); } catch { return null; }
  const meta = { steps: 0, firstTs: null, lastTs: null, firstPrompt: '', cwd: null, hasParent: false };
  let locked = false;
  // Each query is independent (older schemas / minimal fixtures lack some tables). A lock error means agy is
  // mid-write: return what we got but don't cache it, so the next rebuild retries instead of keeping zeros.
  const guard = (fn) => { try { fn(); } catch (e) { if (isLockError(e)) locked = true; } };
  try {
    guard(() => { meta.steps = Number(db.prepare('SELECT COUNT(*) AS n FROM steps').get()?.n) || 0; });
    guard(() => {
      for (const r of db.prepare('SELECT metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx ASC LIMIT 5').all()) {
        const ts = metadataTs(r.metadata);
        if (ts) { meta.firstTs = ts; break; }
      }
      for (const r of db.prepare('SELECT metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx DESC LIMIT 5').all()) {
        const ts = metadataTs(r.metadata);
        if (ts) { meta.lastTs = ts; break; }
      }
    });
    guard(() => {
      const r = db.prepare('SELECT step_payload FROM steps WHERE step_type = 14 AND step_payload IS NOT NULL ORDER BY idx ASC LIMIT 1').get();
      if (r?.step_payload) {
        const lv = leaves(Buffer.from(r.step_payload));
        const t = first(lv, '19.2') || first(lv, '19.3.1') || '';
        const m = t.match(/\n*\[Baton 첨부 이미지 \d+장[^\]]*\][\s\S]*$/); // attachment footer Baton adds (see readAgy)
        meta.firstPrompt = cleanPrompt(m ? t.slice(0, m.index) : t);
      }
    });
    guard(() => {
      const r = db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get();
      if (r?.data) {
        const lv = leaves(Buffer.from(r.data));
        meta.cwd = uriToPath(first(lv, '1.1')) || uriToPath(first(lv, '1.2')) || uriToPath(first(lv, '7'));
      }
    });
    guard(() => { meta.hasParent = Boolean(db.prepare('SELECT 1 FROM parent_references LIMIT 1').get()); });
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
  if (!locked) transcriptCache.set(file, { stamp, meta });
  return meta;
}

function readVarint(b, i) {
  let r = 0, s = 0, x;
  do {
    if (i >= b.length) throw new Error('eof');
    x = b[i++];
    r += (x & 0x7f) * 2 ** s;
    s += 7;
  } while (x & 0x80);
  return [r, i];
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
// eslint-disable-next-line no-control-regex
const PLAIN_TEXT = /^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+$/;

/** Returns a list of [path, string] leaves, or null if `b` is not a valid message. */
function decode(b, prefix, out, depth) {
  let i = 0;
  try {
    while (i < b.length) {
      let key;
      [key, i] = readVarint(b, i);
      const f = Math.floor(key / 8), t = key & 7;
      if (f === 0) return false;
      if (t === 0) { let v; [v, i] = readVarint(b, i); out.push([prefix ? `${prefix}.${f}` : String(f), v]); }
      else if (t === 1) i += 8;
      else if (t === 5) i += 4;
      else if (t === 2) {
        let len;
        [len, i] = readVarint(b, i);
        if (i + len > b.length) return false;
        const sub = b.subarray(i, i + len);
        i += len;
        const p = prefix ? `${prefix}.${f}` : String(f);
        let nested = false;
        if (depth < 14 && len > 1) {
          const tmp = [];
          if (decode(sub, p, tmp, depth + 1)) { out.push(...tmp); nested = true; }
        }
        // Short text can also parse as a message ("hi" = 0x68 0x69 = field 13, varint 105), which used to
        // drop one-word prompts. Real sub-messages start with control-byte tags (0x0a, 0x12…), so keep
        // the string too whenever the bytes read as plain text.
        let text = null;
        try { text = utf8.decode(sub); } catch { /* binary */ }
        if (text != null && (!nested || PLAIN_TEXT.test(text))) out.push([p, text]);
      } else return false;
    }
    return i === b.length;
  } catch {
    return false;
  }
}

function leaves(buf) {
  const out = [];
  decode(buf, '', out, 0);
  return out;
}

function first(lv, p) {
  const hit = lv.find(([k, v]) => k === p && typeof v === 'string');
  return hit ? hit[1] : null;
}
function firstNum(lv, p) {
  const hit = lv.find(([k, v]) => k === p && typeof v === 'number');
  return hit ? hit[1] : null;
}

export async function readAgy(file) {
  const msgs = [];
  // artifact files (plans etc.) written during a turn are shown once, after that turn's last reply
  const artifacts = new Set();
  const flushArtifacts = () => {
    for (const a of artifacts) { const text = agyArtifactBlock(a).trim(); if (text) msgs.push({ role: 'assistant', text }); }
    artifacts.clear();
  };
  let db;
  try { db = openRO(file); } catch { return msgs; }
  try {
    const rows = db.prepare('SELECT idx, step_type, step_payload FROM steps ORDER BY idx').all();
    for (const r of rows) {
      if (!r.step_payload) continue;
      const buf = Buffer.from(r.step_payload);
      if (r.step_type !== 14 && r.step_type !== 15) continue;
      const lv = leaves(buf);
      if (r.step_type === 14) {
        flushArtifacts();
        const t = first(lv, '19.2') || first(lv, '19.3.1');
        if (t) {
          // strip the attachment footer Baton adds for agy (see runner.agyCmd)
          const m = t.match(/\n*\[Baton 첨부 이미지 (\d+)장[^\]]*\][\s\S]*$/);
          msgs.push({ role: 'user', text: cleanPrompt(m ? t.slice(0, m.index) : t), ...(m ? { images: Number(m[1]) } : {}) });
        }
      } else {
        const think = first(lv, '20.3');
        if (think && think.trim()) msgs.push({ role: 'thinking', text: think });
        const text = first(lv, '20.1') || first(lv, '20.8');
        if (text && text.trim()) msgs.push({ role: 'assistant', text });
        // tool calls: 20.7.2 (name) followed by 20.7.3 (json args); there may be several
        let name = null;
        for (const [k, v] of lv) {
          if (k === '20.7.2') name = v;
          else if (k === '20.7.3' && name) {
            msgs.push({ role: 'tool', tool: { name, summary: summarizeTool(name, v), input: v } });
            for (const a of agyArtifactsInArgs(v)) artifacts.add(a);
            name = null;
          }
        }
      }
    }
    flushArtifacts();
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
  return msgs;
}

/** Model id the conversation last generated with (gen_metadata field 3.28), e.g. "gemini-4-argon-medium". */
export function agyConversationModel(file) {
  let db;
  try { db = openRO(file); } catch { return null; }
  try {
    const r = db.prepare('SELECT data FROM gen_metadata ORDER BY idx DESC LIMIT 1').get();
    if (!r?.data) return null;
    const m = first(leaves(Buffer.from(r.data)), '3.28');
    return typeof m === 'string' ? m : null;
  } catch { return null; } finally { try { db.close(); } catch { /* ignore */ } }
}

/** Per-generation token usage: steps.step_payload field 5.9 {2: input (incl. cached), 3: output (incl. thinking), 5: cache read},
 *  timestamp from steps.metadata field 1.1 (unix seconds). */
export function agyUsage(file) {
  let db;
  try { db = openRO(file); } catch { return []; }
  const out = [];
  try {
    for (const r of db.prepare('SELECT metadata, step_payload FROM steps WHERE step_payload IS NOT NULL').all()) {
      const buf = Buffer.from(r.step_payload);
      const lv = leaves(buf);
      const input = firstNum(lv, '5.9.2');
      if (typeof input !== 'number') continue;
      let ts = null;
      if (r.metadata) { const m = firstNum(leaves(Buffer.from(r.metadata)), '1.1'); if (typeof m === 'number') ts = m * 1000; }
      out.push({ ts, input, output: firstNum(lv, '5.9.3') || 0, cacheRead: firstNum(lv, '5.9.5') || 0 });
    }
  } catch { /* ignore */ } finally { try { db.close(); } catch { /* ignore */ } }
  return out;
}

/** Agent steps (not user input) whose payload mentions a SKILL.md path -> the agent read that skill. */
export function agySkillReads(file) {
  let db;
  try { db = openRO(file); } catch { return []; }
  const out = [];
  try {
    for (const r of db.prepare("SELECT metadata, step_payload FROM steps WHERE step_type != 14 AND step_payload IS NOT NULL").all()) {
      const buf = Buffer.from(r.step_payload);
      if (buf.indexOf('SKILL.md') < 0) continue;
      let ts = null;
      if (r.metadata) { const m = firstNum(leaves(Buffer.from(r.metadata)), '1.1'); if (typeof m === 'number') ts = m * 1000; }
      // only the tool-call arguments, not big tool outputs that might list many skills
      const args = leaves(buf).filter(([k, v]) => typeof v === 'string' && v.includes('SKILL.md') && v.length < 2000).map(([, v]) => v);
      if (args.length) out.push({ ts, text: args.join('\n') });
    }
  } catch { /* ignore */ } finally { try { db.close(); } catch { /* ignore */ } }
  return out;
}
