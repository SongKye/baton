// Separate work areas for one project (#137): a git worktree (its own folder and its own branch) per task, so several
// AIs can change the same repository at the same time without touching each other's files. Every CLI already runs in
// the folder Baton gives it, so a work area is just a different folder for the session.
//
// Baton records each work area it creates (folder -> project, branch, start point) and groups its sessions, shared
// memory and dev servers under the original project. Only work areas Baton created are grouped: worktrees made by
// hand or by a CLI (Claude Code's .claude/worktrees) stay exactly as they were.
//
// What this module guards against:
//  - `git worktree add -b x <dir> origin/main` makes origin/main the new branch's upstream; a later plain `git push`
//    then suggests `git push origin HEAD:main`. Branches are created with --no-track, and the AI is told to push its
//    own branch (`git push -u origin baton/<name>`).
//  - A work area whose folder is gone must never fall back to the original folder (that would edit the original
//    checkout): chats, scheduled messages and handoffs from it stop with an error, and the chat stays readable.
//  - Git-ignored files (.env, node_modules) are not in a new worktree. `.env*` files (or what `.worktreeinclude`
//    lists) are copied only when the user leaves that option on, and only while git still ignores them in the new
//    folder: a copy git would commit is removed again.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { db } from './store.js';
import { HOME, oneLine, shortHome } from './util.js';
import { isInside, IS_WIN } from './platform.js';
import { projectRoot } from './projects.js';
import { tr } from './i18n.js';

const execFileP = promisify(execFile);

db.exec(`CREATE TABLE IF NOT EXISTS worktrees (
  path TEXT PRIMARY KEY,   -- the work area's folder (real path)
  repo TEXT NOT NULL,      -- the project it belongs to: its sessions, shared memory and dev servers are grouped there
  branch TEXT NOT NULL,    -- its own branch (baton/<name>)
  name TEXT,               -- what the user called the task
  base TEXT,               -- where it started (origin/main, main, the current branch…)
  base_sha TEXT,
  created INTEGER NOT NULL
)`);

let cache = null;
function rows() {
  if (!cache) cache = db.prepare('SELECT * FROM worktrees ORDER BY created').all();
  return cache;
}
/** Test hook: forget the cached rows after editing the table directly. */
export function reloadWorkspaces() { cache = null; }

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

/** Project a folder belongs to: the original project for a Baton work area, else the usual project root. */
export function projectOf(cwd) {
  const w = workspaceFor(cwd);
  return w ? w.repo : projectRoot(cwd);
}

/** For a project root (or any folder): the project it is grouped under. */
export function groupOf(root) {
  if (!root) return root;
  const w = workspaceFor(root);
  return w ? w.repo : root;
}

/** Folders of all work areas (Cursor names its session folders by a hash of the path and needs to know them). */
export function workspacePaths() {
  return rows().map((w) => w.path);
}

export function workspacesOf(repo) {
  return rows().filter((w) => sameDir(w.repo, repo));
}

export function hasWorkspaces(repo) {
  return Boolean(repo) && rows().some((w) => sameDir(w.repo, repo));
}

/** What the UI shows for a session's folder: null outside a work area. */
export function workspaceView(cwd) {
  const w = workspaceFor(cwd);
  if (!w) return null;
  const gone = isGone(w);
  // The folder may have been switched to another branch (an IDE, a terminal, the AI itself): show what is really there.
  const current = gone ? null : headBranch(w.path);
  return { name: w.name || w.branch, branch: w.branch, current, moved: Boolean(current && current !== w.branch), path: shortHome(w.path), repo: w.repo, base: w.base || null, gone };
}

/**
 * The branch checked out in a worktree, read from its HEAD file (no git process: this runs for every listed session).
 * A detached HEAD gives the short commit id; unreadable gives null.
 */
const headCache = new Map(); // path -> { file, mtime, value }
export function headBranch(wtPath) {
  try {
    let c = headCache.get(wtPath);
    if (!c) {
      const dotgit = path.join(wtPath, '.git');
      let gitdir = dotgit;
      if (fs.statSync(dotgit).isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotgit, 'utf8'));
        if (m) gitdir = path.resolve(wtPath, m[1].trim());
      }
      c = { file: path.join(gitdir, 'HEAD'), mtime: -1, value: null };
      headCache.set(wtPath, c);
    }
    const mtime = fs.statSync(c.file).mtimeMs; // a checkout rewrites HEAD: re-read only then
    if (mtime !== c.mtime) {
      const head = fs.readFileSync(c.file, 'utf8').trim();
      c.value = head.startsWith('ref: refs/heads/') ? head.slice('ref: refs/heads/'.length) : (/^[0-9a-f]{7,}$/.test(head) ? head.slice(0, 7) : null);
      c.mtime = mtime;
    }
    return c.value;
  } catch {
    headCache.delete(wtPath);
    return null;
  }
}

/** Throws (code WORKSPACE_GONE) when `cwd` is in a work area whose folder is gone; returns the work area otherwise. */
export function assertWorkspaceUsable(cwd) {
  const w = workspaceFor(cwd);
  if (w && isGone(w)) {
    const e = new Error(tr('작업 공간({branch})이 정리되어 이 대화는 더 이어갈 수 없어요. 원래 프로젝트에서 새 세션을 시작해주세요', { branch: w.branch }));
    e.code = 'WORKSPACE_GONE';
    throw e;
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
  return s?.project || fallback;
}

// ---------------------------------------------------------------- git
async function git(cwd, args, { timeout = 15000 } = {}) {
  const pre = ['-c', 'core.quotePath=false', ...(IS_WIN ? ['-c', 'core.longpaths=true'] : [])];
  const { stdout } = await execFileP('git', [...pre, ...args], {
    cwd, timeout, maxBuffer: 16 << 20, windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, // never wait for a password prompt nobody can answer
  });
  return stdout;
}
const gitErr = (e) => oneLine(String(e?.stderr || e?.message || e).replace(/^fatal:\s*/gim, '')).slice(0, 240);
const fail = (msg, code) => Object.assign(new Error(msg), { code });

/** The git checkout containing `cwd` and the project it is grouped under. */
async function repoOf(cwd) {
  let top;
  try { top = (await git(cwd, ['rev-parse', '--show-toplevel'], { timeout: 5000 })).trim(); } catch { return null; }
  if (!top) return null;
  top = realDir(path.resolve(top));
  const workspace = workspaceFor(top);
  return { top, project: workspace ? workspace.repo : top, workspace };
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
/** Does `rel` exist (tracked) in commit `sha`? */
async function hasPath(top, sha, rel) {
  if (!sha) return false;
  try { await git(top, ['cat-file', '-e', `${sha}:${rel}`], { timeout: 5000 }); return true; } catch { return false; }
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
// projectRoot() folds folders with these names into their parent: a work area may not be called that
const RESERVED = /^(assets-src|assets|concept|scratchpad|node_modules|dist|build)$/;
const notReserved = (s) => (RESERVED.test(s) ? `${s}-work` : s);
/** Name -> slug; with no name, an English first message; else task-MMDD (the display name keeps the user's words). */
export function baseSlug(name, prompt) {
  const fromName = slugify(name);
  if (fromName.length >= 2) return notReserved(fromName);
  const p = oneLine(String(prompt || '')).slice(0, 160);
  if (!String(name || '').trim() && allLatin(p)) {
    const fromPrompt = slugify(p.split(/\s+/).slice(0, 5).join(' '));
    if (fromPrompt.length >= 3) return notReserved(fromPrompt);
  }
  const d = new Date();
  return `task-${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

/** First free baton/<slug>[-n]: no local or remote branch and no folder by that name. */
async function pickName(top, project, container, slug) {
  const refs = (await git(top, ['for-each-ref', '--format=%(refname)', 'refs/heads/baton/', 'refs/remotes/'], { timeout: 8000 }).catch(() => ''))
    .split('\n').filter(Boolean).map((r) => r.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\/[^/]+\//, ''));
  const taken = new Set(refs);
  for (let n = 1; n <= 99; n++) {
    const s = n === 1 ? slug : `${slug}-${n}`;
    const branch = `baton/${s}`;
    const dir = path.join(container, s);
    if (taken.has(branch) || fs.existsSync(dir) || rows().some((w) => (w.branch === branch && sameDir(w.repo, project)) || sameDir(w.path, dir))) continue;
    return { slug: s, branch, dir };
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

// ---------------------------------------------------------------- inspect / create
/**
 * What the new-chat screen needs for a folder: can a work area be made here, where would it start, which settings
 * files would be copied, and which sessions are working in this same folder right now. Reads only; no fetch.
 * `liveSessions`: decorated sessions (the caller filters nothing; this keeps the ones running in this checkout).
 */
export async function inspectFolder(cwd, { liveSessions = [] } = {}) {
  const info = await repoOf(cwd);
  if (!info) return { git: false };
  const why = ineligible(info.project);
  if (why) return { git: true, eligible: false, reason: why };
  const settingsSrc = info.workspace && fs.existsSync(info.project) ? info.project : info.top;
  const [cur, d, settings] = await Promise.all([currentBranch(info.top), defaultBase(info.top), ignoredSettings(settingsSrc)]);
  // No fetch here: compare with what was last fetched. Local commits not pushed yet make the two start points differ.
  const [headSha, baseSha] = await Promise.all([commitOf(info.top, 'HEAD'), commitOf(info.top, defaultRef(d))]);
  const sub = subdirOf(info.top, cwd);
  const [subInBase, subInCurrent] = sub ? await Promise.all([hasPath(info.top, baseSha, sub), hasPath(info.top, headSha, sub)]) : [true, true];
  const busy = liveSessions
    .filter((s) => s.live && s.cwd && isInside(realDir(s.cwd), info.top))
    .slice(0, 5)
    .map((s) => ({ tool: s.tool, id: s.id, title: s.title || '', running: Boolean(s.running) }));
  return {
    git: true,
    eligible: true,
    project: shortHome(info.project),
    current: { ...cur, sameAsBase: Boolean(headSha && headSha === baseSha) },
    base: { label: baseLabel(d) || cur.branch, remote: Boolean(d?.remote) },
    // the picked sub-folder (monorepo package): does it exist at each start point? (it must, or creation stops)
    subdir: sub ? { path: sub, inBase: subInBase, inCurrent: subInCurrent } : null,
    workspace: info.workspace ? workspaceView(info.top) : null,
    settings: settings.files,
    include: settings.include,
    busy,
  };
}

/**
 * Make a work area for the project containing `cwd`: <project parent>/<project>-worktrees/<slug> on a new branch
 * baton/<slug> (no upstream), started from the default branch (fetched first, best effort) or from the current branch.
 * Throws on any failure: the caller must not fall back to the original folder.
 */
export async function createWorkspace({ cwd, name = '', prompt = '', base = 'default', copySettings: copy = true } = {}) {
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
    const pick = await pickName(top, project, container, baseSlug(name, prompt));
    await fsp.mkdir(container, { recursive: true });
    try {
      // a commit id as the start point never sets an upstream; --no-track says so explicitly as well
      await git(top, ['worktree', 'add', '--no-track', '-b', pick.branch, pick.dir, sha], { timeout: 180000 });
    } catch (e) {
      throw fail(tr('작업 공간을 만들지 못했어요: {msg}', { msg: gitErr(e) }), 'CREATE_FAILED');
    }
    const real = realDir(pick.dir);
    const display = String(name || '').trim().slice(0, 60) || oneLine(String(prompt || '')).slice(0, 40) || pick.slug;
    db.prepare('INSERT OR REPLACE INTO worktrees (path, repo, branch, name, base, base_sha, created) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(real, project, pick.branch, display, label, sha, Date.now());
    cache = null;

    const settingsSrc = info.workspace && fs.existsSync(project) ? project : top;
    const settings = await ignoredSettings(settingsSrc).catch(() => ({ files: [] }));
    let copied = [];
    if (copy && settings.files.length) {
      const r = await copySettings(settingsSrc, real, settings.files);
      copied = r.copied;
      warnings.push(...r.warnings);
    }
    const skipped = settings.files.filter((f) => !copied.includes(f));
    // keep the sub-folder the user picked (a package in a monorepo; checked above to exist at the start point)
    const runCwd = sub && fs.existsSync(path.join(real, sub)) ? path.join(real, sub) : real;
    return { ...workspaceView(real), cwd: runCwd, rawPath: real, copied, skipped, warnings };
  });
}

/**
 * Told to the AI on the first turn of a new session in a work area (appended after the user's message, like the
 * shared-memory block, and hidden from the chat by cleanPrompt()).
 */
export function workspaceNote(cwd, { copied = [], skipped = [] } = {}) {
  const w = workspaceFor(cwd);
  if (!w) return '';
  const code = (s) => `\`${s}\``;
  const lines = [
    '<baton-workspace>',
    `You are in a separate work area Baton made for this task: folder ${code(w.path)}, branch ${code(w.branch)}${w.base ? ` (started from ${w.base})` : ''}. Other AI sessions may be changing this project in other folders at the same time, so keep your work here:`,
    `- Stay on ${code(w.branch)}: do not check out or switch to another branch, and do not edit files in the original project folder ${code(w.repo)}.`,
    `- Push only this branch. The first push: ${code(`git push -u origin ${w.branch}`)}. Never push to the default branch.`,
    '- Git-ignored files (.env, node_modules, build output) are not here unless listed as copied below. If dependencies are missing, ask the user before installing them.',
    '- A dev server from another work area may already use a port: do not reuse or stop it, start yours on a free port.',
  ];
  if (copied.length) lines.push(`- Copied from the original folder: ${copied.map(code).join(', ')}.`);
  if (skipped.length) lines.push(`- Only in the original folder (not copied; ask the user before copying secrets): ${skipped.map(code).join(', ')}.`);
  lines.push('</baton-workspace>');
  return lines.join('\n');
}
