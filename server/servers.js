// Dev servers Baton tracks per project:
//   - Live (ephemeral): currently running HTTP dev servers detected from open ports.
//     Shown immediately while running so you can open them from your phone; vanish when stopped.
//   - Pinned (saved): servers you explicitly pinned or added by hand.
//       on (enabled)  — Baton keeps it up across reboots / Baton restarts
//       off           — stays in the list, not running, one tap to start again
//       removed       — gone from the list
//
// Servers Baton starts run outside Baton's own process group (a transient systemd user unit on Linux,
// a detached process elsewhere), so restarting or updating Baton no longer takes them down.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { getKV, setKV } from './store.js';
import { listPortsCached, invalidatePorts, stopPort, shareToPhone } from './ports.js';
import { projectRoot } from './projects.js';
import { groupOf, workspaceFor } from './worktrees.js';
import { childEnv } from './runner.js';
import { IS_WIN, IS_LINUX, which, sh } from './platform.js';
import { DATA_DIR, ROOT, shortHome, HOME } from './util.js';
import { tr } from './i18n.js';
import { classifyServerCommand, extractPackageScriptName } from '../public/server-card-parser.js';

const KEY = 'servers';
const AUTO_MIGRATED = 'servers_auto_migrated_v1';
const MIN_LIVE_MS = 5_000;
const START_TIMEOUT_MS = 60_000;
const LOG_DIR = path.join(DATA_DIR, 'server-logs');
const unitName = (id) => `baton-srv-${id}`;
const detached = new Map(); // id -> pid (non-systemd starts)
const exited = new Map(); // id -> { code, at } (fast crash detection)

const all = () => getKV(KEY, []) || [];
const save = (list) => setKV(KEY, list);
const sameDir = (a, b) => Boolean(a && b) && (IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b);

// ---------------------------------------------------------------- systemd (Linux)
let systemdOk = null;
async function hasSystemd() {
  if (systemdOk != null) return systemdOk;
  systemdOk = false;
  if (IS_LINUX && which('systemd-run') && which('systemctl')) {
    const out = await sh('systemctl', ['--user', 'is-system-running'], 4000);
    systemdOk = /running|degraded|starting/.test(out);
  }
  return systemdOk;
}
async function unitActive(id) {
  if (!(await hasSystemd())) return false;
  return (await sh('systemctl', ['--user', 'is-active', unitName(id)], 4000)).trim() === 'active';
}
async function unitState(id) {
  if (!(await hasSystemd())) return null;
  const out = await sh('systemctl', ['--user', 'show', unitName(id), '-p', 'ActiveState', '-p', 'Result'], 4000);
  const activeState = (out.match(/^ActiveState=(.*)$/m) || [])[1]?.trim() || 'inactive';
  const result = (out.match(/^Result=(.*)$/m) || [])[1]?.trim() || '';
  return {
    activeState,
    result,
    alive: activeState === 'active' || activeState === 'activating' || activeState === 'reloading',
    failed: activeState === 'failed' || (activeState === 'inactive' && result && result !== 'success'),
  };
}

// ---------------------------------------------------------------- helpers
const shq = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`);
/** Turn a running process's argv back into a command line that starts the same server. */
function argvToCmd(argv) {
  if (!argv?.length) return null;
  if (IS_WIN) return argv.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
  return argv.map(shq).join(' ');
}
/** Short human label: "vite --host --port 5210" instead of "/home/…/node /home/…/node_modules/vite/bin/vite.js …". */
export function prettyCmd(cmd) {
  if (!cmd) return '';
  return String(cmd)
    .replace(/^\S*\/node(\.exe)?\s+/, '')
    .replace(/\S*node_modules\/(?:\.bin\/)?([\w@.-]+)(?:\/[\w./-]*)?/g, '$1')
    .replace(new RegExp(HOME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '~');
}

/** A Baton server (this one, or another copy on a different port) — never register or stop it from here. */
const isBaton = (p) => p.baton || (p.dir === ROOT && /server[\\/]index\.js/.test(p.cmd || ''));

const TMP_RE = new RegExp(`(?:^|[\\s"'])(?:\\/tmp\\/|\\/var\\/tmp\\/|${os.tmpdir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\\\/])`, 'i');
export function isTempScriptCmd(cmd) {
  return Boolean(cmd && TMP_RE.test(String(cmd)));
}

/** Is this listening process a dev server worth surfacing while it runs? */
export function looksLikeDevServer(p) {
  if (!p.mine || isBaton(p) || !p.dir || !p.project || !p.port) return false;
  if (!p.page || p.page.kind === 'tcp') return false; // only things that speak HTTP
  if (/[\\/]\.claude[\\/]worktrees[\\/]|[\\/]\.codex[\\/]|^\/tmp\b|^\/var\/tmp\b/.test(p.dir)) return false; // agents' throwaway worktrees
  if (isTempScriptCmd(p.cmd)) return false; // throwaway test mocks/scripts under /tmp
  if (p.dir === HOME || p.project === HOME) return false;
  // Something else (a systemd service, code-server, …) already looks after it.
  if (p.unit && /\.service$/.test(p.unit) && !/^baton(-srv-[\w-]+)?\.service$/.test(p.unit)) return false;
  if (/code-server|codex|gnome-|adb\b|language.?server|tsserver|esbuild --service|playwright|chrome|electron/i.test(p.cmd || '')) return false;
  // The AI CLIs themselves open short-lived local ports (auth callbacks, model lists…).
  if (/^(claude|codex|agy|antigravity|gemini|opencode|cursor-agent)$/.test(String(p.name || '').split(' ')[0])) return false;
  if (p.startedAt && Date.now() - p.startedAt < MIN_LIVE_MS) return false; // skip 1-2s test port flickers
  return true;
}

/** Clean up legacy auto-registered ghost servers and disable auto-boot on remaining legacy auto entries once. */
let prunedOnce = false;
export function pruneBrokenAutoServers() {
  const list = all();
  let changed = false;
  const kept = list.filter((s) => {
    if (!s.auto) return true;
    if (isTempScriptCmd(s.cmd)) { changed = true; return false; }
    if (s.cwd && !fs.existsSync(s.cwd)) { changed = true; return false; }
    return true;
  });
  if (!getKV(AUTO_MIGRATED, false)) {
    for (const s of kept) {
      if (s.auto && s.enabled) { s.enabled = false; changed = true; }
    }
    setKV(AUTO_MIGRATED, true);
  }
  if (changed) save(kept);
  prunedOnce = true;
}

// ---------------------------------------------------------------- metadata refresh (no auto-register)
let observing = null;
/** Refresh title/last-seen metadata for already-pinned servers (never auto-registers transient ports). */
export async function observe(ports) {
  if (!prunedOnce) pruneBrokenAutoServers();
  const list = all();
  let changed = false;
  for (const p of ports) {
    if (!p.mine || isBaton(p) || !p.port) continue;
    const s = list.find((x) => x.port === p.port && (!p.dir || sameDir(x.cwd, p.dir)));
    if (!s) continue;
    if (p.page?.title && s.title !== p.page.title) { s.title = p.page.title; changed = true; }
    if (Date.now() - (s.seen || 0) > 60_000) { s.seen = Date.now(); changed = true; }
  }
  if (changed) save(list);
}
async function observeNow() {
  if (observing) return observing;
  observing = listPortsCached(0).then((d) => observe(d.ports)).catch(() => {}).finally(() => { observing = null; });
  return observing;
}

// ---------------------------------------------------------------- list
/** A server in a separate work area (#137) is listed under its project, labelled with the work area's branch. */
const areaLabel = (dir) => { const w = dir && workspaceFor(dir); return w ? { branch: w.branch, name: w.name || w.branch } : null; };

/**
 * Saved and running dev servers; with `project`, those of that project including its work areas. Start/stop and
 * "is this mine" checks stay per folder (projectRoot), so a work area never stops another work area's server.
 */
export async function listServers({ project } = {}) {
  const { ports } = await listPortsCached();
  await observe(ports);
  const list = all();
  const out = [];
  const claimedPorts = new Set();
  for (const s of list) {
    if (s.cwd === ROOT && /server[\\/]index\.js/.test(s.cmd)) continue; // registered by an older build
    const root = projectRoot(s.cwd) || s.cwd;
    if (project && groupOf(root) !== project) continue;
    const live = ports.find((p) => p.port === s.port);
    const ours = live && (!live.dir || sameDir(live.dir, s.cwd) || (live.project && sameDir(live.project, root)));
    if (ours) claimedPorts.add(s.port);
    out.push({
      id: s.id, saved: true, port: s.port, cmd: s.cmd, label: prettyCmd(s.cmd), cwd: shortHome(s.cwd), rawCwd: s.cwd, project: groupOf(root), workspace: areaLabel(s.cwd),
      title: (ours && live.page?.title) || s.title || null,
      enabled: Boolean(s.enabled), auto: Boolean(s.auto), added: s.added, seen: s.seen || null,
      running: Boolean(ours),
      busyBy: live && !ours ? (live.name || live.cmd || '?') : null, // the port is taken by something else
      pid: ours ? live.pid : null,
      startedAt: ours ? live.startedAt : null,
      phoneUrl: ours ? live.phoneUrl : null,
      tailnetServe: ours ? (live.tailnetServe || []) : [],
      local: ours ? live.local : null,
      web: ours ? live.page?.kind !== 'tcp' : true,
      agent: ours ? live.agent : null,
      starting: Boolean(s.startingAt && Date.now() - s.startingAt < 30_000 && !ours),
      lastError: s.lastError || null,
    });
  }
  // Surface currently running dev servers ephemerally (vanish when stopped unless the user pins them).
  for (const p of ports) {
    if (claimedPorts.has(p.port) || !looksLikeDevServer(p)) continue;
    if (project && groupOf(p.project) !== project) continue;
    const cmd = argvToCmd(p.argv) || p.cmd || '';
    out.push({
      id: null, saved: false, port: p.port, cmd, label: prettyCmd(cmd) || p.name || '', cwd: shortHome(p.dir), rawCwd: p.dir, project: groupOf(p.project), workspace: areaLabel(p.dir),
      title: p.page?.title || null,
      enabled: false, auto: false, added: null, seen: Date.now(),
      running: true,
      busyBy: null,
      pid: p.pid || null,
      startedAt: p.startedAt || null,
      phoneUrl: p.phoneUrl || null,
      tailnetServe: p.tailnetServe || [],
      local: Boolean(p.local),
      web: p.page?.kind !== 'tcp',
      agent: p.agent || null,
      starting: false,
      lastError: null,
    });
  }
  const dupes = new Map();
  for (const s of out) dupes.set(s.port, (dupes.get(s.port) || 0) + 1);
  for (const s of out) s.portShared = dupes.get(s.port) > 1;
  await Promise.all(out.map(async (s) => {
    s.hostBlocked = s.running && s.web && s.phoneUrl ? await hostBlockedForUrl(s.port, s.phoneUrl) : null;
  }));
  out.sort((a, b) => Number(b.running) - Number(a.running) || Number(b.saved) - Number(a.saved) || Number(b.enabled) - Number(a.enabled) || a.port - b.port);
  return out;
}

// ---------------------------------------------------------------- start / stop
function patch(id, fn) {
  const list = all();
  const s = list.find((x) => x.id === id);
  if (!s) throw new Error(tr('등록된 서버를 찾을 수 없어요'));
  fn(s, list);
  save(list);
  return s;
}

const WIN_LAUNCHER = [
  "const fs = require('node:fs'), { spawn } = require('node:child_process');",
  "const fd = fs.openSync(process.argv[2], 'a');",
  "const c = spawn(process.argv[1], { shell: true, windowsHide: true, stdio: ['ignore', fd, fd] });",
  "fs.closeSync(fd);",
  "c.on('error', (e) => { try { fs.appendFileSync(process.argv[2], (e && e.message || e) + '\\n'); } catch {} process.exit(1); });",
  "c.on('exit', (code) => process.exit(code == null ? 1 : code));",
].join(' ');

async function launch(s) {
  if (!fs.existsSync(s.cwd)) throw new Error(tr('폴더가 없어요: {dir}', { dir: shortHome(s.cwd) }));
  const env = childEnv();
  if (await hasSystemd()) {
    if (await unitActive(s.id)) return;
    await sh('systemctl', ['--user', 'reset-failed', unitName(s.id)], 4000);
    const keep = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'USER', 'SHELL', 'NVM_DIR', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'];
    const args = ['--user', `--unit=${unitName(s.id)}`, '--collect', '--quiet', `--working-directory=${s.cwd}`,
      `--description=Baton dev server :${s.port} (${path.basename(s.cwd)})`, '-p', 'KillMode=control-group'];
    for (const k of keep) if (env[k]) args.push(`--setenv=${k}=${env[k]}`);
    args.push('--setenv=BROWSER=none', '/bin/sh', '-c', s.cmd);
    const res = await new Promise((resolve) => {
      const c = spawn('systemd-run', args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      c.stderr.on('data', (d) => (err += d));
      c.on('error', (e) => resolve(e.message));
      c.on('close', (code) => resolve(code === 0 ? null : err.trim() || `exit ${code}`));
    });
    if (res) throw new Error(res);
    return;
  }
  // No systemd: a detached process in its own group, output to data/server-logs/<id>.log
  await fsp.mkdir(LOG_DIR, { recursive: true });
  exited.delete(s.id);
  const logPath = path.join(LOG_DIR, `${s.id}.log`);
  let child;
  if (IS_WIN) {
    // On Windows, spawning cmd.exe directly with detached:true breaks grandchild stdio/logs.
    // Run a tiny detached node.exe supervisor that launches s.cmd with shell:true (non-detached),
    // survives Baton restarts, captures stdout/stderr to logPath, and stops cleanly via taskkill /T.
    child = spawn(process.execPath, ['-e', WIN_LAUNCHER, '--', s.cmd, logPath], {
      cwd: s.cwd,
      env: { ...env, BROWSER: 'none' },
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
  } else {
    const fd = fs.openSync(logPath, 'a');
    child = spawn('/bin/sh', ['-c', s.cmd], { cwd: s.cwd, env: { ...env, BROWSER: 'none' }, detached: true, stdio: ['ignore', fd, fd] });
    fs.closeSync(fd);
  }
  child.on('error', (err) => {
    try { fs.appendFileSync(logPath, `${err?.message || err}\n`); } catch { /* ignore */ }
    exited.set(s.id, { code: 1, at: Date.now() });
    detached.delete(s.id);
  });
  child.on('exit', (code) => { exited.set(s.id, { code: code ?? 1, at: Date.now() }); detached.delete(s.id); });
  child.unref();
  if (child.pid) detached.set(s.id, child.pid);
}

export async function startServer(id, { enableOnBoot = true } = {}) {
  const s = patch(id, (x) => {
    if (enableOnBoot) x.enabled = true;
    x.auto = false;
  });
  const { ports } = await listPortsCached(0);
  const live = ports.find((p) => p.port === s.port);
  if (live) {
    if (sameDir(live.dir, s.cwd) || sameDir(live.project, projectRoot(s.cwd) || s.cwd)) return { ok: true, already: true, port: live.port };
    const err = new Error(tr(':{port} 포트를 다른 프로그램({name})이 쓰고 있어요', { port: s.port, name: live.name || '?' }));
    err.code = 'PORT_BUSY';
    err.port = s.port;
    err.busyBy = live.name || live.cmd || '?';
    throw err;
  }
  try {
    exited.delete(id);
    await launch(s);
    patch(id, (x) => { x.startingAt = Date.now(); x.lastError = null; });
  } catch (e) {
    patch(id, (x) => { x.lastError = e.message; });
    throw e;
  }
  invalidatePorts();
  return { ok: true, port: s.port };
}

export function pinServer(id, enabled = true) {
  const s = patch(id, (x) => { x.enabled = Boolean(enabled); x.auto = false; });
  return { ok: true, id: s.id, enabled: s.enabled };
}

async function kill(s) {
  let stopped = false;
  if (await unitActive(s.id)) { await sh('systemctl', ['--user', 'stop', unitName(s.id)], 15000); stopped = true; }
  const pid = detached.get(s.id);
  if (pid) {
    if (IS_WIN) {
      await sh('taskkill', ['/PID', String(pid), '/T', '/F'], 5000);
      stopped = true;
    } else {
      try { process.kill(-pid, 'SIGTERM'); stopped = true; } catch { /* gone */ }
    }
    detached.delete(s.id);
  }
  // Started by an agent or a terminal: stop the process that listens on the port.
  const { ports } = await listPortsCached(0);
  const live = ports.find((p) => p.port === s.port && (sameDir(p.dir, s.cwd) || sameDir(p.project, projectRoot(s.cwd) || s.cwd)));
  if (live?.pid && !isBaton(live)) { try { await stopPort(live.pid); stopped = true; } catch { /* not ours */ } }
  invalidatePorts();
  return stopped;
}

/** Turn off: stop it, keep it in the list. */
export async function stopServer(id) {
  const s = patch(id, (x) => { x.enabled = false; x.startingAt = null; x.stoppedAt = Date.now(); });
  await kill(s);
  return { ok: true };
}

/** Remove from the list (stopping the process too unless stop === false). */
export async function removeServer(id, { stop = true } = {}) {
  const s = all().find((x) => x.id === id);
  if (!s) return { ok: true };
  if (stop !== false) await kill(s);
  save(all().filter((x) => x.id !== id));
  return { ok: true };
}

/** Register a server by hand (folder + command + port). */
export function addServer({ cwd, cmd, port, enabled = true }) {
  port = Number(port);
  cwd = String(cwd || '').replace(/^~(?=$|[\\/])/, HOME);
  if (!cwd || !fs.existsSync(cwd)) throw new Error(tr('폴더가 없어요: {dir}', { dir: cwd }));
  if (!cmd || !String(cmd).trim()) throw new Error(tr('실행 명령을 적어주세요'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(tr('포트 번호가 올바르지 않아요'));
  const list = all();
  let s = list.find((x) => x.cwd === cwd && x.port === port);
  if (s) Object.assign(s, { cmd: String(cmd).trim(), enabled: Boolean(enabled), auto: false });
  else { s = { id: crypto.randomBytes(4).toString('hex'), cwd, port, cmd: String(cmd).trim(), enabled: Boolean(enabled), auto: false, added: Date.now() }; list.push(s); }
  save(list);
  return s;
}

export async function serverLogs(id) {
  const s = all().find((x) => x.id === id);
  if (!s) return null;
  let text = '';
  if (await hasSystemd()) text = await sh('journalctl', ['--user', '-u', unitName(id), '-n', '120', '--no-pager', '-o', 'cat'], 6000);
  if (!text.trim()) { try { text = (await fsp.readFile(path.join(LOG_DIR, `${id}.log`), 'utf8')).slice(-12000); } catch { /* none */ } }
  return { text: text.replace(/\x1b\[[0-9;]*m/g, '') };
}

// ---------------------------------------------------------------- chat proposal cards (#134)
const expandHome = (p) => String(p || '').trim().replace(/^~(?=$|[\\/])/, HOME);

const realpathNative = (p) => (fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p));

/** Resolve a proposed cwd inside the project boundary (prevents path/symlink escape). */
export function resolveProposalCwd(rawCwd, { sessionCwd, projectRoot: projRoot } = {}) {
  const base = expandHome(sessionCwd || projRoot || '');
  // A session in a separate work area (#137) is grouped under the original project, but its files — and so the
  // servers it may start — are in its own folder: that folder is the boundary, never the original checkout.
  const area = base ? workspaceFor(base) : null;
  const boundary = area ? area.path : expandHome(projRoot || (base ? (projectRoot(base) || base) : ''));
  if (!base || !boundary || !fs.existsSync(boundary)) throw new Error(tr('프로젝트 폴더를 찾을 수 없어요'));
  const raw = String(rawCwd || '.').trim();
  if (raw.includes('\0') || /[\r\n]/.test(raw)) throw new Error(tr('올바르지 않은 폴더 경로예요'));
  const resolved = raw.startsWith('~') ? expandHome(raw) : path.resolve(base, raw || '.');
  if (!fs.existsSync(resolved)) throw new Error(tr('폴더가 없어요: {dir}', { dir: shortHome(resolved) }));
  const boundReal = realpathNative(boundary);
  const resReal = realpathNative(resolved);
  const rel = path.relative(boundReal, resReal);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(tr('프로젝트 폴더 밖에서는 실행할 수 없어요'));
  }
  return { cwd: resReal, project: boundReal };
}

/** Check whether cmd invokes an existing script defined in <cwd>/package.json. */
export function isKnownProjectScript(cwd, cmd) {
  const name = extractPackageScriptName(cmd);
  if (!name || !cwd) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    return Boolean(pkg?.scripts && typeof pkg.scripts[name] === 'string');
  } catch { return false; }
}

/** Validate a chat card proposal and return safety classification + current matching server state. */
export async function validateProposal({ sessionCwd, projectRoot: projRoot, cwd, cmd, port } = {}) {
  const { cwd: resolvedCwd, project } = resolveProposalCwd(cwd, { sessionCwd, projectRoot: projRoot });
  const safety = classifyServerCommand(cmd);
  const verifiedScript = safety.ok ? isKnownProjectScript(resolvedCwd, cmd) : false;
  const pNum = Number(port);
  const servers = await listServers({ project: groupOf(project) });
  const existing = servers.find((x) => x.rawCwd === resolvedCwd && x.port === pNum)
    || servers.find((x) => x.rawCwd === resolvedCwd && x.cmd.trim() === String(cmd || '').trim())
    || servers.find((x) => x.running && x.rawCwd === resolvedCwd && x.web)
    || null;
  return {
    ok: true,
    cwd: resolvedCwd,
    cwdShort: shortHome(resolvedCwd),
    project,
    cmd: String(cmd || '').trim(),
    port: pNum,
    safety,
    verifiedScript,
    existing,
  };
}

/** Register (without auto-boot by default) and start a validated proposal card server. */
export async function launchProposal({ sessionCwd, projectRoot: projRoot, cwd, cmd, port, enableOnBoot = false } = {}) {
  const { cwd: resolvedCwd, project } = resolveProposalCwd(cwd, { sessionCwd, projectRoot: projRoot });
  const cleanCmd = String(cmd || '').trim();
  const safety = classifyServerCommand(cleanCmd);
  if (!safety.ok) throw new Error(tr('보안상 실행할 수 없는 명령이에요 ({reason})', { reason: safety.blockedReason }));
  const pNum = Number(port);
  if (!Number.isInteger(pNum) || pNum < 1024 || pNum > 65535) throw new Error(tr('포트 번호가 올바르지 않아요'));

  invalidatePorts();
  const { ports } = await listPortsCached(0);
  // Reuse if the same folder+port (or same saved entry) is already running.
  const liveSame = ports.find((p) => p.port === pNum && (!p.dir || sameDir(p.dir, resolvedCwd) || (p.project && sameDir(p.project, project))));
  const existing = all().find((x) => sameDir(x.cwd, resolvedCwd) && (x.port === pNum || x.cmd.trim() === cleanCmd));
  if (liveSame) {
    const s = existing || addServer({ cwd: resolvedCwd, cmd: cleanCmd, port: pNum, enabled: Boolean(enableOnBoot) });
    if (s.port !== liveSame.port) patch(s.id, (x) => { x.port = liveSame.port; });
    return { ok: true, id: s.id, port: liveSame.port, already: true };
  }
  const busy = ports.find((p) => p.port === pNum);
  if (busy) {
    const err = new Error(tr(':{port} 포트를 다른 프로그램({name})이 쓰고 있어요', { port: pNum, name: busy.name || '?' }));
    err.code = 'PORT_BUSY';
    err.port = pNum;
    err.busyBy = busy.name || busy.cmd || '?';
    throw err;
  }
  // If an existing entry for the same folder+cmd is already running on a fallback port, reuse it!
  if (existing) {
    const liveFallback = ports.find((p) => p.port === existing.port && (!p.dir || sameDir(p.dir, resolvedCwd) || (p.project && sameDir(p.project, project))));
    if (liveFallback) return { ok: true, id: existing.id, port: liveFallback.port, already: true };
  }
  const s = addServer({ cwd: resolvedCwd, cmd: cleanCmd, port: pNum, enabled: existing ? Boolean(existing.enabled || enableOnBoot) : Boolean(enableOnBoot) });
  await startServer(s.id, { enableOnBoot: Boolean(enableOnBoot) });
  return { ok: true, id: s.id, port: s.port, already: false };
}

/** Poll live status of a server, detecting actual fallback ports (e.g. Vite 5173 -> 5174) and early crashes. */
export async function serverStatus(id) {
  const s = all().find((x) => x.id === id);
  if (!s) return null;
  const root = projectRoot(s.cwd) || s.cwd;
  invalidatePorts();
  const { ports, host } = await listPortsCached(0);

  let live = ports.find((p) => p.port === s.port && (!p.dir || sameDir(p.dir, s.cwd) || (p.project && sameDir(p.project, root))));
  // Detect actual port if framework moved to a fallback port (e.g. Vite 5173 -> 5174).
  if (!live) {
    const uName = `${unitName(s.id)}.service`;
    live = ports.find((p) => p.unit === uName && p.page && p.page.kind !== 'tcp')
      || ports.find((p) => p.mine && !isBaton(p) && sameDir(p.dir, s.cwd) && p.page && p.page.kind !== 'tcp'
        && s.startingAt && (!p.startedAt || p.startedAt >= s.startingAt - 4000));
    if (live && live.port !== s.port) {
      patch(s.id, (x) => { x.port = live.port; x.startingAt = null; x.lastError = null; });
    }
  }

  if (live) {
    if (s.startingAt) patch(s.id, (x) => { x.startingAt = null; x.lastError = null; });
    const phoneUrl = live.phoneUrl || null;
    const web = live.page?.kind !== 'tcp';
    const hostBlocked = web && phoneUrl ? await hostBlockedForUrl(live.port, phoneUrl) : null;
    return {
      state: 'running',
      id: s.id,
      port: live.port,
      cwd: shortHome(s.cwd),
      rawCwd: s.cwd,
      cmd: s.cmd,
      label: prettyCmd(s.cmd),
      enabled: Boolean(s.enabled),
      running: true,
      web,
      local: Boolean(live.local),
      phoneUrl,
      hostBlocked,
      tailnetServe: live.tailnetServe || [],
      host: host || null,
      title: live.page?.title || s.title || null,
    };
  }

  const logs = (await serverLogs(s.id))?.text || '';
  const logLines = logs.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  const lastLogLine = logLines[logLines.length - 1] || '';
  const logsTail = logLines.slice(-20).join('\n');
  const elapsedMs = s.startingAt ? Date.now() - s.startingAt : 0;

  if (s.startingAt) {
    const uState = await unitState(s.id);
    const ex = exited.get(s.id);
    const pid = detached.get(s.id);
    let pidAlive = false;
    if (pid) { try { process.kill(pid, 0); pidAlive = true; } catch { pidAlive = false; } }
    const crashed = uState
      ? (uState.failed || (!uState.alive && elapsedMs > 2500))
      : Boolean((ex && ex.at >= s.startingAt - 5000) || (!pidAlive && elapsedMs > 2500));
    const timedOut = elapsedMs > START_TIMEOUT_MS;
    if (crashed || timedOut) {
      const errMsg = timedOut
        ? tr('60초 동안 서버가 열리지 않았어요')
        : (lastLogLine || tr('서버가 시작 도중 종료됐어요'));
      patch(s.id, (x) => { x.startingAt = null; x.lastError = errMsg; });
      return { state: 'failed', id: s.id, port: s.port, cwd: shortHome(s.cwd), cmd: s.cmd, enabled: Boolean(s.enabled), exitCode: ex?.code ?? null, lastLogLine, logsTail, error: errMsg };
    }
    return { state: 'starting', id: s.id, port: s.port, cwd: shortHome(s.cwd), cmd: s.cmd, enabled: Boolean(s.enabled), lastLogLine, elapsedMs };
  }

  return {
    state: s.lastError ? 'failed' : 'stopped',
    id: s.id,
    port: s.port,
    cwd: shortHome(s.cwd),
    cmd: s.cmd,
    enabled: Boolean(s.enabled),
    lastLogLine,
    logsTail,
    error: s.lastError || null,
  };
}

const hostBlockCache = new Map(); // "port|host" -> { at, blocked }
/** Check if localhost:<port> blocks a remote hostname (e.g. Vite allowedHosts 403). Uses node:http because fetch forbids overriding Host. */
export async function probeHostBlocked(port, tsHost, { fresh = false } = {}) {
  if (!port || !tsHost) return false;
  const key = `${port}|${tsHost}`;
  const cached = hostBlockCache.get(key);
  if (!fresh && cached && Date.now() - cached.at < 15_000) return cached.blocked;
  const blocked = await new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1',
      port: Number(port),
      path: '/',
      method: 'GET',
      headers: { Host: tsHost },
      timeout: 2000,
    }, (res) => {
      if (res.statusCode !== 403 && res.statusCode !== 400) { res.resume(); return resolve(false); }
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { if (txt.length < 4096) txt += chunk; });
      res.on('end', () => resolve(/Blocked request|is not allowed|Invalid Host header|DisallowedHost/i.test(txt)));
      res.on('error', () => resolve(false));
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.end();
  });
  hostBlockCache.set(key, { at: Date.now(), blocked });
  return blocked;
}

async function hostBlockedForUrl(port, url, opts) {
  if (!port || !url) return null;
  try {
    const h = new URL(url).hostname;
    if (!h || h === 'localhost' || h === '127.0.0.1' || h === '::1') return null;
    return (await probeHostBlocked(port, h, opts)) ? h : null;
  } catch { return null; }
}

/** Ensure tailnet-only phone sharing is active for a running server and verify host acceptance. */
export async function prepareServerPhone(id) {
  const st = await serverStatus(id);
  if (!st) throw new Error(tr('등록된 서버를 찾을 수 없어요'));
  if (st.state !== 'running') throw new Error(tr('서버가 실행 중이 아니에요'));
  let phoneUrl = st.phoneUrl;
  let shareError = null;
  if (!phoneUrl && st.local) {
    try {
      const r = await shareToPhone(st.port);
      phoneUrl = r.url;
    } catch (e) {
      shareError = e.message || tr('원격 접속 주소를 만들지 못했어요');
      return { ok: false, shareError, server: st };
    }
  }
  const refreshed = (await serverStatus(id)) || st;
  phoneUrl = refreshed.phoneUrl || phoneUrl;
  const hostBlocked = phoneUrl ? await hostBlockedForUrl(refreshed.port, phoneUrl, { fresh: true }) : null;
  return { ok: Boolean(phoneUrl), phoneUrl, hostBlocked, shareError: phoneUrl ? null : tr('원격 접속 주소를 찾을 수 없어요'), server: refreshed };
}

// ---------------------------------------------------------------- keep enabled servers up
/** After Baton starts (reboot, update, restart): start every enabled server that isn't running. */
export async function resumeServers() {
  await observeNow();
  const { ports } = await listPortsCached(0);
  for (const s of all()) {
    if (!s.enabled || ports.some((p) => p.port === s.port)) continue;
    try { await startServer(s.id); console.log(`[servers] started :${s.port} ${shortHome(s.cwd)}`); }
    catch (e) { console.log(`[servers] could not start :${s.port} ${shortHome(s.cwd)}: ${e.message}`); }
  }
}

export function startServerWatch() {
  // Give the indexer and the OS a moment after boot, then bring pinned enabled servers back.
  setTimeout(() => resumeServers().catch(() => {}), 12_000).unref();
  // Periodically refresh metadata (page titles, last seen) for pinned servers.
  setInterval(() => observeNow(), 120_000).unref();
}
