// Detect which sessions are currently open in a terminal (outside Baton).
// Claude: ~/.claude/sessions/<pid>.json registry. Codex/agy: scan /proc for processes holding the
// rollout file / conversation db open. OpenCode: a run in progress in opencode.db plus a live `opencode` process.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { liveClaude } from './sources/claude.js';
import { CODEX_HOME } from './env.js';
import { opencodeInflight } from './sources/opencode.js';
import { activeRunFor, childPids, batonRunSpan, pendingNewRuns, bus } from './runner.js';
import { pidAlive } from './util.js';

let cached = { at: 0, value: null };
const OPENCODE_FRESH_MS = 60_000; // no process to match (a run inside OpenCode's background service): trust a db touched this recently

// A Baton run that just ended must not be judged from a scan taken while it was still running. Hooked on first use:
// runner.js imports this module indirectly (runner -> mcp -> indexer -> live), so `bus` isn't ready at load time.
let hooked = false;
let generation = 0; // bumped when a run ends: a scan started before that is not cached

// `opencode` subcommands that never hold a conversation: OpenCode's own helpers (`opencode run --standalone` starts a
// `serve --stdio` child), model lists, auth, MCP management… Anything else is the TUI (`opencode [dir]`, `opencode -s <id>`,
// `opencode mini`) or a one-shot `opencode run`.
const OPENCODE_HELPERS = new Set(['serve', 'web', 'api', 'acp', 'models', 'auth', 'mcp', 'plugin', 'debug', 'stats',
  'session', 'service', 'reload', 'pair', 'upgrade', 'update', 'uninstall', 'export', 'import', 'github', 'agent']);
const OPENCODE_VALUE_FLAGS = new Set(['--log-level', '--completions', '--server', '--prompt', '--model', '-m',
  '--agent', '--format', '--file', '-f', '--title', '--replay-limit']);

/** What an `opencode` command line is: { kind: 'run' | 'tui' | 'helper', session: the --session it continues, or null }. */
export function opencodeCommand(args) {
  let sub;
  let session = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg === '--session' || arg === '-s') session = args[++i];
    else if (arg.startsWith('--session=') || arg.startsWith('-s=')) session = arg.slice(arg.indexOf('=') + 1);
    else if (OPENCODE_VALUE_FLAGS.has(arg)) i++;
    else if (sub === undefined && !arg.startsWith('-')) sub = arg;
  }
  const kind = sub === 'run' ? 'run' : OPENCODE_HELPERS.has(sub) ? 'helper' : 'tui';
  return { kind, session: session || null };
}

async function ppidOf(pid) {
  const stat = await fsp.readFile(`/proc/${pid}/stat`, 'utf8');
  return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]); // "pid (comm) state ppid …"; comm may hold spaces
}

/** Started by Baton, directly or further down (a run's own helpers, the real binary behind an npm wrapper)? */
async function startedByBaton(pid) {
  let p = pid;
  for (let depth = 0; p > 1 && depth < 16; depth++) {
    if (p === process.pid || childPids.has(p)) return true;
    try { p = await ppidOf(p); } catch { return false; }
  }
  return false;
}

/** Running OpenCode processes: [{ pid, cwd, kind, session, baton }]. */
async function opencodeProcs() {
  const out = [];
  let pids = [];
  try { pids = (await fsp.readdir('/proc')).filter((p) => /^\d+$/.test(p)); } catch { return out; }
  for (const pid of pids) {
    try {
      if (!/^\.?opencode/i.test((await fsp.readFile(`/proc/${pid}/comm`, 'utf8')).trim())) continue;
      const argv = (await fsp.readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0');
      if (argv.at(-1) === '') argv.pop(); // the usual trailing NUL; a rewritten cmdline may lack it
      const args = argv.slice(1);
      const cwd = await fsp.readlink(`/proc/${pid}/cwd`);
      out.push({ pid: Number(pid), cwd, ...opencodeCommand(args), baton: await startedByBaton(Number(pid)) });
    } catch { /* gone, or not ours */ }
  }
  return out;
}

/**
 * OpenCode keeps no per-session registry: a run still in progress in the db is "working" if a process outside Baton is
 * there to finish it. Baton's own runs (and every process under them) are shown as runs instead, so they never count.
 */
async function liveOpencode() {
  const out = new Map();
  const inflight = opencodeInflight();
  if (!inflight.size) return out;
  const procs = await opencodeProcs();
  const outside = procs.filter((p) => !p.baton && p.kind !== 'helper');
  const batonSessions = new Set(procs.filter((p) => p.baton && p.kind === 'run' && p.session).map((p) => p.session));
  const pending = pendingNewRuns('opencode').map((r) => ({ ...r, cwd: path.resolve(r.cwd) }));
  for (const [id, s] of inflight) {
    const key = `opencode:${id}`;
    const exact = outside.find((p) => p.session === id);
    if (!exact) {
      if (activeRunFor(key) || batonSessions.has(id)) continue;
      // a new session Baton started in this folder, before OpenCode reported its id (a service run that was already
      // busy before that run started stays visible)
      if (pending.some((r) => r.cwd === path.resolve(s.directory) && s.busy >= r.startedAt - 1000)) continue;
      // Without an external match by ID, an unfinished busy record in a Baton run's time span can be left over from that run.
      const span = batonRunSpan(key);
      if (span && s.busy >= span.startedAt - 1000 && s.busy <= span.endedAt) continue;
    }
    const p = exact || outside.find((p) => !p.session && p.cwd === s.directory);
    // Service runs may only have a fresh DB entry, even while Baton is running a different session in the same folder.
    if (!p && Date.now() - s.activity > OPENCODE_FRESH_MS) continue;
    out.set(id, { pid: p?.pid ?? 0, status: 'busy', background: p ? p.kind === 'run' : true });
  }
  return out;
}

async function procScan() {
  const codex = new Map(); // rollout file path -> pid
  const agy = new Map();   // conversation id -> pid
  let pids = [];
  try { pids = (await fsp.readdir('/proc')).filter((p) => /^\d+$/.test(p)); } catch { return { codex, agy }; }
  for (const pid of pids) {
    let comm = '';
    try { comm = (await fsp.readFile(`/proc/${pid}/comm`, 'utf8')).trim(); } catch { continue; }
    if (!/codex|agy|antigravity|node/i.test(comm)) continue;
    let fds = [];
    try { fds = await fsp.readdir(`/proc/${pid}/fd`); } catch { continue; }
    for (const fd of fds) {
      let target;
      try { target = await fsp.readlink(`/proc/${pid}/fd/${fd}`); } catch { continue; }
      if (target.startsWith(path.join(CODEX_HOME, 'sessions')) && target.endsWith('.jsonl')) codex.set(target, Number(pid));
      else if (target.includes('/antigravity-cli/conversations/') && target.endsWith('.db')) {
        agy.set(path.basename(target, '.db'), Number(pid));
      }
    }
  }
  return { codex, agy };
}

/** Map "<tool>:<id>" -> { pid, status } for sessions open in a terminal. Cached for 4s. */
export async function liveSessions(sessionsByFile) {
  if (!hooked) { hooked = true; bus.on('run_end', () => { cached.at = 0; generation++; }); }
  if (cached.value && Date.now() - cached.at < 4000) {
    // A process that has exited since the scan (a Baton run that just ended is no longer in childPids) must not
    // linger as "open in a terminal" until the cache expires.
    for (const [k, v] of cached.value) if (v.pid && !pidAlive(v.pid)) cached.value.delete(k);
    return cached.value;
  }
  const out = new Map();
  const gen = generation;
  const [cl, scan, oc] = await Promise.all([liveClaude(), procScan(), liveOpencode()]);
  for (const [id, v] of cl) out.set(`claude:${id}`, { pid: v.pid, status: v.status === 'busy' ? 'busy' : 'idle' });
  for (const [file, pid] of scan.codex) {
    const s = sessionsByFile?.get(file);
    if (s) out.set(`codex:${s.id}`, { pid, status: 'open' });
  }
  for (const [id, pid] of scan.agy) out.set(`agy:${id}`, { pid, status: 'open' });
  for (const [id, v] of oc) out.set(`opencode:${id}`, v);
  if (gen === generation) cached = { at: Date.now(), value: out };
  return out;
}
