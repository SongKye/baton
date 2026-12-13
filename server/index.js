// Baton — HTTP server (JSON API + SSE + static PWA).
import { envInfo } from './env.js'; // must stay first: imports the login shell's environment
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ROOT, HOME, DAY, clip, shortHome } from './util.js';
import * as store from './store.js';
import { decoratedSessions, projectsList, findSession, readMessages, getSnapshot, getSessionLiveState, forceRefresh, attentionList, attentionSummary, attentionSig, continuedOutside, runOnlySession } from './indexer.js';
import { gitInfo, gitDirtyCount, gitWorkingDiff, gitCommitDiff, projectRoot } from './projects.js';
import { startRun, getRun, stopRun, answerRun, respondApprovalResult, getPendingApprovalInput, listRuns, publicRun, runTitle, activeRunFor, bus, setAskEndpoint, markMcpAskReady, submitMcpAsk } from './runner.js';
import { permissionCatalogs, isValidPerm, normalizePerm, permTier, readCliPermConfig, writeCliPermConfig } from './permissions.js';
import { catalogs, fromLine } from './models.js';
import { schedule, listScheduled, cancelScheduled, nextReset, startScheduler } from './schedule.js';
import { listRoutines, getRoutine, createRoutine, updateRoutine, deleteRoutine, cloneRoutine, draftRoutine, inspectRoutineContext, listRoutineRuns, getRoutineRun, getRoutineRunStep, startRoutineRun, continueRoutineRun, pauseRoutineRun, stopRoutineRun, initRoutines } from './routines.js';
import { vapidPublicKey, notify, setPublicOrigin } from './push.js';
import { allLimits } from './limits.js';
import { trashSession, restoreSession, listTrash, emptyTrash, startTrashPurge, cleanupReason } from './trash.js';
import { startWatcher } from './watch.js';
import { listPorts, listPortsCached, invalidatePorts, shareToPhone, unshare, stopPort } from './ports.js';
import { listServers, startServer, stopServer, removeServer, addServer, pinServer, serverLogs, serverStatus, validateProposal, launchProposal, prepareServerPhone, observe as observeServers, startServerWatch } from './servers.js';
import { projectServices, reposReport, addLink, removeLink } from './links.js';
import { skillsReport, skillDetail, pickableSkills, projectSkills } from './skills.js';
import { terminalBackend, listTerminals, getTerminal, openTerminal, writeTerminal, resizeTerminal, closeTerminal, publicTerminal, outputSince } from './terminal.js';
import { checkRoot, targetsPreview, startDraft, draftStatus, cancelDraft, saveSkill, skillSource, copySkill, deleteSkill } from './skill-create.js';
import { previewSkillSource, skillInstallCommand } from './skill-source.js';
import { mentionFiles } from './mention.js';
import { mcpReport, mcpDetail, mcpEffective, checkMcp, invalidateMcp, mcpForPicker } from './mcp.js';
import { setupStatus, startJob, getJob, jobInput, stopJob, publicJob, runningJobs } from './setup.js';
import { handoff, linksOf, buildHandoffNote } from './handoff.js';
import { moveSession, folderSuggestions, consumeMoveNote, startPendingMoves, TERMINAL_MOVE } from './move.js';
import { isLocal, isLoopback, authorized, sameSiteHost, jsonOrReadOnly, hostnameOf } from './auth.js';
import { toolsMeta, binFor, TOOL_IDS, overrideTool, registerTool } from './tools.js';
import { loadExtensions, hasAuthHooks, checkExtensionAuth, matchExtensionRoute, hasApiInterceptors, runApiInterceptors, emitExtensionEvent, resolveExtensionAsset, clientExtensionManifest, isAllowedExtensionHost } from './extensions.js';
import { IS_WIN, OS_NAME, openBrowser, isInside } from './platform.js';
import { expandHome, vscodeUrl, vscodeStatus, VSCODE_OS } from './vscode.js';
import { tr, lang } from './i18n.js';
import { listBoxes, saveBox, deleteBox, boxMatcher } from './boxes.js';
import { providersSummary } from './providers.js';
import { connect, testConnection, probeModels, findLocalLlms } from './connect.js';
import { presets as mcpPresets, addMcp, copyMcp, removeMcp, planInstall, previewInstall, mcpSource, updateMcp } from './mcp-install.js';
import { startMcpDraft, startInstall, mcpJob, cancelMcpJob, testExisting, probeDraft, parsePastedMcp } from './mcp-create.js';
import { qrSvg } from './qr.js';
import { checkUpdate, updateCached, restartSelf } from './update.js';
import crypto from 'node:crypto';
import { startCompatWatch } from './compat-watch.js';
import { pageMessages, slimMessage } from './sources/common.js';
import { usageReport, startUsageScheduler } from './usage.js';
import { observeRun, seedDefaults } from './observe.js';
import { readClaudeImage } from './sources/claude-images.js';
import * as memory from './memory.js';
import { workspaceFor, isGone, groupOf, workspaceView, workspacesOf, allWorkspaces, assertWorkspaceUsable, holdWorkspace, sessionFolder, inspectFolder, listWorkspaceTargets, createWorkspace, openBranchWorkspace, verifyExistingWorkspace, inspectWorkspaceForRemoval, removeWorkspace, inspectMovedWorkspace, adoptCurrentBranch, revertMovedBranch, workspaceNote, mergedStatesOf, hasGitDir, inspectRepoSync, syncRepoFastForward, listSwitchBranches, switchRepoBranch, prepareSplitWorkspace, sameDir, realDir } from './worktrees.js';

import { PORT, setPort } from './runtime.js';
import { listenerConfig, listen } from './listener.js';
const listener = listenerConfig(ROOT);
const HOST = process.env.BATON_HOST || '127.0.0.1';
const ALLOWED = (process.env.BATON_ALLOWED_LOGINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
// Besides localhost and *.ts.net, the names Baton may be opened under (#213): BATON_HOST, plus BATON_ALLOWED_HOSTS.
const EXTRA_HOSTS = [HOST, ...(process.env.BATON_ALLOWED_HOSTS || '').split(',')].map(hostnameOf).filter(Boolean);
// Routines (#184) are open as a Beta feature: enabled by default unless BATON_BETA_ROUTINES=0.
const ROUTINES_ENABLED = process.env.BATON_BETA_ROUTINES !== '0';
const PUBLIC = path.join(ROOT, 'public');
const VENDOR = {
  '/vendor/marked.js': path.join(ROOT, 'node_modules/marked/lib/marked.umd.js'),
  '/vendor/purify.js': path.join(ROOT, 'node_modules/dompurify/dist/purify.min.js'),
  // web terminal (#164), loaded only when a terminal opens
  '/vendor/xterm.js': path.join(ROOT, 'node_modules/@xterm/xterm/lib/xterm.js'),
  '/vendor/xterm.css': path.join(ROOT, 'node_modules/@xterm/xterm/css/xterm.css'),
  '/vendor/xterm-fit.js': path.join(ROOT, 'node_modules/@xterm/addon-fit/lib/addon-fit.js'),
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

// ---------- helpers ----------
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}
async function body(req) {
  if ('_batonBody' in req) return req._batonBody;
  const chunks = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > 40e6) throw new Error('too large'); chunks.push(c); }
  const parsed = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  req._batonBody = parsed;
  return parsed;
}
function sessionView(s) {
  return {
    key: s.key, tool: s.tool, id: s.id, title: s.title, cwd: shortHome(s.cwd), project: s.project, created: s.created, updated: s.updated,
    lastPrompt: s.lastPrompt, lastReply: s.lastReply, firstPrompt: s.firstPrompt, model: s.model, automated: s.automated, delegated: s.delegated, background: Boolean(s.background),
    origCwd: s.moved ? shortHome(s.origCwd) : null, moved: Boolean(s.moved),
    pinned: s.pinned, hidden: s.hidden, terminal: s.terminal, running: s.running, live: s.live, unseen: s.unseen, agentName: s.agentName, notify: s.notify || 0,
    lastPerm: s.lastPerm || null,
    attention: s.attention || null,
    workspace: workspaceView(s.cwd), // separate work area (#137): its branch, and whether its folder is gone
    folderMissing: folderMissing(s), // list rows need it too, so their menus don't offer schedule/handoff for a deleted folder
  };
}
/** Neither the session's folder nor its project folder exists any more: the chat is read-only. */
function folderMissing(s) {
  return Boolean((s.cwd || s.project) && !(s.cwd && fs.existsSync(s.cwd)) && !(s.project && fs.existsSync(s.project)));
}
function matches(s, q, projectNames) {
  if (!q) return true;
  // Also match what the UI shows: the project's display name, work-area name/branch, and ~-shortened paths
  const ws = workspaceView(s.cwd);
  const extra = (projectNames ? `\n${projectNames.get(s.project) || ''}\n${shortHome(s.cwd || '')}\n${s.project ? shortHome(s.project) : ''}` : '')
    + (ws ? `\n${ws.name || ''}\n${ws.branch || ''}` : '');
  const hay = `${s.title}\n${s.firstPrompt}\n${s.lastPrompt}\n${s.lastReply}\n${s.cwd}${extra}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}
function resolveCwd(p) {
  if (!p) return null;
  let abs = p.startsWith('~') ? path.join(HOME, p.slice(1)) : p;
  abs = path.resolve(abs);
  if (path.relative(HOME, abs).split(path.sep)[0] === '..' || path.isAbsolute(path.relative(HOME, abs))) throw new Error(tr('홈 디렉터리 밖은 열 수 없어요'));
  return abs;
}

function defaultCwd() {
  return store.getSettings().defaultCwd || (fs.statSync(path.join(HOME, 'workspace'), { throwIfNoEntry: false })?.isDirectory() ? '~/workspace' : '~');
}

const BOOT = Date.now();
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '?'; } })();

// ---------- routes ----------
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

const defaultPermFor = (tool, s = store.getSettings()) => {
  const tp = s.toolPerms?.[tool];
  if (tp && isValidPerm(tool, tp)) return tp;
  const def = s.defaultPerm || 'auto';
  return isValidPerm(tool, def) ? def : 'auto';
};

route('GET', '/api/state', async (req) => ({
  attention: await attentionSummary(), // { count, sig } — same items as Home's "Needs you" list
  settings: store.getSettings(),
  catalogs: catalogs(),
  permissions: permissionCatalogs({ t: tr }),
  vapidPublicKey,
  unread: store.unreadCount(),
  lastEventId: store.lastEventId(),
  runs: listRuns().filter((r) => r.status === 'running'),
  home: shortHome(HOME),
  tools: toolsMeta().map((t) => ({ ...t, installed: Boolean(binFor(t.id)) })),
  defaultCwd: defaultCwd(),
  version: VERSION,
  boot: BOOT, // changes on every start: lets the page tell a restarted server from the old one
  update: updateCached(),
  os: OS_NAME,
  features: { routines: ROUTINES_ENABLED },
  extensions: clientExtensionManifest(req.batonUser),
}));

// "Open in VS Code" (#179): the vscode:// link for a folder plus whether VS Code looks installed (setup guide if not).
// Only meaningful on this PC: the link opens the VS Code of whichever device clicks it.
route('GET', '/api/vscode', async (req, url) => {
  const abs = expandHome(url.searchParams.get('path') || '');
  if (!fs.existsSync(abs)) return [404, { error: tr('폴더가 없어요: {p}', { p: shortHome(abs) }) }];
  return { url: vscodeUrl(abs), os: VSCODE_OS, ...(await vscodeStatus({ fresh: url.searchParams.get('fresh') === '1' })) };
});

// ---------- connect without a subscription (API keys, own servers) ----------
route('POST', '/api/setup/connect', async (req) => {
  const b = await body(req);
  try { return { ok: true, ...(await connect(String(b.tool), String(b.kind), b.fields || {})), providers: await providersSummary() }; }
  catch (e) { return [400, { error: e.message }]; }
});
route('POST', '/api/setup/test', async (req) => {
  const b = await body(req);
  try { return await testConnection(String(b.tool)); } catch (e) { return [400, { error: e.message }]; }
});

// ---------- setup / onboarding ----------
route('GET', '/api/setup', async (req, url) => ({ ...(await setupStatus({ fresh: url.searchParams.get('fresh') === '1' })), local: isLocal(req) }));
route('POST', '/api/setup/probe', async (req) => {
  const b = await body(req);
  try { return await probeModels(b.baseUrl, b.apiKey); } catch (e) { return [400, { error: e.message }]; }
});
route('GET', '/api/setup/local-llms', async () => findLocalLlms());
// QR code for "scan this with your phone" (SVG built here, no third-party service sees the address)
route('GET', '/api/update', async () => checkUpdate());
route('POST', '/api/update/check', async () => checkUpdate({ force: true }));
route('POST', '/api/update/restart', async () => { restartSelf(server); return { ok: true }; });
route('GET', '/api/qr', async (req, url) => {
  const text = url.searchParams.get('text') || '';
  if (!text || text.length > 600) return [400, { error: 'text required' }];
  return { svg: qrSvg(text) };
});
route('POST', '/api/setup/jobs', async (req) => {
  const b = await body(req);
  try { return { job: publicJob(await startJob(String(b.action || ''), b.tool || null)) }; }
  catch (e) { return [400, { error: e.message }]; }
});
route('GET', '/api/setup/jobs', async () => ({ jobs: runningJobs() }));

// ---------- web terminal (#164): a real shell on this PC, shown in the browser ----------
// Like every other API call, the terminal is reached only by same-site JSON requests (see sameSiteHost in auth.js).

route('GET', '/api/terminals', async () => {
  const be = terminalBackend();
  return { supported: Boolean(be.kind), reason: be.reason || null, ack: store.getSettings().terminalAck === true, defaultCwd: defaultCwd(), terminals: listTerminals() };
});
route('POST', '/api/terminals', async (req) => {
  const b = await body(req);
  // the first terminal ever asks once (what it can do, that it also works from the phone); later ones just open
  if (store.getSettings().terminalAck !== true) {
    if (b.ack !== true) return [409, { error: 'confirm first', needAck: true }];
    store.updateSettings({ terminalAck: true });
  }
  let cwd;
  try { cwd = resolveCwd(String(b.cwd || defaultCwd())); } catch (e) { return [400, { error: e.message }]; }
  try { return { terminal: publicTerminal(openTerminal(cwd, { rows: b.rows, cols: b.cols })) }; }
  catch (e) { return [400, { error: e.message }]; }
});
route('POST', '/api/terminals/:id/input', async (req, url, { id }) => {
  const data = (await body(req)).data;
  if (typeof data !== 'string' || data.length > 1_000_000) return [400, { error: 'bad input' }];
  return { ok: writeTerminal(id, data) };
});
route('POST', '/api/terminals/:id/resize', async (req, url, { id }) => {
  const b = await body(req);
  return { ok: resizeTerminal(id, b.rows, b.cols) };
});
route('POST', '/api/terminals/:id/close', async (req, url, { id }) => {
  return { ok: closeTerminal(id) };
});
route('POST', '/api/setup/jobs/:id/input', async (req, url, { id }) => ({ ok: jobInput(id, (await body(req)).text || '') }));
route('POST', '/api/setup/jobs/:id/stop', async (req, url, { id }) => ({ ok: stopJob(id) }));

route('GET', '/api/home', async () => {
  const sessions = await decoratedSessions();
  const projects = await projectsList();
  const attention = await attentionList(sessions);
  const live = sessions.filter((s) => s.live && !s.attention).slice(0, 12);
  // Runs the user didn't start themselves (automated, external runs) are not "where I left off": they get
  // their own Home widget instead of crowding "Continue". Live and pinned ones still show at the top.
  const unattended = (s) => s.automated || s.delegated;
  const recent = sessions.filter((s) => !s.live && !s.attention && !unattended(s)).slice(0, 10);
  const bg = sessions.filter((s) => !s.live && unattended(s));
  const dayStart = new Date().setHours(0, 0, 0, 0);
  const pinned = sessions.filter((s) => s.pinned).slice(0, 10);
  const visibleProjects = projects.filter((p) => !p.archived && !p.missing);
  const activeProjects = [...visibleProjects].sort((a, b) => b.lastActivity - a.lastActivity).slice(0, 6);
  const week = sessions.filter((s) => !unattended(s) && Date.now() - s.updated < 7 * DAY);
  return {
    attention: attention.map(sessionView), attentionSig: attentionSig(attention),
    live: live.map(sessionView), recent: recent.map(sessionView), pinned: pinned.map(sessionView),
    activeProjects,
    unattended: { items: bg.slice(0, 4).map(sessionView), total: bg.length, today: bg.filter((s) => s.updated >= dayStart).length },
    stats: { sessions: sessions.length, projects: visibleProjects.length, week: week.length, weekProjects: new Set(week.map((s) => s.project)).size },
    runs: listRuns().slice(0, 10), unread: store.unreadCount(),
  };
});

// ---------- session boxes: saved keyword views (see boxes.js) ----------
route('GET', '/api/boxes', async () => {
  const sessions = await decoratedSessions();
  return {
    items: listBoxes().map((b) => {
      const hits = sessions.filter(boxMatcher(b));
      return { ...b, n: hits.length, last: hits[0]?.updated || null };
    }),
  };
});
route('GET', '/api/boxes/:id', async (req, url, { id }) => {
  const box = listBoxes().find((b) => b.id === decodeURIComponent(id));
  if (!box) return [404, { error: tr('보관함을 찾을 수 없어요') }];
  const hits = (await decoratedSessions()).filter(boxMatcher(box)); // newest first
  // every match's time for the per-day chart; full rows for the newest ones
  return { box, total: hits.length, times: hits.map((s) => s.updated), items: hits.slice(0, 300).map(sessionView) };
});
route('POST', '/api/boxes', async (req) => {
  try { return saveBox(await body(req)); } catch (e) { return [400, { error: e.message }]; }
});
route('DELETE', '/api/boxes/:id', async (req, url, { id }) => {
  deleteBox(decodeURIComponent(id));
  return { ok: true };
});

route('GET', '/api/sessions', async (req, url) => {
  const sp = url.searchParams;
  let list = await decoratedSessions({ includeHidden: sp.get('hidden') === '1' });
  const tool = sp.get('tool');
  if (tool) list = list.filter((s) => s.tool === tool);
  const project = sp.get('project');
  if (project) list = list.filter((s) => s.project === project);
  if (sp.get('hidden') === '1') list = list.filter((s) => s.hidden);
  if (sp.get('automated') === '1') list = list.filter((s) => s.automated || s.delegated); // Home widget's "all"
  const q = sp.get('q');
  if (q) {
    const projectNames = new Map((await projectsList()).map((p) => [p.id, p.name]));
    list = list.filter((s) => matches(s, q, projectNames));
  }
  // sort=recent: plain newest-first (pickers); default keeps pinned and live sessions on top (session list)
  if (sp.get('sort') === 'recent') list.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  else list.sort((a, b) => (b.pinned - a.pinned) || (b.live - a.live) || ((b.updated || 0) - (a.updated || 0)));
  const offset = Number(sp.get('offset') || 0), limit = Math.min(200, Number(sp.get('limit') || 60));
  return { total: list.length, items: list.slice(offset, offset + limit).map(sessionView) };
});

route('GET', '/api/sessions/:tool/:id', async (req, url, { tool, id }) => {
  const sid = decodeURIComponent(id);
  const metaOnly = url.searchParams.get('meta') === '1';
  const s = await findSession(tool, sid);
  if (!s) {
    // A brand-new Baton run can ask before its session file is indexed: open it from the run so the question shows.
    const run = activeRunFor(`${tool}:${sid}`);
    if (!run) return [404, { error: tr('세션을 찾을 수 없어요') }];
    if (metaOnly) return { session: { terminal: null, background: false, running: run.id } };
    const row = runOnlySession(run);
    return { session: { ...sessionView(row), inGit: hasGitDir(row.cwd) }, ...pageMessages([], null, 80), messages: [], run: publicRun(run), outcome: null, pendingAsk: null, askMcpStrict: false, links: { from: [], to: [] } };
  }
  if (metaOnly) return { session: await getSessionLiveState(s) };
  const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : null;
  const from = Number(url.searchParams.get('from') || NaN);
  const msgs = await readMessages(s);
  const limit = Number(url.searchParams.get('limit') || 80);
  // A chat refresh can keep history the user has already paged into view.
  const pageSize = before === null && Number.isSafeInteger(from) && from >= 0 ? Math.max(limit, msgs.length - from) : limit;
  const page = pageMessages(msgs, before, pageSize);
  const list = await decoratedSessions({ includeHidden: true });
  const view = list.find((x) => x.key === s.key) || s;
  if (url.searchParams.get('seen') !== '0') store.patchSessionMeta(s.key, { last_seen: Math.max(Date.now(), s.updated) });
  const run = activeRunFor(s.key);
  const byKey = new Map(list.map((x) => [x.key, x]));
  const lk = linksOf(s.key);
  const describe = (l) => { const x = byKey.get(l.key); const [tool, ...rest] = l.key.split(':'); return { key: l.key, tool, id: rest.join(':'), title: x?.title || null, created: l.created }; };
  const links = { from: lk.from.map(describe), to: lk.to.map(describe) };
  let pendingAsk = run ? null : store.getPendingAsk(s.key);
  // If the session was continued outside Baton (e.g. PC terminal) after the ask/outcome turn ended, expire the stale card.
  if (pendingAsk && continuedOutside(s, pendingAsk.at)) {
    store.clearPendingAsk(s.key, pendingAsk.requestId);
    pendingAsk = null;
  }
  let outcome = run ? null : store.getRunOutcome(s.key);
  if (outcome && continuedOutside(s, outcome.at)) {
    store.clearRunOutcome(s.key);
    outcome = null;
  }
  const metaRow = store.getSessionMeta(s.key);
  // Runs where Baton verified structured ask tooling (Claude AskUserQuestion or loaded MCP ask_user) use strict plain-text fallback
  // unless the session was later continued outside Baton (e.g. PC terminal).
  const askMcpStrict = Boolean(metaRow?.ask_mcp_at && !continuedOutside(s, metaRow.ask_mcp_at));
  return { session: { ...sessionView(view), inGit: hasGitDir(view.cwd) }, ...page, messages: page.messages.map((message) => {
    const { imageRefs, ...m } = slimMessage(message);
    return { ...m, ...(imageRefs?.length ? { imageUrls: imageRefs.map((ref) => `/api/sessions/claude/${encodeURIComponent(s.id)}/images/${ref}`) } : {}) };
  }), run: run ? publicRun(run) : null, outcome, pendingAsk, askMcpStrict, links };
});

// dismiss the "last run hit the limit / was blocked / failed" card in a chat
route('DELETE', '/api/sessions/:tool/:id/outcome', async (req, url, { tool, id }) => {
  store.clearRunOutcome(`${tool}:${decodeURIComponent(id)}`);
  return { ok: true };
});

// dismiss a persisted non-blocking MCP ask_user card in a chat (reject stale requestId with 409)
route('DELETE', '/api/sessions/:tool/:id/ask', async (req, url, { tool, id }) => {
  const key = `${tool}:${decodeURIComponent(id)}`;
  let expected = url.searchParams.get('requestId') || null;
  if (!expected) {
    try { const b = await body(req); if (b?.requestId) expected = String(b.requestId); } catch { /* empty body */ }
  }
  const r = store.clearPendingAsk(key, expected);
  if (!r.ok && r.stale) return [409, { error: tr('이미 새 질문으로 바뀌었어요. 화면을 새로고침해주세요'), code: 'STALE_ASK' }];
  return { ok: true, cleared: r.cleared };
});

route('POST', '/api/sessions/:tool/:id/meta', async (req, url, { tool, id }) => {
  const b = await body(req);
  const patch = {};
  if ('pinned' in b) patch.pinned = Boolean(b.pinned);
  if ('hidden' in b) patch.hidden = Boolean(b.hidden);
  if ('title' in b) patch.title = b.title ? String(b.title).slice(0, 200) : null;
  if ('notify' in b) patch.notify = Number(b.notify) < 0 ? -1 : 0; // -1 = muted, 0 = default (notify)
  return store.patchSessionMeta(`${tool}:${decodeURIComponent(id)}`, patch);
});

route('POST', '/api/sessions/:tool/:id/memory', async (req, url, { tool, id }) => {
  try { return await memory.saveSessionToMemory(tool, decodeURIComponent(id)); }
  catch (e) { return [e.code === 'NOT_FOUND' ? 404 : 400, { error: e.message }]; }
});

// Images from the composer: claude/codex take them as files/blocks from Baton's data dir;
// agy can only read files inside its workspace, so those go to <cwd>/.baton-uploads (git-ignored).
const IMG_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
function decodeImages(list) {
  if (!Array.isArray(list) || !list.length) return [];
  if (list.length > 8) throw new Error(tr('이미지는 한 번에 8장까지 보낼 수 있어요'));
  return list.map((im) => {
    const ext = IMG_EXT[im?.mime];
    if (!ext || typeof im.data !== 'string') throw new Error(tr('지원하지 않는 이미지 형식이에요'));
    const buf = Buffer.from(im.data, 'base64');
    if (buf.length > 12e6) throw new Error(tr('이미지가 너무 커요'));
    return { ext, mime: im.mime, buf };
  });
}
async function saveImages(tool, cwd, decoded) {
  if (!decoded.length) return [];
  const dir = tool === 'agy' ? path.join(cwd, '.baton-uploads') : path.join(ROOT, 'data', 'uploads', new Date().toISOString().slice(0, 10));
  await fsp.mkdir(dir, { recursive: true });
  if (tool === 'agy') await fsp.writeFile(path.join(dir, '.gitignore'), '*\n').catch(() => {});
  const out = [];
  for (const im of decoded) {
    const file = path.join(dir, `img-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}.${im.ext}`);
    await fsp.writeFile(file, im.buf);
    out.push({ path: file, mime: im.mime });
  }
  return out;
}

route('POST', '/api/run', async (req) => {
  const b = await body(req);
  let cwd = null, title = null, created = null, decodedImages = [], runPerm;
  if (!TOOL_IDS.includes(b.tool)) return [400, { error: 'unknown tool' }];
  try { runPerm = normalizePerm(b.tool, b.perm || defaultPermFor(b.tool)); } catch (e) { return [400, { error: e.message }]; }
  try { decodedImages = decodeImages(b.images); } catch (e) { return [400, { error: e.message }]; }
  if (b.sessionId) {
    const s = await findSession(b.tool, b.sessionId);
    if (!s) return [404, { error: tr('세션을 찾을 수 없어요') }];
    // A session in a removed work area must not continue in the original project folder.
    try { cwd = sessionFolder(s, HOME); } catch (e) { return [409, { error: e.message, code: e.code }]; }
    if (!cwd || !fs.existsSync(cwd)) return [400, { error: tr('폴더가 없어요: {p}', { p: shortHome(cwd || s.cwd || s.project || '') }), code: 'NO_DIR' }];
    title = store.sessionTitle(s.key, s.title);
  } else {
    cwd = resolveCwd(b.cwd || defaultCwd());
    try { assertWorkspaceUsable(cwd); } catch (e) { return [409, { error: e.message, code: e.code }]; } // never re-create a removed work area as a plain folder
    if (!fs.existsSync(cwd)) {
      if (!b.mkdir) return [400, { error: tr('폴더가 없어요: {p}', { p: shortHome(cwd) }), code: 'NO_DIR' }];
      await fsp.mkdir(cwd, { recursive: true });
    }
    if (b.workspace && typeof b.workspace === 'object') {
      // Validate tool/prompt before creating a git worktree so invalid requests never leave empty work areas behind.
      if (!TOOL_IDS.includes(b.tool)) return [400, { error: 'unknown tool' }];
      if (!String(b.prompt || '').trim()) return [400, { error: 'empty prompt' }];
      if (!binFor(b.tool)) return [400, { error: tr('{name}가 설치되어 있지 않아요. 설정 → 시작하기에서 설치할 수 있어요', { name: b.tool }) }];
      // Work area (#137): verify an existing worktree, open an existing branch, or create a fresh worktree.
      // If that fails, stop — never silently fall back to the original folder.
      try {
        if (b.workspace.mode === 'existing') {
          let targetPath = '';
          try { targetPath = resolveCwd(String(b.workspace.path || '')); } catch (e) { return [400, { error: e.message }]; }
          created = await verifyExistingWorkspace({
            cwd,
            path: targetPath,
            branch: String(b.workspace.branch || ''),
            detached: Boolean(b.workspace.detached),
          });
        } else if (b.workspace.mode === 'branch') {
          created = await openBranchWorkspace({
            cwd,
            branch: String(b.workspace.branch || ''),
            ref: b.workspace.ref ? String(b.workspace.ref) : '',
            copySettings: b.workspace.copySettings !== false,
          });
        } else {
          created = await createWorkspace({
            cwd, name: String(b.workspace.name || ''), prompt: String(b.prompt || ''),
            base: b.workspace.base === 'current' ? 'current' : 'default',
            prefix: b.workspace.prefix !== undefined ? String(b.workspace.prefix) : undefined,
            copySettings: b.workspace.copySettings !== false,
          });
        }
      } catch (e) {
        const status = (e.code === 'WORKSPACE_CHANGED' || e.code === 'BRANCH_CONFLICT' || e.code === 'BRANCH_IN_USE' || e.code === 'WORKSPACE_GONE' || e.code === 'WORKSPACE_REMOVING') ? 409 : 400;
        return [status, { error: e.message, code: e.code || 'WORKSPACE_FAILED' }];
      }
      cwd = created.cwd;
    }
    title = clip(b.prompt, 60);
  }
  let releaseWorkspace = () => {};
  try { releaseWorkspace = holdWorkspace(cwd, { tool: b.tool, title }); } catch (e) { return [409, { error: e.message, code: e.code }]; }
  try {
    let images = [];
    if (decodedImages.length) {
      assertWorkspaceUsable(cwd);
      try { images = await saveImages(b.tool, cwd, decodedImages); } catch (e) { return [400, { error: e.message }]; }
    }
    const prompt0 = String(b.prompt || '');
    const sessionKey = b.sessionId ? `${b.tool}:${b.sessionId}` : null;
    if (sessionKey && b.askRequestId) {
      const curAsk = store.getPendingAsk(sessionKey);
      if (curAsk && curAsk.requestId !== String(b.askRequestId)) {
        return [409, { error: tr('이미 새 질문으로 바뀌었어요. 화면을 새로고침해주세요'), code: 'STALE_ASK' }];
      }
    }
    const prompt1 = sessionKey ? consumeMoveNote(sessionKey, prompt0) : prompt0;
    const splitMeta = sessionKey ? store.getKV(`split_ws_note:${sessionKey}`, null) : null;
    const mem = await memory.withMemory({ tool: b.tool, sessionId: b.sessionId || null, cwd, prompt: prompt1 });
    assertWorkspaceUsable(cwd);
    // First turn of a new or newly-split session in a work area: which folder/branch it owns and how to push (hidden from the chat).
    const readOnly = permTier(b.tool, runPerm) === 'plan';
    const joiningExisting = !b.sessionId && !splitMeta && (!created || Boolean(created.reused));
    const wsNote = (!b.sessionId || splitMeta)
      ? workspaceNote(cwd, { ...(created || splitMeta || {}), existing: joiningExisting, readOnly })
      : '';
    const run = startRun({
      tool: b.tool, sessionId: b.sessionId || null, cwd, prompt: prompt0, wirePrompt: wsNote ? `${mem.wirePrompt}\n\n${wsNote}` : mem.wirePrompt,
      model: b.model || null, effort: b.effort || null, perm: runPerm,
      title, images, initialEvents: mem.memoryEvent ? [mem.memoryEvent] : null, user: req.batonUser || null,
    });
    // Consume pending_ask and split note only after the new run is accepted and spawned (4xx failures preserve them).
    if (sessionKey) {
      store.clearPendingAsk(sessionKey);
      if (splitMeta) store.setKV(`split_ws_note:${sessionKey}`, null);
    }
    if (run.sessionId) mem.markSeen(run.sessionId);
    else {
      const listener = (ev) => { if (ev.t === 'session') { mem.markSeen(ev.id); run.listeners.delete(listener); } };
      run.listeners.add(listener);
    }
    const workspace = created
      ? {
          name: created.name,
          branch: created.branch,
          current: created.current,
          moved: Boolean(created.moved),
          path: created.path,
          repo: created.repo,
          project: shortHome(created.repo),
          base: created.base,
          copied: created.copied,
          warnings: created.warnings,
          reused: Boolean(created.reused),
          isMain: Boolean(created.isMain),
          externalBranch: Boolean(created.externalBranch),
        }
      : undefined;
    return { run: publicRun(run), workspace };
  } catch (e) {
    const status = (e.code === 'BUSY' || e.code === 'WORKSPACE_GONE' || e.code === 'WORKSPACE_REMOVING') ? 409 : 400;
    return [status, { error: e.message, ...(e.code ? { code: e.code } : {}), ...(e.runId ? { runId: e.runId } : {}) }];
  } finally {
    releaseWorkspace();
  }
});

// New-chat screen: can this folder get a separate work area, and is another AI working in it right now? (#137)
route('GET', '/api/workspaces/inspect', async (req, url) => {
  let cwd;
  try { cwd = resolveCwd(url.searchParams.get('cwd') || defaultCwd()); } catch { return { git: false }; }
  const w = workspaceFor(cwd);
  if (w && isGone(w)) return { git: false, gone: true, branch: w.branch, project: shortHome(w.repo) };
  if (!fs.existsSync(cwd)) return { git: false };
  const live = (await decoratedSessions()).filter((s) => s.live);
  const includeDirty = url.searchParams.get('includeDirty') === '1';
  try { return await inspectFolder(cwd, { liveSessions: live, includeDirty }); } catch { return { git: false }; }
});

// New-chat screen: active worktrees + unchecked-out local/remote branches of this project.
route('GET', '/api/workspaces/targets', async (req, url) => {
  let cwd;
  try { cwd = resolveCwd(url.searchParams.get('cwd') || defaultCwd()); } catch { return { git: false, worktrees: [], branches: [] }; }
  const w = workspaceFor(cwd);
  if (w && isGone(w)) cwd = w.repo;
  if (!fs.existsSync(cwd)) return { git: false, worktrees: [], branches: [] };
  const live = (await decoratedSessions()).filter((s) => s.live);
  const fetch = url.searchParams.get('fetch') === '1';
  try { return await listWorkspaceTargets(cwd, { liveSessions: live, fetch }); }
  catch { return { git: false, worktrees: [], branches: [] }; }
});

// Lightweight async status for a live Baton work area (merge badge & dirty count for chat banners).
route('GET', '/api/workspaces/status', async (req, url) => {
  const raw = url.searchParams.get('path');
  if (!raw) return [400, { error: tr('작업 공간 경로가 필요해요') }];
  let cwd;
  try { cwd = resolveCwd(raw); } catch (e) { return [400, { error: e.message }]; }
  const w = workspaceFor(cwd);
  if (!w) return [404, { error: tr('작업 공간을 찾을 수 없어요'), code: 'NOT_FOUND' }];
  const view = workspaceView(w.path);
  if (!view || view.gone) return { ...view, gone: true, dirty: 0, merged: false, prNumber: null, prUrl: null };
  const fresh = url.searchParams.get('fresh') === '1';
  const [mergedMap, dirty] = await Promise.all([
    mergedStatesOf(w.repo, [w], { fresh }).catch(() => new Map()),
    gitDirtyCount(w.path, { fresh }).catch(() => 0),
  ]);
  const m = mergedMap.get(w.path);
  return {
    ...view,
    dirty,
    merged: Boolean(m?.merged && dirty === 0),
    prNumber: m?.pr?.number || null,
    prUrl: m?.pr?.url || null,
  };
});

// Inspect a moved Baton work area (both original owned branch and current HEAD) before adopting, reverting, or splitting.
route('GET', '/api/workspaces/moved-check', async (req, url) => {
  const raw = url.searchParams.get('path');
  if (!raw) return [400, { error: tr('작업 공간 경로가 필요해요') }];
  let cwd;
  try { cwd = resolveCwd(raw); } catch (e) { return [400, { error: e.message }]; }
  const { liveSessions, activeRuns } = await originalFolderActivity();
  try { return await inspectMovedWorkspace(cwd, { liveSessions, activeRuns }); }
  catch (e) { return [e.code === 'NOT_FOUND' ? 404 : 400, { error: e.message, code: e.code || null }]; }
});

route('POST', '/api/workspaces/adopt-branch', async (req) => {
  const b = await body(req);
  if (!b?.path) return [400, { error: tr('작업 공간 경로가 필요해요') }];
  let cwd;
  try { cwd = resolveCwd(String(b.path)); } catch (e) { return [400, { error: e.message }]; }
  const getActiveRuns = () => [
    ...listRuns().filter((r) => r.status === 'running'),
    ...listRoutineRuns({ status: 'running', limit: 100 }).map((r) => ({
      status: 'running', cwd: r.cwd, id: `routine:${r.id}`,
      sessionKey: r.lastStep?.status === 'running' ? r.lastStep.sessionKey : null,
    })),
  ];
  const live = (await decoratedSessions({ includeHidden: true })).filter((s) => s.live || s.running);
  try {
    const r = await adoptCurrentBranch(cwd, {
      deleteOwnedBranch: Boolean(b.deleteOwnedBranch),
      confirmToken: b.confirmToken ? String(b.confirmToken) : null,
      liveSessions: live,
      activeRuns: getActiveRuns(),
      getActiveRuns,
    });
    await forceRefresh();
    return r;
  } catch (e) {
    const status = e.code === 'NOT_FOUND' ? 404
      : (e.code === 'RUNNING' || e.code === 'STATE_CHANGED' || e.code === 'CANNOT_ADOPT' || e.code === 'WORKSPACE_GONE' ? 409 : 400);
    return [status, { error: e.message, code: e.code || null, ...(e.check ? { check: e.check } : {}) }];
  }
});

route('POST', '/api/workspaces/revert-branch', async (req) => {
  const b = await body(req);
  if (!b?.path) return [400, { error: tr('작업 공간 경로가 필요해요') }];
  let cwd;
  try { cwd = resolveCwd(String(b.path)); } catch (e) { return [400, { error: e.message }]; }
  const getActiveRuns = () => [
    ...listRuns().filter((r) => r.status === 'running'),
    ...listRoutineRuns({ status: 'running', limit: 100 }).map((r) => ({
      status: 'running', cwd: r.cwd, id: `routine:${r.id}`,
      sessionKey: r.lastStep?.status === 'running' ? r.lastStep.sessionKey : null,
    })),
  ];
  const live = (await decoratedSessions({ includeHidden: true })).filter((s) => s.live || s.running);
  try {
    const r = await revertMovedBranch(cwd, {
      splitCurrent: Boolean(b.splitCurrent),
      confirmToken: b.confirmToken ? String(b.confirmToken) : null,
      liveSessions: live,
      activeRuns: getActiveRuns(),
      getActiveRuns,
    });
    await gitInfo(cwd, { fresh: true }).catch(() => null);
    await forceRefresh();
    return r;
  } catch (e) {
    const status = e.code === 'NOT_FOUND' ? 404
      : (e.code === 'RUNNING' || e.code === 'STATE_CHANGED' || e.code === 'CANNOT_REVERT' || e.code === 'CANNOT_SPLIT' || e.code === 'WORKSPACE_GONE' ? 409 : 400);
    return [status, { error: e.message, code: e.code || null, ...(e.check ? { check: e.check } : {}) }];
  }
});

// Phase 2 (#137): check merge/dirty/.env/running status before removing a Baton work area.
route('GET', '/api/workspaces/removal-check', async (req, url) => {
  const raw = url.searchParams.get('path');
  if (!raw) return [400, { error: tr('작업 공간 경로가 필요해요') }];
  let cwd;
  try { cwd = resolveCwd(raw); } catch (e) { return [400, { error: e.message }]; }
  const activeRuns = listRuns().filter((r) => r.status === 'running');
  const [live, servers] = await Promise.all([
    decoratedSessions({ includeHidden: true }).then((xs) => xs.filter((s) => s.live || s.running)),
    listServers().catch(() => []),
  ]);
  try { return await inspectWorkspaceForRemoval(cwd, { liveSessions: live, activeRuns, runningServers: servers }); }
  catch (e) { return [e.code === 'NOT_FOUND' ? 404 : 400, { error: e.message, code: e.code || null }]; }
});

// Phase 2 (#137): remove a Baton work area (and optionally its local branch), keeping its DB row so old chats stay read-only.
route('POST', '/api/workspaces/remove', async (req) => {
  const b = await body(req);
  if (!b?.path) return [400, { error: tr('작업 공간 경로가 필요해요') }];
  let cwd;
  try { cwd = resolveCwd(String(b.path)); } catch (e) { return [400, { error: e.message }]; }
  const getActiveRuns = () => listRuns().filter((r) => r.status === 'running');
  const [live, servers] = await Promise.all([
    decoratedSessions({ includeHidden: true }).then((xs) => xs.filter((s) => s.live || s.running)),
    listServers().catch(() => []),
  ]);
  const stopServersFn = async (list) => {
    const failed = [];
    for (const s of list) {
      try {
        if (s.id) await stopServer(s.id);
        else if (s.pid) {
          const r = await stopPort(s.pid);
          if (r && r.ok === false) failed.push(s);
        }
      } catch {
        failed.push(s);
      }
    }
    invalidatePorts();
    const after = await listServers().catch(() => []);
    for (const s of list) {
      if (failed.includes(s)) continue;
      const stillUp = after.some((x) => x.running && x.port === s.port && x.rawCwd && isInside(realDir(x.rawCwd), realDir(cwd)));
      if (stillUp) failed.push(s);
    }
    return { failed };
  };
  try {
    const wRepo = workspaceFor(cwd)?.repo || null;
    const r = await removeWorkspace(cwd, {
      force: Boolean(b.force),
      deleteBranch: b.deleteBranch !== false,
      forceDeleteBranch: Boolean(b.forceDeleteBranch),
      deleteOwnedBranch: Boolean(b.deleteOwnedBranch),
      confirmToken: b.confirmToken ? String(b.confirmToken) : null,
      liveSessions: live,
      activeRuns: getActiveRuns(),
      getActiveRuns,
      runningServers: servers,
      stopServersFn,
    });
    // Saved dev servers of the removed folder would stay listed (and be restarted on boot) in a folder that is gone.
    for (const s of servers) {
      if (!s.saved || !s.id || !s.rawCwd || !isInside(realDir(s.rawCwd), r.rawPath)) continue;
      await removeServer(s.id).catch(() => {});
    }
    const repoSync = (!b.skipSyncCheck && wRepo) ? await inspectRepoSync(wRepo, { fetch: true }).catch(() => null) : null;
    await forceRefresh();
    return { ...r, repoSync };
  } catch (e) {
    const status = e.code === 'NOT_FOUND' ? 404
      : (e.code === 'RUNNING' || e.code === 'NEEDS_CONFIRM' || e.code === 'STATE_CHANGED' || e.code === 'SERVER_STOP_FAILED' ? 409 : 400);
    return [status, { error: e.message, code: e.code || null, ...(e.check ? { check: e.check } : {}) }];
  }
});

route('GET', '/api/runs', async () => ({ runs: listRuns() }));
route('POST', '/api/runs/:id/stop', async (req, url, { id }) => ({ ok: stopRun(id) }));
route('POST', '/api/runs/:id/answer', async (req, url, { id }) => { const b = await body(req); return answerRun(id, String(b.requestId || ''), b.answers && typeof b.answers === 'object' ? b.answers : null) ? { ok: true } : [409, { error: tr('이미 답했거나 끝난 질문이에요') }]; });
route('GET', '/api/runs/:id/approval/:requestId', async (req, url, { id, requestId }) => {
  let reqId;
  try { reqId = decodeURIComponent(requestId); } catch { return [400, { error: tr('잘못된 요청이에요') }]; }
  const data = getPendingApprovalInput(id, reqId);
  return data || [404, { error: tr('이미 처리했거나 끝난 승인 요청이에요') }];
});
route('POST', '/api/runs/:id/approval', async (req, url, { id }) => {
  const b = await body(req);
  const behavior = b?.behavior === 'allow' || b?.behavior === 'deny' ? b.behavior : null;
  if (!behavior) return [400, { error: tr('허용 또는 거절을 선택해주세요') }];
  const scope = b.scope == null ? 'once' : String(b.scope);
  const destination = typeof b.destination === 'string' && b.destination ? b.destination : null;
  const reason = typeof b.reason === 'string' ? b.reason : '';
  const r = respondApprovalResult(id, String(b.requestId || ''), { behavior, scope, destination, reason });
  return r.ok ? { ok: true } : [r.status || 409, { error: r.error, ...(r.code ? { code: r.code } : {}) }];
});

route('GET', '/api/projects', async () => {
  const projects = await projectsList();
  projects.sort((a, b) => (b.pinned - a.pinned) || (b.lastActivity - a.lastActivity));
  return { items: projects };
});

/** Resolve a project's Git root: the original folder by default, or one of its live Baton work areas (#137 phase 2). */
function resolveProjectGitTarget(projectId, areaParam) {
  if (!areaParam) return { root: projectId, workspace: null };
  let target;
  try { target = resolveCwd(areaParam); } catch { return null; }
  const w = workspacesOf(projectId).find((x) => !isGone(x) && sameDir(x.path, target));
  if (!w) return null;
  return { root: w.path, workspace: workspaceView(w.path) };
}

route('GET', '/api/projects/:pid', async (req, url, { pid }) => {
  const id = decodeURIComponent(pid);
  const projects = await projectsList();
  const p = projects.find((x) => x.id === id);
  if (!p) return [404, { error: tr('프로젝트를 찾을 수 없어요') }];
  const fresh = url.searchParams.get('fresh') === '1';
  const all = await decoratedSessions();
  const sessions = all.filter((s) => s.project === id).map(sessionView);
  const activeAreas = workspacesOf(id).filter((w) => !isGone(w)).slice().reverse(); // newest first, never hide recent areas
  const loadAreas = async () => {
    const [mergedMap] = await Promise.all([mergedStatesOf(id, activeAreas, { fresh }).catch(() => new Map())]);
    const out = [];
    for (let i = 0; i < activeAreas.length; i += 6) {
      // the chips only show the changed-file count and merge badge: one `git status` per work area, not a full gitInfo
      const batch = await Promise.all(activeAreas.slice(i, i + 6).map(async (w) => {
        const view = workspaceView(w.path);
        const dirty = await gitDirtyCount(w.path, { fresh });
        const m = mergedMap.get(w.path);
        return {
          ...view,
          dirty,
          merged: Boolean(m?.merged && dirty === 0),
          prNumber: m?.pr?.number || null,
          prUrl: m?.pr?.url || null,
        };
      }));
      out.push(...batch);
    }
    return out;
  };
  const [git, services, servers, workAreas, repoSync] = await Promise.all([
    p.missing ? null : gitInfo(id, { fresh }),
    p.missing ? [] : projectServices(id).catch(() => []),
    listServers({ project: id }).catch(() => []),
    p.missing ? [] : loadAreas(),
    p.missing ? null : inspectRepoSync(id, { fetch: fresh }).catch(() => null),
  ]);
  return { project: p, sessions, git, services, servers, workspaces: activeAreas.length, workAreas, repoSync };
});

// Phase 3 (#137): check or safely fast-forward the original project checkout to origin/<default> after merging work areas.
route('GET', '/api/projects/:pid/git/sync', async (req, url, { pid }) => {
  const id = decodeURIComponent(pid);
  const projects = await projectsList();
  if (!projects.some((x) => x.id === id)) return [404, { error: tr('프로젝트를 찾을 수 없어요') }];
  const repoSync = await inspectRepoSync(id, { fetch: url.searchParams.get('fetch') === '1' }).catch(() => null);
  return { repoSync };
});
route('POST', '/api/projects/:pid/git/sync', async (req, url, { pid }) => {
  const id = decodeURIComponent(pid);
  const projects = await projectsList();
  if (!projects.some((x) => x.id === id)) return [404, { error: tr('프로젝트를 찾을 수 없어요') }];
  const activeRuns = listRuns().filter((r) => r.status === 'running');
  const live = (await decoratedSessions({ includeHidden: true })).filter((s) => s.live || s.running);
  try {
    const r = await syncRepoFastForward(id, { liveSessions: live, activeRuns });
    await gitInfo(id, { fresh: true }).catch(() => null);
    await forceRefresh();
    return r;
  } catch (e) {
    const status = (e.code === 'RUNNING' || e.code === 'DIRTY' || e.code === 'DIVERGED') ? 409 : 400;
    return [status, { error: e.message, code: e.code || null }];
  }
});

// The original folder's branch switcher: everything that could be mid-work there (an AI session or routine
// running in it, the user's own CLI open on this PC) blocks the switch.
async function originalFolderActivity() {
  const activeRuns = [
    ...listRuns().filter((r) => r.status === 'running'),
    ...listRoutineRuns({ status: 'running', limit: 100 }).map((r) => ({
      status: 'running',
      cwd: r.cwd,
      id: `routine:${r.id}`,
      sessionKey: r.lastStep?.status === 'running' ? r.lastStep.sessionKey : null,
    })),
  ];
  const liveSessions = (await decoratedSessions({ includeHidden: true })).filter((s) => s.live || s.running);
  return { liveSessions, activeRuns };
}
route('GET', '/api/projects/:pid/git/branches', async (req, url, { pid }) => {
  const id = decodeURIComponent(pid);
  const projects = await projectsList();
  const p = projects.find((x) => x.id === id);
  if (!p || p.missing) return [404, { error: tr('프로젝트를 찾을 수 없어요') }];
  const query = url.searchParams.get('q') || '';
  const fetch = url.searchParams.get('fetch') === '1';
  try { return await listSwitchBranches(id, { ...(await originalFolderActivity()), query, fetch }); }
  catch (e) { return [400, { error: e.message, code: e.code || null }]; }
});
route('POST', '/api/projects/:pid/git/switch', async (req, url, { pid }) => {
  const id = decodeURIComponent(pid);
  const projects = await projectsList();
  const p = projects.find((x) => x.id === id);
  if (!p || p.missing) return [404, { error: tr('프로젝트를 찾을 수 없어요') }];
  const b = await body(req);
  try {
    const preview = typeof b.preview === 'string';
    const r = await switchRepoBranch(id, preview ? b.preview : b.branch, { getActivity: originalFolderActivity, preview });
    await gitInfo(id, { fresh: true }).catch(() => null);
    await forceRefresh();
    return r;
  } catch (e) {
    const conflict = ['RUNNING', 'DIRTY', 'GIT_BUSY', 'DETACHED_COMMITS', 'IN_USE'].includes(e.code);
    return [conflict ? 409 : 400, { error: e.message, code: e.code || null }];
  }
});

route('GET', '/api/projects/:pid/git', async (req, url, { pid }) => {
  const id = decodeURIComponent(pid);
  const projects = await projectsList();
  if (!projects.some((x) => x.id === id)) return [404, { error: tr('프로젝트를 찾을 수 없어요') }];
  const target = resolveProjectGitTarget(id, url.searchParams.get('area') || '');
  if (!target) return [404, { error: tr('작업 공간을 찾을 수 없어요') }];
  const fresh = url.searchParams.get('fresh') === '1';
  return { git: await gitInfo(target.root, { fresh }), workspace: target.workspace };
});

route('GET', '/api/projects/:pid/git/diff', async (req, url, { pid }) => {
  const id = decodeURIComponent(pid);
  const projects = await projectsList();
  if (!projects.some((x) => x.id === id)) return [404, { error: tr('프로젝트를 찾을 수 없어요') }];
  const target = resolveProjectGitTarget(id, url.searchParams.get('area') || '');
  if (!target) return [404, { error: tr('작업 공간을 찾을 수 없어요') }];
  try { return await gitWorkingDiff(target.root, url.searchParams.get('file') || null); }
  catch (e) { return [400, { error: e.message }]; }
});

route('GET', '/api/projects/:pid/git/commit/:hash', async (req, url, { pid, hash }) => {
  const id = decodeURIComponent(pid);
  const projects = await projectsList();
  if (!projects.some((x) => x.id === id)) return [404, { error: tr('프로젝트를 찾을 수 없어요') }];
  const target = resolveProjectGitTarget(id, url.searchParams.get('area') || '');
  if (!target) return [404, { error: tr('작업 공간을 찾을 수 없어요') }];
  try { return await gitCommitDiff(target.root, hash, url.searchParams.get('file') || null); }
  catch (e) { return [400, { error: e.message }]; }
});

route('POST', '/api/projects/:pid/meta', async (req, url, { pid }) => {
  const id = decodeURIComponent(pid);
  const b = await body(req);
  const patch = {};
  if ('archived' in b) patch.status = b.archived ? 'archived' : 'active';
  else if (b.status && ['active', 'archived'].includes(b.status)) patch.status = b.status;
  if ('name' in b) patch.name = b.name ? String(b.name).slice(0, 80) : null;
  if ('pinned' in b) patch.pinned = Boolean(b.pinned);
  if ('note' in b) patch.note = b.note ? String(b.note).slice(0, 2000) : null;
  if ('muted' in b) patch.muted = Boolean(b.muted);
  if ('memoryOff' in b) patch.memory_off = Boolean(b.memoryOff);
  return store.patchProjectMeta(id, patch);
});

route('GET', '/api/projects/:pid/memory', async (req, url, { pid }) => {
  const id = decodeURIComponent(pid);
  return memory.listMemory(id, { query: url.searchParams.get('q') || '' });
});
route('POST', '/api/projects/:pid/memory', async (req, url, { pid }) => {
  const id = decodeURIComponent(pid);
  const b = await body(req);
  try {
    const item = await memory.addMemoryItem(id, {
      kind: b.kind || 'decision',
      text: b.text,
      tags: b.tags || null,
      pinned: b.pinned !== false && b.pinned !== undefined ? Boolean(b.pinned) : false,
      sourceKey: b.sourceKey || 'user',
      branch: b.branch || null,
    });
    return { item };
  } catch (e) { return [400, { error: e.message }]; }
});
route('PATCH', '/api/projects/:pid/memory/:id', async (req, url, { pid, id }) => {
  const project = decodeURIComponent(pid);
  const b = await body(req);
  try {
    const item = await memory.updateMemoryItem(project, Number(id), b);
    return item ? { item } : [404, { error: tr('메모리 항목을 찾을 수 없어요') }];
  } catch (e) { return [400, { error: e.message }]; }
});
route('DELETE', '/api/projects/:pid/memory/:id', async (req, url, { pid, id }) => {
  const project = decodeURIComponent(pid);
  const ok = await memory.deleteMemoryItem(project, Number(id));
  return ok ? { ok: true } : [404, { error: tr('메모리 항목을 찾을 수 없어요') }];
});
route('POST', '/api/projects/:pid/memory/dream', async (req, url, { pid }) => {
  const project = decodeURIComponent(pid);
  try { return await memory.runDream(project); }
  catch (e) { return [500, { error: e.message }]; }
});

route('GET', '/api/projects/:pid/skills', async (req, url, { pid }) => {
  const id = decodeURIComponent(pid);
  if (!(await projectsList()).some((x) => x.id === id)) return [404, { error: tr('프로젝트를 찾을 수 없어요') }];
  return projectSkills(id);
});

// Browse directories on the Baton host, restricted to the user's real home tree.
route('GET', '/api/dirs/browse', async (req, url) => {
  try {
    const dir = resolveCwd(url.searchParams.get('path') || defaultCwd());
    const home = await fsp.realpath(HOME);
    const inside = (p) => { const rel = path.relative(home, p); return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel); };
    if (!inside(await fsp.realpath(dir))) return [403, { error: tr('홈 디렉터리 밖은 열 수 없어요') }];
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const items = (await Promise.all(entries.filter((e) => e.isDirectory() || e.isSymbolicLink()).map(async (e) => {
      const full = path.join(dir, e.name);
      try {
        if (!inside(await fsp.realpath(full)) || !(await fsp.stat(full)).isDirectory()) return null;
        return { name: e.name, path: shortHome(full), hidden: e.name.startsWith('.') };
      } catch { return null; }
    }))).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
    return { path: shortHome(dir), parent: dir === HOME ? null : shortHome(path.dirname(dir)), items };
  } catch (e) {
    return [400, { error: tr('폴더를 열 수 없어요. 경로와 접근 권한을 확인해주세요'), code: e.code || 'INVALID_PATH' }];
  }
});

// @ picker in the chat composer: files, folders and skills for this chat's folder (names only, never contents).
route('GET', '/api/mention', async (req, url) => {
  const tool = url.searchParams.get('tool');
  if (!TOOL_IDS.includes(tool)) return [400, { error: 'unknown tool' }];
  let cwd;
  const sid = url.searchParams.get('session');
  try {
    if (sid) { // same folder rule as /api/run
      const s = await findSession(tool, sid);
      if (!s) return [404, { error: tr('세션을 찾을 수 없어요') }];
      cwd = sessionFolder(s, HOME); // throws for a removed work area -> nothing to pick
    } else cwd = resolveCwd(url.searchParams.get('cwd') || defaultCwd());
    const home = await fsp.realpath(HOME);
    const real = await fsp.realpath(cwd);
    const rel = path.relative(home, real);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return [403, { error: tr('홈 디렉터리 밖은 열 수 없어요') }];
    if (!(await fsp.stat(real)).isDirectory()) throw new Error('not a dir');
  } catch { return { files: [], dirs: [], skills: [], others: [], mcp: [], truncated: false }; } // folder not created yet / gone
  const isHome = path.resolve(cwd) === path.resolve(HOME);
  const [f, sk] = await Promise.all([
    isHome ? { files: [], dirs: [], truncated: true } : mentionFiles(cwd), // the whole home tree is too big to list
    pickableSkills(tool, cwd, projectRoot(cwd)),
  ]);
  let mcp = [];
  try { mcp = mcpForPicker(tool, cwd); } catch { /* unreadable config */ }
  return { ...f, ...sk, mcp };
});

route('GET', '/api/dirs', async (req, url) => {
  const q = (url.searchParams.get('q') || '').toLowerCase();
  const projects = await projectsList();
  const seen = new Set();
  const out = [];
  // Work areas (#137) are listed under their project by branch; their folders (and the <project>-worktrees folder
  // holding them) are not scanned as unrelated folders.
  const areas = allWorkspaces();
  const containers = [...new Set(areas.map((w) => path.dirname(w.path)))];
  let projCount = 0;
  for (const p of projects.sort((a, b) => b.lastActivity - a.lastActivity)) {
    if (p.missing) continue;
    const own = workspacesOf(p.id).filter((w) => !isGone(w));
    const hit = (w) => !q || w.path.toLowerCase().includes(q) || w.branch.toLowerCase().includes(q) || String(w.name || '').toLowerCase().includes(q);
    if (q && !p.id.toLowerCase().includes(q) && !p.name.toLowerCase().includes(q) && !own.some(hit)) continue;
    seen.add(realDir(p.id));
    out.push({ path: shortHome(p.id), name: p.name, known: true, lastActivity: p.lastActivity });
    for (const w of own.filter(hit).slice(0, 8)) {
      seen.add(realDir(w.path));
      out.push({ path: shortHome(w.path), name: `${p.name} · ${w.branch}`, known: true, workspace: { branch: w.branch, name: w.name || w.branch } });
    }
    if (++projCount >= 30 || out.length >= 50) break;
  }
  const MAX_OUT = 60;
  const MAX_READS = 300;
  const HOME_SKIP = new Set(['applications', 'library', 'pictures', 'movies', 'music', 'public', 'appdata', 'snap', 'templates', 'videos']);
  const homeReal = await fsp.realpath(HOME).catch(() => path.resolve(HOME));
  const insideHome = (p) => { const rel = path.relative(homeReal, p); return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel); };
  const normReal = (p) => (IS_WIN ? p.toLowerCase() : p);
  const containerReals = new Set(containers.map((c) => normReal(realDir(c))));
  const areaReals = areas.map((w) => realDir(w.path));
  const roots = [];
  const visited = new Set();
  for (const rootRaw of new Set([defaultCwd(), ...(store.getSettings().workspaceRoots || [])])) {
    let root, rootReal;
    try {
      root = resolveCwd(rootRaw);
      rootReal = await fsp.realpath(root);
      if (!insideHome(rootReal) || !(await fsp.stat(rootReal)).isDirectory()) continue;
    } catch { continue; }
    if (visited.has(rootReal)) continue;
    visited.add(rootReal);
    const isHome = sameDir(rootReal, homeReal);
    roots.push({ dir: root, depth: 0, maxDepth: isHome ? 1 : 2, isHome });
  }
  // Scan dedicated workspace roots before ~ so direct project folders appear first.
  roots.sort((a, b) => Number(a.isHome) - Number(b.isHome));
  const queue = [...roots];
  let reads = 0;
  for (let head = 0; head < queue.length && out.length < MAX_OUT && reads < MAX_READS; head++) {
    const { dir, depth, maxDepth, isHome } = queue[head];
    reads++;
    let ents = [];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of ents) {
      if (out.length >= MAX_OUT) break;
      if ((!e.isDirectory() && !e.isSymbolicLink()) || e.name.startsWith('.') || e.name === 'node_modules') continue;
      // Avoid following Windows legacy home junctions (Application Data, Documents/My Music, etc.) during ~ scan.
      if (isHome && ((IS_WIN && e.isSymbolicLink()) || (depth === 0 && HOME_SKIP.has(e.name.toLowerCase())))) continue;
      const full = path.join(dir, e.name);
      let realFull;
      if (e.isSymbolicLink()) {
        try {
          realFull = await fsp.realpath(full);
          if (!insideHome(realFull) || !(await fsp.stat(realFull)).isDirectory()) continue;
        } catch { continue; }
      } else {
        realFull = realDir(full);
        if (!insideHome(realFull)) continue;
      }
      if (containerReals.has(normReal(realFull)) || areaReals.some((a) => isInside(realFull, a))) continue;
      // Skip orphaned `<repo>-worktrees` containers even when their DB rows are gone.
      if (e.name.endsWith('-worktrees') && e.name.length > '-worktrees'.length && fs.existsSync(path.join(dir, e.name.slice(0, -'-worktrees'.length)))) continue;
      const short = shortHome(full);
      if (!seen.has(realFull) && (!q || short.toLowerCase().includes(q))) {
        seen.add(realFull);
        out.push({ path: short, name: e.name, known: false });
      }
      if (depth < maxDepth && !visited.has(realFull)) {
        visited.add(realFull);
        queue.push({ dir: full, depth: depth + 1, maxDepth, isHome });
      }
    }
  }
  return { items: out.slice(0, MAX_OUT) };
});

route('GET', '/api/events', async () => ({ items: store.listEvents(60), unread: store.unreadCount() }));
route('GET', '/api/events/after/:id', async (req, url, { id }) => ({ items: store.eventsAfter(Number(id) || 0) }));
route('POST', '/api/events/read', async () => { store.markEventsRead(); return { ok: true }; });

route('POST', '/api/push/subscribe', async (req) => { const b = await body(req); if (!b?.endpoint) return [400, { error: 'bad subscription' }]; store.addPushSub(b); return { ok: true }; });
route('POST', '/api/push/unsubscribe', async (req) => { const b = await body(req); store.removePushSub(b.endpoint); return { ok: true }; });
route('POST', '/api/push/test', async () => ({ sent: await notify({ kind: 'test', title: tr('🏃 Baton 알림 테스트'), body: tr('알림이 잘 도착했어요!'), url: '/#/' }) }));

route('GET', '/api/usage', async () => usageReport());

// ---------- move a session to another working folder ----------
route('GET', '/api/sessions/:tool/:id/folders', async (req, url, { tool, id }) => {
  const s = await findSession(tool, decodeURIComponent(id));
  if (!s) return [404, { error: tr('세션을 찾을 수 없어요') }];
  return { current: shortHome(s.cwd), original: shortHome(s.origCwd || s.cwd), moved: Boolean(s.moved), terminalMove: TERMINAL_MOVE.has(tool), suggestions: await folderSuggestions(s) };
});
route('POST', '/api/sessions/:tool/:id/move', async (req, url, { tool, id }) => {
  const b = await body(req);
  const sid = decodeURIComponent(id);
  const d = (await decoratedSessions({ includeHidden: true })).find((x) => x.key === `${tool}:${sid}`);
  try { return await moveSession({ tool, id: sid, cwd: b.cwd, live: Boolean(d?.live || d?.running) }); }
  catch (e) { return [400, { error: e.message }]; }
});

// Phase 3 (#137): split an existing session in the original folder into its own Baton work area (+ optional change transfer).
route('POST', '/api/sessions/:tool/:id/split-workspace', async (req, url, { tool, id }) => {
  const b = await body(req);
  const sid = decodeURIComponent(id);
  const s = await findSession(tool, sid);
  if (!s) return [404, { error: tr('세션을 찾을 수 없어요') }];
  const all = await decoratedSessions({ includeHidden: true });
  const live = all.filter((x) => x.live || x.running);
  const self = live.find((x) => x.key === `${tool}:${sid}`);
  const activeRuns = listRuns().filter((r) => r.status === 'running');
  if (self || activeRuns.some((r) => r.tool === tool && r.sessionId === sid)) {
    return [409, { error: tr('AI 응답이 끝난 뒤 작업 공간으로 분리할 수 있어요'), code: 'RUNNING' }];
  }
  if (workspaceFor(s.cwd)) {
    return [400, { error: tr('이미 독립 작업 공간에서 작업 중인 대화예요'), code: 'ALREADY_WORKSPACE' }];
  }
  try {
    let move = null;
    const res = await prepareSplitWorkspace({
      cwd: s.cwd,
      name: String(b?.name || ''),
      prefix: b?.prefix !== undefined ? String(b.prefix) : undefined,
      base: b?.base === 'default' ? 'default' : 'current',
      copySettings: b?.copySettings !== false,
      moveChanges: b?.moveChanges !== false,
      liveSessions: live,
      activeRuns,
      // Move the session BEFORE touching the original folder so any moveSession error rolls back the new work area cleanly.
      beforeCleanup: async (ws) => {
        move = await moveSession({ tool, id: sid, cwd: ws.cwd, live: false });
      },
    });
    store.setKV(`split_ws_note:${tool}:${sid}`, {
      copied: res.workspace.copied || [],
      skipped: res.workspace.skipped || [],
    });
    return {
      ok: true,
      workspace: {
        name: res.workspace.name,
        branch: res.workspace.branch,
        path: res.workspace.path,
        repo: res.workspace.repo,
        base: res.workspace.base,
        copied: res.workspace.copied,
        warnings: res.workspace.warnings,
      },
      movedChanges: res.movedChanges,
      movedFilesCount: res.movedFilesCount,
      keptInOriginalCount: res.keptInOriginalCount,
      originalCleaned: res.originalCleaned,
      move,
    };
  } catch (e) {
    const status = (e.code === 'BUSY_ORIGINAL' || e.code === 'RUNNING' || e.code === 'GIT_IN_PROGRESS') ? 409 : 400;
    return [status, { error: e.message, code: e.code || null }];
  }
});

// ---------- scheduled messages (send when the limit resets) ----------
route('GET', '/api/scheduled', async (req, url) => ({ items: listScheduled({ key: url.searchParams.get('key'), all: url.searchParams.get('all') === '1' }) }));
route('GET', '/api/scheduled/reset/:tool', async (req, url, { tool }) => ({ reset: await nextReset(tool, { force: true }).catch(() => null) }));
route('POST', '/api/scheduled', async (req) => {
  const b = await body(req);
  try { return { item: await schedule({ tool: b.tool, sessionId: b.sessionId, prompt: b.prompt, model: b.model, effort: b.effort, perm: b.perm || defaultPermFor(b.tool), when: b.when, at: b.at }) }; }
  catch (e) { return [400, { error: e.message }]; }
});
route('POST', '/api/scheduled/:id/cancel', async (req, url, { id }) => { cancelScheduled(id); return { ok: true }; });

// ---------- user-customizable routines (#184) ----------
// Beta: registered only when enabled, so a release build answers 404 like any unknown API.
const routineRoute = (...args) => { if (ROUTINES_ENABLED) route(...args); };
routineRoute('GET', '/api/routines', async (req, url) => {
  const projRaw = url.searchParams.get('project');
  let project = null;
  if (projRaw) { try { project = resolveCwd(projRaw); } catch { /* ignore */ } }
  return { ...listRoutines({ project }), runs: listRoutineRuns({ limit: 20 }) };
});
routineRoute('GET', '/api/routines/context', async (req, url) => {
  const rawCwd = url.searchParams.get('cwd');
  const sessionKey = url.searchParams.get('sessionKey') || null;
  let cwd;
  try { cwd = resolveCwd(rawCwd || defaultCwd()); } catch (e) { return [400, { error: e.message }]; }
  return inspectRoutineContext({ cwd, sessionKey });
});
routineRoute('POST', '/api/routines/draft', async (req) => {
  const b = await body(req);
  try {
    return await draftRoutine({
      description: b.description,
      current: b.current && typeof b.current === 'object' ? b.current : null,
      tool: b.tool || null,
    });
  } catch (e) {
    return [400, { error: e.message }];
  }
});
routineRoute('GET', '/api/routines/:id', async (req, url, { id }) => {
  const r = getRoutine(decodeURIComponent(id));
  return r ? { routine: r } : [404, { error: tr('루틴을 찾을 수 없어요') }];
});
routineRoute('POST', '/api/routines', async (req) => {
  const b = await body(req);
  try { return { routine: createRoutine(b) }; }
  catch (e) { return [400, { error: e.message }]; }
});
routineRoute('PUT', '/api/routines/:id', async (req, url, { id }) => {
  const b = await body(req);
  try { return { routine: updateRoutine(decodeURIComponent(id), b) }; }
  catch (e) { return [400, { error: e.message }]; }
});
routineRoute('DELETE', '/api/routines/:id', async (req, url, { id }) => {
  try { return deleteRoutine(decodeURIComponent(id)); }
  catch (e) { return [400, { error: e.message }]; }
});
routineRoute('POST', '/api/routines/:id/clone', async (req, url, { id }) => {
  const b = await body(req);
  try { return { routine: cloneRoutine(decodeURIComponent(id), b) }; }
  catch (e) { return [400, { error: e.message }]; }
});
routineRoute('POST', '/api/routines/:id/run', async (req, url, { id }) => {
  const b = await body(req);
  let cwd;
  try { cwd = resolveCwd(b.cwd || defaultCwd()); } catch (e) { return [400, { error: e.message }]; }
  try {
    const run = await startRoutineRun(decodeURIComponent(id), {
      cwd,
      originSessionKey: b.originSessionKey || null,
      inputs: b.inputs && typeof b.inputs === 'object' ? b.inputs : {},
      stepOverrides: Array.isArray(b.stepOverrides) ? b.stepOverrides : null,
    });
    return { run };
  } catch (e) {
    const status = (e.code === 'BUSY' || e.code === 'WORKSPACE_GONE' || e.code === 'WORKSPACE_REMOVING') ? 409 : 400;
    return [status, { error: e.message, ...(e.code ? { code: e.code } : {}) }];
  }
});
routineRoute('GET', '/api/routine-runs', async (req, url) => ({
  runs: listRoutineRuns({
    routineId: url.searchParams.get('routineId') || null,
    status: url.searchParams.get('status') || null,
    limit: url.searchParams.get('limit') || 30,
  }),
}));
routineRoute('GET', '/api/routine-runs/:id', async (req, url, { id }) => {
  const run = getRoutineRun(decodeURIComponent(id), { lite: url.searchParams.get('lite') === '1' });
  return run ? { run } : [404, { error: tr('루틴 실행 기록을 찾을 수 없어요') }];
});
routineRoute('GET', '/api/routine-runs/:id/steps/:stepId', async (req, url, { id, stepId }) => {
  const step = getRoutineRunStep(decodeURIComponent(id), decodeURIComponent(stepId));
  return step ? { step } : [404, { error: tr('루틴 실행 기록을 찾을 수 없어요') }];
});
const ROUTINE_CONTINUE_MODES = new Set([
  'continue', 'retry', 'skip_as_done', 'approve', 'review_new_commit',
  'verdict', 'artifact_posted', 'extra_round', 'finish_loop',
]);
routineRoute('POST', '/api/routine-runs/:id/continue', async (req, url, { id }) => {
  const b = await body(req);
  try {
    const mode = ROUTINE_CONTINUE_MODES.has(b.mode) ? b.mode : 'continue';
    const run = await continueRoutineRun(decodeURIComponent(id), {
      mode,
      forceContinue: Boolean(b.forceContinue),
      outputMode: ['head_tail', 'summary', 'full'].includes(b.outputMode) ? b.outputMode : null,
      outputText: typeof b.outputText === 'string' ? b.outputText : null,
      expectedSha: typeof b.expectedSha === 'string' ? b.expectedSha : null,
      verdict: typeof b.verdict === 'string' ? b.verdict : null,
      stepIndex: Number.isInteger(b.stepIndex) ? b.stepIndex : null,
      round: Number.isInteger(b.round) ? b.round : null,
    });
    return { run };
  } catch (e) {
    const status = (e.code === 'BUSY' || e.code === 'WORKSPACE_GONE' || e.code === 'WORKSPACE_REMOVING') ? 409 : 400;
    return [status, { error: e.message, ...(e.code ? { code: e.code } : {}) }];
  }
});
routineRoute('POST', '/api/routine-runs/:id/pause', async (req, url, { id }) => {
  try { return { run: pauseRoutineRun(decodeURIComponent(id)) }; }
  catch (e) { return [400, { error: e.message }]; }
});
routineRoute('POST', '/api/routine-runs/:id/stop', async (req, url, { id }) => {
  try { return { run: stopRoutineRun(decodeURIComponent(id)) }; }
  catch (e) { return [400, { error: e.message }]; }
});

// ---------- handoff between CLIs ----------
route('POST', '/api/handoff', async (req) => {
  const b = await body(req);
  let handoffPerm;
  if (!TOOL_IDS.includes(b.toTool)) return [400, { error: 'unknown tool' }];
  try { handoffPerm = normalizePerm(b.toTool, b.perm || defaultPermFor(b.toTool)); } catch (e) { return [400, { error: e.message }]; }
  try {
    const r2 = await handoff({
      fromTool: b.fromTool, fromId: b.fromId, toTool: b.toTool, toSessionId: b.toSessionId || null,
      prompt: String(b.prompt || ''), model: b.model || null, effort: b.effort || null, perm: handoffPerm,
      mode: b.mode === 'summary' ? 'summary' : 'extract',
    });
    const { run, note } = r2;
    return { run: publicRun(run), note, summarized: r2.summarized, summaryFailed: r2.summaryFailed };
  } catch (e) {
    const status = (e.code === 'BUSY' || e.code === 'WORKSPACE_GONE' || e.code === 'WORKSPACE_REMOVING') ? 409 : 400;
    return [status, { error: e.message, ...(e.code ? { code: e.code } : {}) }];
  }
});
route('GET', '/api/handoff/preview/:tool/:id', async (req, url, { tool, id }) => {
  const s = await findSession(tool, decodeURIComponent(id));
  if (!s) return [404, { error: tr('세션을 찾을 수 없어요') }];
  return { note: await buildHandoffNote(s, await readMessages(s)) };
});

// ---------- cleanup / trash ----------
route('GET', '/api/cleanup', async () => {
  const all = await decoratedSessions({ includeHidden: true });
  const items = [];
  for (const s of all) { if (s.hidden) continue; const reason = cleanupReason(s); if (reason) items.push({ ...s, reason }); }
  return { items };
});
route('POST', '/api/sessions/hide', async (req) => {
  const b = await body(req);
  const keys = Array.isArray(b.keys) ? b.keys.filter((k) => typeof k === 'string').slice(0, 5000) : [];
  const hidden = b.hidden !== false;
  store.patchSessionMetaMany(keys, { hidden });
  await forceRefresh();
  return { changed: keys.length };
});
route('POST', '/api/sessions/trash', async (req) => {
  const b = await body(req);
  const keys = Array.isArray(b.keys) ? b.keys.slice(0, 2000) : [];
  const snap = await getSnapshot(0);
  const all = new Map((await decoratedSessions({ includeHidden: true })).map((s) => [s.key, s]));
  let moved = 0; const errors = [];
  for (const key of keys) {
    const s = snap.byKey.get(key);
    const d = all.get(key);
    if (!s) continue;
    if (d?.live || d?.running) { errors.push(tr('{title}: 실행 중이라 건너뛰었어요', { title: d.title })); continue; }
    try { await trashSession({ ...s, title: d?.title || s.title }); moved++; } catch (e) { errors.push(`${s.title}: ${e.message}`); }
  }
  await forceRefresh();
  return { moved, errors };
});
route('GET', '/api/trash', async () => ({ items: listTrash() }));
route('POST', '/api/trash/restore', async (req) => {
  const b = await body(req);
  for (const k of b.keys || []) await restoreSession(k);
  await forceRefresh();
  return { ok: true };
});
route('POST', '/api/trash/empty', async () => ({ removed: await emptyTrash(0) }));

// ---------- ports / skills ----------
route('GET', '/api/ports', async () => {
  invalidatePorts();
  const d = await listPortsCached();
  await observeServers(d.ports).catch(() => {});
  // a port opened in a separate work area belongs to the original project's page (#137)
  return { ...d, ports: d.ports.map(({ argv, dir, ...p }) => ({ ...p, project: groupOf(p.project), workspace: workspaceView(dir) })), servers: await listServers() };
});
route('GET', '/api/servers', async (req, url) => ({ items: await listServers({ project: url.searchParams.get('project') || undefined }) }));
route('POST', '/api/servers', async (req) => {
  const b = await body(req);
  try {
    const s = addServer(b || {});
    if (s.enabled && b?.start !== false) {
      const r = await startServer(s.id);
      return { ok: true, id: s.id, port: r.port || s.port, already: Boolean(r.already) };
    }
    return { ok: true, id: s.id, port: s.port };
  } catch (e) {
    return [e.code === 'PORT_BUSY' ? 409 : 400, { error: e.message, code: e.code || null, busyBy: e.busyBy || null, port: e.port || null }];
  }
});
route('POST', '/api/servers/validate-proposal', async (req) => {
  const b = await body(req);
  try { return await validateProposal(b || {}); }
  catch (e) { return [400, { error: e.message }]; }
});
route('POST', '/api/servers/launch-proposal', async (req) => {
  const b = await body(req);
  try { return await launchProposal(b || {}); }
  catch (e) { return [e.code === 'PORT_BUSY' ? 409 : 400, { error: e.message, code: e.code || null, busyBy: e.busyBy || null, port: e.port || null }]; }
});
route('GET', '/api/servers/:id/status', async (req, url, { id }) => (await serverStatus(id)) || [404, { error: tr('등록된 서버를 찾을 수 없어요') }]);
route('POST', '/api/servers/:id/prepare-phone', async (req, url, { id }) => {
  try { return await prepareServerPhone(id); }
  catch (e) { return [400, { error: e.message }]; }
});
route('POST', '/api/servers/:id/pin', async (req, url, { id }) => {
  const b = await body(req).catch(() => ({}));
  try { return pinServer(id, b?.enabled !== false); }
  catch (e) { return [400, { error: e.message }]; }
});
route('POST', '/api/servers/:id/start', async (req, url, { id }) => {
  try { return await startServer(id); }
  catch (e) { return [e.code === 'PORT_BUSY' ? 409 : 400, { error: e.message, code: e.code || null, busyBy: e.busyBy || null, port: e.port || null }]; }
});
route('POST', '/api/servers/:id/stop', async (req, url, { id }) => { try { return await stopServer(id); } catch (e) { return [400, { error: e.message }]; } });
route('POST', '/api/servers/:id/remove', async (req, url, { id }) => {
  const b = await body(req).catch(() => ({}));
  return removeServer(id, { stop: b?.stop !== false });
});
route('GET', '/api/servers/:id/logs', async (req, url, { id }) => (await serverLogs(id)) || [404, { error: tr('등록된 서버를 찾을 수 없어요') }]);
route('POST', '/api/projects/:pid/links', async (req, url, { pid }) => {
  try { return { ok: true, link: addLink(decodeURIComponent(pid), (await body(req)) || {}) }; } catch (e) { return [400, { error: e.message }]; }
});
route('POST', '/api/projects/:pid/links/:id/remove', async (req, url, { pid, id }) => { removeLink(decodeURIComponent(pid), id); return { ok: true }; });
route('GET', '/api/repos', async () => reposReport(await projectsList()));
route('POST', '/api/ports/:port/share', async (req, url, { port }) => shareToPhone(port));
route('POST', '/api/ports/:port/unshare', async (req, url, { port }) => { await unshare(port); return { ok: true }; });
route('POST', '/api/pids/:pid/stop', async (req, url, { pid }) => stopPort(pid));
route('GET', '/api/skills', async () => skillsReport());
// new skill: preview where it goes -> AI draft (background job, polled) -> save. Plus edit/copy/delete your own.
const skillErr = (e) => [e.code === 'EXISTS' ? 409 : 400, { error: e.message, code: e.code || null }];
route('GET', '/api/skills/targets', async (req, url) => { try { return targetsPreview(Object.fromEntries(url.searchParams)); } catch (e) { return skillErr(e); } });
route('POST', '/api/skills/drafts', async (req) => { try { return await startDraft(await body(req)); } catch (e) { return skillErr(e); } });
route('GET', '/api/skills/drafts/:id', async (req, url, { id }) => draftStatus(id) || [404, { error: tr('초안을 찾을 수 없어요') }]);
route('POST', '/api/skills/drafts/:id/cancel', async (req, url, { id }) => ({ ok: cancelDraft(id) }));
route('POST', '/api/skills/install-preview', async (req) => {
  try {
    const b = await body(req);
    const scope = b.scope === 'project' ? 'project' : 'global';
    if (scope === 'project' && (typeof b.project !== 'string' || !b.project.trim())) throw new Error(tr('프로젝트 폴더를 골라주세요'));
    const cwd = scope === 'project' ? checkRoot(b.project) : '~';
    const skill = await previewSkillSource(b);
    const command = skillInstallCommand({ ...b, name: skill.name, tools: [].concat(b.tools || []), scope });
    return { ...skill, command, cwd };
  } catch (e) { return skillErr(e); }
});
route('POST', '/api/skills/save', async (req) => { try { return await saveSkill(await body(req)); } catch (e) { return skillErr(e); } });
route('POST', '/api/skills/copy', async (req) => { const b = await body(req); try { return await copySkill(b.id, b.tools); } catch (e) { return skillErr(e); } });
route('POST', '/api/skills/delete', async (req) => { const b = await body(req); try { return await deleteSkill(b.id); } catch (e) { return skillErr(e); } });
route('GET', '/api/skills/:id/source', async (req, url, { id }) => (await skillSource(id)) || [404, { error: tr('이 스킬은 여기서 고칠 수 없어요') }]);
route('GET', '/api/skills/:id', async (req, url, { id }) => (await skillDetail(id)) || [404, { error: tr('스킬을 찾을 수 없어요') }]);
route('GET', '/api/mcp', async (req, url) => { if (url.searchParams.get('fresh') === '1') invalidateMcp(); return mcpReport(); });
route('GET', '/api/mcp/effective', async (req, url) => {
  const cwd = url.searchParams.get('cwd');
  if (!cwd) return [400, { error: 'cwd required' }];
  const tool = url.searchParams.get('tool');
  return mcpEffective({ cwd: resolveCwd(cwd), tools: tool && TOOL_IDS.includes(tool) ? [tool] : TOOL_IDS.filter((t) => binFor(t)), session: url.searchParams.get('session') || null });
});
route('POST', '/api/mcp/check', async (req) => {
  const b = await body(req);
  if (!TOOL_IDS.includes(b.tool)) return [400, { error: 'unknown tool' }];
  const r = await checkMcp(b.tool, b.cwd ? resolveCwd(b.cwd) : null);
  invalidateMcp();
  return r;
});
route('GET', '/api/mcp/presets', async () => ({ presets: mcpPresets() }));
route('POST', '/api/mcp/add', async (req) => {
  try { return await addMcp(await body(req)); } catch (e) { return [400, { error: e.message }]; }
});
// new server: where it goes -> (AI draft, background job) -> install + test (background job). Both polled.
route('GET', '/api/mcp/targets', async (req, url) => { try { return await planInstall(Object.fromEntries(url.searchParams)); } catch (e) { return [400, { error: e.message }]; } });
route('POST', '/api/mcp/preview', async (req) => { try { return previewInstall(await body(req)); } catch (e) { return [400, { error: e.message }]; } });
route('POST', '/api/mcp/drafts', async (req) => { try { return await startMcpDraft(await body(req)); } catch (e) { return [400, { error: e.message }]; } });
route('POST', '/api/mcp/install', async (req) => { try { return await startInstall(await body(req)); } catch (e) { return [400, { error: e.message }]; } });
route('GET', '/api/mcp/jobs/:id', async (req, url, { id }) => mcpJob(id) || [404, { error: tr('작업을 찾을 수 없어요') }]);
route('POST', '/api/mcp/jobs/:id/cancel', async (req, url, { id }) => ({ ok: cancelMcpJob(id) }));
route('POST', '/api/mcp/test', async (req) => { const b = await body(req); try { return await testExisting(b.id); } catch (e) { return [400, { error: e.message }]; } });
route('POST', '/api/mcp/probe', async (req) => { try { return await probeDraft(await body(req)); } catch (e) { return [400, { error: e.message }]; } });
route('POST', '/api/mcp/parse', async (req) => { const b = await body(req); return parsePastedMcp(b.text || ''); });
route('POST', '/api/mcp/update', async (req) => { const b = await body(req); try { return await updateMcp(String(b.id || ''), b); } catch (e) { return [400, { error: e.message }]; } });
route('POST', '/api/mcp/copy', async (req) => {
  const b = await body(req);
  try { return await copyMcp(String(b.id || ''), b.tools, b.scope === 'global' ? 'global' : ''); } catch (e) { return [400, { error: e.message }]; }
});
route('POST', '/api/mcp/remove', async (req) => {
  const b = await body(req);
  try { return await removeMcp(String(b.id || '')); } catch (e) { return [400, { error: e.message }]; }
});
route('GET', '/api/mcp/:id/source', async (req, url, { id }) => (await mcpSource(id)) || [404, { error: tr('이 서버는 여기서 편집할 수 없어요') }]);
route('GET', '/api/mcp/:id', async (req, url, { id }) => (await mcpDetail(id)) || [404, { error: tr('MCP 서버를 찾을 수 없어요') }]);
route('GET', '/api/limits', async (req, url) => allLimits({ force: url.searchParams.get('force') === '1' }));
route('GET', '/api/permissions/config/:tool', async (req, url, { tool }) => {
  try { return readCliPermConfig(tool, url.searchParams.get('file') || '', { home: HOME, env: process.env, t: tr }); }
  catch (e) { return [400, { error: e.message }]; }
});
route('POST', '/api/permissions/config/:tool', async (req, url, { tool }) => {
  const b = await body(req);
  try { return writeCliPermConfig(tool, String(b.file || ''), b.content, { home: HOME, env: process.env, t: tr }); }
  catch (e) { return [400, { error: e.message }]; }
});
route('GET', '/api/settings', async () => store.getSettings());
route('POST', '/api/settings', async (req) => {
  const patch = await body(req);
  delete patch.terminalAck; // only the terminal's own confirmation sets it
  if (patch.defaultCwd !== undefined && patch.defaultCwd !== '') {
    try {
      if (typeof patch.defaultCwd !== 'string') throw new Error();
      const dir = resolveCwd(patch.defaultCwd);
      const relative = path.relative(await fsp.realpath(HOME), await fsp.realpath(dir));
      if (relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)) throw new Error();
      if (!(await fsp.stat(dir)).isDirectory()) throw new Error();
      patch.defaultCwd = shortHome(dir);
    } catch { return [400, { error: tr('폴더를 열 수 없어요. 경로와 접근 권한을 확인해주세요') }]; }
  }
  return store.updateSettings(patch);
});
route('POST', '/api/refresh', async () => { await forceRefresh(); return { ok: true }; });

// ---------- SSE for runs ----------
function streamJob(req, res, id, from) {
  const job = getJob(id);
  if (!job) { send(res, 404, { error: 'job not found' }); return; }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  const write = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
  for (const ev of job.lines.slice(Math.max(0, from))) write(ev);
  if (job.status !== 'running') { res.end(); return; }
  const listener = (ev) => { write(ev); if (ev.t === 'end') res.end(); };
  job.listeners.add(listener);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => { clearInterval(ping); job.listeners.delete(listener); });
}

function streamTerminal(req, res, id, from) {
  const term = getTerminal(id);
  if (!term) { send(res, 404, { error: 'terminal not found' }); return; }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  const write = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
  const first = outputSince(term, from);
  write({ o: first.text, n: first.n, reset: first.reset });
  if (term.exited) { write({ exit: true, code: term.code }); res.end(); return; }
  const listener = (ev) => { write(ev); if (ev.exit) res.end(); };
  term.listeners.add(listener);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => { clearInterval(ping); term.listeners.delete(listener); });
}

function streamRun(req, res, id, from) {
  const run = getRun(id);
  if (!run) { send(res, 404, { error: 'run not found' }); return; }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.write(`event: meta\ndata: ${JSON.stringify(publicRun(run))}\n\n`);
  const write = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
  // Replay, merging consecutive text deltas so reconnects are cheap.
  let merged = null;
  for (const ev of run.eventLog.replay(from)) {
    if (ev.t === 'text') { if (merged) merged.text += ev.text; else merged = { ...ev }; merged.i = ev.i; continue; }
    if (merged) { write(merged); merged = null; }
    write(ev);
  }
  if (merged) write(merged);
  if (run.status !== 'running') { res.end(); return; }
  const listener = (ev) => { write(ev); if (ev.t === 'done') res.end(); };
  run.listeners.add(listener);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => { clearInterval(ping); run.listeners.delete(listener); });
}

// ---------- the agent asked a question: ping the phone if nobody is looking ----------
/** Muted session / project? (the session may be too new for the index: fall back to the run's folder) */
const runNotifies = (run) => {
  const key = run.sessionId ? `${run.tool}:${run.sessionId}` : null;
  return store.notifyAllowed(key, { cwd: run.cwd });
};
bus.on('run_ask', (run) => {
  if (run.listeners.size > 0 || !runNotifies(run)) return;
  const q = run.pendingAsk?.input?.questions?.[0]?.question || run.deferredAsk?.questions?.[0]?.question || '';
  const url = run.sessionId ? `/#/s/${run.tool}/${encodeURIComponent(run.sessionId)}` : '/#/';
  notify({ kind: 'ask', title: fromLine(run.tool, run.model), body: `❓ ${clip(runTitle(run) || run.prompt, 40)}\n${clip(q, 140)}`, url, tag: `ask-${run.sessionId || run.id}` }).catch(() => {});
});
bus.on('run_approval', (run, approval) => {
  if (run.listeners.size > 0 || !runNotifies(run)) return;
  const tool = approval?.tool || 'tool';
  const summary = approval?.summary || '';
  const detail = summary ? `${tool}: ${summary}` : tool;
  const url = run.sessionId ? `/#/s/${run.tool}/${encodeURIComponent(run.sessionId)}` : '/#/';
  notify({ kind: 'approval', title: fromLine(run.tool, run.model), body: `🔐 ${clip(runTitle(run) || run.prompt, 40)}\n${tr('권한 승인 필요')} · ${clip(detail, 120)}`, url, tag: `approval-${run.sessionId || run.id}` }).catch(() => {});
});

// ---------- remember how a session's last run ended (limit / blocked / error / pending MCP ask) until the next run ----------
bus.on('run_end', (run) => {
  if (!run.sessionId) return;
  const key = `${run.tool}:${run.sessionId}`;
  const kind = run.stopped ? null : run.limited ? 'limited' : run.denied?.length ? 'denied' : run.status === 'error' ? 'error' : null;
  if (kind) store.setRunOutcome(key, { kind, error: run.error, denied: run.denied, deniedDetails: run.deniedDetails, perm: run.perm });
  else store.clearRunOutcome(key);
  if (run.deferredAsk && !run.stopped) store.setPendingAsk(key, run.deferredAsk);
  else store.clearPendingAsk(key);
  // Record whether this completed turn actually had verified structured ask tooling available.
  // Failed, stopped, or empty-reply turns preserve the previous turn's strict-mode state.
  const hasReply = Boolean(run.lastText || run.result?.result || run.deferredAsk);
  if (run.status === 'done' && !run.stopped && hasReply) {
    store.patchSessionMeta(key, { ask_mcp_at: run.structuredAsk ? Date.now() : null });
  }
});

// ---------- notifications on run completion ----------
bus.on('run_end', (run) => {
  const settings = store.getSettings();
  const watching = run.listeners.size > 0;
  const url = run.sessionId ? `/#/s/${run.tool}/${encodeURIComponent(run.sessionId)}` : '/#/';
  const label = clip(runTitle(run) || run.prompt, 40);
  const ok = run.status === 'done';
  // title = who answered ("From Claude Code - Opus 5.5"); body = which session + the reply
  const title = fromLine(run.tool, run.model);
  const res = run.events.findLast?.((e) => e.t === 'done');
  const bodyText = `${ok ? '✅' : '⚠️'} ${label}\n${ok ? clip((res?.result || tr('응답이 끝났어요')).replace(/\s+/g, ' '), 140) : clip(run.error || tr('실패했어요'), 140)}`;
  // When a non-blocking MCP ask already sent an "ask" notification, don't double-ping with "run_done" right after.
  if (settings.notifyOnRunDone && !watching && runNotifies(run) && !(ok && run.deferredAsk)) notify({ kind: ok ? 'run_done' : 'run_error', title, body: bodyText, url, tag: `run-${run.sessionId || run.id}` }).catch(() => {});
  else store.addEvent(ok ? 'run_done' : 'run_error', title, bodyText, url, { quiet: !watching }); // muted / alerts off: inbox only
  forceRefresh().catch(() => {});
  observeRun(run);
  memory.recordTurn(run);
});

// ---------- static ----------
// Blocking script loaded before app.js: language, dictionary and t() for the browser.
function serveI18n(res) {
  let en = {};
  try { en = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'locales', 'en.json'), 'utf8')); } catch { /* ko only */ }
  const L = lang();
  const js = `window.LANG=${JSON.stringify(L)};window.LOCALE=${JSON.stringify(L === 'ko' ? 'ko-KR' : 'en-US')};
window.I18N_EN=${L === 'ko' ? '{}' : JSON.stringify(en)};
window.t=function(ko,vars){var s=window.LANG==='ko'?ko:(window.I18N_EN[ko]!=null?window.I18N_EN[ko]:ko);if(vars)s=s.replace(/\\{(\\w+)\\}/g,function(m,k){return vars[k]!=null?vars[k]:m;});return s;};
document.documentElement.lang=window.LANG;`;
  res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
  res.end(js);
}

async function serveStatic(req, res, pathname) {
  if (pathname === '/i18n.js') return serveI18n(res);
  let file = VENDOR[pathname];
  if (!file) {
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    file = path.join(PUBLIC, path.normalize(rel));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
  }
  try {
    const data = await fsp.readFile(file);
    const ext = path.extname(file);
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': ext === '.html' || pathname === '/sw.js' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(data);
  } catch {
    // SPA fallback only for page-like paths (no extension or .html). A missing asset such as
    // /app.js?v=99 or /icon-x.png must 404, or the browser/service worker caches index.html in its place.
    const ext = path.extname(pathname).toLowerCase();
    if (ext && ext !== '.html') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end('not found');
      return;
    }
    const data = await fsp.readFile(path.join(PUBLIC, 'index.html'));
    res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' });
    res.end(data);
  }
}

const server = http.createServer(async (req, res) => {
  if (!hasAuthHooks() && !authorized(req, ALLOWED)) { res.writeHead(403, { 'content-type': 'text/plain' }); res.end('forbidden'); return; }
  // Retire cookies issued by the removed password/device login.
  if (/(?:^|;\s*)baton_device=/.test(req.headers.cookie || '')) {
    res.setHeader('set-cookie', 'baton_device=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
  }
  if (req.headers['tailscale-user-login'] && req.headers.host) setPublicOrigin(`https://${req.headers['x-forwarded-host'] || req.headers.host}`);
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return send(res, 400, { error: 'bad url' }); }
  if (req.method === 'GET' && url.pathname === '/api/instance' && isLocal(req)) {
    return send(res, 200, { id: listener.id, os: OS_NAME, port: PORT });
  }
  // Local-only internal callback from Baton's stdio MCP `ask_user` server, authenticated by a per-run 192-bit bearer token.
  if (req.method === 'POST' && url.pathname === '/api/internal/ask' && isLocal(req)) {
    try {
      const m = /^Bearer\s+([A-Za-z0-9._-]+)$/.exec(String(req.headers.authorization || ''));
      const b = await body(req);
      const token = m?.[1] || '';
      const out = b?.ready === true ? markMcpAskReady(token) : submitMcpAsk(token, b?.questions);
      return send(res, out.ok ? 200 : (out.status || 400), out);
    } catch (e) {
      return send(res, 400, { ok: false, error: e.message });
    }
  }
  // Everything else only for pages served under Baton's own name, and changes only as JSON (#213: DNS rebinding, CSRF).
  if (!sameSiteHost(req, EXTRA_HOSTS, isAllowedExtensionHost)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' });
    res.end(`forbidden: Baton does not answer to "${hostnameOf(req.headers.host)}" or to requests from other sites.\nOpen it at http://localhost:${PORT}, or add this name to BATON_ALLOWED_HOSTS.`);
    return;
  }
  if (url.pathname.startsWith('/api/') && !jsonOrReadOnly(req)) return send(res, 403, { error: 'forbidden' });
  const extMatch = url.pathname.startsWith('/api/ext/') ? matchExtensionRoute(req.method, url.pathname) : null;
  if (hasAuthHooks() && !(extMatch?.route.public && (extMatch.route.allowRemote || isLoopback(req)))) {
    const decision = await checkExtensionAuth(req, {
      url, isLocal: () => isLocal(req), isLoopback: () => isLoopback(req),
      defaultAuthorized: () => authorized(req, ALLOWED), allowed: ALLOWED,
    });
    if (decision === null || decision === undefined) {
      if (!authorized(req, ALLOWED)) { res.writeHead(403, { 'content-type': 'text/plain' }); res.end('forbidden'); return; }
    } else if (!decision.ok) {
      if (decision.headers) for (const [k, v] of Object.entries(decision.headers)) res.setHeader(k, v);
      if (decision.redirect) { res.writeHead(decision.status || 302, { location: decision.redirect, 'cache-control': 'no-store' }); res.end(); return; }
      if (decision.body && typeof decision.body === 'object') return send(res, decision.status || 401, decision.body);
      res.writeHead(decision.status || 401, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end(String(decision.body || 'unauthorized'));
      return;
    } else {
      req.batonUser = decision.user || null;
    }
  }
  try {
    const image = url.pathname.match(/^\/api\/sessions\/claude\/([^/]+)\/images\/([^/]+)$/);
    if (image && req.method === 'GET') {
      const session = await findSession('claude', decodeURIComponent(image[1]));
      const result = session?.file ? await readClaudeImage(session.file, image[2]) : null;
      if (!result) return send(res, 404, { error: 'image not found' });
      res.writeHead(200, { 'content-type': result.mime, 'content-length': result.data.length,
        'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox" });
      return res.end(result.data);
    }
    const m = url.pathname.match(/^\/api\/runs\/([^/]+)\/stream$/);
    if (m && req.method === 'GET') return streamRun(req, res, m[1], Number(url.searchParams.get('from') || 0));
    const mt = url.pathname.match(/^\/api\/terminals\/([^/]+)\/stream$/);
    if (mt && req.method === 'GET') return streamTerminal(req, res, mt[1], Number(url.searchParams.get('from') || 0));
    const mj = url.pathname.match(/^\/api\/setup\/jobs\/([^/]+)\/stream$/);
    if (mj && req.method === 'GET') return streamJob(req, res, mj[1], Number(url.searchParams.get('from') || 0));
    if (extMatch) {
      const out = await extMatch.route.fn(req, url, extMatch.params, { res, body: () => body(req), send: (code, obj) => send(res, code, obj), user: req.batonUser || null });
      if (res.headersSent || res.writableEnded) return;
      if (Array.isArray(out)) { if (out[2]) for (const [k, v] of Object.entries(out[2])) res.setHeader(k, v); return send(res, out[0], out[1]); }
      return send(res, 200, out ?? { ok: true });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/ext/')) {
      const asset = await resolveExtensionAsset(url.pathname);
      if (!asset) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end('not found'); return; }
      const data = await fsp.readFile(asset);
      const ext = path.extname(asset).toLowerCase();
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-cache' });
      return res.end(data);
    }
    if (url.pathname.startsWith('/api/')) {
      const dispatchCore = async () => {
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const mm = url.pathname.match(r.re);
          if (!mm) continue;
          return r.fn(req, url, mm.groups || {});
        }
        return [404, { error: 'not found' }];
      };
      const out = hasApiInterceptors()
        ? await runApiInterceptors(req, url, {
            req, url, method: req.method, pathname: url.pathname, user: req.batonUser || null,
            body: () => body(req), setBody: (v) => { req._batonBody = v; },
          }, dispatchCore)
        : await dispatchCore();
      if (res.headersSent || res.writableEnded) return;
      if (Array.isArray(out)) { if (out[2]) for (const [k, v] of Object.entries(out[2])) res.setHeader(k, v); return send(res, out[0], out[1]); }
      return send(res, 200, out);
    }
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error('[http]', req.method, url.pathname, e);
    if (!res.headersSent) send(res, 500, { error: e.message });
    else res.end();
  }
});

// Without handlers Node dies on these signals without running 'exit' hooks, which would leave
// detached CLI runs and archived run events behind. Exit normally so those hooks clean up.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => process.exit(128 + os.constants.signals[sig]));

await loadExtensions({ toolRegistry: { overrideTool, registerTool } });

let listening;
try {
  listening = await listen(server, listener, HOST);
  setPort(listening.port);
  const bound = server.address();
  const isV6 = (bound && typeof bound === 'object' && (bound.family === 'IPv6' || String(bound.address || '').includes(':'))) || String(HOST || '').includes(':');
  setAskEndpoint(`http://${isV6 ? '[::1]' : '127.0.0.1'}:${listening.port}/api/internal/ask`);
} catch (e) {
  console.error(`[baton] ${e.message}`);
  process.exit(1);
}
if (listening.existing) {
  console.log(`[baton] this installation is already running → http://localhost:${PORT}`);
  if (process.argv.includes('--open')) openBrowser(`http://localhost:${PORT}`);
  process.exit(0);
}
emitExtensionEvent('server_ready', { port: PORT, host: HOST });
await (async () => {
  console.log(`[baton] listening on http://${HOST}:${PORT}`);
  console.log(`[baton] open  →  http://localhost:${PORT}`);
  if (process.argv.includes('--open')) openBrowser(`http://localhost:${PORT}`);
  const t = Date.now();
  const snap = await getSnapshot(0);
  console.log(`[baton] indexed ${snap.sessions.length} sessions in ${Date.now() - t}ms`);
  providersSummary().catch(() => {}); // warm the provider cache (model list, limits)
  if (process.platform === 'win32') setTimeout(() => listPorts().catch(() => {}), 3000).unref(); // first PowerShell start is slow (~7 s)
  if (envInfo.imported.length || envInfo.extra.length) console.log(`[baton] env: ${envInfo.imported.length} vars from ${envInfo.shell || 'shell'}, ${envInfo.extra.length} from settings`);
  startCompatWatch();
  initRoutines();
  startScheduler();
  startWatcher();
  startTrashPurge();
  startPendingMoves(async (key) => {
    const d = (await decoratedSessions({ includeHidden: true })).find((x) => x.key === key);
    return Boolean(d?.live || d?.running);
  });
  startUsageScheduler();
  seedDefaults();
  startServerWatch();
})();

// keep the index warm so the UI is instant
setInterval(() => { getSnapshot(15000).catch(() => {}); }, 20000).unref();
export { projectRoot };
