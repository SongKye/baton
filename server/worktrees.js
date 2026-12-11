// Separate work areas for one project (#137): a git worktree (its own folder and its own branch) per task, so several
// AIs can change the same repository at the same time without touching each other's files. Every CLI already runs in
// the folder Baton gives it, so a work area is just a different folder for the session.
//
// Baton records each work area it creates (folder -> project, branch, start point) and groups its sessions, shared
// memory and dev servers under the original project. Even when a worktree has no DB row (e.g. after DB reset, or a
// linked git worktree made by hand or another CLI), fallback inference groups it under its parent repository and
// blocks continuing removed worktree sessions in the original checkout. Inferred worktrees are marked `inferred: true`
// in `workspaceView()` — they are display/grouping/read-only-guard only; management operations (cleanup, hold,
// first-turn note) apply strictly to DB-tracked Baton work areas.
//
// What this module guards against:
//  - `git worktree add -b x <dir> origin/main` makes origin/main the new branch's upstream; a later plain `git push`
//    then suggests `git push origin HEAD:main`. Branches are created with --no-track, and the AI is told to push its
//    own branch (`git push -u origin baton/<name>`).
//  - A work area whose folder is gone must never fall back to the original folder (that would edit the original
//    checkout): chats, scheduled messages and handoffs from it stop with an error, and the chat stays readable.
//  - Git-ignored files (.env, node_modules) are not in a new worktree. `.env*` files (or what `.worktreeinclude`
//    lists) are copied automatically while git still ignores them in the new folder: a copy git would commit is
//    removed again.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { db } from './store.js';
import { HOME, ROOT, oneLine, shortHome } from './util.js';
import { isInside, IS_WIN } from './platform.js';
import { projectRoot, isTempCwd, gitRemotePreview } from './projects.js';
import { tr } from './i18n.js';

const execFileP = promisify(execFile);

db.exec(`CREATE TABLE IF NOT EXISTS worktrees (
  path TEXT PRIMARY KEY,   -- the work area's folder (real path)
  repo TEXT NOT NULL,      -- the project it belongs to: its sessions, shared memory and dev servers are grouped there
  branch TEXT NOT NULL,    -- its own branch (e.g. feat/<name>, fix/<name>)
  name TEXT,               -- what the user called the task
  base TEXT,               -- where it started (origin/main, main, the current branch…)
  base_sha TEXT,
  created INTEGER NOT NULL,
  auto_named INTEGER NOT NULL DEFAULT 0, -- started on a temporary branch (or auto-prefix slug) the AI is asked to rename
  copied_paths TEXT,       -- JSON list of copied settings roots; NULL for older work areas
  placeholder TEXT,        -- that temporary branch, kept after the AI made its own one with checkout -b (removed on cleanup)
  prefix_mode TEXT,        -- 'auto' | 'fixed' | 'none' (NULL for legacy rows)
  external_branch INTEGER NOT NULL DEFAULT 0 -- 1 when opened from an existing local/remote branch (never auto-deleted on cleanup)
)`);
{
  const cols = new Set(db.prepare('PRAGMA table_info(worktrees)').all().map((c) => c.name));
  if (!cols.has('auto_named')) db.exec('ALTER TABLE worktrees ADD COLUMN auto_named INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('copied_paths')) db.exec('ALTER TABLE worktrees ADD COLUMN copied_paths TEXT');
  if (!cols.has('placeholder')) db.exec('ALTER TABLE worktrees ADD COLUMN placeholder TEXT');
  if (!cols.has('prefix_mode')) db.exec('ALTER TABLE worktrees ADD COLUMN prefix_mode TEXT');
  if (!cols.has('external_branch')) db.exec('ALTER TABLE worktrees ADD COLUMN external_branch INTEGER NOT NULL DEFAULT 0');
}

let cache = null;
const inferCache = new Map();
function rows() {
  if (!cache) cache = db.prepare('SELECT * FROM worktrees ORDER BY created').all();
  return cache;
}
/** Test hook: forget the cached rows after editing the table directly. */
export function reloadWorkspaces() { cache = null; inferCache.clear(); }

export function sameDir(a, b) {
  if (!a || !b) return false;
  const ra = realDir(a), rb = realDir(b);
  return isInside(ra, rb) && isInside(rb, ra);
}
export function realDir(p) {
  const abs = path.resolve(String(p));
  try { return fs.realpathSync.native(abs); } catch { /* folder may not exist yet or was removed */ }
  const tail = [];
  let cur = abs;
  while (true) {
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    tail.unshift(path.basename(cur));
    cur = parent;
    try { return path.join(fs.realpathSync.native(cur), ...tail); } catch { /* walk up */ }
  }
}

/** The Baton work area containing `dir` (its folder or any sub-folder), or null. */
export function workspaceFor(dir) {
  if (!dir) return null;
  const list = rows();
  if (!list.length) return null;
  const raw = path.resolve(String(dir));
  const real = realDir(raw);
  let best = null;
  for (const w of list) {
    if ((isInside(real, w.path) || (raw !== real && isInside(raw, w.path))) && (!best || w.path.length > best.path.length)) best = w;
  }
  return best;
}

/** The folder was removed (by hand or `git worktree remove`): its sessions can be read but not continued. */
export function isGone(w) {
  return Boolean(w) && !fs.existsSync(path.join(w.path, '.git'));
}

const HOME_RESOLVED = path.resolve(HOME);
const HOME_REAL = realDir(HOME_RESOLVED);
const HOME_STOP = path.dirname(HOME_RESOLVED);
const HOME_REAL_STOP = path.dirname(HOME_REAL);
const MAX_INFER_CACHE = 4096;
const CLAUDE_WT_RE = /^(.*?)[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)(?:[\\/]|$)/;

/**
 * When a worktree lives under a symlinked parent (e.g. `~/lws -> ~/data/ws`), Git's `commondir` resolves to the
 * real path (`~/data/ws/proj`) while main-checkout sessions use the logical path (`~/lws/proj`). Map `realRepo`
 * back through `logicalCur`'s symlink prefix so both resolve to the same project card.
 */
function remapLogicalPrefix(logicalCur, realCur, realRepo) {
  if (!logicalCur || !realCur || logicalCur === realCur) return realRepo;
  const lParts = logicalCur.split(/[\\/]+/);
  const rParts = realCur.split(/[\\/]+/);
  let lEnd = lParts.length;
  let rEnd = rParts.length;
  while (lEnd > 0 && rEnd > 0 && lParts[lEnd - 1] === rParts[rEnd - 1]) {
    lEnd--;
    rEnd--;
  }
  if (lEnd === lParts.length) return realRepo;
  const lPrefix = lParts.slice(0, lEnd).join(path.sep) || path.parse(logicalCur).root;
  const rPrefix = rParts.slice(0, rEnd).join(path.sep) || path.parse(realCur).root;
  const rel = path.relative(rPrefix, realRepo);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return realRepo;
  const candidate = path.join(lPrefix, rel);
  return sameDir(candidate, realRepo) ? candidate : realRepo;
}

function linkedWorktreeAt(logicalDir) {
  let cur = logicalDir;
  while (cur && path.dirname(cur) !== cur && cur !== HOME_STOP && cur !== HOME_RESOLVED && cur !== HOME_REAL_STOP && cur !== HOME_REAL) {
    const dot = path.join(cur, '.git');
    // throwIfNoEntry avoids building an ENOENT exception for every ancestor; try/catch still guards EACCES/ELOOP.
    let st = null;
    try { st = fs.statSync(dot, { throwIfNoEntry: false }); } catch { st = null; }
    if (st) {
      if (st.isDirectory()) return null; // normal main repo, not a linked worktree
      if (st.isFile()) {
        try {
          const gd = gitDir(cur);
          if (path.basename(path.dirname(gd)) !== 'worktrees') return null; // submodule or non-worktree gitfile
          const common = path.resolve(gd, fs.readFileSync(path.join(gd, 'commondir'), 'utf8').trim());
          if (path.basename(common) !== '.git') return null; // bare repo worktree
          const realCur = realDir(cur);
          const realRepo = realDir(path.dirname(common));
          if (!realRepo || sameDir(realRepo, realCur)) return null;
          const repo = remapLogicalPrefix(cur, realCur, realRepo);
          const hs = headState(cur);
          const slug = path.basename(cur);
          return { path: cur, repo, name: slug, branch: hs?.branch || slug, current: hs?.branch || null, gone: false, inferred: true };
        } catch {
          return null;
        }
      }
    }
    cur = path.dirname(cur);
  }
  return null;
}

/**
 * Recognize removed worktree paths whose folder no longer exists on disk (Baton `<repo>-worktrees/<slug>` and
 * Claude Code `<repo>/.claude/worktrees/<slug>`), ONLY when the worktree folder itself is absent AND its parent
 * `<repo>` exists as a real git repository. Existing plain folders without `.git` always return `null`.
 */
function goneNamedWorktreeAt(logicalDir) {
  const hasBaton = logicalDir.includes('-worktrees');
  const hasClaude = logicalDir.includes('.claude');
  if (!hasBaton && !hasClaude) return null;

  if (hasClaude) {
    const m = CLAUDE_WT_RE.exec(logicalDir);
    if (m) {
      const repo = m[1];
      const slug = m[2];
      if (repo && repo !== HOME_RESOLVED && repo !== HOME_REAL && fs.existsSync(path.join(repo, '.git'))) {
        const wtRoot = path.join(repo, '.claude', 'worktrees', slug);
        if (!fs.existsSync(wtRoot)) {
          return { path: wtRoot, repo, name: slug, branch: slug, current: null, gone: true, inferred: true };
        }
      }
    }
  }

  if (hasBaton) {
    const parsed = path.parse(logicalDir);
    const parts = logicalDir.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean);
    for (let i = parts.length - 2; i >= 0; i--) {
      const seg = parts[i];
      if (!seg.endsWith('-worktrees') || seg.length <= '-worktrees'.length) continue;
      const repoName = seg.slice(0, -'-worktrees'.length);
      if (!repoName || repoName.startsWith('.')) continue;
      const parent = i === 0 ? parsed.root : path.join(parsed.root, ...parts.slice(0, i));
      const candidate = path.join(parent, repoName);
      if (candidate === parsed.root || candidate === HOME_RESOLVED || candidate === HOME_REAL) continue;
      const wtRoot = path.join(parent, seg, parts[i + 1]);
      if (fs.existsSync(wtRoot)) return null;
      if (!fs.existsSync(path.join(candidate, '.git'))) return null;
      const slug = parts[i + 1];
      return { path: wtRoot, repo: candidate, name: slug, branch: slug, current: null, gone: true, inferred: true };
    }
  }
  return null;
}

/**
 * Fallback worktree inference when SQLite has no row (e.g. DB recreated/migrated, or a linked worktree made outside
 * Baton). Detects live linked git worktrees via `.git` gitdir and removed Baton/Claude worktrees so they group under
 * their parent repo and never fall back to editing the original checkout.
 */
export function inferWorktree(dir) {
  if (!dir) return null;
  const raw = String(dir);
  const now = Date.now();
  const cached = inferCache.get(raw);
  // A cached live worktree may have been removed outside Baton since: re-check so a resume is refused as
  // WORKSPACE_GONE right away instead of failing later with a missing-folder error.
  if (cached && now - cached.at < 5_000 && !(cached.value && !cached.value.gone && !fs.existsSync(path.join(cached.value.path, '.git')))) return cached.value;
  if (isTempCwd(raw)) return null;
  const logical = path.resolve(raw);
  const value = linkedWorktreeAt(logical) || goneNamedWorktreeAt(logical) || null;
  if (inferCache.size >= MAX_INFER_CACHE) {
    for (const [k, v] of inferCache) {
      if (now - v.at >= 5_000) inferCache.delete(k);
    }
    if (inferCache.size >= MAX_INFER_CACHE) inferCache.clear();
  }
  inferCache.set(raw, { at: now, value });
  return value;
}

/** Project a folder belongs to: the original project for a worktree (DB or inferred), else the usual project root. */
export function projectOf(cwd) {
  const w = workspaceFor(cwd);
  if (w) return w.repo;
  const inf = inferWorktree(cwd);
  if (inf) return projectRoot(inf.repo) || inf.repo;
  return projectRoot(cwd);
}

/** For a project root (or any folder): the project it is grouped under. */
export function groupOf(root) {
  if (!root) return root;
  const w = workspaceFor(root);
  if (w) return w.repo;
  const inf = inferWorktree(root);
  return inf ? (projectRoot(inf.repo) || inf.repo) : root;
}

export function workspacesOf(repo) {
  return rows().filter((w) => sameDir(w.repo, repo));
}

export function hasWorkspaces(repo) {
  return Boolean(repo) && rows().some((w) => sameDir(w.repo, repo));
}

const removingPaths = new Set(); // work areas currently being removed: blocks new runs from racing with deletion
const switchingPaths = new Set(); // work areas currently switching/adopting branches: blocks new runs from racing with switch
const busyHolds = new Map();     // work areas preparing a run (handoff summary, image save, memory): blocks removal
let holdSeq = 0;

/**
 * Hold a work area while an async pre-run step (handoff summary, image save, memory injection) is in progress so
 * concurrent removal cannot delete the folder before `startRun()` registers the run. Throws WORKSPACE_GONE or
 * WORKSPACE_REMOVING if the work area is already unavailable. Returns an idempotent release function.
 */
export function holdWorkspace(cwd, { tool = 'baton', title = '' } = {}) {
  const w = assertWorkspaceUsable(cwd);
  if (!w) return () => {};
  const entry = { id: `hold-${++holdSeq}`, tool, title };
  let set = busyHolds.get(w.path);
  if (!set) { set = new Set(); busyHolds.set(w.path, set); }
  set.add(entry);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = busyHolds.get(w.path);
    if (!cur) return;
    cur.delete(entry);
    if (!cur.size) busyHolds.delete(w.path);
  };
}

function gitDir(repoPath) {
  const dot = path.join(repoPath, '.git');
  if (fs.statSync(dot).isDirectory()) return dot;
  const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dot, 'utf8'));
  if (!m) throw new Error('Invalid gitdir');
  return path.resolve(repoPath, m[1].trim());
}

function gitCommonDir(repoPath) {
  try {
    const gd = gitDir(repoPath);
    try { return path.resolve(gd, fs.readFileSync(path.join(gd, 'commondir'), 'utf8').trim()); }
    catch { return gd; }
  } catch { return null; }
}

/**
 * The commit `refs/heads/<branchName>` points at, read from the git folder (no git spawn): null when the branch does not
 * exist, undefined when the git folder can't be read (callers must then assume nothing).
 */
function readLocalRef(repoPath, branchName) {
  if (!repoPath || !branchName) return null;
  const gd = gitCommonDir(repoPath);
  if (!gd) return undefined;
  try {
    const v = fs.readFileSync(path.join(gd, 'refs', 'heads', ...branchName.split('/')), 'utf8').trim();
    if (v) return v.toLowerCase();
  } catch { /* not a loose ref */ }
  try {
    const needle = ` refs/heads/${branchName}`;
    const line = fs.readFileSync(path.join(gd, 'packed-refs'), 'utf8').split(/\r?\n/).find((l) => !l.startsWith('#') && l.endsWith(needle));
    return line ? line.slice(0, line.indexOf(' ')).toLowerCase() : null;
  } catch { return null; }
}

/** First reflog entry of a local branch: when and at which commit it was created. Null when there is no reflog. */
function branchBirth(repoPath, branchName) {
  const gd = gitCommonDir(repoPath);
  if (!gd || !branchName) return null;
  let first, st = null;
  try {
    const fd = fs.openSync(path.join(gd, 'logs', 'refs', 'heads', ...branchName.split('/')), 'r');
    try {
      const buf = Buffer.alloc(1024);
      first = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0)).split('\n')[0];
      st = fs.fstatSync(fd);
    } finally { fs.closeSync(fd); }
  } catch { return null; }
  // "<old> <new> <name> <email> <unix-seconds> <tz>\t<message>"
  const m = /^([0-9a-f]+) ([0-9a-f]+) .*> (\d+) [+-]\d{4}(?:\t(.*))?$/i.exec(first || '');
  if (!m) return null;
  const ts = Number(m[3]) * 1000;
  // Prefer birthtimeMs only when it agrees with the reflog second (Windows NTFS tunneling can reuse an older
  // CreationTime when a deleted branch name is recreated within 15s; mtimeMs is never tunneled).
  const inBirthSec = (ms) => ms > 0 && ms >= ts - 50 && ms < ts + 1500;
  const mtimeMs = st && st.mtimeMs > 0 ? st.mtimeMs : null;
  const fileMs = st ? (inBirthSec(st.birthtimeMs) ? st.birthtimeMs : (inBirthSec(st.mtimeMs) ? st.mtimeMs : null)) : null;
  return { old: m[1].toLowerCase(), sha: m[2].toLowerCase(), ts, msg: (m[4] || '').trim(), fileMs, mtimeMs };
}

/** Read the tail of this worktree's own HEAD reflog (not the shared repo reflog). */
function readWorktreeHeadLog(wtPath) {
  try {
    const fd = fs.openSync(path.join(gitDir(wtPath), 'logs', 'HEAD'), 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, 64 * 1024));
      return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, size - buf.length));
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
}

/**
 * True ONLY when this work area's own HEAD reflog unambiguously proves `branch` was created inside this worktree
 * (direct rename of `w.branch`, or created from this worktree's own unique HEAD commit — never a foreign branch created
 * in the original checkout or another worktree). Fails closed (`bornHere: false`) whenever provenance is uncertain.
 */
function branchBornInWorkspace(w, branch, activeWorktrees = []) {
  const born = branchBirth(w.repo, branch);
  const startSha = born?.sha || null;
  const log = readWorktreeHeadLog(w.path);
  if (!log) return { bornHere: false, startSha };

  // Proof A: direct rename chain from `w.branch` recorded in this worktree's HEAD reflog.
  let renamed = w.branch;
  for (const line of log.split('\n')) {
    const rm = /\tBranch: renamed refs\/heads\/(\S+) to refs\/heads\/(\S+)$/.exec(line);
    if (rm && rm[1] === renamed) renamed = rm[2];
  }
  if (renamed === branch && renamed !== w.branch) return { bornHere: true, startSha };

  if (!born || !/^0+$/.test(born.old)) return { bornHere: false, startSha };
  const createdSecMs = Math.floor(w.created / 1000) * 1000;
  let bornAfter = born.ts >= w.created;
  if (!bornAfter && born.ts === createdSecMs && born.fileMs != null) {
    const ph = branchBirth(w.repo, w.branch);
    const phMs = ph?.mtimeMs ?? ph?.fileMs;
    bornAfter = phMs != null ? born.fileMs > phMs : born.fileMs >= w.created;
  }
  if (!bornAfter) return { bornHere: false, startSha };

  // Proof B: `git checkout -b` / `git switch -c` from this worktree's own HEAD commit (not `git branch <br> <ref>` or
  // `git branch <br>` from another checkout sitting on the same commit).
  if (born.msg !== 'branch: Created from HEAD') return { bornHere: false, startSha };
  if (w.base_sha && born.sha === w.base_sha.toLowerCase()) return { bornHere: false, startSha };
  const otherHasTip = activeWorktrees.some((wt) => !sameDir(wt.path, w.path) && wt.head && wt.head.toLowerCase() === born.sha);
  if (otherHasTip) return { bornHere: false, startSha };

  for (const line of log.split('\n')) {
    const m = /^([0-9a-f]+) ([0-9a-f]+) .*> (\d+) [+-]\d{4}\tcheckout: moving from .+ to (.+)$/i.exec(line);
    if (!m) continue;
    const oldSha = m[1].toLowerCase();
    const newSha = m[2].toLowerCase();
    const ts = Number(m[3]) * 1000;
    const target = m[4].trim();
    if (target === branch && oldSha === born.sha && newSha === born.sha && ts >= born.ts && ts <= born.ts + 1000) {
      return { bornHere: true, startSha };
    }
  }
  return { bornHere: false, startSha };
}

/**
 * Did the AI give its temporary branch a real name? `git branch -m` removes the placeholder; `git checkout -b` /
 * `git switch -c` leaves it behind, so a branch only counts when it was born after this work area at the placeholder's
 * own tip (an existing branch that is merely checked out is never adopted). File reads only: this runs per listed session.
 */
function renamedFromPlaceholder(w, current) {
  const tip = readLocalRef(w.repo, w.branch);
  if (tip === undefined) return null;
  if (tip === null) {
    // Only this checkout's HEAD reflog connects the disappeared name to its successor.
    // If the history is missing or expired, keep the current branch unowned.
    try {
      const fd = fs.openSync(path.join(gitDir(w.path), 'logs', 'HEAD'), 'r');
      let log;
      try {
        const size = fs.fstatSync(fd).size;
        const buf = Buffer.alloc(Math.min(size, 64 * 1024));
        log = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, size - buf.length));
      } finally { fs.closeSync(fd); }
      let owned = w.branch;
      for (const line of log.split('\n')) {
        const rename = /\tBranch: renamed refs\/heads\/(\S+) to refs\/heads\/(\S+)$/.exec(line);
        if (rename && rename[1] === owned) owned = rename[2];
      }
      return owned === current ? { leftover: null } : null;
    } catch { return null; }
  }
  const born = branchBirth(w.repo, current);
  if (!born || !/^0+$/.test(born.old) || born.sha !== tip) return null;
  // Git reflog timestamps have 1-second resolution: when born in the same Unix second as the work area, break the tie
  // using the reflog files' sub-second times on the same FS clock (`ph.mtimeMs` is never affected by NTFS tunneling).
  const createdSecMs = Math.floor(w.created / 1000) * 1000;
  let bornAfter = born.ts >= w.created;
  if (!bornAfter && born.ts === createdSecMs && born.fileMs != null) {
    const ph = branchBirth(w.repo, w.branch);
    const phMs = ph?.mtimeMs ?? ph?.fileMs;
    bornAfter = phMs != null ? born.fileMs > phMs : born.fileMs >= w.created;
  }
  return bornAfter ? { leftover: w.branch } : null;
}

function isDefaultBranchName(br, base) {
  if (!br) return true;
  const b = br.toLowerCase();
  if (b === 'main' || b === 'master' || b === 'head') return true;
  const baseShort = String(base || '').replace(/^[^/]+\//, '').toLowerCase();
  return Boolean(baseShort && b === baseShort);
}

/** What the UI shows for a session's folder: null outside a work area. */
export function workspaceView(cwd) {
  const w = workspaceFor(cwd);
  if (!w) {
    const inf = inferWorktree(cwd);
    if (!inf) return null;
    const head = inf.gone ? null : headState(inf.path);
    return {
      name: inf.name,
      branch: head?.branch || inf.branch,
      current: head?.branch || null,
      detached: Boolean(head?.detached),
      moved: false,
      autoNamed: false,
      path: shortHome(inf.path),
      repo: inf.repo,
      base: null,
      gone: inf.gone,
      inferred: true,
    };
  }
  const gone = isGone(w);
  // The folder may have been switched to another branch (an IDE, a terminal, or the AI renaming a placeholder branch).
  const hs = gone ? null : headState(w.path);
  const current = hs?.branch || null;
  // Adopt the AI's own name for a temporary branch (renamed, or branched off it), never a plain checkout of another branch.
  const renamed = !gone && w.auto_named && current && !hs.detached && current !== w.branch
    && !isDefaultBranchName(current, w.base) ? renamedFromPlaceholder(w, current) : null;
  if (renamed) {
    db.prepare('UPDATE worktrees SET branch = ?, auto_named = 0, placeholder = ? WHERE path = ?').run(current, renamed.leftover, w.path);
    w.branch = current;
    w.auto_named = 0;
    w.placeholder = renamed.leftover;
  }
  return {
    name: w.name || w.branch,
    branch: w.branch,
    current,
    detached: Boolean(hs?.detached),
    moved: Boolean(current && current !== w.branch),
    autoNamed: Boolean(w.auto_named),
    externalBranch: Boolean(w.external_branch),
    path: shortHome(w.path),
    repo: w.repo,
    base: w.base || null,
    gone,
  };
}

/**
 * The branch checked out in a worktree, read from its HEAD file (no git process: this runs for every listed session).
 * A detached HEAD gives the short commit id with detached=true; unreadable gives null.
 */
const headCache = new Map(); // path -> { file, mtime, value }
function headState(wtPath) {
  try {
    let c = headCache.get(wtPath);
    if (!c) {
      c = { file: path.join(gitDir(wtPath), 'HEAD'), mtime: -1, value: null };
      headCache.set(wtPath, c);
    }
    const mtime = fs.statSync(c.file).mtimeMs; // a checkout rewrites HEAD: re-read only then
    if (mtime !== c.mtime) {
      const head = fs.readFileSync(c.file, 'utf8').trim();
      if (head.startsWith('ref: refs/heads/')) c.value = { branch: head.slice('ref: refs/heads/'.length), detached: false };
      else if (/^[0-9a-f]{7,}$/.test(head)) c.value = { branch: head.slice(0, 7), detached: true };
      else c.value = null;
      c.mtime = mtime;
    }
    return c.value;
  } catch {
    headCache.delete(wtPath);
    return null;
  }
}
export function headBranch(wtPath) {
  return headState(wtPath)?.branch || null;
}

/** Throws (WORKSPACE_GONE, WORKSPACE_REMOVING, or WORKSPACE_SWITCHING) when `cwd` is in an unusable work area. */
export function assertWorkspaceUsable(cwd) {
  const w = workspaceFor(cwd);
  if (w && removingPaths.has(w.path)) {
    const e = new Error(tr('작업 공간({branch})을 정리하는 중이에요. 잠시 후 원래 프로젝트에서 새 세션을 시작해주세요', { branch: w.branch }));
    e.code = 'WORKSPACE_REMOVING';
    throw e;
  }
  if (w && switchingPaths.has(w.path)) {
    const e = new Error(tr('작업 공간({branch})의 브랜치를 정리하는 중이에요. 잠시 후 다시 시도해주세요', { branch: w.branch }));
    e.code = 'WORKSPACE_SWITCHING';
    throw e;
  }
  if (w && isGone(w)) {
    const e = new Error(tr('작업 공간({branch})이 정리되어 이 대화는 더 이어갈 수 없어요. 원래 프로젝트에서 새 세션을 시작해주세요', { branch: w.branch }));
    e.code = 'WORKSPACE_GONE';
    throw e;
  }
  if (!w) {
    const inf = inferWorktree(cwd);
    if (inf?.gone) {
      const e = new Error(tr('작업 공간({branch})이 정리되어 이 대화는 더 이어갈 수 없어요. 원래 프로젝트에서 새 세션을 시작해주세요', { branch: inf.branch }));
      e.code = 'WORKSPACE_GONE';
      throw e;
    }
  }
  return w;
}

/** Every work area Baton made (including ones whose folder is gone). */
export function allWorkspaces() {
  return [...rows()];
}

/**
 * Folder to continue a session in: its own folder, else (folder deleted) its work area's root, else the project.
 * A work-area session never falls back to the original project. Throws WORKSPACE_GONE for a removed work area.
 */
export function sessionFolder(s, fallback = null) {
  const w = assertWorkspaceUsable(s?.cwd);
  if (s?.cwd && fs.existsSync(s.cwd)) return s.cwd;
  if (w) return w.path;
  const inf = s?.cwd ? inferWorktree(s.cwd) : null;
  if (inf && !inf.gone) return inf.path;
  return s?.project || fallback;
}

// ---------------------------------------------------------------- git
let gitOverride = null;
/** Test hook: wrap or override git execution for offline failure-injection tests. */
export function setGitFn(fn) { gitOverride = fn || null; }

async function runGit(cwd, args, { timeout = 15000 } = {}) {
  const pre = ['-c', 'core.quotePath=false', ...(IS_WIN ? ['-c', 'core.longpaths=true'] : [])];
  const { stdout } = await execFileP('git', [...pre, ...args], {
    cwd, timeout, maxBuffer: 16 << 20, windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, // never wait for a password prompt nobody can answer
  });
  return stdout;
}
async function git(cwd, args, opts = {}) {
  if (gitOverride) return gitOverride(cwd, args, opts, runGit);
  return runGit(cwd, args, opts);
}
const gitErr = (e) => oneLine(String(e?.stderr || e?.message || e).replace(/^fatal:\s*/gim, '')).slice(0, 240);
const fail = (msg, code) => Object.assign(new Error(msg), { code });

/** The git checkout containing `cwd` and the project it is grouped under. */
async function repoOf(cwd) {
  let top;
  try { top = (await git(cwd, ['rev-parse', '--show-toplevel'], { timeout: 5000 })).replace(/[\r\n]+$/, ''); } catch { return null; }
  if (!top) return null;
  top = realDir(path.resolve(top));
  const workspace = workspaceFor(top);
  const inf = workspace ? null : inferWorktree(top);
  return { top, project: workspace ? workspace.repo : (inf ? inf.repo : top), workspace };
}

/** Active Git worktrees for this repository (main checkout + linked worktrees that still exist on disk). */
async function listGitWorktrees(top) {
  let out = '';
  try { out = await git(top, ['worktree', 'list', '--porcelain'], { timeout: 5000 }); }
  catch { return []; }
  const list = [];
  for (const block of out.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let wtPath = null, head = null, branch = null, detached = false, bare = false, prunable = false;
    for (const rawLine of block.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      if (line.startsWith('worktree ')) wtPath = line.slice('worktree '.length);
      else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim();
      else if (line.startsWith('branch refs/heads/')) branch = line.slice('branch refs/heads/'.length).trim();
      else if (line === 'detached') detached = true;
      else if (line === 'bare') bare = true;
      else if (line === 'prunable' || line.startsWith('prunable ')) prunable = true;
    }
    if (!wtPath || bare || prunable || !fs.existsSync(wtPath)) continue;
    list.push({ path: realDir(wtPath), head, branch, detached });
  }
  return list;
}

/** Assign each live session to the deepest (most specific) active worktree path containing it. */
function busyByWorktree(worktrees, liveSessions) {
  const byPath = new Map(worktrees.map((wt) => [wt.path, []]));
  if (!liveSessions?.length || !worktrees.length) return byPath;
  const ordered = [...worktrees].sort((a, b) => b.path.length - a.path.length);
  for (const s of liveSessions) {
    if (!s.live || !s.cwd) continue;
    const sc = realDir(s.cwd);
    const owner = ordered.find((wt) => isInside(sc, wt.path));
    if (!owner) continue;
    const arr = byPath.get(owner.path);
    if (arr.length < 5) arr.push({ tool: s.tool, id: s.id, title: s.title || '', running: Boolean(s.running) });
  }
  return byPath;
}

/** Why a new work area can't be made for this project (null when it can). */
function ineligible(project) {
  const homes = [...new Set([path.resolve(HOME), realDir(HOME)])];
  if (homes.some((h) => sameDir(h, project))) return tr('홈 폴더 자체에는 작업 공간을 만들 수 없어요');
  if (!homes.some((h) => isInside(project, h))) return tr('홈 폴더 안의 프로젝트에서만 작업 공간을 만들 수 있어요');
  return null;
}

/** The repository's real default branch: origin/HEAD, origin/main|master, main|master; null = only the current commit. */
async function defaultBase(top) {
  try {
    const sym = (await git(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'], { timeout: 5000 })).trim();
    if (sym.startsWith('refs/remotes/origin/')) return { remote: 'origin', branch: sym.slice('refs/remotes/origin/'.length) };
  } catch { /* no origin/HEAD */ }
  const have = new Set((await git(top, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/', 'refs/heads/'], { timeout: 5000 }).catch(() => '')).split('\n'));
  if (have.has('refs/remotes/origin/main')) return { remote: 'origin', branch: 'main' };
  if (have.has('refs/remotes/origin/master')) return { remote: 'origin', branch: 'master' };
  if (have.has('refs/heads/main')) return { remote: null, branch: 'main' };
  if (have.has('refs/heads/master')) return { remote: null, branch: 'master' };
  return null;
}
const baseLabel = (d) => (d ? (d.remote ? `${d.remote}/${d.branch}` : d.branch) : null);
const defaultRef = (d) => (d ? (d.remote ? `refs/remotes/${d.remote}/${d.branch}` : `refs/heads/${d.branch}`) : 'HEAD');
const commitOf = async (top, ref) => (await git(top, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { timeout: 5000 }).catch(() => '')).trim();

/** The picked folder relative to the checkout root ('' at the root), with / separators for git. */
function subdirOf(top, cwd) {
  const rel = path.relative(top, realDir(path.resolve(cwd)));
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : '';
}
/** Does `rel` exist (tracked) in commit `sha`? Optionally require a Git object type. */
async function hasPath(top, sha, rel, type = '') {
  if (!sha) return false;
  try {
    const out = await git(top, ['cat-file', type ? '-t' : '-e', `${sha}:${rel}`], { timeout: 5000 });
    return !type || out.trim() === type;
  } catch { return false; }
}

async function currentBranch(top) {
  const br = (await git(top, ['branch', '--show-current'], { timeout: 5000 }).catch(() => '')).trim();
  if (br) return { branch: br, detached: false };
  const sha = (await git(top, ['rev-parse', '--short', 'HEAD'], { timeout: 5000 }).catch(() => '')).trim();
  return { branch: sha || null, detached: true };
}

// ---------------------------------------------------------------- names
/** ASCII branch/folder slug: "Fix login bug!" -> "fix-login-bug". Non-Latin text gives "". */
export function slugify(text) {
  return String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').split('-').filter(Boolean).slice(0, 5).join('-').slice(0, 40).replace(/-+$/, '');
}
/** Only Latin letters (accents allowed): a Korean message with one English file name must not name the branch. */
function allLatin(text) {
  const letters = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/\p{L}/gu) || [];
  return letters.length > 0 && letters.every((c) => /[A-Za-z]/.test(c));
}
/** True if the text has any letter outside A-Z (accents folded first, so "café" is still Latin). */
function hasForeignLetters(text) {
  const letters = String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/\p{L}/gu) || [];
  return letters.some((c) => !/[A-Za-z]/.test(c));
}
// projectRoot() folds folders with these names into their parent: a work area may not be called that
const RESERVED = /^(assets-src|assets|concept|scratchpad|node_modules|dist|build)$/;
const notReserved = (s) => (RESERVED.test(s) ? `${s}-work` : s);
export const CONVENTIONAL_PREFIXES = ['feat', 'fix', 'refactor', 'chore', 'docs', 'test', 'perf', 'style', 'ci', 'build', 'revert'];
const CONVENTIONAL_PREFIX_SET = new Set(CONVENTIONAL_PREFIXES);
// Avoid bare branches like `docs` or `test` that block `docs/*` / `test/*` via Git D/F ref rules.
const safeSlug = (s, pre) => {
  const base = notReserved(s);
  return !pre && CONVENTIONAL_PREFIX_SET.has(base) ? `${base}-work` : base;
};
export const DEFAULT_BRANCH_PREFIX = 'auto';
function isAutoPrefix(raw) {
  return raw === undefined || raw === null || String(raw).trim().toLowerCase() === 'auto';
}
/** Clean an explicit branch prefix ('feat', 'fix', 'refactor', custom ASCII, or '' for none / auto). */
export function sanitizePrefix(raw) {
  if (raw === undefined || raw === null) return '';
  const t = String(raw).trim().toLowerCase();
  if (!t || t === 'none' || t === 'auto') return '';
  return t.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20);
}
/**
 * Resolve branch prefix + folder slug + whether the AI should rename it + prefixMode ('auto' | 'fixed' | 'none').
 * If the user writes "fix/login-bug", that explicit prefix wins over the selector.
 */
export function resolveNaming({ name = '', prompt = '', prefix = DEFAULT_BRANCH_PREFIX } = {}) {
  const rawName = String(name || '').trim();
  const autoPre = isAutoPrefix(prefix);
  const temporary = (pre, prefixMode) => {
    const d = new Date();
    return {
      prefix: pre,
      slug: `task-${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`,
      autoNamed: true,
      prefixMode,
    };
  };
  // "fix/login-bug" or "fix/로그인 버그": the prefix the user wrote wins over the selector, whatever follows it
  let rest = rawName;
  let explicit = '';
  const slash = rawName.indexOf('/');
  if (slash > 0 && !hasForeignLetters(rawName.slice(0, slash))) {
    explicit = sanitizePrefix(rawName.slice(0, slash));
    if (explicit) rest = rawName.slice(slash + 1).trim();
  }
  const useAutoPrefix = !explicit && autoPre;
  const effPrefix = explicit || (useAutoPrefix ? '' : sanitizePrefix(prefix));
  const prefixMode = explicit ? 'fixed' : (useAutoPrefix ? 'auto' : (effPrefix ? 'fixed' : 'none'));
  // Any Korean (or other non-Latin) word in the name: slugging would keep only the Latin scraps ("로그인 fix" -> "fix"),
  // so start on a temporary branch and let the AI name it once it knows the task.
  if (hasForeignLetters(rest)) return temporary(effPrefix, prefixMode);
  const fromName = slugify(rest);
  if (fromName.length >= 2) {
    // In auto-prefix mode, a bare English slug starts as `<slug>` and lets the AI add a fitting Conventional Commits prefix.
    return { prefix: effPrefix, slug: safeSlug(fromName, effPrefix), autoNamed: useAutoPrefix, prefixMode };
  }
  // Empty name: in auto-prefix mode, let the AI pick both prefix and topic even when the first prompt is in English.
  if (!useAutoPrefix) {
    const p = oneLine(String(prompt || '')).slice(0, 160);
    if (!rawName && allLatin(p)) {
      const fromPrompt = slugify(p.split(/\s+/).slice(0, 5).join(' '));
      if (fromPrompt.length >= 3) return { prefix: effPrefix, slug: safeSlug(fromPrompt, effPrefix), autoNamed: false, prefixMode };
    }
  }
  return temporary(effPrefix, prefixMode);
}
/** Name -> slug (using default auto-prefix naming unless `prefix` is passed); blank or non-Latin names become task-MMDD. */
export function baseSlug(name, prompt, prefix) {
  return resolveNaming({ name, prompt, prefix }).slug;
}

/** True if `branch` collides with an existing ref or a Git ref directory/file prefix (e.g. `feat` vs `feat/x`). */
function refCollides(taken, branch) {
  if (taken.has(branch)) return true;
  for (const r of taken) if (r.startsWith(`${branch}/`) || branch.startsWith(`${r}/`)) return true;
  return false;
}

/** Pick the first free folder under `container` for `slug` without colliding with disk or past DB rows. */
function pickFolder(container, slug) {
  for (let m = 1; m <= 99; m++) {
    const folder = m === 1 ? slug : `${slug}-${m}`;
    const dir = path.join(container, folder);
    if (fs.existsSync(dir) || rows().some((w) => sameDir(w.path, dir))) continue;
    return { slug: folder, dir };
  }
  throw fail(tr('비슷한 이름의 작업 공간이 너무 많아요. 다른 이름을 써주세요'), 'NAME_TAKEN');
}

/**
 * First free [<prefix>/]<slug>[-n] branch (no local or remote ref, no live work area using it) and a folder for it.
 * A cleaned-up work area frees its branch name, but never its folder path: the DB row keyed by that path keeps the old
 * chats read-only, so the folder gets its own -n suffix instead (feat/login in login-2).
 */
async function pickName(top, project, container, { prefix, slug }) {
  const refs = (await git(top, ['for-each-ref', '--format=%(refname)', 'refs/heads/', 'refs/remotes/'], { timeout: 8000 }).catch(() => ''))
    .split('\n').filter(Boolean).map((r) => r.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\/[^/]+\//, ''));
  const taken = new Set(refs);
  const liveBranch = (branch) => rows().some((w) => w.branch === branch && sameDir(w.repo, project) && !isGone(w));
  for (let n = 1; n <= 99; n++) {
    const s = n === 1 ? slug : `${slug}-${n}`;
    const branch = prefix ? `${prefix}/${s}` : s;
    if (refCollides(taken, branch) || liveBranch(branch)) continue;
    for (let m = 1; m <= 99; m++) {
      const folder = m === 1 ? s : `${s}-${m}`;
      const dir = path.join(container, folder);
      if (fs.existsSync(dir) || rows().some((w) => sameDir(w.path, dir))) continue;
      return { slug: folder, branch, dir };
    }
    break;
  }
  throw fail(tr('비슷한 이름의 작업 공간이 너무 많아요. 다른 이름을 써주세요'), 'NAME_TAKEN');
}

// one creation at a time per project (two taps must not race for the same name)
const queues = new Map();
function serialize(key, fn) {
  const prev = queues.get(key) || Promise.resolve();
  const p = prev.then(fn, fn);
  const tail = p.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return p;
}

// ---------------------------------------------------------------- git-ignored settings (.env)
const INCLUDE_FILE = '.worktreeinclude';
const ENV_RE = /^\.env(\..+)?$/;
const COPY_MAX_BYTES = 50 << 20;
const COPY_MAX_ENTRIES = 2000;

/** `.worktreeinclude` (the convention Claude Code and Orca use): literal relative paths, no patterns. null if absent. */
function readInclude(top) {
  let text;
  try {
    const st = fs.lstatSync(path.join(top, INCLUDE_FILE));
    if (!st.isFile() || st.size > 256 * 1024) return null;
    text = fs.readFileSync(path.join(top, INCLUDE_FILE), 'utf8');
  } catch { return null; }
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (!line || line.startsWith('#') || /[*?[\]!]/.test(line) || path.posix.isAbsolute(line)) continue;
    const parts = line.split('/');
    if (parts.includes('..') || parts.includes('') || parts[0] === '.git') continue;
    if (!out.includes(line)) out.push(line);
    if (out.length >= 200) break;
  }
  return out;
}

/** Git-ignored settings files in the checkout that a new work area would lack: [{ rel }], plus whether .worktreeinclude chose them. */
async function ignoredSettings(top) {
  const include = readInclude(top);
  let cands;
  if (include) cands = include.filter((rel) => fs.existsSync(path.join(top, rel)));
  else {
    // --directory reports a fully ignored folder (node_modules/) as one entry instead of walking it
    const out = await git(top, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { timeout: 8000 }).catch(() => '');
    cands = out.split('\0').filter((p) => p && !p.endsWith('/') && ENV_RE.test(path.posix.basename(p)) && p.split('/').length <= 4).slice(0, 30);
  }
  if (!cands.length) return { files: [], include: Boolean(include) };
  // only what git ignores here: tracked files are in the new checkout anyway (core.quotePath=false keeps non-ASCII paths raw)
  const ignored = new Set((await git(top, ['check-ignore', '--', ...cands], { timeout: 8000 }).catch((e) => e?.stdout || '')).split(/\r?\n/).map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean));
  return { files: cands.filter((rel) => ignored.has(rel)), include: Boolean(include) };
}

function sizeOf(p, budget) {
  const st = fs.lstatSync(p);
  if (st.isSymbolicLink()) return true; // links are never followed or copied (see copySettings)
  if (!st.isDirectory()) { budget.bytes -= st.size; budget.entries -= 1; return budget.bytes >= 0 && budget.entries >= 0; }
  budget.entries -= 1;
  for (const name of fs.readdirSync(p)) {
    if (budget.entries < 0 || budget.bytes < 0) return false;
    if (!sizeOf(path.join(p, name), budget)) return false;
  }
  return budget.bytes >= 0 && budget.entries >= 0;
}

/**
 * Copy ignored settings into the new folder. Anything git would not ignore there is removed again.
 * Symbolic links are never followed: a linked `.env` (or a link inside a copied folder) could point anywhere on the
 * disk, and a linked parent folder in the checkout could make the copy land outside the work area.
 */
async function copySettings(top, dest, files) {
  const copied = [], warnings = [];
  const budget = { bytes: COPY_MAX_BYTES, entries: COPY_MAX_ENTRIES };
  const topReal = realDir(top), destReal = realDir(dest);
  for (const rel of files) {
    const src = path.join(top, rel), dst = path.join(dest, rel);
    try {
      if (fs.existsSync(dst)) continue; // never overwrite what the checkout already has
      if (fs.lstatSync(src).isSymbolicLink() || !isInside(realDir(src), topReal)) { warnings.push(tr('{file}은(는) 링크라서 복사하지 않았어요', { file: rel })); continue; }
      if (!sizeOf(src, budget)) { warnings.push(tr('{file}은(는) 너무 커서 복사하지 않았어요', { file: rel })); continue; }
      // checked before mkdir: realDir() resolves the nearest existing parent, so nothing is created through a link
      if (!isInside(realDir(path.dirname(dst)), destReal)) { warnings.push(tr('{file}은(는) 링크라서 복사하지 않았어요', { file: rel })); continue; }
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      await fsp.cp(src, dst, { recursive: true, force: false, errorOnExist: false, dereference: false, filter: (from) => !fs.lstatSync(from).isSymbolicLink() });
      copied.push(rel);
    } catch (e) { warnings.push(tr('{file}을(를) 복사하지 못했어요: {msg}', { file: rel, msg: oneLine(e.message).slice(0, 120) })); }
  }
  if (copied.length) {
    // The start point may not ignore what the original folder ignores (e.g. an uncommitted .gitignore line).
    const still = new Set((await git(dest, ['check-ignore', '--', ...copied], { timeout: 8000 }).catch((e) => e?.stdout || '')).split(/\r?\n/).map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean));
    for (const rel of [...copied]) {
      if (still.has(rel)) continue;
      await fsp.rm(path.join(dest, rel), { recursive: true, force: true }).catch(() => {});
      copied.splice(copied.indexOf(rel), 1);
      warnings.push(tr('{file}은(는) 새 작업 공간에서 Git이 무시하지 않아 커밋될 수 있어서 복사하지 않았어요', { file: rel }));
    }
  }
  return { copied, warnings };
}

function unlinkLink(p) {
  try { fs.unlinkSync(p); return true; }
  catch { try { fs.rmdirSync(p); return true; } catch { return false; } }
}

// ---------------------------------------------------------------- inspect / create
/**
 * What the new-chat screen needs for a folder: can a work area be made here, where would it start, which settings
 * files would be copied, and which sessions are working in this same folder right now. Reads only; no fetch.
 * `liveSessions`: decorated sessions (the caller filters nothing; this keeps the ones running in this checkout).
 */
export async function inspectFolder(cwd, { liveSessions = [], includeDirty = false } = {}) {
  const info = await repoOf(cwd);
  if (!info) return { git: false };
  const why = ineligible(info.project);
  if (why) return { git: true, eligible: false, reason: why };
  const settingsSrc = info.workspace && fs.existsSync(info.project) ? info.project : info.top;
  const [cur, d, settings, wtList, statusOut] = await Promise.all([
    currentBranch(info.top),
    defaultBase(info.top),
    ignoredSettings(settingsSrc),
    listGitWorktrees(info.top),
    includeDirty
      ? git(info.top, ['status', '--porcelain=v1', '--untracked-files=all', '-z'], { timeout: 5000 }).catch(() => '')
      : Promise.resolve(null),
  ]);
  const dirty = includeDirty ? countPorcelainZ(statusOut || '') : undefined;
  // No fetch here: compare with what was last fetched. Local commits not pushed yet make the two start points differ.
  const [headSha, baseSha] = await Promise.all([commitOf(info.top, 'HEAD'), commitOf(info.top, defaultRef(d))]);
  const sub = subdirOf(info.top, cwd);
  const [subInBase, subInCurrent] = sub ? await Promise.all([hasPath(info.top, baseSha, sub), hasPath(info.top, headSha, sub)]) : [true, true];
  const busyMap = wtList.length ? busyByWorktree(wtList, liveSessions) : null;
  const busy = busyMap?.get(info.top) ?? liveSessions
    .filter((s) => s.live && s.cwd && isInside(realDir(s.cwd), info.top))
    .slice(0, 5)
    .map((s) => ({ tool: s.tool, id: s.id, title: s.title || '', running: Boolean(s.running) }));
  const workAreasCount = wtList.filter((wt) => !sameDir(wt.path, info.project)).length;
  return {
    git: true,
    eligible: true,
    project: shortHome(info.project),
    current: { ...cur, sameAsBase: Boolean(headSha && headSha === baseSha) },
    base: { label: baseLabel(d) || cur.branch, remote: Boolean(d?.remote) },
    // the picked sub-folder (monorepo package): does it exist at each start point? (it must, or creation stops)
    subdir: sub ? { path: sub, inBase: subInBase, inCurrent: subInCurrent } : null,
    workspace: workspaceView(info.top),
    workAreasCount,
    settings: settings.files,
    include: settings.include,
    ...(includeDirty ? { dirty } : {}),
    busy,
  };
}

/**
 * List existing targets for a git project so a new session can join an active worktree (without creating a new
 * folder) or open an existing unchecked-out local/remote branch as a worktree.
 * Fast local reads by default; set `fetch: true` to refresh remote refs on user request.
 */
export async function listWorkspaceTargets(cwd, { liveSessions = [], fetch = false } = {}) {
  const info = await repoOf(cwd);
  if (!info) return { git: false, worktrees: [], branches: [] };
  const why = ineligible(info.project);
  if (why) return { git: true, eligible: false, reason: why, worktrees: [], branches: [] };
  let fetched = false;
  let fetchWarning = null;
  const remotesOut = await git(info.top, ['remote'], { timeout: 5000 }).catch(() => '');
  const remotes = remotesOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  if (fetch && remotes.length) {
    const failedRemotes = [];
    const results = await Promise.allSettled(
      remotes.map((r) => git(info.top, ['fetch', '--quiet', '--prune', '--no-tags', r], { timeout: 15000 })),
    );
    results.forEach((res, idx) => {
      if (res.status === 'fulfilled') fetched = true;
      else failedRemotes.push(remotes[idx]);
    });
    if (failedRemotes.length === remotes.length) {
      fetchWarning = tr('원격 브랜치 목록을 새로고침하지 못해 마지막으로 받아 둔 목록을 보여드려요');
    } else if (failedRemotes.length) {
      fetchWarning = tr('일부 원격({remotes})을 새로고침하지 못했어요', { remotes: failedRemotes.join(', ') });
    }
  }
  const [wtList, d, refsOut] = await Promise.all([
    listGitWorktrees(info.top),
    defaultBase(info.top),
    git(info.top, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(committerdate:unix)%00%(subject)', 'refs/heads/', 'refs/remotes/'], { timeout: 8000 }).catch(() => ''),
  ]);
  const busyMap = busyByWorktree(wtList, liveSessions);
  const prCache = mergedPrCache.get(realDir(info.project))?.map || null;
  const checkedOut = new Set();
  const worktrees = wtList.map((wt) => {
    const isMain = sameDir(wt.path, info.project);
    const dbRow = isMain ? null : workspaceFor(wt.path);
    const view = isMain ? null : workspaceView(wt.path);
    const br = wt.branch || view?.current || view?.branch || (wt.head ? wt.head.slice(0, 7) : null);
    if (wt.branch && !wt.detached) checkedOut.add(wt.branch);
    const pr = (!isMain && br && prCache) ? prCache.get(br) : null;
    const headSha = (!isMain && wt.head) ? wt.head.toLowerCase() : null;
    const merged = Boolean(pr && headSha && pr.headRefOid && headSha === pr.headRefOid.toLowerCase());
    return {
      path: shortHome(wt.path),
      rawPath: wt.path,
      branch: br,
      name: isMain ? path.basename(info.project) : (dbRow?.name || br || path.basename(wt.path)),
      isMain,
      current: sameDir(wt.path, info.top),
      detached: Boolean(wt.detached),
      managed: Boolean(dbRow),
      externalBranch: Boolean(dbRow?.external_branch),
      created: dbRow?.created || 0,
      merged,
      prNumber: pr?.number || null,
      prUrl: pr?.url || null,
      busy: busyMap.get(wt.path) || [],
    };
  });
  // Main checkout first, then linked worktrees newest-created first.
  worktrees.sort((a, b) => (a.isMain === b.isMain ? (b.created - a.created) : (a.isMain ? -1 : 1)));

  const localMap = new Map();
  const remoteMap = new Map();
  const remoteNames = new Set();
  for (const line of refsOut.split(/\r?\n/)) {
    if (!line) continue;
    const [ref, tsRaw, ...subjParts] = line.split('\0');
    if (!ref) continue;
    const updated = (Number.parseInt(tsRaw, 10) || 0) * 1000;
    const subject = subjParts.join('\0').trim().slice(0, 120);
    if (ref.startsWith('refs/heads/')) {
      const name = ref.slice('refs/heads/'.length);
      if (!name || checkedOut.has(name)) continue;
      localMap.set(name, { name, ref, kind: 'local', remote: null, hasRemote: false, updated, subject });
    } else if (ref.startsWith('refs/remotes/')) {
      const tail = ref.slice('refs/remotes/'.length);
      const remote = remotes.find((r) => tail.startsWith(`${r}/`));
      if (!remote) continue;
      const name = tail.slice(remote.length + 1);
      if (!name || name === 'HEAD') continue;
      remoteNames.add(name);
      if (checkedOut.has(name)) continue;
      const prev = remoteMap.get(name);
      if (!prev || (remote === 'origin' && prev.remote !== 'origin')) {
        remoteMap.set(name, { name, ref, kind: 'remote', remote, hasRemote: true, updated, subject });
      }
    }
  }
  const branches = [];
  for (const [name, item] of localMap) {
    if (remoteNames.has(name)) item.hasRemote = true;
    branches.push(item);
  }
  for (const [name, item] of remoteMap) {
    if (!localMap.has(name)) branches.push(item);
  }
  branches.sort((a, b) => b.updated - a.updated);
  return {
    git: true,
    eligible: true,
    project: shortHome(info.project),
    currentPath: shortHome(info.top),
    defaultBranch: d?.branch || null,
    worktrees,
    branches,
    hasRemotes: remotes.length > 0,
    fetched,
    fetchWarning,
  };
}

/**
 * Verify that a previously selected open worktree still exists in this repository and still sits on the
 * expected branch/HEAD before starting a run there. Throws `WORKSPACE_CHANGED` if it was deleted or switched.
 */
export async function verifyExistingWorkspace({ cwd, path: targetPath = '', branch = '', detached = false } = {}) {
  const info = await repoOf(cwd);
  if (!info) throw fail(tr('Git 저장소가 아니라서 작업 공간을 확인할 수 없어요'), 'NOT_GIT');
  const why = ineligible(info.project);
  if (why) throw fail(why, 'NOT_ELIGIBLE');
  if (!targetPath) throw fail(tr('선택한 작업 공간이 사라졌어요. 목록을 새로고침해 다시 골라주세요'), 'WORKSPACE_CHANGED');
  const resolved = realDir(path.resolve(String(targetPath)));
  const wtList = await listGitWorktrees(info.top);
  const wt = wtList.find((w) => sameDir(w.path, resolved));
  if (!wt) {
    throw fail(tr('선택한 작업 공간이 사라졌어요. 목록을 새로고침해 다시 골라주세요'), 'WORKSPACE_CHANGED');
  }
  assertWorkspaceUsable(wt.path);
  const expectedBranch = String(branch || '').trim();
  const expectedDetached = Boolean(detached);
  const actualBranch = wt.branch || (wt.head ? wt.head.slice(0, 7) : 'HEAD');
  if (expectedDetached !== Boolean(wt.detached)) {
    throw fail(tr('선택한 작업 공간의 브랜치가 {branch}로 바뀌었어요. 목록을 새로고침해 다시 골라주세요', { branch: actualBranch }), 'WORKSPACE_CHANGED');
  }
  if (expectedBranch) {
    const match = wt.detached
      ? Boolean(wt.head && wt.head.toLowerCase().startsWith(expectedBranch.toLowerCase())) || actualBranch === expectedBranch
      : wt.branch === expectedBranch;
    if (!match) {
      throw fail(tr('선택한 작업 공간의 브랜치가 {branch}로 바뀌었어요. 목록을 새로고침해 다시 골라주세요', { branch: actualBranch }), 'WORKSPACE_CHANGED');
    }
  }
  const isMain = sameDir(wt.path, info.project);
  const view = isMain ? null : workspaceView(wt.path);
  return {
    ...(view || {
      name: path.basename(info.project),
      branch: actualBranch,
      current: actualBranch,
      moved: false,
      autoNamed: false,
      externalBranch: false,
      path: shortHome(wt.path),
      repo: info.project,
      base: null,
      gone: false,
    }),
    cwd: wt.path,
    rawPath: wt.path,
    reused: true,
    isMain,
    copied: [],
    skipped: [],
    warnings: [],
  };
}

/**
 * Open an existing local or remote branch as a work area:
 * - When an explicit remote ref (`refs/remotes/<remote>/<branch>`) is selected, verifies that a local branch
 *   with the same name does not point to a different commit (`BRANCH_CONFLICT`), rather than silently opening
 *   the local commit.
 * - If the matching branch/commit is already checked out in an active worktree (or the main folder), reuses that
 *   checkout directly (Git forbids checking out the same branch in two worktrees).
 * - Otherwise, creates a linked worktree for the existing branch and marks `external_branch = 1` so cleanup never
 *   deletes the pre-existing branch.
 */
/** Unlocked core of `openBranchWorkspace` so callers already holding `serialize(project)` can reuse it safely. */
async function openBranchWorkspaceLocked({ top, project, cwd, br, cleanRef, explicitLocal, explicitRemote, copy = true, externalBranch = true, preferredSettings = null }) {
  const warnings = [];
  const sub = subdirOf(top, cwd);
  const missingSubdir = () => fail(tr('고른 폴더({dir})가 {base}에는 없어요. 프로젝트 최상위 폴더를 골라주세요', { dir: sub, base: br }), 'SUBDIR_MISSING');
  const runFolder = (root) => {
    if (!sub) return root;
    const dir = path.join(root, sub);
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() || !isInside(realDir(dir), root)) throw missingSubdir();
    return dir;
  };
  const wtList = await listGitWorktrees(top);
  const existingWt = wtList.find((wt) => !wt.detached && wt.branch === br);
  const reuseCheckout = (wt) => {
    const runCwd = runFolder(wt.path);
    const isMain = sameDir(wt.path, project);
    const view = isMain ? null : workspaceView(wt.path);
    return {
      ...(view || { name: br, branch: br, current: br, moved: false, autoNamed: false, externalBranch: true, path: shortHome(wt.path), repo: project, base: null, gone: false }),
      cwd: runCwd,
      rawPath: wt.path,
      reused: true,
      isMain,
      copied: [],
      skipped: [],
      warnings,
    };
  };

  let isRemoteOnly = false;
  let targetRef = `refs/heads/${br}`;
  let sha = '';

  if (explicitRemote) {
    const remotesOut = await git(top, ['remote'], { timeout: 5000 }).catch(() => '');
    const remotes = remotesOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!remotes.some((r) => cleanRef === `refs/remotes/${r}/${br}`)) {
      throw fail(tr('올바른 브랜치 참조가 아니에요'), 'INVALID_BRANCH');
    }
    const remoteSha = await commitOf(top, cleanRef);
    if (!remoteSha) throw fail(tr('브랜치({branch})를 찾을 수 없어요', { branch: br }), 'BRANCH_NOT_FOUND');
    const localSha = await commitOf(top, `refs/heads/${br}`);
    if (localSha) {
      if (localSha.toLowerCase() !== remoteSha.toLowerCase()) {
        throw fail(tr('같은 이름의 로컬 브랜치({branch})가 다른 커밋에 이미 있어요. 목록을 새로고침해 다시 골라주세요', { branch: br }), 'BRANCH_CONFLICT');
      }
      if (existingWt) {
        if (!existingWt.head || existingWt.head.toLowerCase() !== remoteSha.toLowerCase()) {
          throw fail(tr('같은 이름의 로컬 브랜치({branch})가 다른 커밋에 이미 있어요. 목록을 새로고침해 다시 골라주세요', { branch: br }), 'BRANCH_CONFLICT');
        }
        return reuseCheckout(existingWt);
      }
      if (branchInProgress(project, br)) {
        throw fail(tr('브랜치({branch})가 다른 작업 공간에서 rebase/bisect 중이에요', { branch: br }), 'BRANCH_IN_USE');
      }
      isRemoteOnly = false;
      targetRef = `refs/heads/${br}`;
      sha = localSha;
    } else {
      if (existingWt) {
        if (!existingWt.head || existingWt.head.toLowerCase() !== remoteSha.toLowerCase()) {
          throw fail(tr('같은 이름의 로컬 브랜치({branch})가 다른 커밋에 이미 있어요. 목록을 새로고침해 다시 골라주세요', { branch: br }), 'BRANCH_CONFLICT');
        }
        return reuseCheckout(existingWt);
      }
      if (branchInProgress(project, br)) {
        throw fail(tr('브랜치({branch})가 다른 작업 공간에서 rebase/bisect 중이에요', { branch: br }), 'BRANCH_IN_USE');
      }
      isRemoteOnly = true;
      targetRef = cleanRef;
      sha = remoteSha;
    }
  } else {
    // Local branch or bare branch name: reuse active checkout if already checked out.
    if (existingWt) return reuseCheckout(existingWt);
    if (branchInProgress(project, br)) {
      throw fail(tr('브랜치({branch})가 다른 작업 공간에서 rebase/bisect 중이에요', { branch: br }), 'BRANCH_IN_USE');
    }
    const localSha = await commitOf(top, `refs/heads/${br}`);
    if (localSha) {
      sha = localSha;
    } else if (explicitLocal) {
      throw fail(tr('브랜치({branch})를 찾을 수 없어요', { branch: br }), 'BRANCH_NOT_FOUND');
    } else {
      const candidateRef = `refs/remotes/origin/${br}`;
      sha = await commitOf(top, candidateRef);
      if (!sha) throw fail(tr('브랜치({branch})를 찾을 수 없어요', { branch: br }), 'BRANCH_NOT_FOUND');
      isRemoteOnly = true;
      targetRef = candidateRef;
    }
  }
  if (sub && !(await hasPath(top, sha, sub, 'tree'))) {
    throw missingSubdir();
  }

  const container = path.join(path.dirname(project), `${path.basename(project)}-worktrees`);
  const rawLeaf = br.includes('/') ? br.slice(br.lastIndexOf('/') + 1) : br;
  const slug = notReserved(slugify(rawLeaf) || slugify(br) || 'branch');
  const pick = pickFolder(container, slug);
  await fsp.mkdir(container, { recursive: true });
  const d = await defaultBase(top);
  const defaultSha = d ? await commitOf(top, defaultRef(d)) : '';
  try {
    if (!isRemoteOnly) {
      await git(top, ['worktree', 'add', pick.dir, br], { timeout: 180000 });
    } else if (isDefaultBranchName(br, baseLabel(d))) {
      await git(top, ['worktree', 'add', '--no-track', '-b', br, pick.dir, targetRef], { timeout: 180000 });
    } else {
      await git(top, ['worktree', 'add', '--track', '-b', br, pick.dir, targetRef], { timeout: 180000 });
    }
  } catch (e) {
    throw fail(tr('작업 공간을 열지 못했어요: {msg}', { msg: gitErr(e) }), 'CREATE_FAILED');
  }
  const real = realDir(pick.dir);
  const birth = !isRemoteOnly ? branchBirth(project, br) : null;
  const baseSha = (!externalBranch && birth?.sha) ? birth.sha : (defaultSha || sha);
  db.prepare('INSERT OR REPLACE INTO worktrees (path, repo, branch, name, base, base_sha, created, auto_named, prefix_mode, external_branch) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)')
    .run(real, project, br, null, baseLabel(d) || null, baseSha, Date.now(), externalBranch ? 1 : 0);
  cache = null;

  const settingsSrc = fs.existsSync(project) ? project : top;
  const settings = await ignoredSettings(settingsSrc).catch(() => ({ files: [] }));
  const copied = [];
  const allCandidates = new Set(settings.files);
  if (copy && preferredSettings?.src && preferredSettings.files?.length) {
    for (const f of preferredSettings.files) allCandidates.add(f);
    const pr = await copySettings(preferredSettings.src, real, preferredSettings.files);
    copied.push(...pr.copied);
    warnings.push(...pr.warnings);
  }
  if (copy && settings.files.length) {
    const remaining = settings.files.filter((f) => !copied.includes(f));
    if (remaining.length) {
      const r = await copySettings(settingsSrc, real, remaining);
      copied.push(...r.copied);
      warnings.push(...r.warnings);
    }
  }
  db.prepare('UPDATE worktrees SET copied_paths = ? WHERE path = ?').run(JSON.stringify(copied), real);
  cache = null;
  const skipped = [...allCandidates].filter((f) => !copied.includes(f));
  const runCwd = runFolder(real);
  return { ...workspaceView(real), cwd: runCwd, rawPath: real, reused: false, externalBranch: Boolean(externalBranch), copied, skipped, warnings };
}

export async function openBranchWorkspace({ cwd, branch = '', ref = '', copySettings: copy = true } = {}) {
  const info = await repoOf(cwd);
  if (!info) throw fail(tr('Git 저장소가 아니라서 작업 공간을 열 수 없어요'), 'NOT_GIT');
  const { top, project } = info;
  const why = ineligible(project);
  if (why) throw fail(why, 'NOT_ELIGIBLE');
  const br = String(branch || '').trim();
  if (!br || br.startsWith('-')) throw fail(tr('올바른 브랜치 이름이 아니에요'), 'INVALID_BRANCH');
  try { await git(top, ['check-ref-format', '--branch', br], { timeout: 5000 }); }
  catch { throw fail(tr('올바른 브랜치 이름이 아니에요'), 'INVALID_BRANCH'); }
  const cleanRef = String(ref || '').trim();
  const explicitRemote = cleanRef.startsWith('refs/remotes/');
  const explicitLocal = cleanRef.startsWith('refs/heads/');
  if (cleanRef) {
    if (cleanRef.startsWith('-') || (!explicitLocal && !explicitRemote)) {
      throw fail(tr('올바른 브랜치 참조가 아니에요'), 'INVALID_BRANCH');
    }
    if (explicitLocal && cleanRef !== `refs/heads/${br}`) {
      throw fail(tr('올바른 브랜치 참조가 아니에요'), 'INVALID_BRANCH');
    }
    try { await git(top, ['check-ref-format', cleanRef], { timeout: 5000 }); }
    catch { throw fail(tr('올바른 브랜치 참조가 아니에요'), 'INVALID_BRANCH'); }
  }
  return serialize(project, () => openBranchWorkspaceLocked({
    top, project, cwd, br, cleanRef, explicitLocal, explicitRemote, copy, externalBranch: true,
  }));
}

/**
 * Make a work area for the project containing `cwd`: <project parent>/<project>-worktrees/<slug> on a new branch
 * (e.g. feat/<slug>, fix/<slug>, no upstream), started from the default branch (fetched first, best effort) or from
 * the current branch. Throws on any failure: the caller must not fall back to the original folder.
 */
export async function createWorkspace({ cwd, name = '', prompt = '', base = 'default', prefix, copySettings: copy = true } = {}) {
  const info = await repoOf(cwd);
  if (!info) throw fail(tr('Git 저장소가 아니라서 새 작업 공간을 만들 수 없어요'), 'NOT_GIT');
  const { top, project } = info;
  const why = ineligible(project);
  if (why) throw fail(why, 'NOT_ELIGIBLE');
  return serialize(project, async () => {
    const warnings = [];
    let ref, label;
    if (base === 'current') {
      ref = 'HEAD';
      label = (await currentBranch(top)).branch || 'HEAD';
    } else {
      const d = await defaultBase(top);
      if (d?.remote) {
        try { await git(top, ['fetch', '--quiet', '--no-tags', d.remote, d.branch], { timeout: 20000 }); }
        catch { warnings.push(tr('최신 {ref} 상태를 받아오지 못해 마지막으로 받아 둔 상태에서 시작했어요', { ref: baseLabel(d) })); }
      }
      ref = defaultRef(d);
      label = baseLabel(d) || (await currentBranch(top)).branch || 'HEAD';
    }
    const sha = await commitOf(top, ref);
    if (!sha) throw fail(tr('시작할 커밋이 없어 작업 공간을 만들 수 없어요. 첫 커밋을 먼저 해주세요'), 'NO_COMMIT');
    // The picked sub-folder must exist at the start point, or the AI would silently run somewhere else.
    const sub = subdirOf(top, cwd);
    if (sub && !(await hasPath(top, sha, sub))) {
      throw fail(tr('고른 폴더({dir})가 {base}에는 없어요. 지금 브랜치에서 시작하거나 프로젝트 최상위 폴더를 골라주세요', { dir: sub, base: label }), 'SUBDIR_MISSING');
    }

    const container = path.join(path.dirname(project), `${path.basename(project)}-worktrees`);
    const naming = resolveNaming({ name, prompt, prefix });
    const pick = await pickName(top, project, container, naming);
    await fsp.mkdir(container, { recursive: true });
    try {
      // a commit id as the start point never sets an upstream; --no-track says so explicitly as well
      await git(top, ['worktree', 'add', '--no-track', '-b', pick.branch, pick.dir, sha], { timeout: 180000 });
    } catch (e) {
      throw fail(tr('작업 공간을 만들지 못했어요: {msg}', { msg: gitErr(e) }), 'CREATE_FAILED');
    }
    const real = realDir(pick.dir);
    // only a name the user typed; the first message is not a name (it made chips read like a sentence)
    const display = String(name || '').trim().slice(0, 60) || null;
    db.prepare('INSERT OR REPLACE INTO worktrees (path, repo, branch, name, base, base_sha, created, auto_named, prefix_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(real, project, pick.branch, display, label, sha, Date.now(), naming.autoNamed ? 1 : 0, naming.prefixMode);
    cache = null;

    const settingsSrc = info.workspace && fs.existsSync(project) ? project : top;
    const settings = await ignoredSettings(settingsSrc).catch(() => ({ files: [] }));
    let copied = [];
    if (copy && settings.files.length) {
      const r = await copySettings(settingsSrc, real, settings.files);
      copied = r.copied;
      warnings.push(...r.warnings);
    }
    db.prepare('UPDATE worktrees SET copied_paths = ? WHERE path = ?').run(JSON.stringify(copied), real);
    cache = null;
    const skipped = settings.files.filter((f) => !copied.includes(f));
    // keep the sub-folder the user picked (a package in a monorepo; checked above to exist at the start point)
    const runCwd = sub && fs.existsSync(path.join(real, sub)) ? path.join(real, sub) : real;
    return { ...workspaceView(real), cwd: runCwd, rawPath: real, copied, skipped, warnings };
  });
}

// ---------------------------------------------------------------- removal (phase 2)
let prStatusOverride = null;
/** Test hook: override `gh pr view` lookup for offline tests. */
export function setPrStatusFn(fn) { prStatusOverride = fn || null; }

/** Look up GitHub PR state for `branch` via `gh` (includes `headRefOid` so post-merge local commits are never lost). */
export async function prStatusOf(repo, branch) {
  if (!repo || !branch) return null;
  if (prStatusOverride) return prStatusOverride(repo, branch);
  try {
    const { stdout } = await execFileP('gh', ['pr', 'view', branch, '--json', 'state,number,url,title,headRefOid'], {
      cwd: repo, timeout: 6000, maxBuffer: 1 << 20, windowsHide: true,
    });
    const j = JSON.parse(stdout);
    if (!j?.state) return null;
    return {
      state: String(j.state).toUpperCase(),
      number: j.number || null,
      url: j.url || null,
      title: j.title || '',
      headRefOid: j.headRefOid ? String(j.headRefOid).trim() : null,
    };
  } catch { return null; }
}

// Heavy build/cache directories skipped ONLY when git actually ignores that directory path (so tracked source dirs like `services/build` are still walked).
const HEAVY_IGNORED_DIRS = new Set(['node_modules', '.next', '.nuxt', '.svelte-kit', 'dist', 'build', 'out', 'target', '.venv', 'venv', '__pycache__', '.gradle', '.dart_tool', '.cache']);
const ENV_SCAN_MAX_DEPTH = 8;
const ENV_SCAN_MAX_ENTRIES = 8000;
const ENV_SCAN_MAX_FILES = 100;

/** Run `git check-ignore -- ...` in safe batches; returns `{ ignored: Set, failed: boolean }`. */
async function checkIgnoredPaths(cwd, rels) {
  const ignored = new Set();
  let failed = false;
  for (let i = 0; i < rels.length; i += 200) {
    const chunk = rels.slice(i, i + 200);
    try {
      const out = await git(cwd, ['check-ignore', '--', ...chunk], { timeout: 8000 });
      for (const line of String(out || '').split(/\r?\n/)) {
        const clean = line.trim().replace(/\\/g, '/').replace(/\/+$/, '');
        if (clean) ignored.add(clean);
      }
    } catch (e) {
      // `git check-ignore` exits with code 1 when none of the paths are ignored (not an error).
      if (e?.code === 1 && !e?.killed) {
        for (const line of String(e.stdout || '').split(/\r?\n/)) {
          const clean = line.trim().replace(/\\/g, '/').replace(/\/+$/, '');
          if (clean) ignored.add(clean);
        }
      } else {
        failed = true;
      }
    }
  }
  return { ignored, failed };
}

/**
 * Compare copied settings and ignored `.env*` files with their originals, including files added under a copied
 * directory. Report incomplete scans so reaching a limit or failing a Git check cannot silently permit removal.
 */
async function uniqueSettingsOf(w) {
  let copied;
  let incomplete = false;
  if (w.copied_paths == null) {
    // Older rows have no copy record and the include list may have been edited. Any ignored
    // item left in that checkout could have been copied; the normal scan limits still apply.
    try {
      const ignored = await git(w.path, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
      const paths = ignored.split('\0').filter(Boolean);
      incomplete = paths.length > ENV_SCAN_MAX_ENTRIES;
      copied = paths.slice(0, ENV_SCAN_MAX_ENTRIES)
        .map((rel) => rel.replace(/\/$/, ''))
        .filter((rel) => !rel.split('/').some((seg) => seg === '.git' || seg === '.baton' || HEAVY_IGNORED_DIRS.has(seg)));
    } catch { copied = []; incomplete = true; }
  } else {
    copied = JSON.parse(w.copied_paths);
  }
  const roots = new Set(copied);
  const parents = new Set();
  for (const root of roots) {
    for (let i = root.indexOf('/'); i >= 0; i = root.indexOf('/', i + 1)) parents.add(root.slice(0, i));
  }
  const cands = [];
  let entries = 0;
  let frontier = [{ dir: w.path, rel: '', depth: 0, copied: false }];
  while (frontier.length && entries <= ENV_SCAN_MAX_ENTRIES && cands.length < ENV_SCAN_MAX_FILES) {
    const nextFrontier = [];
    const heavyCands = [];
    for (const item of frontier) {
      if (entries > ENV_SCAN_MAX_ENTRIES || cands.length >= ENV_SCAN_MAX_FILES) { incomplete = true; break; }
      let list;
      try { list = fs.readdirSync(item.dir, { withFileTypes: true }); } catch { incomplete = true; continue; }
      for (const e of list) {
        if (++entries > ENV_SCAN_MAX_ENTRIES) { incomplete = true; break; }
        if (e.isSymbolicLink()) continue;
        const rel = item.rel ? `${item.rel}/${e.name}` : e.name;
        const included = item.copied || roots.has(rel);
        if (e.isDirectory()) {
          const selected = included || parents.has(rel);
          if (e.name === '.git' || (!selected && e.name === '.baton')) continue;
          const next = { dir: path.join(item.dir, e.name), rel, depth: item.depth + 1, copied: included };
          if (!selected && HEAVY_IGNORED_DIRS.has(e.name)) {
            heavyCands.push(next);
          } else if (item.depth >= ENV_SCAN_MAX_DEPTH) {
            incomplete = true;
          } else {
            nextFrontier.push(next);
          }
        } else if (e.isFile() && (ENV_RE.test(e.name) || included)) {
          if (cands.length >= ENV_SCAN_MAX_FILES) { incomplete = true; break; }
          cands.push({ rel, included });
        }
      }
    }
    if (heavyCands.length) {
      const { ignored: ignoredDirs, failed } = await checkIgnoredPaths(w.path, heavyCands.map((x) => x.rel));
      if (failed) {
        incomplete = true;
      } else {
        for (const h of heavyCands) {
          if (ignoredDirs.has(h.rel)) continue;
          if (h.depth > ENV_SCAN_MAX_DEPTH) incomplete = true;
          else nextFrontier.push(h);
        }
      }
    }
    frontier = nextFrontier;
  }
  if (frontier.length > 0) incomplete = true;
  if (!cands.length) return { files: [], incomplete };
  const { ignored, failed } = await checkIgnoredPaths(w.path, cands.filter((c) => !c.included).map((c) => c.rel));
  if (failed) incomplete = true;
  const files = [];
  for (const { rel, included } of cands) {
    if (!included && !ignored.has(rel)) continue;
    const wtFile = path.join(w.path, rel);
    const origFile = path.join(w.repo, rel);
    try {
      const stW = fs.lstatSync(wtFile);
      if (stW.isSymbolicLink() || !stW.isFile()) continue;
      if (!fs.existsSync(origFile) || !isInside(realDir(origFile), realDir(w.repo))) { files.push(rel); continue; }
      const stO = fs.lstatSync(origFile);
      if (!stO.isFile() || stW.size !== stO.size) { files.push(rel); continue; }
      if (stW.size > 2 << 20) { files.push(rel); continue; }
      if (!fs.readFileSync(wtFile).equals(fs.readFileSync(origFile))) files.push(rel);
    } catch { incomplete = true; }
  }
  return { files, incomplete };
}

function collectRunningIn(wtPath, liveSessions, activeRuns) {
  const seen = new Set();
  const out = [];
  for (const s of liveSessions || []) {
    if (!(s.live || s.running) || !s.cwd || !isInside(realDir(s.cwd), wtPath)) continue;
    const k = `${s.tool}:${s.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ tool: s.tool, id: s.id, title: s.title || '' });
  }
  for (const r of activeRuns || []) {
    if (r.status && r.status !== 'running') continue;
    if (!r.cwd || !isInside(realDir(r.cwd), wtPath)) continue;
    const k = r.sessionId ? `${r.tool}:${r.sessionId}` : `run:${r.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ tool: r.tool, id: r.sessionId || r.id, title: r.title || '' });
  }
  for (const h of busyHolds.get(wtPath) || []) {
    const k = `hold:${h.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ tool: h.tool, id: h.id, title: h.title || '' });
  }
  return out;
}

/** Only accept the exact branch names advertised by the remote for this inspection. */
async function liveRemoteTips(cwd, remote, branches) {
  const refs = new Set(branches.map((br) => `refs/heads/${br}`));
  if (!refs.size) return [];
  try {
    const out = await git(cwd, ['ls-remote', '--heads', remote, ...refs], { timeout: 5000 });
    return out.trim().split('\n').flatMap((line) => {
      const [sha, ref] = line.trim().split(/\s+/);
      return refs.has(ref) && /^[0-9a-f]{40,64}$/i.test(sha) ? [sha.toLowerCase()] : [];
    });
  } catch { return []; }
}

/** Count commits unreachable from a local base branch or a currently advertised remote base. */
async function countUnmergedCommits(w, headSha, current) {
  if (!headSha) return null;
  const d = await defaultBase(w.repo);
  const local = new Set();
  const remote = new Set();
  if (d?.branch) {
    local.add(d.branch);
    if (d.remote) remote.add(d.branch);
  }
  if (w.base?.startsWith('origin/')) remote.add(w.base.slice('origin/'.length));
  else if (w.base && w.base !== 'HEAD') local.add(w.base);
  local.delete(current);
  const tips = (await Promise.all([...local].map((br) => commitOf(w.path, `refs/heads/${br}`)))).filter(Boolean);
  const count = async () => {
    const out = await git(w.path, ['rev-list', '--count', headSha, '--not', ...new Set(tips)], { timeout: 6000 });
    return /^\d+$/.test(out.trim()) ? Number(out.trim()) : null;
  };
  try {
    const localCount = await count();
    if (localCount === null || localCount === 0 || !remote.size) return localCount;
    const advertised = await liveRemoteTips(w.path, 'origin', [...remote]);
    let known = (await Promise.all(advertised.map((oid) => commitOf(w.path, oid)))).filter(Boolean);
    // Remote default branch moved ahead (e.g. a teammate pushed or a PR merged on GitHub) and hasn't been fetched
    // locally yet: fetch just those remote base branches so commits already on the live default aren't flagged unmerged.
    if (advertised.length > known.length) {
      await git(w.path, ['fetch', '--no-tags', '--quiet', 'origin', ...remote], { timeout: 8000 }).catch(() => {});
      known = (await Promise.all(advertised.map((oid) => commitOf(w.path, oid)))).filter(Boolean);
    }
    tips.push(...known);
    return known.length ? await count() : localCount;
  } catch { return null; }
}

function computeConfirmToken(s) {
  const payload = JSON.stringify({
    gone: Boolean(s.gone),
    headSha: s.headSha || null,
    branch: s.branch || null,
    ownedBranch: s.ownedBranch || null,
    moved: Boolean(s.moved),
    detached: Boolean(s.detached),
    ambiguousOwner: Boolean(s.ambiguousOwner),
    externalBranch: Boolean(s.externalBranch),
    dirty: s.dirty,
    dirtyDigest: s.dirtyDigest || null,
    unmergedCommits: s.unmergedCommits,
    pushed: s.pushed ?? null,
    commitsAfterMerge: s.commitsAfterMerge,
    gitCheckFailed: Boolean(s.gitCheckFailed),
    prState: s.pr?.state || null,
    prHead: s.pr?.headRefOid || null,
    prMergedCurrent: Boolean(s.prMergedCurrent),
    ownedBranchSha: s.ownedBranchCheck?.headSha || null,
    ownedBranchDeleteSafe: Boolean(s.ownedBranchCheck?.deleteSafe),
    uniqueEnvFiles: [...(s.uniqueEnvFiles || [])].sort(),
    envScanIncomplete: Boolean(s.envScanIncomplete),
    runningPorts: (s.runningServers || []).map((x) => x.port).sort((a, b) => a - b),
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

function countPorcelainZ(out) {
  if (!out) return 0;
  const parts = out.split('\0');
  let count = 0;
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    count++;
    if ((rec[0] === 'R' || rec[0] === 'C' || rec[1] === 'R' || rec[1] === 'C') && i + 1 < parts.length) i++;
  }
  return count;
}

/**
 * True ONLY when a live remote ref currently on the remote server contains HEAD (not merely a stale local
 * `refs/remotes/...` tracking branch from before the branch was deleted or force-pushed remotely).
 * Returns `false` if offline, unverified, or deleted remotely; `null` if local rev-list itself failed.
 */
async function pushedToRemote(w, headSha) {
  try {
    const out = await git(w.path, ['rev-list', '--count', headSha, '--not', '--remotes'], { timeout: 6000 });
    const n = Number.parseInt(String(out).trim(), 10);
    if (!Number.isFinite(n) || n < 0) return null;
    if (n > 0) return false;
  } catch { return null; }
  if (!headSha) return false;
  let refsOut, remotesOut;
  try {
    [refsOut, remotesOut] = await Promise.all([
      git(w.path, ['branch', '-r', '--contains', headSha, '--format=%(refname)'], { timeout: 6000 }),
      git(w.path, ['remote'], { timeout: 5000 }),
    ]);
  } catch { return false; }
  const remotes = remotesOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!remotes.length) return false;
  const byRemote = new Map();
  for (const ref of refsOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
    if (!ref.startsWith('refs/remotes/')) continue;
    const tail = ref.slice('refs/remotes/'.length);
    const remote = remotes.find((r) => tail.startsWith(`${r}/`));
    if (!remote) continue;
    const br = tail.slice(remote.length + 1);
    if (!br || br === 'HEAD') continue;
    let list = byRemote.get(remote);
    if (!list) { list = []; byRemote.set(remote, list); }
    list.push(br);
  }
  if (!byRemote.size) return false;
  const target = headSha.toLowerCase();
  for (const [remote, branches] of byRemote) {
    for (const oid of await liveRemoteTips(w.path, remote, branches.slice(0, 20))) {
      if (oid === target) return true;
      try {
        await git(w.path, ['merge-base', '--is-ancestor', target, oid], { timeout: 4000 });
        return true;
      } catch { /* unknown remote commit or not an ancestor */ }
    }
  }
  return false;
}

/**
 * Inspect the original DB-owned branch (`w.branch`) of a moved work area so the user knows whether it was already
 * merged, untouched, pushed, or still holds unmerged local commits — and whether deleting it is safe.
 */
async function inspectOwnedBranch(w, repoDefault = null) {
  const br = w.branch;
  const def = repoDefault === null ? baseLabel(await defaultBase(w.repo)) : repoDefault;
  const isDefault = isDefaultBranchName(br, w.base) || isDefaultBranchName(br, def);
  const externalBranch = Boolean(w.external_branch);
  const ambiguousOwner = Boolean(w.placeholder);
  const headSha = await commitOf(w.repo, `refs/heads/${br}`);
  if (!headSha) {
    return {
      branch: br, exists: false, headSha: null, inUseElsewhere: false, checkedOutAt: null,
      isDefault, externalBranch, ambiguousOwner,
      unmergedCommits: 0, pr: null, prMergedCurrent: false, commitsAfterMerge: 0,
      pushed: null, untouched: false, merged: false, gitCheckFailed: false,
      commitsKept: true, canDelete: false, deleteSafe: false,
    };
  }
  const [usedMap, unmergedCommits, pr] = await Promise.all([
    checkedOutBranches(w.repo),
    countUnmergedCommits(w, headSha, br),
    isDefault ? Promise.resolve(null) : prStatusOf(w.repo, br),
  ]);
  const usedAt = usedMap.get(br) || null;
  const inUseElsewhere = Boolean((usedAt && !sameDir(usedAt, w.path)) || branchInProgress(w.repo, br));
  let gitCheckFailed = unmergedCommits === null;
  let prMergedCurrent = false;
  let commitsAfterMerge = 0;
  if (pr?.state === 'MERGED') {
    if (!gitCheckFailed && unmergedCommits === 0) {
      prMergedCurrent = true;
    } else if (!gitCheckFailed && pr.headRefOid && headSha.toLowerCase() === pr.headRefOid.toLowerCase()) {
      prMergedCurrent = true;
    } else if (pr.headRefOid && await commitOf(w.path, pr.headRefOid)) {
      try {
        const after = await git(w.path, ['rev-list', '--count', `${pr.headRefOid}..${headSha}`], { timeout: 6000 });
        const n = Number.parseInt(String(after).trim(), 10);
        if (Number.isFinite(n) && n >= 0) commitsAfterMerge = n;
        else gitCheckFailed = true;
      } catch {
        gitCheckFailed = true;
      }
    }
  }
  const pushed = (!gitCheckFailed && !prMergedCurrent && unmergedCommits !== 0) ? await pushedToRemote(w, headSha) : null;
  const untouched = Boolean(w.base_sha && headSha.toLowerCase() === w.base_sha.toLowerCase());
  const merged = Boolean(!gitCheckFailed && (prMergedCurrent || (unmergedCommits === 0 && !untouched)));
  const commitsKept = !gitCheckFailed && (prMergedCurrent || unmergedCommits === 0 || pushed === true);
  const canDelete = Boolean(!gitCheckFailed && !inUseElsewhere && !isDefault && !externalBranch && !ambiguousOwner);
  const deleteSafe = Boolean(canDelete && commitsKept);
  return {
    branch: br, exists: true, headSha, inUseElsewhere,
    checkedOutAt: usedAt && !sameDir(usedAt, w.path) ? shortHome(usedAt) : null,
    isDefault, externalBranch, ambiguousOwner,
    unmergedCommits, pr, prMergedCurrent, commitsAfterMerge,
    pushed, untouched, merged, gitCheckFailed,
    commitsKept, canDelete, deleteSafe,
  };
}

/**
 * Inspect a Baton work area before removal: running sessions/runs/holds/servers, uncommitted changes, unmerged commits,
 * GitHub PR merge state verified against HEAD (`headRefOid`), whether the commits are verified on a live remote, and any
 * copied settings or ignored `.env*` files unique to or modified here. Fails closed (`gitCheckFailed: true`, `safe: false`) whenever a Git
 * status/rev-list check fails, and returns a `confirmToken` representing the inspected state so removal rejects stale
 * confirmations (including files added inside an untracked directory).
 *
 * Merged (`prMergedCurrent`, `unmergedCommits === 0`) and backed up on a remote (`pushed`) are kept apart: either way
 * removing the folder and the local branch loses no commit, but only "merged" means the work landed. `canDeleteBranch`
 * says whether this work area unambiguously owns a branch it may delete; branches adopted while a placeholder branch
 * remained (`ambiguousOwner`) are never auto-deleted so a branch created in another folder cannot be removed by mistake.
 */
export async function inspectWorkspaceForRemoval(areaPath, { liveSessions = [], activeRuns = [], runningServers = [] } = {}) {
  const w = workspaceFor(areaPath);
  if (!w) throw fail(tr('작업 공간을 찾을 수 없어요'), 'NOT_FOUND');
  headCache.delete(w.path); // Destructive decisions must read the actual HEAD even on coarse-timestamp filesystems.
  const view = workspaceView(w.path); // adopts true AI renames first, while preserving `moved` on plain checkout
  const gone = Boolean(view?.gone);
  const hs = gone ? null : headState(w.path);
  const branch = hs?.branch || w.branch;
  const moved = Boolean(branch && branch !== w.branch);
  const ambiguousOwner = Boolean(w.placeholder);
  const externalBranch = Boolean(w.external_branch);
  const running = collectRunningIn(w.path, liveSessions, activeRuns);
  const servers = runningServers
    .filter((s) => s.running && s.rawCwd && isInside(realDir(s.rawCwd), w.path))
    .map((s) => ({ id: s.id || null, port: s.port, pid: s.pid || null, label: s.label || '' }));
  if (gone) {
    const out = {
      path: shortHome(w.path), rawPath: w.path, name: w.name || branch, branch, ownedBranch: w.branch,
      moved: false, detached: false, ambiguousOwner: false, externalBranch, placeholder: null, gone: true,
      dirty: 0, unmergedCommits: 0, pushed: null, commitsAfterMerge: 0,
      gitCheckFailed: false, pr: null, prMergedCurrent: false, ownedBranchCheck: null, uniqueEnvFiles: [], envScanIncomplete: false,
      canDeleteBranch: false, branchDeleteSafe: false, runningSessions: running, runningServers: servers, safe: true,
    };
    return { ...out, confirmToken: computeConfirmToken(out) };
  }
  const headSha = await commitOf(w.path, 'HEAD');
  const [statusRes, unmergedCommits, pr, envRes, ownedBranchCheck] = await Promise.all([
    git(w.path, ['status', '--porcelain=v1', '--untracked-files=all', '-z'], { timeout: 6000 })
      .then((out) => ({ ok: true, out }))
      .catch(() => ({ ok: false, out: null })),
    countUnmergedCommits(w, headSha, branch),
    (hs?.detached || (moved && isDefaultBranchName(branch, w.base))) ? Promise.resolve(null) : prStatusOf(w.repo, branch),
    uniqueSettingsOf(w),
    moved ? inspectOwnedBranch(w) : Promise.resolve(null),
  ]);
  const dirty = statusRes.ok ? countPorcelainZ(statusRes.out) : null;
  const dirtyDigest = statusRes.ok ? crypto.createHash('sha256').update(statusRes.out || '').digest('hex').slice(0, 16) : null;
  let gitCheckFailed = !hs || !statusRes.ok || unmergedCommits === null || !headSha;
  let prMergedCurrent = false;
  let commitsAfterMerge = 0;
  if (pr?.state === 'MERGED') {
    if (!gitCheckFailed && unmergedCommits === 0) {
      prMergedCurrent = true;
    } else if (!gitCheckFailed && headSha && pr.headRefOid && headSha.toLowerCase() === pr.headRefOid.toLowerCase()) {
      prMergedCurrent = true;
    } else if (pr.headRefOid && await commitOf(w.path, pr.headRefOid)) {
      try {
        const after = await git(w.path, ['rev-list', '--count', `${pr.headRefOid}..${headSha}`], { timeout: 6000 });
        const n = Number.parseInt(String(after).trim(), 10);
        if (Number.isFinite(n) && n >= 0) commitsAfterMerge = n;
        else gitCheckFailed = true;
      } catch {
        gitCheckFailed = true;
      }
    }
  }
  // Moved onto another branch whose PR merged exactly this commit: removing the folder (the branch stays) loses nothing.
  // A moved area only counts as merged on that exact match, so the dialog never says "safe" next to a red button.
  const movedMerged = Boolean(moved && !gitCheckFailed && pr?.state === 'MERGED' && pr.headRefOid
    && headSha.toLowerCase() === pr.headRefOid.toLowerCase());
  if (moved) prMergedCurrent = movedMerged;
  // Only verify live remote refs when commits are not already merged (avoids unnecessary `ls-remote` network calls).
  const pushed = (!gitCheckFailed && !prMergedCurrent && unmergedCommits !== 0) ? await pushedToRemote(w, headSha) : null;
  const commitsKept = !gitCheckFailed && (prMergedCurrent || unmergedCommits === 0 || pushed === true);
  const safe = commitsKept && running.length === 0 && (!moved || movedMerged) && dirty === 0 && envRes.files.length === 0 && !envRes.incomplete;
  const detached = Boolean(hs?.detached);
  const canDeleteBranch = Boolean(!gitCheckFailed && !moved && !detached && !ambiguousOwner && !externalBranch && branch && !isDefaultBranchName(branch, w.base));
  const result = {
    path: shortHome(w.path), rawPath: w.path, name: w.name || branch, branch, ownedBranch: w.branch,
    moved, detached, ambiguousOwner, externalBranch, placeholder: w.placeholder || null, gone: false,
    headSha, dirty, dirtyDigest, unmergedCommits, pushed, commitsAfterMerge,
    gitCheckFailed, pr, prMergedCurrent, ownedBranchCheck, uniqueEnvFiles: envRes.files, envScanIncomplete: envRes.incomplete,
    canDeleteBranch, branchDeleteSafe: canDeleteBranch && commitsKept,
    runningSessions: running, runningServers: servers, safe,
  };
  return { ...result, confirmToken: computeConfirmToken(result) };
}

// During bisect or rebase, the checkout is detached and %(worktreepath) can be empty
// even though Git reserves the original branch so the operation can return to it.
function branchInProgress(repo, branch) {
  const common = gitCommonDir(repo);
  const linked = path.join(common, 'worktrees');
  const dirs = [common];
  try {
    for (const name of fs.readdirSync(linked)) dirs.push(path.join(linked, name));
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const ref = `refs/heads/${branch}`;
  return dirs.some((dir) => ['BISECT_START', 'rebase-merge/head-name', 'rebase-apply/head-name', 'rebase-merge/update-refs'].some((file) => {
    try {
      const names = fs.readFileSync(path.join(dir, file), 'utf8').trim().split(/\r?\n/);
      return names.includes(ref) || (file === 'BISECT_START' && names.includes(branch));
    } catch (e) { if (e.code !== 'ENOENT') throw e; return false; }
  }));
}

// Git's branch -d/-D has no expected-old-value argument. Verify the branch is free, then
// atomically delete only the inspected tip. A concurrent commit makes update-ref refuse.
async function deleteInspectedBranch(repo, branch, sha) {
  const ref = `refs/heads/${branch}`;
  const state = await git(repo, ['for-each-ref', '--format=%(refname)%00%(worktreepath)%00%(symref)', ref]);
  if (state.trimEnd() !== `${ref}\0\0` || branchInProgress(repo, branch)) {
    throw new Error(tr('브랜치 상태가 바뀌었거나 다른 작업 공간에서 사용 중이에요'));
  }
  await git(repo, ['update-ref', '--no-deref', '-d', ref, sha]);
  await git(repo, ['config', '--local', '--remove-section', `branch.${branch}`]).catch(() => {});
}

function stateChanged(check) {
  return Object.assign(fail(tr('작업 공간 상태가 방금 바뀌었어요. 최신 상태를 다시 확인해주세요'), 'STATE_CHANGED'), { check });
}

/**
 * Safely remove a Baton work area (`git worktree remove`) and optionally its owned local branch.
 * Never falls back to `fs.rm` when Git refuses removal (e.g. locked worktree), never deletes an external branch
 * checked out in a moved work area, and rejects stale `confirmToken` values with `STATE_CHANGED` + fresh `check`.
 * The DB row stays so existing chats remain read-only (WORKSPACE_GONE).
 *
 * `force` discards the folder. Branch deletion requires a successful inspection, an unchanged tip, and either
 * proof that commits are kept elsewhere or the user's explicit `forceDeleteBranch` choice.
 */
export async function removeWorkspace(areaPath, {
  force = false, deleteBranch = true, forceDeleteBranch = false, deleteOwnedBranch = false, confirmToken = null, liveSessions = [], activeRuns = [], getActiveRuns = null, runningServers = [], stopServersFn = null,
} = {}) {
  const w = workspaceFor(areaPath);
  if (!w) throw fail(tr('작업 공간을 찾을 수 없어요'), 'NOT_FOUND');
  return serialize(w.repo, async () => {
    // Reject synchronously BEFORE adding to `removingPaths` if a run or preparation hold (e.g. handoff summary)
    // already owns this work area, so an incoming removal request never aborts work that started first.
    const preRuns = getActiveRuns ? getActiveRuns() : activeRuns;
    if (collectRunningIn(w.path, liveSessions, preRuns).length > 0) {
      throw fail(tr('이 작업 공간에서 실행 중인 AI 세션이 있어요. 응답이 끝난 뒤 정리해주세요'), 'RUNNING');
    }
    removingPaths.add(w.path);
    try {
      const latestRuns = getActiveRuns ? getActiveRuns() : activeRuns;
      const check = await inspectWorkspaceForRemoval(w.path, { liveSessions, activeRuns: latestRuns, runningServers });
      if (check.runningSessions.length > 0) {
        throw fail(tr('이 작업 공간에서 실행 중인 AI 세션이 있어요. 응답이 끝난 뒤 정리해주세요'), 'RUNNING');
      }
      if (check.gone) {
        await git(w.repo, ['worktree', 'prune'], { timeout: 10000 }).catch(() => {});
        return { ok: true, alreadyGone: true, path: check.path, rawPath: w.path, branch: check.branch, branchDeleted: false, ownedBranchDeleted: false, warnings: [] };
      }
      if (confirmToken && check.confirmToken !== confirmToken) {
        throw stateChanged(check);
      }
      if (!force && !check.safe) {
        const e = fail(tr('아직 저장되지 않았거나 머지되지 않은 내용이 있어요. 확인 후 정리해주세요'), 'NEEDS_CONFIRM');
        e.check = check;
        throw e;
      }
      const warnings = [];
      let remainingServers = runningServers;
      if (check.runningServers.length && stopServersFn) {
        try {
          const stopRes = await stopServersFn(check.runningServers);
          const failed = Array.isArray(stopRes?.failed) ? stopRes.failed : [];
          remainingServers = runningServers.filter((s) => failed.some((f) => f.port === s.port));
          if (failed.length) {
            const ports = failed.map((s) => `:${s.port}`).join(', ');
            const msg = tr('실행 중인 개발 서버({ports})를 중지하지 못했어요', { ports });
            if (!force) throw fail(msg, 'SERVER_STOP_FAILED');
            warnings.push(msg);
          }
        } catch (e) {
          if (e.code === 'SERVER_STOP_FAILED') throw e;
          const msg = tr('실행 중인 개발 서버 일부를 중지하지 못했어요: {msg}', { msg: oneLine(e.message).slice(0, 120) });
          if (!force) throw fail(msg, 'SERVER_STOP_FAILED');
          warnings.push(msg);
        }
        // Server shutdown can run user code. Compare everything except the expected change in server state.
        const afterStop = await inspectWorkspaceForRemoval(w.path, { liveSessions, activeRuns: latestRuns, runningServers: remainingServers });
        const expected = computeConfirmToken({ ...check, runningServers: afterStop.runningServers });
        if (afterStop.confirmToken !== expected) throw stateChanged(afterStop);
      }
      // Re-check active runs and preparation holds right before deleting so nothing could sneak in.
      if (collectRunningIn(w.path, [], getActiveRuns ? getActiveRuns() : []).length > 0) {
        throw fail(tr('이 작업 공간에서 실행 중인 AI 세션이 있어요. 응답이 끝난 뒤 정리해주세요'), 'RUNNING');
      }
      let placeholderSha = null;
      if (check.placeholder && !check.gitCheckFailed && !check.moved && !check.detached) {
        const tip = await commitOf(w.repo, `refs/heads/${check.placeholder}`);
        if (tip && await git(w.repo, ['merge-base', '--is-ancestor', tip, check.headSha]).then(() => true, () => false)) placeholderSha = tip;
      }
      // Remote checks may also have taken time. Re-read the checkout before removing its files.
      headCache.delete(w.path);
      const lastHead = headState(w.path);
      const lastSha = await commitOf(w.path, 'HEAD');
      if (lastSha !== check.headSha || (lastHead?.branch || w.branch) !== check.branch || Boolean(lastHead?.detached) !== check.detached) {
        throw stateChanged(await inspectWorkspaceForRemoval(w.path, { liveSessions, activeRuns: latestRuns, runningServers: remainingServers }));
      }
      // Unlink any existing or manually created `node_modules` symlink/junction before `git worktree remove` so Windows never refuses
      // or touches the original project's `node_modules`. Restore the link if Git refuses removal (e.g. locked).
      const nmPath = path.join(w.path, 'node_modules');
      let nmTarget = null;
      try {
        if (fs.lstatSync(nmPath).isSymbolicLink()) {
          nmTarget = fs.readlinkSync(nmPath);
          if (!unlinkLink(nmPath)) nmTarget = null;
        }
      } catch { /* no node_modules link */ }
      const rmArgs = ['worktree', 'remove', ...(force || (check.dirty ?? 0) > 0 ? ['--force'] : []), w.path];
      try {
        await git(w.repo, rmArgs, { timeout: 30000 });
      } catch (e) {
        if (nmTarget) { try { fs.symlinkSync(nmTarget, nmPath, IS_WIN ? 'junction' : 'dir'); } catch { /* best effort */ } }
        throw fail(tr('작업 공간을 정리하지 못했어요: {msg}', { msg: gitErr(e) }), 'REMOVE_FAILED');
      }
      headCache.delete(w.path);
      mergedPrCache.delete(realDir(w.repo));

      let branchDeleted = false;
      let ownedBranchDeleted = false;
      if (placeholderSha) {
        try {
          await deleteInspectedBranch(w.repo, check.placeholder, placeholderSha);
        } catch (e) {
          warnings.push(tr('작업 공간 폴더는 지웠지만 로컬 브랜치({branch})는 남았어요: {msg}', { branch: check.placeholder, msg: gitErr(e) }));
        }
      }
      if (deleteBranch && check.canDeleteBranch) {
        try {
          if (!check.branchDeleteSafe && !forceDeleteBranch) throw new Error(tr('아직 머지되지 않았거나 원격에서 확인되지 않은 커밋이 있어요'));
          await deleteInspectedBranch(w.repo, check.branch, check.headSha);
          branchDeleted = true;
        } catch (e) {
          warnings.push(tr('작업 공간 폴더는 지웠지만 로컬 브랜치({branch})는 남았어요: {msg}', { branch: check.branch, msg: gitErr(e) }));
        }
      }
      if (check.moved && deleteOwnedBranch && check.ownedBranchCheck?.deleteSafe && check.ownedBranchCheck?.headSha) {
        try {
          await deleteInspectedBranch(w.repo, check.ownedBranch, check.ownedBranchCheck.headSha);
          ownedBranchDeleted = true;
        } catch (e) {
          warnings.push(tr('작업 공간 폴더는 지웠지만 로컬 브랜치({branch})는 남았어요: {msg}', { branch: check.ownedBranch, msg: gitErr(e) }));
        }
      }
      // Remove the parent <project>-worktrees folder only if it is now empty.
      await fsp.rmdir(path.dirname(w.path)).catch(() => {});
      return { ok: true, alreadyGone: false, path: check.path, rawPath: w.path, branch: check.branch, branchDeleted, ownedBranchDeleted, warnings };
    } finally {
      removingPaths.delete(w.path);
    }
  });
}

// ---------------------------------------------------------------- moved work-area resolution (adopt / revert / split)
function computeMovedConfirmToken(s) {
  const payload = JSON.stringify({
    gone: Boolean(s.gone),
    moved: Boolean(s.moved),
    detached: Boolean(s.detached),
    detachedCommitsUnheld: Boolean(s.detachedCommitsUnheld),
    ownedBranch: s.owned?.branch || null,
    ownedSha: s.owned?.headSha || null,
    ownedDeleteSafe: Boolean(s.owned?.deleteSafe),
    ownedInUse: Boolean(s.owned?.inUseElsewhere),
    currentBranch: s.current?.branch || null,
    currentSha: s.current?.headSha || null,
    currentDirty: s.current?.dirty ?? null,
    currentDirtyDigest: s.current?.dirtyDigest || null,
    currentGitInProgress: Boolean(s.current?.gitInProgress),
    currentPrMergedCurrent: Boolean(s.current?.prMergedCurrent),
    currentCommitsAfterMerge: s.current?.commitsAfterMerge || 0,
    uniqueEnvFiles: [...(s.uniqueEnvFiles || [])].sort(),
    envScanIncomplete: Boolean(s.envScanIncomplete),
    canAdopt: Boolean(s.canAdopt),
    canRevert: Boolean(s.canRevert),
    canSplitCurrent: Boolean(s.canSplitCurrent),
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

/**
 * Inspect a moved Baton work area so the UI can show both the original owned branch (`w.branch`) and the currently
 * checked-out branch (`HEAD`), along with which resolution actions (adopt, revert, split) are currently safe.
 */
export async function inspectMovedWorkspace(areaPath, { liveSessions = [], activeRuns = [] } = {}) {
  const w = workspaceFor(areaPath);
  if (!w) throw fail(tr('작업 공간을 찾을 수 없어요'), 'NOT_FOUND');
  headCache.delete(w.path);
  const view = workspaceView(w.path);
  const gone = Boolean(view?.gone);
  const hs = gone ? null : headState(w.path);
  const curBranch = hs?.branch || null;
  const detached = Boolean(hs?.detached);
  const moved = Boolean(!gone && curBranch && curBranch !== w.branch);
  const running = collectRunningIn(w.path, liveSessions, activeRuns);
  if (gone || !moved) {
    const out = {
      path: shortHome(w.path), rawPath: w.path, repo: w.repo, name: w.name || w.branch, base: w.base || null,
      gone, moved: false, detached, detachedCommitsUnheld: false,
      owned: { branch: w.branch, exists: !gone },
      current: { branch: curBranch || w.branch, detached, prMergedCurrent: false, commitsAfterMerge: 0 },
      uniqueEnvFiles: [], envScanIncomplete: false,
      runningSessions: running,
      canAdopt: false, adoptBlocker: null,
      canRevert: false, revertBlocker: null,
      canSplitCurrent: false,
    };
    return { ...out, confirmToken: computeMovedConfirmToken(out) };
  }

  const [headSha, repoDefaultObj] = await Promise.all([
    commitOf(w.path, 'HEAD'),
    defaultBase(w.repo),
  ]);
  const repoDefault = baseLabel(repoDefaultObj);
  const isDefault = !detached && (isDefaultBranchName(curBranch, w.base) || isDefaultBranchName(curBranch, repoDefault));
  const [statusRes, owned, currentPr, wtList, envRes, detachedHeldRes] = await Promise.all([
    git(w.path, ['status', '--porcelain=v1', '--untracked-files=all', '-z'], { timeout: 6000 })
      .then((out) => ({ ok: true, out }))
      .catch(() => ({ ok: false, out: null })),
    inspectOwnedBranch(w, repoDefault),
    (detached || isDefault) ? Promise.resolve(null) : prStatusOf(w.repo, curBranch),
    listGitWorktrees(w.repo),
    uniqueSettingsOf(w),
    detached
      ? git(w.path, ['for-each-ref', '--count=1', '--contains', 'HEAD', '--format=%(refname)', 'refs/heads/', 'refs/remotes/', 'refs/tags/'], { timeout: 8000 })
          .then((out) => ({ ok: true, held: Boolean(out.trim()) }))
          .catch(() => ({ ok: false, held: false }))
      : Promise.resolve({ ok: true, held: true }),
  ]);
  const dirty = statusRes.ok ? countPorcelainZ(statusRes.out) : null;
  const dirtyDigest = statusRes.ok ? crypto.createHash('sha256').update(statusRes.out || '').digest('hex').slice(0, 16) : null;
  const gitInProgress = hasGitOperationInProgress(w.path);
  const detachedCommitsUnheld = Boolean(detached && (!detachedHeldRes.ok || !detachedHeldRes.held));
  const birth = (!detached && curBranch) ? branchBornInWorkspace(w, curBranch, wtList) : { bornHere: false, startSha: null };
  const takenByOtherWorktree = Boolean(!detached && curBranch && rows().some((x) => x.path !== w.path && !isGone(x) && sameDir(x.repo, w.repo) && x.branch === curBranch));

  let currentPrMergedCurrent = false;
  let currentCommitsAfterMerge = 0;
  if (currentPr?.state === 'MERGED' && !detached && headSha) {
    if (currentPr.headRefOid && headSha.toLowerCase() === currentPr.headRefOid.toLowerCase()) {
      currentPrMergedCurrent = true;
    } else if (currentPr.headRefOid && await commitOf(w.path, currentPr.headRefOid)) {
      try {
        const after = await git(w.path, ['rev-list', '--count', `${currentPr.headRefOid}..${headSha}`], { timeout: 6000 });
        const n = Number.parseInt(String(after).trim(), 10);
        if (Number.isFinite(n) && n >= 0) currentCommitsAfterMerge = n;
      } catch { /* keep 0 */ }
    }
  }

  let adoptBlocker = null;
  if (running.length > 0) adoptBlocker = tr('이 작업 공간에서 AI가 작업 중이에요. 응답이 끝난 뒤 정리할 수 있어요.');
  else if (detached) adoptBlocker = tr('브랜치에서 분리된 상태(detached HEAD)는 작업 공간 기준으로 전환할 수 없어요.');
  else if (isDefault) adoptBlocker = tr('기본 브랜치({branch})는 작업 공간 기준으로 전환할 수 없어요.', { branch: curBranch });
  else if (takenByOtherWorktree) adoptBlocker = tr('브랜치({branch})는 이미 다른 작업 공간이 사용 중이에요.', { branch: curBranch });
  const canAdopt = !adoptBlocker && Boolean(curBranch && headSha);

  let revertBlocker = null;
  if (running.length > 0) revertBlocker = tr('이 작업 공간에서 AI가 작업 중이에요. 응답이 끝난 뒤 되돌릴 수 있어요.');
  else if (!owned.exists) revertBlocker = tr('원래 브랜치({branch})가 이미 삭제되어 되돌릴 수 없어요.', { branch: owned.branch });
  else if (owned.inUseElsewhere) revertBlocker = tr('원래 브랜치({branch})가 다른 폴더에서 사용 중이라 되돌릴 수 없어요.', { branch: owned.branch });
  else if (gitInProgress) revertBlocker = tr('병합·리베이스 같은 Git 작업이 진행 중이라 되돌릴 수 없어요. 먼저 마무리해 주세요.');
  else if (!statusRes.ok) revertBlocker = tr('Git 상태를 확인하지 못해 되돌릴 수 없어요.');
  else if (dirty > 0) revertBlocker = tr('커밋하지 않은 변경 {n}개가 있어 바로 되돌릴 수 없어요. 먼저 커밋하거나 정리해주세요.', { n: dirty });
  else if (detachedCommitsUnheld) revertBlocker = tr('지금 커밋({sha})은 어느 브랜치에도 없어서, 되돌리면 찾기 어려워져요. 먼저 새 브랜치를 만들어 주세요.', { sha: curBranch || 'HEAD' });
  const canRevert = !revertBlocker;
  const canSplitCurrent = Boolean(canRevert && !detached && curBranch && !isDefault && !takenByOtherWorktree);

  const result = {
    path: shortHome(w.path), rawPath: w.path, repo: w.repo, name: w.name || w.branch, base: w.base || null,
    gone: false, moved: true, detached, detachedCommitsUnheld,
    owned,
    current: {
      branch: curBranch, headSha, detached, dirty, dirtyDigest, gitInProgress, isDefault,
      bornHere: birth.bornHere, startSha: birth.startSha, takenByOtherWorktree,
      pr: currentPr, prMergedCurrent: currentPrMergedCurrent, commitsAfterMerge: currentCommitsAfterMerge,
    },
    uniqueEnvFiles: envRes.files, envScanIncomplete: envRes.incomplete,
    runningSessions: running,
    canAdopt, adoptBlocker,
    canRevert, revertBlocker,
    canSplitCurrent,
  };
  return { ...result, confirmToken: computeMovedConfirmToken(result) };
}

/**
 * Adopt the currently checked-out branch of a moved work area as its new owned branch, clearing the moved warning.
 * Optionally deletes the previous owned local branch ONLY when verified safe (merged, untouched, or on a live remote).
 */
export async function adoptCurrentBranch(areaPath, {
  deleteOwnedBranch = false, confirmToken = null, liveSessions = [], activeRuns = [], getActiveRuns = null,
} = {}) {
  const w = workspaceFor(areaPath);
  if (!w) throw fail(tr('작업 공간을 찾을 수 없어요'), 'NOT_FOUND');
  return serialize(w.repo, async () => {
    const preRuns = getActiveRuns ? getActiveRuns() : activeRuns;
    if (collectRunningIn(w.path, liveSessions, preRuns).length > 0) {
      throw fail(tr('이 작업 공간에서 실행 중인 AI 세션이 있어요. 응답이 끝난 뒤 정리해주세요'), 'RUNNING');
    }
    switchingPaths.add(w.path);
    try {
      const latestRuns = getActiveRuns ? getActiveRuns() : activeRuns;
      const check = await inspectMovedWorkspace(w.path, { liveSessions, activeRuns: latestRuns });
      if (check.runningSessions.length > 0) {
        throw fail(tr('이 작업 공간에서 실행 중인 AI 세션이 있어요. 응답이 끝난 뒤 정리해주세요'), 'RUNNING');
      }
      if (check.gone) {
        throw fail(tr('작업 공간({branch})이 이미 정리됐어요', { branch: w.branch }), 'WORKSPACE_GONE');
      }
      if (!check.moved) {
        return { ok: true, alreadySynced: true, branch: w.branch, previousBranch: w.branch, previousBranchDeleted: false, warnings: [], workspace: workspaceView(w.path) };
      }
      if (confirmToken && check.confirmToken !== confirmToken) {
        throw stateChanged(check);
      }
      if (!check.canAdopt) {
        throw fail(check.adoptBlocker || tr('현재 브랜치로 전환할 수 없어요'), 'CANNOT_ADOPT');
      }
      // Re-check runs/holds and HEAD right before mutating DB in case anything started during remote inspection.
      if (collectRunningIn(w.path, [], getActiveRuns ? getActiveRuns() : []).length > 0) {
        throw fail(tr('이 작업 공간에서 실행 중인 AI 세션이 있어요. 응답이 끝난 뒤 정리해주세요'), 'RUNNING');
      }
      headCache.delete(w.path);
      const lastHead = headState(w.path);
      const lastSha = await commitOf(w.path, 'HEAD');
      if (!lastHead || lastHead.detached || lastHead.branch !== check.current.branch || lastSha !== check.current.headSha) {
        throw stateChanged(await inspectMovedWorkspace(w.path, { liveSessions, activeRuns: getActiveRuns ? getActiveRuns() : latestRuns }));
      }

      const newBranch = check.current.branch;
      const newExternal = check.current.bornHere ? 0 : 1;
      const d = await defaultBase(w.repo);
      const defaultSha = d ? await commitOf(w.repo, defaultRef(d)) : '';
      const newBaseSha = check.current.startSha || defaultSha || w.base_sha || lastSha;

      db.prepare('UPDATE worktrees SET branch = ?, base_sha = ?, auto_named = 0, placeholder = NULL, external_branch = ? WHERE path = ?')
        .run(newBranch, newBaseSha, newExternal, w.path);
      cache = null;
      headCache.delete(w.path);
      mergedPrCache.delete(realDir(w.repo));

      const warnings = [];
      let previousBranchDeleted = false;
      if (deleteOwnedBranch) {
        if (check.owned?.deleteSafe && check.owned?.headSha) {
          try {
            await deleteInspectedBranch(w.repo, check.owned.branch, check.owned.headSha);
            previousBranchDeleted = true;
          } catch (e) {
            warnings.push(tr('기준 브랜치는 바꿨지만 이전 로컬 브랜치({branch})는 남았어요: {msg}', { branch: check.owned.branch, msg: gitErr(e) }));
          }
        } else if (check.owned?.exists) {
          warnings.push(tr('이전 로컬 브랜치({branch})는 안전을 위해 삭제하지 않고 남겨두었어요', { branch: check.owned.branch }));
        }
      }
      return {
        ok: true, alreadySynced: false,
        branch: newBranch, previousBranch: check.owned.branch,
        previousBranchDeleted, externalBranch: Boolean(newExternal),
        warnings, workspace: workspaceView(w.path),
      };
    } finally {
      switchingPaths.delete(w.path);
    }
  });
}

/**
 * Switch a moved work area back to its original owned branch (`git switch --no-guess --no-overwrite-ignore`, never `--force`).
 * When `splitCurrent` is true, also opens the displaced branch in its own dedicated work area immediately, inheriting
 * any ignored settings (`.env*` / `.worktreeinclude`) modified in this work area.
 */
export async function revertMovedBranch(areaPath, {
  splitCurrent = false, confirmToken = null, liveSessions = [], activeRuns = [], getActiveRuns = null,
} = {}) {
  const w = workspaceFor(areaPath);
  if (!w) throw fail(tr('작업 공간을 찾을 수 없어요'), 'NOT_FOUND');
  return serialize(w.repo, async () => {
    const preRuns = getActiveRuns ? getActiveRuns() : activeRuns;
    if (collectRunningIn(w.path, liveSessions, preRuns).length > 0) {
      throw fail(tr('이 작업 공간에서 실행 중인 AI 세션이 있어요. 응답이 끝난 뒤 되돌릴 수 있어요'), 'RUNNING');
    }
    switchingPaths.add(w.path);
    try {
      const latestRuns = getActiveRuns ? getActiveRuns() : activeRuns;
      const check = await inspectMovedWorkspace(w.path, { liveSessions, activeRuns: latestRuns });
      if (check.runningSessions.length > 0) {
        throw fail(tr('이 작업 공간에서 실행 중인 AI 세션이 있어요. 응답이 끝난 뒤 되돌릴 수 있어요'), 'RUNNING');
      }
      if (check.gone) {
        throw fail(tr('작업 공간({branch})이 이미 정리됐어요', { branch: w.branch }), 'WORKSPACE_GONE');
      }
      if (!check.moved) {
        return { ok: true, alreadySynced: true, branch: w.branch, previousCurrent: w.branch, splitWorkspace: null, warnings: [], workspace: workspaceView(w.path) };
      }
      if (confirmToken && check.confirmToken !== confirmToken) {
        throw stateChanged(check);
      }
      if (!check.canRevert) {
        throw fail(check.revertBlocker || tr('원래 브랜치로 되돌릴 수 없어요'), 'CANNOT_REVERT');
      }
      if (splitCurrent && !check.canSplitCurrent) {
        throw fail(tr('현재 브랜치를 별도 작업 공간으로 분리할 수 없어요'), 'CANNOT_SPLIT');
      }
      const previousCurrent = check.current.branch;
      // Capture this work area's ignored settings BEFORE the final HEAD/detached guard and `git switch`,
      // merging `uniqueEnvFiles` (shown in the resolution sheet) with `ignoredSettings()` so nested `.env`
      // files inside ignored directories are never silently skipped.
      let splitFiles = [];
      if (splitCurrent && previousCurrent) {
        const scanned = await ignoredSettings(w.path).catch(() => ({ files: [] }));
        splitFiles = [...new Set([...(check.uniqueEnvFiles || []), ...(scanned.files || [])])];
      }
      // Re-check runs/holds, HEAD, detached-commit safety, and clean working tree immediately before switching.
      if (collectRunningIn(w.path, [], getActiveRuns ? getActiveRuns() : []).length > 0) {
        throw fail(tr('이 작업 공간에서 실행 중인 AI 세션이 있어요. 응답이 끝난 뒤 되돌릴 수 있어요'), 'RUNNING');
      }
      headCache.delete(w.path);
      const [lastHead, lastSha, lastSt, lastHeld] = await Promise.all([
        Promise.resolve(headState(w.path)),
        commitOf(w.path, 'HEAD'),
        git(w.path, ['status', '--porcelain=v1', '--untracked-files=all', '-z'], { timeout: 6000 }).catch(() => null),
        check.detached
          ? git(w.path, ['for-each-ref', '--count=1', '--contains', 'HEAD', '--format=%(refname)', 'refs/heads/', 'refs/remotes/', 'refs/tags/'], { timeout: 8000 })
              .then((out) => Boolean(out.trim()))
              .catch(() => false)
          : Promise.resolve(true),
      ]);
      if (!lastHead || lastHead.branch !== check.current.branch || Boolean(lastHead.detached) !== check.detached
        || lastSha !== check.current.headSha || lastSt === null || countPorcelainZ(lastSt) > 0
        || hasGitOperationInProgress(w.path) || !lastHeld) {
        throw stateChanged(await inspectMovedWorkspace(w.path, { liveSessions, activeRuns: getActiveRuns ? getActiveRuns() : latestRuns }));
      }

      try {
        await git(w.path, ['switch', '--no-guess', '--no-overwrite-ignore', w.branch], { timeout: 30000 });
      } catch (e) {
        const msg = gitErr(e);
        if (/would be overwritten/i.test(msg)) {
          throw fail(tr('원래 브랜치({branch})로 되돌리지 못했어요. 덮어써질 수 있는 로컬/무시 파일을 옮긴 뒤 다시 시도해주세요 ({msg})', { branch: w.branch, msg }), 'SWITCH_FAILED');
        }
        throw fail(tr('원래 브랜치({branch})로 되돌리지 못했어요: {msg}', { branch: w.branch, msg }), 'SWITCH_FAILED');
      }
      headCache.delete(w.path);
      mergedPrCache.delete(realDir(w.repo));
      const afterHead = headState(w.path);
      if (!afterHead || afterHead.detached || afterHead.branch !== w.branch) {
        throw fail(tr('원래 브랜치({branch})로 되돌리지 못했어요', { branch: w.branch }), 'SWITCH_FAILED');
      }

      const warnings = [];
      let splitWorkspace = null;
      if (splitCurrent && previousCurrent) {
        try {
          splitWorkspace = await openBranchWorkspaceLocked({
            top: w.repo,
            project: w.repo,
            cwd: w.repo,
            br: previousCurrent,
            cleanRef: `refs/heads/${previousCurrent}`,
            explicitLocal: true,
            explicitRemote: false,
            copy: true,
            externalBranch: !check.current.bornHere,
            preferredSettings: splitFiles.length ? { src: w.path, files: splitFiles } : null,
          });
          if (splitWorkspace?.warnings?.length) warnings.push(...splitWorkspace.warnings);
        } catch (e) {
          warnings.push(tr('원래 브랜치({branch})로 되돌렸지만 {cur} 작업 공간은 열지 못했어요: {msg}', { branch: w.branch, cur: previousCurrent, msg: e.message }));
        }
      }
      return {
        ok: true, alreadySynced: false,
        branch: w.branch, previousCurrent,
        splitWorkspace, warnings, workspace: workspaceView(w.path),
      };
    } finally {
      switchingPaths.delete(w.path);
    }
  });
}

/**
 * Told to the AI on the first turn of a new session in a work area (appended after the user's message, like the
 * shared-memory block, and hidden from the chat by cleanPrompt()).
 */
export function workspaceNote(cwd, { copied = [], skipped = [], existing = false, readOnly = false } = {}) {
  const w = workspaceFor(cwd);
  if (!w) return '';
  const view = workspaceView(w.path); // adopts an AI rename before we render the note
  const curBranch = (!view?.gone && view?.current) || w.branch;
  const code = (s) => `\`${s}\``;
  const header = existing
    ? `You are joining an existing separate work area: folder ${code(w.path)}, branch ${code(curBranch)}. Other AI sessions may also be using this work area or other folders of this project, so keep your work here:`
    : w.external_branch
      ? `You are in a separate work area Baton opened for existing branch ${code(curBranch)}: folder ${code(w.path)}. Other AI sessions may be changing this project in other folders at the same time, so keep your work here:`
      : `You are in a separate work area Baton made for this task: folder ${code(w.path)}, branch ${code(w.branch)}${w.base ? ` (started from ${w.base})` : ''}. Other AI sessions may be changing this project in other folders at the same time, so keep your work here:`;
  const lines = ['<baton-workspace>', header];
  if (w.auto_named && !existing && !readOnly) {
    const prefixList = CONVENTIONAL_PREFIXES.map((p) => code(`${p}/`)).join(', ');
    const mode = w.prefix_mode || 'auto';
    const isTaskTemp = /^(?:[^/]+\/)?task-\d{4}(?:-\d+)?$/.test(w.branch);
    const fixedPre = w.branch.includes('/') ? w.branch.slice(0, w.branch.indexOf('/')) : '';
    let renameLine;
    if (mode === 'fixed' && fixedPre) {
      renameLine = `- This branch name (${code(w.branch)}) is a temporary placeholder. Once you know the task, keep the ${code(`${fixedPre}/`)} prefix and rename it once to a short, descriptive ASCII branch name (e.g. ${code(`git branch -m ${fixedPre}/short-topic`)}), and push that renamed branch with ${code('git push -u origin <branch>')}.`;
    } else if (mode === 'none') {
      renameLine = `- This branch name (${code(w.branch)}) is a temporary placeholder. Once you know the task, rename it once to a short, descriptive ASCII branch name without a prefix (e.g. ${code('git branch -m short-topic')}), and push that renamed branch with ${code('git push -u origin <branch>')}.`;
    } else if (!isTaskTemp && !w.branch.includes('/')) {
      renameLine = `- This branch (${code(w.branch)}) was created without a prefix. Once you know the task, rename it once to add a fitting Conventional Commits prefix (${prefixList} — e.g. ${code(`git branch -m feat/${w.branch}`)} or ${code(`git branch -m fix/${w.branch}`)}), and push that renamed branch with ${code('git push -u origin <branch>')}.`;
    } else {
      renameLine = `- This branch name (${code(w.branch)}) is a temporary placeholder. Once you know the task, rename it once to a short, descriptive ASCII branch name with a fitting Conventional Commits prefix (${prefixList} — e.g. ${code('git branch -m feat/short-topic')} or ${code('git branch -m fix/short-topic')}), and push that renamed branch with ${code('git push -u origin <branch>')}.`;
    }
    lines.push(
      renameLine,
      `- Do not check out, switch to, or create a second branch here (if the user asks for a separate task or another branch, ask them to start a new work area from the original project instead), never push to the default branch, and do not edit files in the original project folder ${code(w.repo)}.`,
    );
  } else if (existing || w.external_branch) {
    lines.push(
      `- Stay on ${code(curBranch)}: do not check out, switch, or rename the branch, and do not create another branch here (if the user asks for a separate task or new branch, ask them to start a new work area from the original project instead), and do not edit files in the original project folder ${code(w.repo)}.`,
    );
    if (!readOnly) {
      if (isDefaultBranchName(curBranch, w.base)) {
        lines.push(`- Never push directly to the default branch (${code(curBranch)}) without explicit user confirmation.`);
      } else {
        lines.push(`- Push only this branch (${code(curBranch)}). Never push to the default branch.`);
      }
    }
  } else {
    lines.push(
      `- Stay on ${code(curBranch)}: do not check out, switch to, or create another branch here (if the user asks for a separate task or new branch, ask them to start a new work area from the original project instead), and do not edit files in the original project folder ${code(w.repo)}.`,
    );
    if (!readOnly) {
      lines.push(`- Push only this branch. The first push: ${code(`git push -u origin ${curBranch}`)}. Never push to the default branch.`);
    }
  }
  lines.push(
    '- Git-ignored files (.env, node_modules, build output) are not here unless listed as copied below. If dependencies are missing, ask the user before installing them.',
    '- A dev server from another work area may already use a port: do not reuse or stop it, start yours on a free port.',
  );
  if (copied.length) lines.push(`- Copied from the original folder: ${copied.map(code).join(', ')}.`);
  if (skipped.length) lines.push(`- Only in the original folder (not copied; ask the user before copying secrets): ${skipped.map(code).join(', ')}.`);
  lines.push('</baton-workspace>');
  return lines.join('\n');
}

// ---------------------------------------------------------------- phase 3: merge badges, repo sync, session split
let prListOverride = null;
/** Test hook: override `gh pr list --state merged` lookup for offline tests. */
export function setPrListFn(fn) { prListOverride = fn || null; mergedPrCache.clear(); }

const mergedPrCache = new Map(); // realRepo -> { at, ttl, map: Map<branch, { number, url, headRefOid }> }
async function loadMergedPrs(repo, { fresh = false } = {}) {
  const key = realDir(repo);
  if (prListOverride) {
    const raw = await prListOverride(repo);
    const map = new Map();
    for (const p of Array.isArray(raw) ? raw : []) {
      if (p?.headRefName && !map.has(p.headRefName)) {
        map.set(p.headRefName, { number: p.number || null, url: p.url || null, headRefOid: p.headRefOid ? String(p.headRefOid).trim() : null });
      }
    }
    return map;
  }
  const c = mergedPrCache.get(key);
  if (!fresh && c && Date.now() - c.at < c.ttl) return c.map;
  const map = new Map();
  let ok = false;
  try {
    const { stdout } = await execFileP('gh', ['pr', 'list', '--state', 'merged', '--limit', '60', '--json', 'headRefName,headRefOid,number,url'], {
      cwd: repo, timeout: 3000, maxBuffer: 2 << 20, windowsHide: true,
    });
    const list = JSON.parse(stdout);
    for (const p of Array.isArray(list) ? list : []) {
      if (p?.headRefName && !map.has(p.headRefName)) {
        map.set(p.headRefName, { number: p.number || null, url: p.url || null, headRefOid: p.headRefOid ? String(p.headRefOid).trim() : null });
      }
    }
    ok = true;
  } catch { /* gh unavailable, offline, or not a GitHub repo */ }
  // Cache failures briefly (15s) so badges recover quickly once back online instead of staying blank for 60s.
  mergedPrCache.set(key, { at: Date.now(), ttl: ok ? 60_000 : 15_000, map });
  return map;
}

/**
 * Compute lightweight merge badges for all active work areas of a project (at most 1 `gh pr list` cached 60s + 1-2
 * local `git branch --merged` calls regardless of work area count). Empty untouched work areas (HEAD === base_sha)
 * are never flagged as "merged" from local ancestry alone.
 */
export async function mergedStatesOf(repo, areas, { fresh = false } = {}) {
  const out = new Map();
  if (!repo || !areas?.length) return out;
  const [prMap, d] = await Promise.all([loadMergedPrs(repo, { fresh }), defaultBase(repo)]);
  const mergedLocal = new Set();
  if (d?.branch) {
    const targets = [`refs/heads/${d.branch}`, ...(d.remote ? [`refs/remotes/${d.remote}/${d.branch}`] : [])];
    const tips = [...new Set((await Promise.all(targets.map((ref) => commitOf(repo, ref)))).filter(Boolean))];
    await Promise.all(tips.map(async (tip) => {
      const txt = await git(repo, ['branch', '--merged', tip, '--format=%(refname:short)'], { timeout: 4000 }).catch(() => '');
      for (const line of txt.split(/\r?\n/)) { const br = line.trim(); if (br) mergedLocal.add(br); }
    }));
  }
  for (const w of areas) {
    const view = workspaceView(w.path);
    if (!view || view.gone) { out.set(w.path, { merged: false, pr: null }); continue; }
    if (view.moved) {
      // The AI (or the user) moved this folder onto another branch and merged that one: only an exact match with the
      // merged PR's head counts, never local ancestry (a plain checkout of an old merged branch is not this area's work).
      const cur = view.detached || isDefaultBranchName(view.current, w.base) ? null : view.current;
      const curSha = cur ? readLocalRef(w.repo, cur) : null;
      const curPr = cur ? prMap.get(cur) : null;
      const hit = Boolean(curPr && curSha && curPr.headRefOid && curSha.toLowerCase() === curPr.headRefOid.toLowerCase());
      out.set(w.path, hit ? { merged: true, pr: { number: curPr.number, url: curPr.url } } : { merged: false, pr: null });
      continue;
    }
    const headSha = readLocalRef(w.repo, view.branch);
    const pr = prMap.get(view.branch);
    if (pr && headSha && pr.headRefOid && headSha.toLowerCase() === pr.headRefOid.toLowerCase()) {
      out.set(w.path, { merged: true, pr: { number: pr.number, url: pr.url } });
    } else if (mergedLocal.has(view.branch) && headSha && w.base_sha && headSha.toLowerCase() !== w.base_sha.toLowerCase()) {
      out.set(w.path, { merged: true, pr: null });
    } else {
      out.set(w.path, { merged: false, pr: null });
    }
  }
  return out;
}

/** Fast zero-subprocess check: does `cwd` (or any ancestor below HOME) contain a `.git` entry? */
export function hasGitDir(cwd) {
  if (!cwd) return false;
  let dir;
  try { dir = path.resolve(cwd); } catch { return false; }
  const stop = path.dirname(HOME);
  while (dir && path.dirname(dir) !== dir && dir !== stop && dir !== HOME) {
    if (fs.existsSync(path.join(dir, '.git'))) return true;
    dir = path.dirname(dir);
  }
  return false;
}

/**
 * Inspect whether the original project checkout is on its default branch and behind `origin/<default>` (e.g. after
 * merging a work area's PR on GitHub). Returns null when there is no remote or the folder is on another branch.
 * Untracked files are ignored (`--untracked-files=no`): `git merge --ff-only` handles non-conflicting untracked files
 * safely and refuses on its own (`MERGE_FAILED`) if an incoming file would collide with one.
 */
export async function inspectRepoSync(repoPath, { fetch = false } = {}) {
  if (!repoPath || !fs.existsSync(repoPath)) return null;
  const [cur, d] = await Promise.all([currentBranch(repoPath), defaultBase(repoPath)]);
  if (cur.detached || !cur.branch || !d?.remote || cur.branch !== d.branch) return null;
  if (fetch) {
    await git(repoPath, ['fetch', '--no-tags', '--quiet', d.remote, d.branch], { timeout: 5000 }).catch(() => {});
  }
  const remoteRef = `refs/remotes/${d.remote}/${d.branch}`;
  if (!(await commitOf(repoPath, remoteRef))) return null;
  try {
    const [lr, st] = await Promise.all([
      git(repoPath, ['rev-list', '--left-right', '--count', `HEAD...${remoteRef}`], { timeout: 5000 }),
      git(repoPath, ['status', '--porcelain=v1', '--untracked-files=no', '-z'], { timeout: 5000 }),
    ]);
    const [ahead, behind] = lr.trim().split(/\s+/).map((n) => Number.parseInt(n, 10) || 0);
    const dirty = countPorcelainZ(st);
    return {
      branch: cur.branch,
      remote: `${d.remote}/${d.branch}`,
      ahead,
      behind,
      dirty,
      canFastForward: behind > 0 && ahead === 0 && dirty === 0,
    };
  } catch { return null; }
}

/** Check whether any AI session or run is currently active directly inside the original checkout (not in a work area). */
function collectRunningInOriginal(repoPath, liveSessions, activeRuns) {
  const realRepo = realDir(repoPath);
  const seen = new Set();
  const out = [];
  for (const s of liveSessions || []) {
    if (!(s.live || s.running) || !s.cwd) continue;
    if (workspaceFor(s.cwd) || inferWorktree(s.cwd)) continue;
    if (!isInside(realDir(s.cwd), realRepo)) continue;
    const k = s.key || (s.tool && s.id ? `${s.tool}:${s.id}` : null);
    if (k && seen.has(k)) continue;
    if (k) seen.add(k);
    out.push(s);
  }
  for (const r of activeRuns || []) {
    if (r.status && r.status !== 'running') continue;
    if (!r.cwd || workspaceFor(r.cwd) || inferWorktree(r.cwd)) continue;
    if (!isInside(realDir(r.cwd), realRepo)) continue;
    const k = r.sessionKey || (r.tool && r.sessionId ? `${r.tool}:${r.sessionId}` : (r.id ? `run:${r.id}` : null));
    if (k && seen.has(k)) continue;
    if (k) seen.add(k);
    out.push(r);
  }
  return out;
}

/**
 * Safely fast-forward the original project checkout to `origin/<default>`. Never runs a non-FF merge, rebase, or reset,
 * and refuses while an AI session is running in the original folder or while uncommitted changes exist.
 */
export async function syncRepoFastForward(repoPath, { liveSessions = [], activeRuns = [] } = {}) {
  const realRepo = realDir(repoPath);
  return serialize(realRepo, async () => {
    if (collectRunningInOriginal(realRepo, liveSessions, activeRuns).length > 0) {
      throw fail(tr('원래 폴더에서 실행 중인 AI 세션이 있어요. 응답이 끝난 뒤 받아주세요'), 'RUNNING');
    }
    const [cur, d] = await Promise.all([currentBranch(realRepo), defaultBase(realRepo)]);
    if (cur.detached || !cur.branch) throw fail(tr('원래 폴더가 브랜치에 연결돼 있지 않아 자동으로 받을 수 없어요'), 'DETACHED');
    if (!d?.remote) throw fail(tr('원격 저장소가 연결돼 있지 않아요'), 'NO_REMOTE');
    if (cur.branch !== d.branch) {
      throw fail(tr('지금 원래 폴더가 기본 브랜치({base})가 아니에요 ({cur})', { base: d.branch, cur: cur.branch }), 'NOT_DEFAULT');
    }
    const st = await git(realRepo, ['status', '--porcelain=v1', '--untracked-files=no', '-z'], { timeout: 6000 });
    if (countPorcelainZ(st) > 0) {
      throw fail(tr('원래 폴더에 커밋하지 않은 변경이 있어 자동으로 받을 수 없어요'), 'DIRTY');
    }
    try {
      await git(realRepo, ['fetch', '--no-tags', '--quiet', d.remote, d.branch], { timeout: 20000 });
    } catch (e) {
      throw fail(tr('원격 저장소에서 최신 코드를 받아오지 못했어요: {msg}', { msg: gitErr(e) }), 'FETCH_FAILED');
    }
    const remoteRef = `refs/remotes/${d.remote}/${d.branch}`;
    const lr = await git(realRepo, ['rev-list', '--left-right', '--count', `HEAD...${remoteRef}`], { timeout: 5000 });
    const [ahead, behind] = lr.trim().split(/\s+/).map((n) => Number.parseInt(n, 10) || 0);
    if (behind === 0) return { ok: true, branch: cur.branch, pulled: 0, alreadyUpToDate: true };
    if (ahead > 0) {
      throw fail(tr('원래 폴더에만 있는 커밋 {n}개가 있어 자동으로 합칠 수 없어요', { n: ahead }), 'DIVERGED');
    }
    try {
      await git(realRepo, ['merge', '--ff-only', remoteRef], { timeout: 15000 });
    } catch (e) {
      throw fail(tr('최신 코드를 반영하지 못했어요: {msg}', { msg: gitErr(e) }), 'MERGE_FAILED');
    }
    headCache.delete(realRepo);
    mergedPrCache.delete(realRepo);
    return { ok: true, branch: cur.branch, pulled: behind, alreadyUpToDate: false };
  });
}

// ---------------------------------------------------------------- branch switch (original folder)
const SWITCH_LIST_MAX = 300;

/** Branch -> folder it is checked out in, from `git worktree list` (Baton work areas and any other worktree). */
async function checkedOutBranches(top) {
  const out = new Map();
  const txt = await git(top, ['worktree', 'list', '--porcelain'], { timeout: 5000 }).catch(() => '');
  let wtPath = null;
  for (const line of txt.split(/\r?\n/)) {
    if (!line) { wtPath = null; continue; }
    if (line.startsWith('worktree ')) wtPath = line.slice('worktree '.length);
    else if (line.startsWith('branch refs/heads/') && wtPath) out.set(line.slice('branch refs/heads/'.length), wtPath);
  }
  return out;
}

/**
 * Why the original folder can't switch branches right now (null when it can). Strict on purpose: any running AI
 * session or routine there, any change at all (untracked files too), a merge/rebase in progress, or a detached HEAD
 * whose commits no branch or tag holds would make a switch drag work along, mix it up, or strand it.
 */
async function switchBlocker(top, { liveSessions = [], activeRuns = [] }, checkout) {
  const running = collectRunningInOriginal(top, liveSessions, activeRuns);
  if (running.length) {
    return { code: 'RUNNING', message: tr('원래 폴더에서 실행 중인 AI 세션이 있어요 ({n}개). 끝난 뒤 바꿔주세요', { n: running.length }) };
  }
  if (hasGitOperationInProgress(top)) {
    return { code: 'GIT_BUSY', message: tr('원래 폴더에서 병합·리베이스 같은 Git 작업이 진행 중이에요. 먼저 마무리해 주세요') };
  }
  let st;
  try { st = await git(top, ['status', '--porcelain=v1', '--untracked-files=all', '-z'], { timeout: 8000 }); }
  catch (e) { return { code: 'STATUS_FAILED', message: tr('원래 폴더의 Git 상태를 읽지 못했어요: {msg}', { msg: gitErr(e) }) }; }
  const sum = parsePorcelainSummary(st);
  if (sum.total > 0) {
    return {
      code: 'DIRTY',
      message: tr('원래 폴더에 커밋하지 않은 변경이 {n}개 있어요. 커밋하거나 정리한 뒤 바꿔주세요', { n: sum.total }),
      tracked: sum.tracked,
      untracked: sum.untracked,
    };
  }
  const cur = await checkout;
  // A fetched preview can be left even if its remote ref was pruned while it was open.
  if (cur.detached && !cur.preview) {
    const held = (await git(top, ['for-each-ref', '--count=1', '--contains', 'HEAD', '--format=%(refname)', 'refs/heads/', 'refs/remotes/', 'refs/tags/'], { timeout: 8000 }).catch(() => '')).trim();
    if (!held) {
      return { code: 'DETACHED_COMMITS', message: tr('지금 커밋({sha})은 어느 브랜치에도 없어서, 바꾸면 찾기 어려워져요. 먼저 브랜치를 만들어 주세요', { sha: cur.branch || 'HEAD' }) };
    }
  }
  return null;
}

async function switchCheckout(top) {
  const cur = await currentBranch(top);
  return { ...cur, preview: cur.detached && cur.branch ? await gitRemotePreview(top) : null };
}

/** The original folder's checkout, or a failure when `repoPath` is not a git repo or is a work area itself. */
async function originalTop(repoPath) {
  const info = await repoOf(repoPath);
  if (!info) throw fail(tr('Git 저장소가 아니에요'), 'NOT_GIT');
  if (info.workspace || inferWorktree(info.top)) throw fail(tr('작업 공간은 자기 브랜치에 고정돼 있어요. 원래 폴더에서만 브랜치를 바꿀 수 있어요'), 'WORKSPACE');
  return info.top;
}

/**
 * Local and remote-only branches, with an optional origin preview when a local branch is checked out elsewhere.
 */
export async function listSwitchBranches(repoPath, { liveSessions = [], activeRuns = [], query = '', fetch = false } = {}) {
  const top = await originalTop(repoPath);
  const checkOrigin = () => git(top, ['remote'], { timeout: 5000 })
    .then((out) => out.split(/\r?\n/).map((s) => s.trim()).includes('origin'))
    .catch(() => false);
  let hasRemote = false;
  let fetchError = null;
  if (fetch) {
    hasRemote = await checkOrigin();
    if (hasRemote) {
      try {
        await git(top, ['fetch', '--prune', '--no-tags', '--quiet', 'origin'], { timeout: 15000 });
      } catch (e) {
        fetchError = tr('원격 브랜치를 새로고침하지 못했어요: {msg}', { msg: gitErr(e) });
      }
    }
  }
  const checkout = switchCheckout(top);
  const [cur, d, usedBy, refs, blocker, remoteFlag] = await Promise.all([
    checkout,
    defaultBase(top),
    checkedOutBranches(top),
    git(top, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(committerdate:unix)%00%(contents:subject)', 'refs/heads/', 'refs/remotes/origin/'], { timeout: 8000 }).catch(() => ''),
    switchBlocker(top, { liveSessions, activeRuns }, checkout),
    fetch ? Promise.resolve(hasRemote) : checkOrigin(),
  ]);
  hasRemote = remoteFlag;
  const local = new Map();
  const remote = new Map();
  for (const line of refs.split(/\r?\n/)) {
    if (!line) continue;
    const [ref, when, subject] = line.split('\0');
    if (ref.startsWith('refs/heads/')) local.set(ref.slice('refs/heads/'.length), { when: Number(when) || 0, subject: subject || '' });
    else if (ref.startsWith('refs/remotes/origin/')) {
      const name = ref.slice('refs/remotes/origin/'.length);
      if (name !== 'HEAD') remote.set(name, { when: Number(when) || 0, subject: subject || '' });
    }
  }
  const here = realDir(top);
  const branches = [];
  for (const [name, x] of local) {
    const at = usedBy.get(name);
    const elsewhere = at && !sameDir(realDir(at), here) ? at : null;
    const ws = elsewhere ? workspaceFor(elsewhere) : null;
    branches.push({
      name, remote: false, current: !cur.detached && cur.branch === name, when: x.when, subject: x.subject,
      usedBy: elsewhere ? { path: shortHome(elsewhere), workspace: Boolean(ws), name: ws?.name || null } : null,
      canPreview: Boolean(elsewhere && remote.has(name)),
    });
  }
  for (const [name, x] of remote) {
    if (local.has(name)) continue;
    branches.push({ name, remote: true, current: false, when: x.when, subject: x.subject, usedBy: null });
  }
  branches.sort((a, b) => (b.current - a.current) || (Number(b.name === d?.branch) - Number(a.name === d?.branch)) || (b.when - a.when));
  const term = String(query || '').trim().toLowerCase();
  const matched = term ? branches.filter((b) => b.name.toLowerCase().includes(term)) : branches;
  return {
    current: cur.branch,
    detached: cur.detached,
    preview: cur.preview ? {
      ...cur.preview,
      returnBranch: local.has(cur.preview.returnBranch) && !usedBy.has(cur.preview.returnBranch) ? cur.preview.returnBranch : null,
    } : null,
    defaultBranch: d?.branch || null,
    selfHosted: isInside(realDir(ROOT), here),
    hasRemote,
    fetchError,
    blocker,
    total: matched.length,
    branches: matched.slice(0, SWITCH_LIST_MAX),
    truncated: matched.length > SWITCH_LIST_MAX,
  };
}

/**
 * Switch the original folder to another branch with a plain `git switch` (never --force/--discard/--merge, so git
 * itself also refuses anything that would touch local files). Every check runs again inside the per-project queue,
 * right before switching, so a session that started after the list was shown still blocks it.
 */
export async function switchRepoBranch(repoPath, branch, { liveSessions = [], activeRuns = [], getActivity = null, preview = false } = {}) {
  const want = String(branch || '').trim();
  if (!want) throw fail(tr('바꿀 브랜치를 골라주세요'), 'BAD_BRANCH');
  const top = await originalTop(repoPath);
  return serialize(realDir(top), async () => {
    const act = typeof getActivity === 'function' ? await getActivity() : { liveSessions, activeRuns };
    const checkout = switchCheckout(top);
    const blocker = await switchBlocker(top, act, checkout);
    if (blocker) throw Object.assign(fail(blocker.message, blocker.code), { blocker });
    const cur = await checkout;
    if (!preview && !cur.detached && cur.branch === want) return { ok: true, branch: want, from: cur.branch, unchanged: true };
    const validName = want !== 'HEAD' && !want.startsWith('-') && await git(top, ['check-ref-format', `refs/heads/${want}`], { timeout: 3000 }).then(() => true, () => false);
    if (!validName) throw fail(tr('브랜치를 찾을 수 없어요: {branch}', { branch: want }), 'NO_BRANCH');
    const remote = `origin/${want}`;
    const remoteRef = `refs/remotes/${remote}`;
    const isLocal = !preview && Boolean(await commitOf(top, `refs/heads/${want}`));
    const remoteCommit = isLocal ? '' : await commitOf(top, remoteRef);
    const isRemote = Boolean(remoteCommit);
    if (preview && !isRemote) throw fail(tr('원격 브랜치를 찾을 수 없어요 ({branch}). 목록을 새로고침해 주세요', { branch: remote }), 'NO_BRANCH');
    if (!isLocal && !isRemote) throw fail(tr('브랜치를 찾을 수 없어요: {branch}', { branch: want }), 'NO_BRANCH');
    if (preview && cur.detached && remoteCommit === await commitOf(top, 'HEAD')) {
      return { ok: true, preview: cur.preview?.branch || remote, unchanged: true };
    }
    if (isLocal) {
      const at = (await checkedOutBranches(top)).get(want);
      if (at && !sameDir(realDir(at), realDir(top))) {
        throw fail(tr('이 브랜치는 다른 폴더({path})에서 쓰고 있어서 여기로 가져올 수 없어요', { path: shortHome(at) }), 'IN_USE');
      }
    }
    try {
      if (preview) {
        // The full ref is recorded in HEAD's reflog and resolves independently of the busy local branch.
        await git(top, ['-c', 'core.logAllRefUpdates=true', 'switch', '--no-overwrite-ignore', '--detach', remoteRef], { timeout: 30000 });
      } else {
        const args = ['switch'];
        if (cur.preview) args.push('--no-overwrite-ignore');
        args.push(...(isLocal ? ['--no-guess', want] : ['--track', remote]));
        await git(top, args, { timeout: 30000 });
      }
    } catch (e) {
      if (preview) throw fail(tr('원격 버전을 열지 못했어요 ({msg})', { msg: gitErr(e) }), 'SWITCH_FAILED');
      throw fail(tr('브랜치를 바꾸지 못했어요: {msg}', { msg: gitErr(e) }), 'SWITCH_FAILED');
    }
    headCache.delete(realDir(top));
    mergedPrCache.delete(realDir(top));
    if (preview) return { ok: true, preview: remote };
    const now = await currentBranch(top);
    if (now.detached || now.branch !== want) throw fail(tr('브랜치를 바꾸지 못했어요: {msg}', { msg: now.branch || 'HEAD' }), 'SWITCH_FAILED');
    return { ok: true, branch: want, from: cur.branch, created: isRemote };
  });
}

function gitDiffBinary(cwd) {
  const pre = ['-c', 'core.quotePath=false', ...(IS_WIN ? ['-c', 'core.longpaths=true'] : [])];
  return new Promise((resolve, reject) => {
    execFile('git', [...pre, 'diff', '--binary', 'HEAD'], {
      cwd, timeout: 20000, maxBuffer: 32 << 20, encoding: 'buffer', windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

function gitApplyPatch(cwd, patchBuf) {
  const pre = ['-c', 'core.quotePath=false', ...(IS_WIN ? ['-c', 'core.longpaths=true'] : [])];
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...pre, 'apply', '--whitespace=nowarn'], {
      cwd, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* noop */ } reject(new Error('git apply timed out')); }, 20000);
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(Object.assign(new Error(stderr || `git apply exited ${code}`), { stderr }));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(patchBuf);
  });
}

const GIT_OP_MARKERS = ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START', 'rebase-merge', 'rebase-apply'];
function hasGitOperationInProgress(repoPath) {
  try {
    const gd = gitDir(repoPath);
    return GIT_OP_MARKERS.some((m) => fs.existsSync(path.join(gd, m)));
  } catch { return false; }
}

function parsePorcelainSummary(out) {
  let tracked = 0, untracked = 0, conflicts = false;
  if (!out) return { total: 0, tracked: 0, untracked: 0, conflicts: false };
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    const x = rec[0], y = rec[1];
    if (x === '?' && y === '?') {
      untracked++;
    } else {
      tracked++;
      if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) conflicts = true;
      if ((x === 'R' || x === 'C' || y === 'R' || y === 'C') && i + 1 < parts.length) i++;
    }
  }
  return { total: tracked + untracked, tracked, untracked, conflicts };
}

const sha256Buf = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('error', reject);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Create a new work area to split an existing original-folder session into (#137 phase 3).
 * Refuses to move changes during an in-progress merge/rebase/conflict or while another AI is active in the original
 * folder. Applies changes to the new work area, runs `beforeCleanup` (e.g. `moveSession`) while the original folder is
 * still untouched (rolling back the new work area on any failure), and only cleans moved files in the original folder
 * after re-verifying their exact diff/file hashes so concurrent edits are never lost.
 */
export async function prepareSplitWorkspace({
  cwd, name = '', prefix, base = 'current', copySettings = true,
  moveChanges = true, liveSessions = [], activeRuns = [], beforeCleanup = null,
} = {}) {
  const info = await repoOf(cwd);
  if (!info) throw fail(tr('Git 저장소가 아니라서 새 작업 공간을 만들 수 없어요'), 'NOT_GIT');
  if (info.workspace) throw fail(tr('이미 독립 작업 공간에서 작업 중인 대화예요'), 'ALREADY_WORKSPACE');
  const why = ineligible(info.project);
  if (why) throw fail(why, 'NOT_ELIGIBLE');

  const statusOut = await git(info.top, ['status', '--porcelain=v1', '--untracked-files=all', '-z'], { timeout: 6000 });
  const summary = parsePorcelainSummary(statusOut);
  const willMove = Boolean(moveChanges && summary.total > 0);
  if (willMove) {
    if (hasGitOperationInProgress(info.top) || summary.conflicts) {
      throw fail(tr('병합·리베이스 또는 충돌 해결이 진행 중이라 변경 파일을 옮길 수 없어요. 먼저 마무리하거나 변경 없이 분리해주세요'), 'GIT_IN_PROGRESS');
    }
    if (collectRunningInOriginal(info.top, liveSessions, activeRuns).length > 0) {
      throw fail(tr('원래 폴더에서 다른 AI가 작업 중이라 변경 파일을 옮길 수 없어요. 변경 없이 분리해주세요'), 'BUSY_ORIGINAL');
    }
  }

  let patchBuf = Buffer.alloc(0);
  let patchHash = '';
  let startHead = null;
  let untracked = [];
  if (willMove) {
    startHead = await commitOf(info.top, 'HEAD');
    patchBuf = await gitDiffBinary(info.top);
    patchHash = sha256Buf(patchBuf);
    const utOut = await git(info.top, ['ls-files', '--others', '--exclude-standard', '-z'], { timeout: 6000 });
    untracked = utOut.split('\0').filter(Boolean);
  }

  // Moving uncommitted changes requires starting from the exact same HEAD commit so the patch applies cleanly.
  const effectiveBase = willMove ? 'current' : (base === 'default' ? 'default' : 'current');
  const created = await createWorkspace({
    cwd, name, prefix, base: effectiveBase, copySettings,
  });

  const rollbackNew = async () => {
    try {
      const nm = path.join(created.rawPath, 'node_modules');
      if (fs.lstatSync(nm).isSymbolicLink()) unlinkLink(nm);
    } catch { /* no link */ }
    await git(info.project, ['worktree', 'remove', '--force', created.rawPath], { timeout: 20000 }).catch(() => {});
    await git(info.project, ['branch', '-D', '--', created.branch], { timeout: 10000 }).catch(() => {});
    db.prepare('DELETE FROM worktrees WHERE path = ?').run(created.rawPath);
    cache = null;
    headCache.delete(created.rawPath);
    await fsp.rmdir(path.dirname(created.rawPath)).catch(() => {});
  };

  const copiedUntracked = []; // { rel, size, hash }
  if (willMove) {
    try {
      if (patchBuf.length > 0) await gitApplyPatch(created.rawPath, patchBuf);
      const realSrcRoot = realDir(info.top);
      const realDestRoot = realDir(created.rawPath);
      for (const rel of untracked) {
        const src = path.join(info.top, rel);
        const dst = path.join(created.rawPath, rel);
        const st = fs.lstatSync(src);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        if (!isInside(realDir(src), realSrcRoot) || !isInside(realDir(path.dirname(dst)), realDestRoot)) continue;
        await fsp.mkdir(path.dirname(dst), { recursive: true });
        await fsp.copyFile(src, dst);
        const dstSt = fs.lstatSync(dst);
        copiedUntracked.push({ rel, size: dstSt.size, hash: await sha256File(dst) });
      }
    } catch (e) {
      await rollbackNew();
      throw fail(tr('변경 파일을 새 작업 공간으로 옮기지 못했어요: {msg}', { msg: gitErr(e) }), 'TRANSFER_FAILED');
    }
  }

  // Run caller's commit step (e.g. `moveSession`) BEFORE mutating the original folder: if it fails, roll back the
  // new work area cleanly so the original folder and session stay completely untouched.
  if (beforeCleanup) {
    try {
      await beforeCleanup(created);
    } catch (e) {
      await rollbackNew();
      throw e;
    }
  }

  if (!willMove) {
    return { workspace: created, movedChanges: false, movedFilesCount: 0, keptInOriginalCount: 0, originalCleaned: true };
  }

  let movedFilesCount = 0;
  let keptInOriginalCount = 0;

  // Re-verify original folder still matches the exact copied snapshot before reverting anything.
  // Once `beforeCleanup` has committed the session move, cleanup errors must warn rather than fail the split.
  if (patchBuf.length > 0) {
    let stillMatches = false;
    try {
      if (!hasGitOperationInProgress(info.top)) {
        const curHead = await commitOf(info.top, 'HEAD');
        const curPatch = await gitDiffBinary(info.top);
        stillMatches = Boolean(startHead) && curHead === startHead && sha256Buf(curPatch) === patchHash;
      }
    } catch { stillMatches = false; }
    if (stillMatches) {
      try {
        await git(info.top, ['reset', '--hard', 'HEAD'], { timeout: 15000 });
        movedFilesCount += summary.tracked;
      } catch {
        keptInOriginalCount += summary.tracked;
        created.warnings.push(tr('원래 폴더를 정리하지 못해 추적 파일 변경이 두 곳에 남아 있어요'));
      }
    } else {
      keptInOriginalCount += summary.tracked;
      created.warnings.push(tr('분리 도중 원래 폴더가 바뀌어 추적 파일 변경은 원래 폴더에 그대로 남겨두었어요'));
    }
  }
  for (const { rel, size, hash } of copiedUntracked) {
    const src = path.join(info.top, rel);
    try {
      const st = fs.lstatSync(src);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      if (st.size !== size || (await sha256File(src)) !== hash) {
        keptInOriginalCount++;
        created.warnings.push(tr('분리 도중 원래 폴더에서 바뀐 파일({file})은 지우지 않고 남겨두었어요', { file: rel }));
        continue;
      }
      await fsp.unlink(src);
      movedFilesCount++;
      let dir = path.dirname(src);
      while (dir !== info.top && isInside(dir, info.top)) {
        try { await fsp.rmdir(dir); dir = path.dirname(dir); } catch { break; }
      }
    } catch (e) {
      if (e?.code === 'ENOENT') {
        movedFilesCount++;
      } else {
        keptInOriginalCount++;
        created.warnings.push(tr('원래 폴더에서 파일({file})을 정리하지 못해 두 곳에 남아 있어요', { file: rel }));
      }
    }
  }
  headCache.delete(info.top);
  const movedChanges = (movedFilesCount + keptInOriginalCount) > 0;
  return {
    workspace: created,
    movedChanges,
    movedFilesCount,
    keptInOriginalCount,
    originalCleaned: keptInOriginalCount === 0,
  };
}
