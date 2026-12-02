// Session trash: deleting from Baton *moves* the session's files into data/trash so it can be restored.
// Items older than TRASH_DAYS are purged for good.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, HOME, DAY } from './util.js';
import { db } from './store.js';
import { tr } from './i18n.js';
import { isOpencodeDbRef, changeOpencodeArchive } from './sources/opencode.js';

const TRASH_DIR = path.join(DATA_DIR, 'trash');
const TRASH_DAYS = 30;

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function realAncestor(p) {
  const abs = path.resolve(p);
  let cur = abs;
  const tail = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  return path.join(fs.realpathSync.native(cur), ...tail);
}

function safeTrashDir(dir) {
  if (!dir || typeof dir !== 'string' || !path.isAbsolute(dir)) return null;
  if (dir.split(/[\\/]/).includes('..')) return null;
  const trashRoot = realAncestor(TRASH_DIR);
  const target = realAncestor(dir);
  return isInside(target, trashRoot) ? target : null;
}

db.exec(`CREATE TABLE IF NOT EXISTS trash (
  key TEXT PRIMARY KEY, tool TEXT NOT NULL, id TEXT NOT NULL, title TEXT, project TEXT,
  deleted_at INTEGER NOT NULL, dir TEXT NOT NULL, files TEXT NOT NULL
)`);

export function trashedKeys() {
  return new Set(db.prepare('SELECT key FROM trash').all().map((r) => r.key));
}

/** Every file/dir that belongs to a session. */
function sessionFiles(s) {
  const out = [];
  const add = (p) => { if (p && fs.existsSync(p)) out.push(p); };
  add(s.file);
  if (s.tool === 'claude') add(s.file.replace(/\.jsonl$/, '')); // subagent transcripts live in <id>/
  if (s.tool === 'opencode') return out; // a row in opencode.db: archived in place (trashSession), no files to move
  if (s.tool === 'cursor') { out.length = 0; add(path.dirname(s.file)); } // whole chat folder
  if (s.tool === 'agy') {
    add(`${s.file}-wal`); add(`${s.file}-shm`);
    const brainRoot = path.join(HOME, '.gemini', 'antigravity-cli', 'brain');
    if (s.id && !/[\\/]/.test(s.id) && s.id !== '.' && s.id !== '..') {
      const brainDir = path.join(brainRoot, s.id);
      if (isInside(realAncestor(brainDir), realAncestor(brainRoot))) add(brainDir);
    }
  }
  return out;
}

async function move(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try { await fsp.rename(from, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    await fsp.cp(from, to, { recursive: true });
    await fsp.rm(from, { recursive: true, force: true });
  }
}

export async function trashSession(s) {
  if (trashedKeys().has(s.key)) return;
  const dbSession = s.tool === 'opencode' && isOpencodeDbRef(s.file);
  const files = sessionFiles(s);
  if (!files.length && !dbSession) throw new Error(tr('세션 파일을 찾을 수 없어요'));
  const dir = path.join(TRASH_DIR, `${Date.now()}-${s.tool}-${s.id}`.replace(/[^\w.-]/g, '_'));
  const moved = [];
  let archive;
  try {
    if (dbSession) archive = { kind: 'opencode-db', id: s.id, previous: changeOpencodeArchive(s.id, Date.now()) };
    for (const [i, f] of files.entries()) {
      const to = path.join(dir, `${i}-${path.basename(f)}`);
      await move(f, to);
      moved.push({ from: f, to });
    }
    db.prepare(`INSERT OR REPLACE INTO trash (key, tool, id, title, project, deleted_at, dir, files) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(s.key, s.tool, s.id, s.title || null, s.project || null, Date.now(), dir, JSON.stringify([...moved, ...(archive ? [archive] : [])]));
  } catch (e) {
    for (const { from, to } of moved.reverse()) await move(to, from);
    if (archive) changeOpencodeArchive(archive.id, archive.previous);
    throw e;
  }
}

export async function restoreSession(key) {
  const r = db.prepare('SELECT * FROM trash WHERE key = ?').get(key);
  if (!r) throw new Error(tr('휴지통에 없어요'));
  const entries = JSON.parse(r.files);
  // Never discard the backup when the CLI recreated a file at its old location.
  // Check the entire restore before moving anything, including companion folders.
  for (const { kind, from, to } of entries) {
    if (kind === 'opencode-db') continue;
    if (fs.existsSync(from)) throw Object.assign(new Error(tr('복원할 위치에 파일이 이미 있어요. 휴지통 원본은 보관했어요: {path}', { path: from })), { code: 'RESTORE_CONFLICT' });
    if (!fs.existsSync(to)) throw Object.assign(new Error(tr('복원할 백업 파일이 없어요. 휴지통 기록은 보관했어요: {path}', { path: to })), { code: 'RESTORE_MISSING' });
  }
  const moved = [], archives = [];
  try {
    for (const entry of entries) {
      if (entry.kind === 'opencode-db') {
        archives.push({ id: entry.id, previous: changeOpencodeArchive(entry.id, entry.previous) });
      } else { await move(entry.to, entry.from); moved.push(entry); }
    }
    db.prepare('DELETE FROM trash WHERE key = ?').run(key);
  } catch (e) {
    for (const { from, to } of moved.reverse()) await move(from, to);
    for (const archive of archives.reverse()) changeOpencodeArchive(archive.id, archive.previous);
    throw e;
  }
  // Only empty container directories remain. A cleanup failure must not hide a restored session.
  const safeDir = safeTrashDir(r.dir);
  if (safeDir) await fsp.rm(safeDir, { recursive: true, force: true }).catch(() => {});
}

export function listTrash() {
  return db.prepare('SELECT key, tool, id, title, project, deleted_at FROM trash ORDER BY deleted_at DESC').all()
    .map((r) => ({ key: r.key, tool: r.tool, id: r.id, title: r.title, project: r.project, deletedAt: r.deleted_at }));
}

export async function emptyTrash(olderThanMs = 0) {
  const cutoff = Date.now() - olderThanMs;
  const rows = db.prepare('SELECT key, dir, files FROM trash WHERE deleted_at <= ? ORDER BY deleted_at ASC').all(cutoff);
  let removed = 0;
  for (const r of rows) {
    const safeDir = safeTrashDir(r.dir);
    let purgedOpencode = false;
    for (const entry of JSON.parse(r.files)) {
      if (entry.kind === 'opencode-db') {
        changeOpencodeArchive(entry.id, null, true);
        purgedOpencode = true;
      }
    }
    if (safeDir) {
      await fsp.rm(safeDir, { recursive: true, force: true });
    } else {
      console.warn(`[trash] skipping file delete outside ${TRASH_DIR}: ${r.dir}`);
    }
    db.prepare('DELETE FROM trash WHERE key = ?').run(r.key);
    if (safeDir || purgedOpencode) removed++;
  }
  return removed;
}

export function startTrashPurge() {
  const run = () => emptyTrash(TRASH_DAYS * DAY).catch(() => {});
  run();
  setInterval(run, DAY / 4).unref();
}

/** Sessions that look like throwaway: automated runs, test folders, one-line "hi" chats. */
export function cleanupReason(s) {
  if (s.pinned || s.live) return null;
  const first = String(s.firstPrompt || '').trim();
  const last = String(s.lastPrompt || '').trim();
  // "small" = barely any conversation happened (a real working session is far bigger)
  const small = s.tool === 'agy' ? (s.steps || 0) <= 8 : (s.size || 0) < 60_000;
  if (s.automated) return '자동 실행';
  if (/\/(tmp|tmp_|temp|scratch)(\/|$)|baton-test/.test(s.cwd || '')) return '테스트 폴더';
  if (!small) return null;
  if (!first && !last) return '빈 대화';
  if ((!last || last === first) && first.length <= 24) return '짧은 한마디';
  if (/^(say exactly|reply with just|reply only|test|테스트)\b/i.test(first) && first.length < 80) return '테스트 메시지';
  return null;
}
