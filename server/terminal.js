// Baton web terminal (#164): a real shell in a pseudo-terminal, shown in the browser with xterm.js.
// The pseudo-terminal comes from pty-helper.py (Python standard library), or util-linux / BSD `script` when there is
// no usable Python, so Baton still installs without native modules. Terminals live on the server: closing the page
// or switching devices keeps them running, and a reconnect replays the recent output.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { ROOT, shortHome } from './util.js';
import { IS_WIN, IS_MAC, which, augmentedPath } from './platform.js';
import { childEnv } from './runner.js';
import { invalidateSkills } from './skills.js';
import { invalidateMcp } from './mcp.js';
import { tr } from './i18n.js';

const HELPER = path.join(ROOT, 'server', 'pty-helper.py');
const MAX_TERMINALS = 8;
const KEEP_CHARS = 400_000; // recent output replayed to a page that (re)connects
const ENDED_KEEP_MS = 30 * 60_000;
const terms = new Map();

let backendCache = null;
/** How this machine gets a pseudo-terminal: { kind: 'python' | 'script', bin } or { kind: null, reason }. */
export function terminalBackend() {
  if (backendCache) return backendCache;
  if (IS_WIN) return (backendCache = { kind: null, reason: tr('Windows에서는 아직 터미널을 쓸 수 없어요. WSL에서 Baton을 실행하면 쓸 수 있어요.') });
  const py = which('python3');
  // macOS ships a /usr/bin/python3 stub that pops an installer dialog until the Command Line Tools are installed
  const stub = IS_MAC && py === '/usr/bin/python3' && spawnSync('xcode-select', ['-p'], { stdio: 'ignore', timeout: 4000 }).status !== 0;
  if (py && !stub && spawnSync(py, ['-I', '-c', 'import pty, termios, fcntl'], { stdio: 'ignore', timeout: 8000 }).status === 0) return (backendCache = { kind: 'python', bin: py });
  const script = which('script');
  if (script) return (backendCache = { kind: 'script', bin: script });
  return (backendCache = { kind: null, reason: tr('터미널을 열려면 python3가 필요해요. python3를 설치한 뒤 Baton을 다시 시작해주세요.') });
}

function userShell() {
  const s = process.env.SHELL;
  return s && fs.existsSync(s) ? s : IS_MAC ? '/bin/zsh' : '/bin/bash';
}

function termEnv() {
  const env = { ...childEnv(), PATH: augmentedPath(), TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Baton' };
  delete env.NO_COLOR; delete env.FORCE_COLOR; // childEnv turns colors off for parsed CLI output; a terminal wants them
  // a person types here, not an agent: installers that see these skip their menus and pick defaults on their own
  delete env.AI_AGENT; delete env.BATON_RUN;
  return env;
}

const clamp = (n, lo, hi, d) => (Number.isFinite(+n) ? Math.max(lo, Math.min(hi, Math.round(+n))) : d);

// Installing a skill or an MCP server is the main reason to open one: after the output settles, let Tools re-read them.
let refreshTimer = null;
function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { invalidateSkills(); invalidateMcp(); }, 1500);
  refreshTimer.unref?.();
}

export function publicTerminal(t) {
  return { id: t.id, cwd: shortHome(t.cwd), title: path.basename(t.cwd) || '~', startedAt: t.startedAt, exited: t.exited, code: t.code, resizable: t.resizable };
}
export function listTerminals() { return [...terms.values()].sort((a, b) => a.startedAt - b.startedAt).map(publicTerminal); }
export function getTerminal(id) { return terms.get(id) || null; }

/** cwd must be an existing folder (the caller keeps it inside the home folder). */
export function openTerminal(cwd, { rows, cols } = {}) {
  const be = terminalBackend();
  if (!be.kind) throw new Error(be.reason);
  if (!cwd || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(tr('폴더를 열 수 없어요. 경로와 접근 권한을 확인해주세요'));
  if ([...terms.values()].filter((t) => !t.exited).length >= MAX_TERMINALS) throw new Error(tr('터미널은 {n}개까지 열 수 있어요. 안 쓰는 터미널을 닫아주세요', { n: MAX_TERMINALS }));
  const r = clamp(rows, 2, 500, 24), c = clamp(cols, 10, 1000, 80);
  const shell = userShell();
  let child;
  if (be.kind === 'python') {
    child = spawn(be.bin, ['-I', HELPER, cwd, String(r), String(c), shell], { cwd, env: termEnv(), stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
  } else {
    // `script` can't be resized later: size the terminal once, then hand it to the shell
    const inner = `stty rows ${r} cols ${c} 2>/dev/null; exec ${JSON.stringify(shell)} -l`;
    const args = IS_MAC ? ['-q', '/dev/null', '/bin/sh', '-c', inner] : ['-qfec', `/bin/sh -c ${JSON.stringify(inner)}`, '/dev/null'];
    child = spawn(be.bin, args, { cwd, env: termEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  }
  const t = { id: crypto.randomUUID(), cwd, startedAt: Date.now(), exited: false, code: null, child, resizable: be.kind === 'python', buf: '', base: 0, listeners: new Set() };
  const decoder = new StringDecoder('utf8');
  const push = (text) => {
    if (!text) return;
    t.buf += text;
    if (t.buf.length > KEEP_CHARS) { const cut = t.buf.length - KEEP_CHARS; t.buf = t.buf.slice(cut); t.base += cut; }
    const ev = { o: text, n: t.base + t.buf.length };
    for (const l of t.listeners) { try { l(ev); } catch { /* ignore */ } }
    refreshSoon();
  };
  child.stdout.on('data', (d) => push(decoder.write(d)));
  child.stderr.on('data', (d) => push(decoder.write(d)));
  child.stdio[3]?.on?.('error', () => {});
  child.stdin.on('error', () => {});
  const end = (code) => {
    if (t.exited) return;
    push(decoder.end());
    t.exited = true; t.code = code;
    for (const l of t.listeners) { try { l({ exit: true, code }); } catch { /* ignore */ } }
    // an ended terminal nobody closes (typed `exit` on another device) shouldn't keep its output forever
    setTimeout(() => { if (terms.get(t.id) === t) terms.delete(t.id); }, ENDED_KEEP_MS).unref?.();
  };
  child.on('error', (e) => { push(`\r\n${e.message}\r\n`); end(-1); });
  child.on('close', (code) => end(code));
  terms.set(t.id, t);
  return t;
}

export function writeTerminal(id, data) {
  const t = terms.get(id);
  if (!t || t.exited || typeof data !== 'string') return false;
  t.child.stdin.write(data);
  return true;
}

export function resizeTerminal(id, rows, cols) {
  const t = terms.get(id);
  if (!t || t.exited || !t.resizable) return false;
  t.child.stdio[3].write(`${clamp(rows, 2, 500, 24)} ${clamp(cols, 10, 1000, 80)}\n`);
  return true;
}

/** Ends the shell (and whatever runs in it) and forgets the terminal. */
export function closeTerminal(id) {
  const t = terms.get(id);
  if (!t) return false;
  terms.delete(id);
  if (!t.exited) { try { t.child.kill('SIGTERM'); } catch { /* gone */ } }
  return true;
}

/** Output since character offset `from`: { reset, text, n }. reset = the page must clear first (old output was dropped). */
export function outputSince(t, from) {
  const f = Number(from) || 0;
  if (f < t.base || f > t.base + t.buf.length) return { reset: true, text: t.buf, n: t.base + t.buf.length };
  return { reset: false, text: t.buf.slice(f - t.base), n: t.base + t.buf.length };
}

// Terminals end with Baton; a restart starts clean.
process.on('exit', () => { for (const t of terms.values()) if (!t.exited) { try { t.child.kill('SIGTERM'); } catch { /* gone */ } } });
