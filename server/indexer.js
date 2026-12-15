// Unified session index across all CLIs, with project grouping and live state.
import path from 'node:path';
import { listClaude, readClaude } from './sources/claude.js';
import { listCodex, readCodex } from './sources/codex.js';
import { listAgy, readAgy } from './sources/agy.js';
import { listOpencode, readOpencode } from './sources/opencode.js';
import { listPi, readPi } from './sources/pi.js';
import { liveSessions } from './live.js';
import { groupProjects } from './projects.js';
import { projectOf } from './worktrees.js';
import { allSessionMeta, allProjectMeta, allPendingAsks, allRunOutcomes, clearPendingAsk, clearRunOutcome, cwdOverrides } from './store.js';
import { activeRunFor, childPids, listRuns } from './runner.js';
import { trashedKeys } from './trash.js';
import { isInternalCwd, clip } from './util.js';
import { tr } from './i18n.js';

export const ATTENTION_PRIORITY = { question: 0, permission: 1, limit: 2, error: 3 };

/**
 * When the conversation itself last moved. Claude and Codex record a per-message timestamp (`progress`) that
 * bookkeeping records (title changes, snapshots, token counts) don't bump; the other sources only expose a
 * whole-session modification time.
 */
function lastActivityAt(s) {
  if (s?.tool === 'claude' || s?.tool === 'codex' || s?.tool === 'pi') return s.progress || 0;
  return s?.updated || 0;
}

/** Was the conversation continued outside Baton (e.g. a PC terminal) after `at` (an ask / outcome / marker)? */
export function continuedOutside(s, at) {
  const t = lastActivityAt(s);
  return Boolean(t && at && t > at + 5000);
}

const oneLineClip = (v) => { const x = String(v || '').replace(/\s+/g, ' ').trim(); return x ? clip(x, 140) : null; };

/**
 * Derive the highest-priority "Needs you" attention state for a session.
 * Priority: question > permission > limit > error.
 * Questions stay until answered or dismissed. A blocked / limited / failed run stops asking for attention once
 * the user has opened that chat after it happened (the card stays in the chat until closed).
 * Persisted ask/outcome records expire when the conversation was later continued outside Baton.
 */
export function attentionOf(s, { run = null, pendingAsk = null, outcome = null, lastSeen = null, lastPerm = null, onExpireAsk = null, onExpireOutcome = null } = {}) {
  if (run) {
    const qs = run.pendingAsk?.input?.questions || run.deferredAsk?.questions;
    if (Array.isArray(qs) && qs.length) {
      const at = run.pendingAsk?.at || run.deferredAsk?.at || run.startedAt || Date.now();
      return { kind: 'question', detail: oneLineClip(qs[0]?.question), at, live: true };
    }
    const appr = run.pendingApprovals?.size ? run.pendingApprovals.values().next().value : null;
    if (appr) {
      const detail = appr.summary ? `${appr.tool}: ${appr.summary}` : appr.tool;
      return { kind: 'permission', detail: oneLineClip(detail), at: appr.at || run.startedAt || Date.now(), live: true };
    }
    return null;
  }
  if (pendingAsk?.questions?.length) {
    if (continuedOutside(s, pendingAsk.at)) onExpireAsk?.(pendingAsk);
    else return { kind: 'question', detail: oneLineClip(pendingAsk.questions[0]?.question), at: pendingAsk.at || s.updated || Date.now(), live: false };
  }
  if (outcome?.kind) {
    const at = outcome.at || s.updated || Date.now();
    if (continuedOutside(s, outcome.at)) { onExpireOutcome?.(outcome); return null; }
    if (lastSeen && lastSeen > at) return null; // already looked at in the chat
    if (outcome.kind === 'denied') {
      const details = Array.isArray(outcome.deniedDetails) ? outcome.deniedDetails : [];
      const fromDetails = details
        .map((d) => {
          const tool = typeof d?.tool === 'string' ? d.tool.trim() : '';
          const summary = typeof d?.summary === 'string' ? d.summary.trim() : '';
          if (tool && summary) return `${tool}: ${summary}`;
          return tool || summary;
        })
        .filter(Boolean)
        .slice(0, 3)
        .join(' · ');
      const tools = (outcome.denied || []).map((d) => (typeof d === 'string' ? d : d?.tool || d?.name || '')).filter(Boolean).slice(0, 4).join(', ');
      const effectivePerm = outcome.perm || lastPerm || s?.lastPerm || null;
      return { kind: 'permission', detail: oneLineClip(fromDetails || tools || outcome.error), at, live: false, fullBlocked: effectivePerm === 'full' };
    }
    if (outcome.kind === 'limited') return { kind: 'limit', detail: oneLineClip(outcome.error), at, live: false };
    if (outcome.kind === 'error') return { kind: 'error', detail: oneLineClip(outcome.error), at, live: false };
  }
  return null;
}

export function compareAttention(a, b) {
  const pa = ATTENTION_PRIORITY[a.attention?.kind] ?? 99;
  const pb = ATTENTION_PRIORITY[b.attention?.kind] ?? 99;
  if (pa !== pb) return pa - pb;
  return (b.attention?.at || b.updated || 0) - (a.attention?.at || a.updated || 0);
}

/** Session-like row for a Baton run that is waiting on the user but whose session file isn't indexed yet. */
export function runOnlySession(run) {
  if (!run?.sessionId) return null;
  const key = `${run.tool}:${run.sessionId}`;
  const title = run.title || clip(String(run.prompt || '').replace(/\s+/g, ' ').trim(), 80) || tr('(제목 없음)');
  return {
    key, tool: run.tool, id: run.sessionId, title, cwd: run.cwd, project: run.cwd ? projectOf(run.cwd) : null,
    created: run.startedAt, updated: run.startedAt, progress: 0, lastPrompt: clip(String(run.prompt || ''), 240), firstPrompt: clip(String(run.prompt || ''), 240),
    model: run.model || null, lastPerm: run.perm || null, pinned: false, hidden: false, running: run.id, live: true, runOnly: true,
  };
}

/** Waiting runs whose session isn't in `knownKeys` (too new for the index), as attention rows. */
function waitingRunRows(knownKeys) {
  const meta = allSessionMeta();
  const trashed = trashedKeys();
  const out = [];
  for (const pr of listRuns()) {
    if (pr.status !== 'running' || !pr.waiting || !pr.sessionId) continue;
    const key = `${pr.tool}:${pr.sessionId}`;
    if (knownKeys.has(key) || trashed.has(key) || meta.get(key)?.hidden) continue;
    const run = activeRunFor(key);
    const row = run && runOnlySession(run);
    const attention = row && attentionOf(row, { run });
    if (attention) out.push({ ...row, attention });
  }
  return out;
}

/** Everything on the "Needs you" list, highest priority first. `sessions` = decoratedSessions() when already loaded. */
export async function attentionList(sessions = null) {
  const list = sessions || await decoratedSessions();
  const snap = await getSnapshot();
  return [...list.filter((s) => s.attention), ...waitingRunRows(snap.byKey)].sort(compareAttention);
}

let snapshot = { at: 0, sessions: [], byKey: new Map(), byFile: new Map() };
let refreshing = null;

async function rebuild() {
  const [cl, cx, ag, oc, pi] = await Promise.all([
    listClaude().catch((e) => { console.warn('[claude]', e.message); return []; }),
    listCodex().catch((e) => { console.warn('[codex]', e.message); return []; }),
    listAgy().catch((e) => { console.warn('[agy]', e.message); return []; }),
    listOpencode().catch((e) => { console.warn('[opencode]', e.message); return []; }),
    listPi().catch((e) => { console.warn('[pi]', e.message); return []; }),
  ]);
  const moved = cwdOverrides(); // sessions the user moved to another folder in Baton
  // Baton's own one-shot calls (and their older copies under data/) are not the user's sessions: never list them.
  const sessions = [...cl, ...cx, ...ag, ...oc, ...pi].filter((s) => !isInternalCwd(s.cwd)).map((s) => {
    const key = `${s.tool}:${s.id}`;
    const cwd = moved.get(key) || s.cwd;
    // A Baton work area (#137) is grouped under its original project, not shown as a project of its own.
    return { ...s, key, cwd, origCwd: s.cwd, moved: moved.has(key), project: projectOf(cwd) };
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

function sessionLiveState(s, lv, run) {
  const terminal = lv && !run && !childPids.has(lv.pid) ? lv : null; // Baton's own child processes are shown as runs instead
  return {
    terminal: terminal?.status || null,
    background: Boolean(s.background || terminal?.background),
    running: run?.id || null,
  };
}

export async function getSessionLiveState(s) {
  const snap = await getSnapshot();
  const liveMap = await liveSessions(snap.byFile);
  return sessionLiveState(s, liveMap.get(s.key), activeRunFor(s.key));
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
    const run = activeRunFor(s.key);
    const state = sessionLiveState(s, liveMap.get(s.key), run);
    const attention = !hidden ? attentionOf(s, {
      run,
      pendingAsk: asks.get(s.key) || null,
      outcome: outcomes.get(s.key) || null,
      lastSeen: m?.last_seen || null,
      lastPerm: m?.last_perm || null,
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
      lastPerm: m?.last_perm || null,
      notify: m?.notify || 0,
      ...state,
      live: Boolean(state.terminal || run || (s.tool === 'agy' && s.busy && Date.now() - s.updated < 10 * 60_000)),
      unseen: Boolean(m?.last_seen && s.updated > m.last_seen + 2000),
      attention,
    });
  }
  out.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  return out;
}

/**
 * "Needs you" count for the 5-second /api/state poll. Reads the session list already in memory (no folder scan,
 * no process scan) plus the DB and the in-memory runs, and returns the same items /api/home lists, so the tab
 * badge and the Home inbox never disagree. `sig` changes whenever an item appears, goes or changes.
 */
export async function attentionSummary() {
  const snap = snapshot.at ? snapshot : await getSnapshot();
  const meta = allSessionMeta();
  const asks = allPendingAsks();
  const outcomes = allRunOutcomes();
  const trashed = trashedKeys();
  const items = [];
  for (const s of snap.sessions) {
    if (trashed.has(s.key)) continue;
    const m = meta.get(s.key);
    if (m?.hidden) continue;
    const att = attentionOf(s, {
      run: activeRunFor(s.key),
      pendingAsk: asks.get(s.key) || null,
      outcome: outcomes.get(s.key) || null,
      lastSeen: m?.last_seen || null,
      lastPerm: m?.last_perm || null,
      onExpireAsk: (a) => clearPendingAsk(s.key, a.requestId),
      onExpireOutcome: () => clearRunOutcome(s.key),
    });
    if (att) items.push({ key: s.key, attention: att });
  }
  items.push(...waitingRunRows(snap.byKey));
  return { count: items.length, sig: attentionSig(items) };
}

export function attentionSig(items) {
  return items.map((x) => `${x.key}|${x.attention.kind}|${x.attention.at}`).sort().join(',');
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
  if (s.tool === 'pi') return readPi(s.file);
  return [];
}

export function sessionsOfProject(sessions, root) {
  return sessions.filter((s) => s.project === root);
}

export { path };
