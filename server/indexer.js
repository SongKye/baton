// Unified session index across all CLIs, with project grouping and live state.
import path from 'node:path';
import { listClaude, readClaude } from './sources/claude.js';
import { listCodex, readCodex } from './sources/codex.js';
import { listAgy, readAgy } from './sources/agy.js';
import { listOpencode, readOpencode } from './sources/opencode.js';
import { listCursor, readCursor, noteCursorDirs } from './sources/cursor.js';
import { liveSessions } from './live.js';
import { projectRoot, groupProjects } from './projects.js';
import { allSessionMeta, allProjectMeta, allPendingAsks, allRunOutcomes, clearPendingAsk, clearRunOutcome, cwdOverrides } from './store.js';
import { activeRunFor, childPids, listRuns } from './runner.js';
import { trashedKeys } from './trash.js';
import { isInternalCwd, clip } from './util.js';

export const ATTENTION_PRIORITY = { question: 0, permission: 1, limit: 2, error: 3 };

export function continuedOutside(updated, at) {
  return Boolean(updated && at && updated > at + 5000);
}

/**
 * Derive the highest-priority "Needs you" attention state for a session.
 * Priority: question > permission > limit > error.
 * Automatically expires persisted ask/outcome records if the session was later continued outside Baton.
 */
export function attentionOf(s, { run = null, pendingAsk = null, outcome = null, onExpireAsk = null, onExpireOutcome = null } = {}) {
  if (run) {
    const qs = run.pendingAsk?.input?.questions || run.deferredAsk?.questions;
    if (Array.isArray(qs) && qs.length) {
      const q = String(qs[0]?.question || '').replace(/\s+/g, ' ').trim();
      return { kind: 'question', detail: q ? clip(q, 140) : null, at: run.startedAt || Date.now(), live: true };
    }
    return null;
  }
  if (pendingAsk?.questions?.length) {
    if (continuedOutside(s.updated, pendingAsk.at)) {
      onExpireAsk?.(pendingAsk);
    } else {
      const q = String(pendingAsk.questions[0]?.question || '').replace(/\s+/g, ' ').trim();
      return { kind: 'question', detail: q ? clip(q, 140) : null, at: pendingAsk.at || s.updated || Date.now(), live: false };
    }
  }
  if (outcome?.kind) {
    if (continuedOutside(s.updated, outcome.at)) {
      onExpireOutcome?.(outcome);
    } else if (outcome.kind === 'denied') {
      const tools = (outcome.denied || []).map((d) => (typeof d === 'string' ? d : d?.tool || d?.name || '')).filter(Boolean).slice(0, 4).join(', ');
      const detail = tools || String(outcome.error || '').replace(/\s+/g, ' ').trim();
      return { kind: 'permission', detail: detail ? clip(detail, 140) : null, at: outcome.at || s.updated || Date.now(), live: false };
    } else if (outcome.kind === 'limited') {
      const detail = String(outcome.error || '').replace(/\s+/g, ' ').trim();
      return { kind: 'limit', detail: detail ? clip(detail, 140) : null, at: outcome.at || s.updated || Date.now(), live: false };
    } else if (outcome.kind === 'error') {
      const detail = String(outcome.error || '').replace(/\s+/g, ' ').trim();
      return { kind: 'error', detail: detail ? clip(detail, 140) : null, at: outcome.at || s.updated || Date.now(), live: false };
    }
  }
  return null;
}

export function compareAttention(a, b) {
  const pa = ATTENTION_PRIORITY[a.attention?.kind] ?? 99;
  const pb = ATTENTION_PRIORITY[b.attention?.kind] ?? 99;
  if (pa !== pb) return pa - pb;
  return (b.attention?.at || b.updated || 0) - (a.attention?.at || a.updated || 0);
}

let snapshot = { at: 0, sessions: [], byKey: new Map(), byFile: new Map() };
let refreshing = null;

async function rebuild() {
  const [cl, cx, ag, oc] = await Promise.all([
    listClaude().catch((e) => { console.warn('[claude]', e.message); return []; }),
    listCodex().catch((e) => { console.warn('[codex]', e.message); return []; }),
    listAgy().catch((e) => { console.warn('[agy]', e.message); return []; }),
    listOpencode().catch((e) => { console.warn('[opencode]', e.message); return []; }),
  ]);
  noteCursorDirs([...cl, ...cx, ...ag, ...oc].map((s) => s.cwd));
  const cu = await listCursor().catch((e) => { console.warn('[cursor]', e.message); return []; });
  const moved = cwdOverrides(); // sessions the user moved to another folder in Baton
  // Baton's own one-shot calls (and their older copies under data/) are not the user's sessions: never list them.
  const sessions = [...cl, ...cx, ...ag, ...oc, ...cu].filter((s) => !isInternalCwd(s.cwd)).map((s) => {
    const key = `${s.tool}:${s.id}`;
    const cwd = moved.get(key) || s.cwd;
    return { ...s, key, cwd, origCwd: s.cwd, moved: moved.has(key), project: projectRoot(cwd) };
  });
  const byKey = new Map(sessions.map((s) => [s.key, s]));
  const byFile = new Map(sessions.map((s) => [s.file, s]));
  snapshot = { at: Date.now(), sessions, byKey, byFile };
  return snapshot;
}

/** Returns the latest snapshot; rebuilds if older than maxAgeMs. */
export async function getSnapshot(maxAgeMs = 3000) {
  if (Date.now() - snapshot.at > maxAgeMs) {
    if (!refreshing) refreshing = rebuild().finally(() => { refreshing = null; });
    if (!snapshot.at) await refreshing; // first load: wait
    else if (Date.now() - snapshot.at > 60_000) await refreshing; // very stale: wait
  }
  return snapshot;
}

export async function forceRefresh() {
  if (!refreshing) refreshing = rebuild().finally(() => { refreshing = null; });
  return refreshing;
}

/** Sessions decorated with user meta, live/terminal state and running Baton runs. */
export async function decoratedSessions({ includeHidden } = {}) {
  const snap = await getSnapshot();
  const meta = allSessionMeta();
  const asks = allPendingAsks();
  const outcomes = allRunOutcomes();
  const liveMap = await liveSessions(snap.byFile);
  const trashed = trashedKeys();
  const out = [];
  for (const s of snap.sessions) {
    if (trashed.has(s.key)) continue;
    const m = meta.get(s.key);
    const hidden = Boolean(m?.hidden);
    if (hidden && !includeHidden) continue;
    // Automated sessions (scripts, `codex exec`, another tool's `claude -p`) are listed like any other, tagged
    // "Auto"; the user hides the ones they don't want (one by one or in bulk).
    const lv = liveMap.get(s.key);
    const run = activeRunFor(s.key);
    const terminal = lv && !run && !childPids.has(lv.pid) ? lv : null; // Baton's own child processes are shown as runs instead
    const attention = !hidden ? attentionOf(s, {
      run,
      pendingAsk: asks.get(s.key) || null,
      outcome: outcomes.get(s.key) || null,
      onExpireAsk: (a) => clearPendingAsk(s.key, a.requestId),
      onExpireOutcome: () => clearRunOutcome(s.key),
    }) : null;
    out.push({
      ...s,
      file: undefined,
      title: m?.title || s.title,
      pinned: Boolean(m?.pinned),
      hidden,
      lastSeen: m?.last_seen || null,
      notify: m?.notify || 0,
      terminal: terminal ? terminal.status : null,
      background: Boolean(s.background || terminal?.background), // run by another tool with no terminal of its own
      running: run ? run.id : null,
      live: Boolean(terminal || run || (s.tool === 'agy' && s.busy && Date.now() - s.updated < 10 * 60_000)),
      unseen: Boolean(m?.last_seen && s.updated > m.last_seen + 2000),
      attention,
    });
  }
  out.sort((a, b) => b.updated - a.updated);
  return out;
}

/** Fast attention count for /api/state polling (avoids spawning liveSessions process scans). */
export async function attentionCount() {
  const snap = await getSnapshot();
  const meta = allSessionMeta();
  const asks = allPendingAsks();
  const outcomes = allRunOutcomes();
  const trashed = trashedKeys();
  let count = 0;
  for (const s of snap.sessions) {
    if (trashed.has(s.key)) continue;
    if (meta.get(s.key)?.hidden) continue;
    const run = activeRunFor(s.key);
    const att = attentionOf(s, {
      run,
      pendingAsk: asks.get(s.key) || null,
      outcome: outcomes.get(s.key) || null,
      onExpireAsk: (a) => clearPendingAsk(s.key, a.requestId),
      onExpireOutcome: () => clearRunOutcome(s.key),
    });
    if (att) count++;
  }
  for (const r of listRuns()) {
    if (r.status !== 'running' || !r.waiting) continue;
    const key = r.sessionId ? `${r.tool}:${r.sessionId}` : null;
    if (!key || !snap.byKey.has(key)) count++;
  }
  return count;
}

export async function projectsList() {
  const sessions = await decoratedSessions();
  return groupProjects(sessions, allProjectMeta());
}

export async function findSession(tool, id) {
  let snap = await getSnapshot();
  let s = snap.byKey.get(`${tool}:${id}`);
  if (!s) { snap = await forceRefresh(); s = snap.byKey.get(`${tool}:${id}`); }
  return s || null;
}

export async function readMessages(s) {
  if (!s?.file) return [];
  if (s.tool === 'claude') return readClaude(s.file);
  if (s.tool === 'codex') return readCodex(s.file);
  if (s.tool === 'agy') return readAgy(s.file);
  if (s.tool === 'opencode') return readOpencode(s.file);
  if (s.tool === 'cursor') return readCursor(s.file);
  return [];
}

export function sessionsOfProject(sessions, root) {
  return sessions.filter((s) => s.project === root);
}

export { path };
