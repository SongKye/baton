// Group sessions into projects and compute "where did I leave off" signals.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HOME, DAY, shortHome } from './util.js';
import { IS_WIN } from './platform.js';
import { tr } from './i18n.js';

const run = promisify(execFile);
const MARKERS = ['.git', 'package.json', 'pubspec.yaml', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod', 'CLAUDE.md', 'AGENTS.md', 'GEMINI.md', 'project.godot', 'index.html'];
// Hidden tool/agent/runtime folders inside a project whose sub-folders are ephemeral work dirs, never standalone projects.
const HIDDEN_TOOL_DIRS = new Set(['.kiln', '.claude', '.codex', '.cursor', '.opencode', '.pi', '.gemini', '.agents', '.git', '.worktrees']);
const rootCache = new Map();
export function clearProjectRootCache() { rootCache.clear(); }

const normCmp = (p) => (IS_WIN ? p.toLowerCase() : p);
const isUnderPrefix = (low, prefix) => Boolean(prefix) && (low === prefix || low.startsWith(prefix + path.sep) || low.startsWith(prefix + '/'));
const TMP_LOW = os.tmpdir().toLowerCase();
const HOME_RESOLVED = path.resolve(HOME);
const HOME_CMP = normCmp(HOME_RESOLVED);
const HOME_LOW = HOME_RESOLVED.toLowerCase();
let HOME_REAL_LOW = HOME_LOW;
try { HOME_REAL_LOW = fs.realpathSync.native(HOME_RESOLVED).toLowerCase(); } catch { /* ignore */ }
const HOME_IN_TMP = HOME_RESOLVED.startsWith('/tmp') || HOME_RESOLVED.startsWith('/var/tmp') || isUnderPrefix(HOME_LOW, TMP_LOW) || isUnderPrefix(HOME_REAL_LOW, TMP_LOW);

/** True for throwaway OS temp paths (`/tmp`, `/var/tmp`, `os.tmpdir()`) outside `HOME`. */
export function isTempCwd(cwd) {
  if (!cwd) return false;
  const s = String(cwd);
  const low = s.toLowerCase();
  const inTmp = s.startsWith('/tmp') || s.startsWith('/var/tmp') || isUnderPrefix(low, TMP_LOW);
  if (!inTmp) return false;
  if (HOME_IN_TMP && (isUnderPrefix(low, HOME_LOW) || isUnderPrefix(low, HOME_REAL_LOW))) return false;
  return true;
}

/**
 * Fold known hidden tool/run sub-folders (e.g. `.../project/.kiln/runs/.../ws`, `.../project/.claude/worktrees/...`,
 * `.../project/.codex/...`) back to the owning directory before the tool folder, while keeping user dot-projects
 * (e.g. `~/.dotfiles`, `~/code/.dotfiles`, `~/src/.archive/oldproj`, `~/.config/nvim`) intact.
 */
function stripHiddenSubpath(cwd) {
  const norm = path.resolve(cwd);
  const parsed = path.parse(norm);
  const parts = norm.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean);
  const rootCmp = normCmp(parsed.root);
  let cur = parsed.root;
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (HIDDEN_TOOL_DIRS.has(seg.toLowerCase())) {
      const prefix = i === 0 ? parsed.root : cur;
      const pCmp = normCmp(prefix);
      const isHomeOrAbove = pCmp === HOME_CMP || HOME_CMP.startsWith(pCmp + (pCmp.endsWith(path.sep) ? '' : path.sep));
      if (pCmp !== rootCmp && !isHomeOrAbove) {
        return prefix;
      }
    }
    cur = i === 0 ? path.join(parsed.root, seg) : path.join(cur, seg);
  }
  return norm;
}

function existsDir(p) {
  if (!p) return false;
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** Resolve the project root for a cwd: nearest ancestor with a .git, else nearest with a marker file. */
export function projectRoot(cwd) {
  if (!cwd) return null;
  if (isTempCwd(cwd)) return null;
  if (rootCache.has(cwd)) return rootCache.get(cwd);
  const start = stripHiddenSubpath(cwd);
  let gitRoot = null, markerRoot = null;
  let dir = start;
  const stop = path.dirname(HOME);
  while (dir && path.dirname(dir) !== dir && dir !== stop && dir !== HOME) { // stops at "/" and "C:\\" 
    let names;
    try { names = fs.readdirSync(dir); } catch { names = null; }
    if (names) {
      if (!gitRoot && names.includes('.git')) { gitRoot = dir; break; }
      if (!markerRoot && MARKERS.some((m) => names.includes(m))) markerRoot = dir;
    }
    dir = path.dirname(dir);
  }
  let root = gitRoot || markerRoot || start;
  // Don't collapse a deep folder into a generic container like ~/workspace.
  if (root === path.join(HOME, 'workspace') && start !== root) root = markerRoot && markerRoot !== root ? markerRoot : start;
  // Asset/gen sub-folders belong to their parent project.
  const sub = root.match(/^(.*?)[\\/](assets-src|assets|concept|scratchpad|node_modules|dist|build)([\\/]|$)/);
  if (sub) root = sub[1];
  rootCache.set(cwd, root);
  return root;
}

export function projectName(root) {
  if (!root) return tr('기타');
  if (root === HOME) return tr('홈 (~)');
  const base = path.basename(root);
  // "261010_yupum" -> "yupum" (keep date prefix out of the name; it's shown separately)
  return base.replace(/^\d{6}[_-]/, '') || base;
}

export function projectDatePrefix(root) {
  const m = root && path.basename(root).match(/^(\d{2})(\d{2})(\d{2})[_-]/);
  return m ? `20${m[1]}-${m[2]}-${m[3]}` : null;
}

/** Group visible sessions into projects. */
export function groupProjects(sessions, metaMap) {
  const map = new Map();
  for (const s of sessions) {
    const root = s.project;
    if (!root) continue;
    let p = map.get(root);
    if (!p) {
      const meta = metaMap.get(root);
      const archived = meta?.status === 'archived';
      p = {
        id: root,
        path: shortHome(root),
        name: meta?.name || projectName(root),
        started: projectDatePrefix(root),
        archived,
        missing: !existsDir(root),
        status: archived ? 'archived' : 'active',
        pinned: Boolean(meta?.pinned),
        note: meta?.note || null,
        muted: Boolean(meta?.muted),
        memoryOff: Boolean(meta?.memory_off),
        sessions: 0,
        autoSessions: 0,
        tools: {},
        lastActivity: 0,
        firstActivity: Infinity,
        lastSession: null,
        live: 0,
      };
      map.set(root, p);
    }
    if (s.automated) p.autoSessions++;
    else p.sessions++;
    p.tools[s.tool] = (p.tools[s.tool] || 0) + 1;
    if (s.updated > p.lastActivity) p.lastActivity = s.updated;
    const better = !p.lastSession || (p.lastSession.automated && !s.automated) || (p.lastSession.automated === s.automated && s.updated > p.lastSession.updated);
    if (better) p.lastSession = { tool: s.tool, id: s.id, title: s.title, lastPrompt: s.lastPrompt, lastReply: s.lastReply, updated: s.updated, automated: s.automated };
    if (s.created && s.created < p.firstActivity) p.firstActivity = s.created;
    if (s.live) p.live++;
  }
  // A folder counts as a project if a human worked there, or agents ran there repeatedly.
  const out = [...map.values()].filter((p) => p.sessions > 0 || p.autoSessions >= 3);
  for (const p of out) {
    if (p.firstActivity === Infinity) p.firstActivity = p.lastActivity;
    p.idleDays = Math.floor((Date.now() - p.lastActivity) / DAY);
  }
  return out;
}

const gitCache = new Map();
const MAX_DIFF_CHARS = 120_000;

function parseNumstatZ(stdout) {
  const map = new Map();
  if (!stdout) return map;
  const parts = stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i];
    if (!token) continue;
    const tab1 = token.indexOf('\t');
    if (tab1 < 0) continue;
    const tab2 = token.indexOf('\t', tab1 + 1);
    if (tab2 < 0) continue;
    const addRaw = token.slice(0, tab1);
    const delRaw = token.slice(tab1 + 1, tab2);
    let filePath = token.slice(tab2 + 1);
    if (!filePath && i + 2 < parts.length) {
      // Rename/copy entry in -z mode: "<add>\t<del>\t\0<old>\0<new>\0"
      i += 2;
      filePath = parts[i];
    }
    if (!filePath) continue;
    const binary = addRaw === '-' || delRaw === '-';
    const prev = map.get(filePath) || { additions: 0, deletions: 0, binary: false };
    map.set(filePath, {
      additions: prev.additions + (binary ? 0 : Number(addRaw) || 0),
      deletions: prev.deletions + (binary ? 0 : Number(delRaw) || 0),
      binary: prev.binary || binary,
    });
  }
  return map;
}

function parsePorcelainZ(stdout, statMap) {
  const files = [];
  if (!stdout) return files;
  const parts = stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const x = xy[0];
    const y = xy[1];
    const filePath = entry.slice(3);
    let origPath = null;
    if ((x === 'R' || x === 'C' || y === 'R' || y === 'C') && i + 1 < parts.length) {
      origPath = parts[++i] || null;
    }
    const untracked = xy === '??';
    let status = 'modified';
    let code = 'M';
    if (untracked) { status = 'untracked'; code = '?'; }
    else if (x === 'U' || y === 'U' || xy === 'DD' || xy === 'AA') { status = 'conflict'; code = 'U'; }
    else if (x === 'R' || y === 'R') { status = 'renamed'; code = 'R'; }
    else if (x === 'C' || y === 'C') { status = 'copied'; code = 'C'; }
    else if (x === 'D' || y === 'D') { status = 'deleted'; code = 'D'; }
    else if (x === 'A') { status = 'added'; code = 'A'; }
    const st = statMap.get(filePath);
    files.push({
      path: filePath,
      origPath,
      xy,
      status,
      code,
      staged: x !== ' ' && x !== '?',
      unstaged: y !== ' ' && y !== '?',
      untracked,
      additions: st ? st.additions : 0,
      deletions: st ? st.deletions : 0,
      binary: Boolean(st?.binary),
    });
  }
  return files;
}

async function gitTopLevel(root) {
  if (!root) return null;
  try {
    const { stdout } = await run('git', ['rev-parse', '--show-toplevel'], { cwd: root, timeout: 4000, maxBuffer: 1 << 20 });
    return stdout.trim() || null;
  } catch { return null; }
}

function safeRepoPath(top, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) return null;
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = path.resolve(top, clean);
  const rel = path.relative(top, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return { abs, rel: rel.replace(/\\/g, '/') };
}

function clipDiff(text) {
  if (!text) return { diff: '', truncated: false };
  if (text.length <= MAX_DIFF_CHARS) return { diff: text, truncated: false };
  return { diff: text.slice(0, MAX_DIFF_CHARS), truncated: true };
}

/**
 * How many files are changed in a folder (one `git status`, cached like gitInfo): the work-area chips on the project
 * Git tab only need this, not the full gitInfo (8 git processes) per work area on every project load.
 */
const dirtyCache = new Map();
export async function gitDirtyCount(root, { fresh = false } = {}) {
  if (!root) return 0;
  const c = dirtyCache.get(root);
  if (!fresh && c && Date.now() - c.at < 10_000) return c.value;
  const value = await run('git', ['status', '--porcelain=v1', '-z'], { cwd: root, timeout: 4000, maxBuffer: 4 << 20 })
    .then(({ stdout }) => parsePorcelainZ(stdout, new Map()).length)
    .catch(() => 0);
  dirtyCache.set(root, { at: Date.now(), value });
  return value;
}

/** Recover the displayed source and return branch from Git even after a reload. */
export async function gitRemotePreview(root) {
  const { stdout } = await run('git', ['reflog', 'show', '-32', '--format=%gs', 'HEAD'], {
    cwd: root, timeout: 4000,
  }).catch(() => ({ stdout: '' }));
  let preview = null;
  for (const entry of stdout.trimEnd().split(/\r?\n/)) {
    const match = /^checkout: moving from (\S+) to refs\/remotes\/(origin\/\S+)$/.exec(entry);
    if (!match) break;
    const [, from, branch] = match;
    preview ??= { branch, returnBranch: null };
    // After a detached-to-detached switch Git records the previous commit's full hash.
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(from)) {
      preview.returnBranch = from;
      break;
    }
  }
  return preview;
}

export async function gitInfo(root, { fresh = false } = {}) {
  if (!root) return null;
  const c = gitCache.get(root);
  if (!fresh && c && Date.now() - c.at < 10_000) return c.value;
  let value = null;
  try {
    const opts = { cwd: root, timeout: 4000, maxBuffer: 4 << 20 };
    const [{ stdout: inside }] = await Promise.all([run('git', ['rev-parse', '--is-inside-work-tree'], opts)]);
    if (inside.trim() === 'true') {
      const [log, status, branch, upstreamRes, countsRes, numUnstaged, numStaged] = await Promise.all([
        run('git', ['log', '-15', '--date=unix', '--format=%h%x09%ad%x09%s'], opts).catch(() => ({ stdout: '' })),
        run('git', ['status', '--porcelain=v1', '-z'], opts).catch(() => ({ stdout: '' })),
        run('git', ['branch', '--show-current'], opts).catch(() => ({ stdout: '' })),
        run('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], opts).catch(() => ({ stdout: '' })),
        run('git', ['rev-list', '--left-right', '--count', '@{u}...HEAD'], opts).catch(() => ({ stdout: '' })),
        run('git', ['diff', '--numstat', '-z'], opts).catch(() => ({ stdout: '' })),
        run('git', ['diff', '--cached', '--numstat', '-z'], opts).catch(() => ({ stdout: '' })),
      ]);
      const commits = log.stdout.trim().split('\n').filter(Boolean).map((l) => {
        const [hash, ts, ...rest] = l.split('\t');
        return { hash, ts: Number(ts) * 1000, subject: rest.join('\t') };
      });
      const statMap = parseNumstatZ(numUnstaged.stdout);
      for (const [k, v] of parseNumstatZ(numStaged.stdout)) {
        const prev = statMap.get(k) || { additions: 0, deletions: 0, binary: false };
        statMap.set(k, { additions: prev.additions + v.additions, deletions: prev.deletions + v.deletions, binary: prev.binary || v.binary });
      }
      const files = parsePorcelainZ(status.stdout, statMap);
      const changed = files.slice(0, 30).map((f) => `${f.xy} ${f.path}`);
      const upstream = upstreamRes.stdout.trim() || null;
      let behind = 0, ahead = 0;
      const cm = countsRes.stdout.trim().match(/^(\d+)\s+(\d+)$/);
      if (cm) { behind = Number(cm[1]); ahead = Number(cm[2]); }
      const branchName = branch.stdout.trim();
      const preview = !branchName && commits.length ? await gitRemotePreview(root) : null;
      value = {
        branch: branchName,
        ...(preview ? { preview } : {}),
        upstream,
        ahead,
        behind,
        commits,
        dirty: files.length,
        changed,
        files: files.slice(0, 80),
      };
    }
  } catch { value = null; }
  gitCache.set(root, { at: Date.now(), value });
  return value;
}

function isInsideRealDir(topReal, targetAbs) {
  let targetReal;
  try { targetReal = fs.realpathSync(targetAbs); } catch { return false; }
  const rel = path.relative(topReal, targetReal);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isOnlyBinaryDiff(stdout) {
  return !/^@@ /m.test(stdout) && /^Binary files .* differ$/m.test(stdout);
}

/** Working-tree diff (staged + unstaged against HEAD, or a single file including untracked preview). */
export async function gitWorkingDiff(root, filePath = null) {
  const top = await gitTopLevel(root);
  if (!top) throw new Error(tr('Git 저장소가 아니에요'));
  const opts = { cwd: top, timeout: 8000, maxBuffer: 8 << 20 };
  const hasHead = await run('git', ['rev-parse', '--verify', 'HEAD'], opts).then(() => true).catch(() => false);

  if (filePath) {
    const safe = safeRepoPath(top, filePath);
    if (!safe) throw new Error(tr('올바르지 않은 파일 경로예요'));
    const st = await run('git', ['status', '--porcelain=v1', '-z', '--', safe.rel], opts).catch(() => ({ stdout: '' }));
    const parsed = parsePorcelainZ(st.stdout, new Map());
    const entry = parsed[0] || null;
    if (entry?.untracked) {
      let stat;
      try { stat = fs.lstatSync(safe.abs); } catch { return { file: safe.rel, untracked: true, binary: false, diff: '', truncated: false }; }
      if (stat.isSymbolicLink()) {
        let target = '';
        try { target = fs.readlinkSync(safe.abs); } catch { /* ignore */ }
        const diff = `new file mode 120000\n+++ b/${safe.rel}\n@@ -0,0 +1 @@\n+${target}`;
        return { file: safe.rel, untracked: true, symlink: true, binary: false, diff, truncated: false };
      }
      let topReal = top;
      try { topReal = fs.realpathSync(top); } catch { /* fallback */ }
      if (!isInsideRealDir(topReal, safe.abs)) throw new Error(tr('올바르지 않은 파일 경로예요'));
      if (stat.isDirectory()) {
        let names = [];
        try { names = fs.readdirSync(safe.abs).slice(0, 50); } catch { /* ignore */ }
        const body = names.map((n) => `+${safe.rel.replace(/\/$/, '')}/${n}`).join('\n');
        return { file: safe.rel, untracked: true, binary: false, diff: body ? `+++ b/${safe.rel}\n@@ -0,0 +1,${names.length} @@\n${body}` : '', truncated: false };
      }
      if (!stat.isFile()) return { file: safe.rel, untracked: true, binary: false, diff: '', truncated: false };
      const fd = fs.openSync(safe.abs, 'r');
      const cap = Math.min(stat.size, 65536);
      const buf = Buffer.alloc(cap);
      try { fs.readSync(fd, buf, 0, cap, 0); } finally { fs.closeSync(fd); }
      if (buf.includes(0)) return { file: safe.rel, untracked: true, binary: true, diff: '', truncated: false };
      const text = buf.toString('utf8');
      const lines = text.split('\n');
      const diff = `+++ b/${safe.rel}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`;
      return { file: safe.rel, untracked: true, binary: false, ...clipDiff(diff), truncated: stat.size > cap || diff.length > MAX_DIFF_CHARS };
    }
    const args = hasHead
      ? ['diff', 'HEAD', '--no-color', '--', safe.rel]
      : ['diff', '--cached', '--no-color', '--', safe.rel];
    const { stdout } = await run('git', args, opts).catch(() => ({ stdout: '' }));
    return { file: safe.rel, untracked: false, binary: isOnlyBinaryDiff(stdout), ...clipDiff(stdout) };
  }

  const args = hasHead ? ['diff', 'HEAD', '--no-color'] : ['diff', '--cached', '--no-color'];
  const { stdout } = await run('git', args, opts).catch(() => ({ stdout: '' }));
  return { file: null, untracked: false, binary: isOnlyBinaryDiff(stdout), ...clipDiff(stdout) };
}

/** Commit details: metadata, changed file list with line stats, and patch (whole commit or single file). */
export async function gitCommitDiff(root, hash, filePath = null) {
  const top = await gitTopLevel(root);
  if (!top) throw new Error(tr('Git 저장소가 아니에요'));
  const cleanHash = String(hash || '').trim();
  if (!/^[0-9a-f]{4,40}$/i.test(cleanHash)) throw new Error(tr('올바르지 않은 커밋 해시예요'));
  const opts = { cwd: top, timeout: 8000, maxBuffer: 8 << 20 };
  let safe = null;
  if (filePath) {
    safe = safeRepoPath(top, filePath);
    if (!safe) throw new Error(tr('올바르지 않은 파일 경로예요'));
  }
  const patchArgs = ['show', '-m', '--first-parent', '--format=', '--patch', '--no-color', cleanHash];
  if (safe) patchArgs.push('--', safe.rel);
  const [metaRes, numRes, patchRes] = await Promise.all([
    run('git', ['show', '--no-patch', '--format=%H%x00%h%x00%an%x00%at%x00%s%x00%b', cleanHash], opts),
    run('git', ['show', '-m', '--first-parent', '--format=', '--numstat', '-z', cleanHash], opts).catch(() => ({ stdout: '' })),
    run('git', patchArgs, opts).catch(() => ({ stdout: '' })),
  ]);
  const [fullHash, shortHash, author, tsRaw, subject, ...bodyRest] = metaRes.stdout.split('\0');
  const files = [...parseNumstatZ(numRes.stdout).entries()].map(([p, s]) => ({ path: p, ...s }));
  const binary = isOnlyBinaryDiff(patchRes.stdout);
  return {
    hash: shortHash || cleanHash,
    fullHash: fullHash || cleanHash,
    author: author || '',
    ts: Number(tsRaw) ? Number(tsRaw) * 1000 : null,
    subject: subject || '',
    body: bodyRest.join('\0').trim(),
    file: safe ? safe.rel : null,
    files,
    binary,
    ...clipDiff(patchRes.stdout),
  };
}

/** Readme / todo hints for a project. */
export function projectDocs(root) {
  const out = [];
  if (!root) return out;
  for (const f of ['TODO.md', 'todo.md', 'PLAN.md', 'plan.md', 'ROADMAP.md', 'CLAUDE.md', 'AGENTS.md', 'README.md']) {
    const p = path.join(root, f);
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) continue;
      const text = fs.readFileSync(p, 'utf8').slice(0, 3000);
      out.push({ file: f, text });
      if (out.length >= 3) break;
    } catch { /* missing */ }
  }
  return out;
}
