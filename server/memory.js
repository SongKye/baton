// Shared project memory across AI CLIs in Baton.
//
// 3-Speed lifecycle (Baton chat runs only):
//   L0 (instant, 0 tokens): record turn activity + AskUserQuestion choices from run.events,
//       update .baton/sessions/<tool>-<id8>.md in neutral reference mode.
//   L1 (debounced, lightweight AI oneShot): incrementally extract durable decisions, feedback,
//       gotchas, state and references as JSON add/update/remove, serialized per project.
//   L2 (periodic Auto-Dream consolidation): merge duplicates, prune completed state, resolve
//       contradictions and relative dates while keeping user-pinned items untouched.
//
// Tiers (#140): rule = pinned items (user-approved, protected). active = everything Baton injects by
//   default. archived = still true but no longer needed day-to-day: never injected by default, only
//   found by Smart Recall on a strong match, hidden from .baton/memory.md. Archiving never bumps
//   `seq`, so running sessions are not told the item was revoked. After every extraction, the code
//   (not the AI) keeps active knowledge <= ACTIVE_HARD_CAP and state <= STATE_CAP by archiving.
//
// 3-Layer progressive disclosure on read:
//   Layer 1: tight <=4,000-char trailing <baton-memory> block (full on turn 1, delta-only after
//            so prompt caches stay intact, plus <1ms Korean+English BM25 smart recall).
//   Layer 2: <project>/.baton/memory.md index + .baton/memory/<topic>.md files on disk.
//   Layer 3: <project>/.baton/sessions/<tool>-<id8>.md reference logs readable by any CLI.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { db, getKV, setKV, getSettings, getProjectMeta } from './store.js';
import { projectRoot, gitInfo } from './projects.js';
import { findSession, readMessages, forceRefresh } from './indexer.js';
import { oneShot } from './runner.js';
import { buildHandoffNote, claudeMemory, filesTouched } from './handoff.js';
import { claudeProvider, codexProvider } from './providers.js';
import { listPortsCached } from './ports.js';
import { prettyCmd } from './servers.js';
import { allLimits } from './limits.js';
import { TOOLS, TOOL_IDS, binFor } from './tools.js';
import { HOME, ROOT, clip, oneLine, shortHome, cleanPrompt } from './util.js';
import { workspaceFor, isGone, groupOf, hasWorkspaces } from './worktrees.js';
import { tr, lang } from './i18n.js';

// ---------- schema ----------
db.exec(`
CREATE TABLE IF NOT EXISTS project_memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  tags TEXT,
  source_key TEXT,
  branch TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0,
  removed_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_pm_proj_seq ON project_memory(project, seq);
CREATE INDEX IF NOT EXISTS idx_pm_proj_active ON project_memory(project, removed, pinned, updated);

CREATE TABLE IF NOT EXISTS project_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  key TEXT NOT NULL,
  tool TEXT NOT NULL,
  branch TEXT,
  ts INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  line TEXT NOT NULL,
  detail TEXT,
  files TEXT
);
CREATE INDEX IF NOT EXISTS idx_pa_proj_seq ON project_activity(project, seq);

CREATE TABLE IF NOT EXISTS project_memory_state (
  project TEXT PRIMARY KEY,
  seq INTEGER NOT NULL DEFAULT 0,
  extractions_since_dream INTEGER NOT NULL DEFAULT 0,
  last_dream_at INTEGER,
  pending_turn_seq INTEGER NOT NULL DEFAULT 0,
  extracted_turn_seq INTEGER NOT NULL DEFAULT 0
);
`);

const q = (sql) => db.prepare(sql);

// tier: 'active' | 'archived' (rule tier = pinned). Added in #140; existing rows default to active.
{
  const cols = new Set(q('PRAGMA table_info(project_memory)').all().map((c) => c.name));
  if (!cols.has('tier')) db.exec("ALTER TABLE project_memory ADD COLUMN tier TEXT NOT NULL DEFAULT 'active'");
  if (!cols.has('archived_at')) db.exec('ALTER TABLE project_memory ADD COLUMN archived_at INTEGER');
}

// Older standalone runs of scripts/memory-check.mjs wrote fixture projects into the real baton.db.
// Drop those rows once their throwaway folders are gone.
for (const { project } of q(`SELECT project FROM project_memory WHERE project LIKE '%baton-mem-test-%'
  UNION SELECT project FROM project_activity WHERE project LIKE '%baton-mem-test-%'
  UNION SELECT project FROM project_memory_state WHERE project LIKE '%baton-mem-test-%'`).all()) {
  if (fs.existsSync(project)) continue;
  for (const t of ['project_memory', 'project_activity', 'project_memory_state']) q(`DELETE FROM ${t} WHERE project = ?`).run(project);
}

const ACTIVE = "removed = 0 AND tier = 'active'";
const VALID_KINDS = new Set(['decision', 'feedback', 'state', 'gotcha', 'reference']);
const KIND_ALIASES = { convention: 'feedback', preference: 'feedback', rule: 'feedback', caution: 'gotcha', warning: 'gotcha', bug: 'gotcha', todo: 'state', progress: 'state', status: 'state', ref: 'reference', link: 'reference' };
const MAX_INLINE_CHARS = 4000;
// One memory item. The prompts ask for <= ITEM_TARGET_CHARS; MAX_ITEM_CHARS is the hard stop (same as manual edits).
const ITEM_TARGET_CHARS = 300;
const MAX_ITEM_CHARS = 400;
const MAX_ACTIVITIES_PER_PROJECT = 60;
// Active knowledge = unpinned, active decision/feedback/gotcha/reference items.
const ACTIVE_TARGET = 25; // Dream aims here and runs early (past the 6h cooldown) once it is exceeded
const ACTIVE_HARD_CAP = 30; // beyond this the code archives the lowest-value items itself
const STATE_CAP = 5;
const STATE_STALE_MS = 14 * 86_400_000; // state not touched for 14 days is archived unless its issue is open
const ARCHIVE_RECALL_MS = 180 * 86_400_000; // archived items older than this are no longer recalled
const MAX_ADDS_PER_EXTRACTION = 2;
// Inline budget shares (all inside MAX_INLINE_CHARS)
const PINNED_BUDGET = 1200;
const FEEDBACK_BUDGET = 1400;
const RECALL_BUDGET = 1100;
const TAIL_RESERVE = 600; // always left for recent activity (incl. not-yet-extracted turns) and running dev servers
// Overflow ranking: recency first (7-day half-life); kind is a mild tie-breaker that mostly protects
// the user's own feedback (worth about 4 extra days). Dream, not this, should decide what is stale.
const KIND_WEIGHT = { feedback: 1.5, decision: 1, gotcha: 1, reference: 0.9 };
const HALF_LIFE_MS = 7 * 86_400_000;
const PORT_TIMEOUT_MS = 250;

const cfg = {
  debounceMs: 10_000,
  dreamExtractions: 12,
  dreamActiveLimit: ACTIVE_TARGET,
  dreamCooldownMs: 6 * 3600_000,
  dreamMinIntervalMs: 30 * 60_000, // over the active limit, Dream may run again after this
  issueStateFn: null, // test hook: async (project, number) => 'open' | 'closed' | null
  oneShotFn: null, // test hook override
  projectRootFn: null, // test hook override when HOME itself lives in os.tmpdir()
};

/** Test hook to tune timings or inject a deterministic oneShot stub. */
export function configureMemory(patch = {}) {
  for (const k of Object.keys(cfg)) {
    if (k in patch) cfg[k] = patch[k];
  }
}

export function normalizeKind(raw) {
  const k = String(raw || '').trim().toLowerCase();
  if (VALID_KINDS.has(k)) return k;
  return KIND_ALIASES[k] || 'decision';
}

const toolLabel = (id) => TOOLS[id]?.name || id || 'CLI';

/** The configured AI helper tool/model for shared memory, falling back to something that works on this setup. */
async function aiTarget(st, toolKey = 'memoryTool', modelKey = 'memoryModel') {
  let tool = st[toolKey];
  if (!binFor(tool)) tool = TOOL_IDS.find((id) => binFor(id)) || tool;
  let model = tool === st[toolKey] ? st[modelKey] : '';
  if (tool === 'claude' && ['haiku', 'sonnet', 'opus'].includes(model)) {
    // on gateways / self-hosted servers an alias like "haiku" may not exist — use the configured model
    const p = await claudeProvider().catch(() => null);
    if (p && (p.kind === 'gateway' || p.kind === 'apikey') && !p.models?.[model]) model = '';
  }
  if (tool === 'codex' && codexProvider().kind === 'custom') model = '';
  return { tool, model };
}
const sourceTool = (sourceKey) => {
  if (!sourceKey || sourceKey === 'user') return 'user';
  return String(sourceKey).split(':')[0] || 'unknown';
};

// ---------- project eligibility ----------
function normDir(p) {
  return path.resolve(String(p)).replace(/[\\/]+$/, '');
}

/** Resolve the project root eligible for shared memory, or null for HOME / workspace containers / worktrees / tmp. */
export function memoryProject(cwd) {
  if (!cwd) return null;
  // Check POSIX temp dirs before path.resolve: on Windows it turns `/tmp/x` into `D:\tmp\x`.
  if (!cfg.projectRootFn && /^\/(?:var\/)?tmp(?:\/|$)/.test(String(cwd))) return null;
  const abs = normDir(cwd);
  if (/[\\/]\.claude[\\/]worktrees(?:[\\/]|$)|[\\/]\.codex(?:[\\/]|$)/.test(abs)) return null;
  // A Baton work area (#137) shares the memory of the project it was made from.
  const area = workspaceFor(abs);
  const root = area ? area.repo : (cfg.projectRootFn || projectRoot)(abs);
  if (!root) return null;
  const nr = normDir(root);
  if (nr === normDir(HOME) || nr === normDir(path.join(HOME, 'workspace'))) return null;
  const wsRoots = getSettings().workspaceRoots || [];
  for (const r of wsRoots) {
    const exp = r.startsWith('~') ? path.join(HOME, r.slice(1)) : r;
    if (nr === normDir(exp)) return null;
  }
  return root;
}

export function isMemoryEnabled(project) {
  if (!project) return false;
  if (getSettings().sharedMemory === false) return false;
  const meta = getProjectMeta(project);
  return !meta?.memory_off;
}

// ---------- secret redaction ----------
const SECRET_PATTERNS = [
  [/\b(sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,})\b/g, '[REDACTED_KEY]'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED_TOKEN]'],
  [/\b(AIza[A-Za-z0-9_-]{20,})\b/g, '[REDACTED_KEY]'],
  [/\b(AKIA[0-9A-Z]{16})\b/g, '[REDACTED_AWS_KEY]'],
  [/\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[REDACTED_SLACK_TOKEN]'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/-]{20,}=*/gi, '$1[REDACTED]'],
  [/((?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY|PASSWORD|PASSWD|AUTH_TOKEN)\s*[:=]\s*["']?)([^\s"'`]{8,})(["']?)/gi, '$1[REDACTED]$3'],
];

export function redactSecrets(text) {
  let s = String(text || '');
  for (const [re, rep] of SECRET_PATTERNS) s = s.replace(re, rep);
  return s;
}

// ---------- monotonic project seq ----------
function ensureState(project) {
  q('INSERT OR IGNORE INTO project_memory_state (project, seq) VALUES (?, 0)').run(project);
  return q('SELECT * FROM project_memory_state WHERE project = ?').get(project);
}

function nextSeq(project) {
  ensureState(project);
  const row = q('UPDATE project_memory_state SET seq = seq + 1 WHERE project = ? RETURNING seq').get(project);
  return row.seq;
}

export function getProjectMemoryState(project) {
  return ensureState(project);
}

// ---------- Korean + English hybrid BM25 smart recall ----------
const KO_PARTICLES = /(?:으로서|으로써|으로부터|에서부터|까지도|에서는|에서도|으로는|으로도|한테서|에게는|에게도|이라도|이나마|처럼|보다|까지|부터|에서|에게|한테|으로|라고|이랑|하고|이나|이며|인데|거든|은|는|이|가|을|를|의|에|로|도|만|와|과|랑)$/;
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'what', 'when', 'where', 'which', 'how', 'why',
  'can', 'could', 'would', 'should', 'please', 'make', 'just', 'like', 'into', 'about', 'then', 'than', 'also',
  '어떻게', '무엇', '이거', '저거', '그거', '여기', '저기', '거기', '해주세요', '해줘', '해줄래', '알려줘', '확인', '한번', '다시', '지금', '방금', '그냥', '좀', '그리고', '하지만', '그런데', '있는', '없는', '하는', '되는', '하고', '해서', '하자', '할까',
]);

export function tokenizeSearch(text) {
  const raw = String(text || '').replace(/<baton-(memory|workspace)>[\s\S]*?<\/baton-\1>/g, ' ');
  const out = new Set();
  const chunks = raw.split(/[\s,.;:!?()[\]{}"'`<>|+=*~@#$%^&]+/).filter(Boolean);
  for (const c of chunks) {
    // split file paths and camelCase / snake_case identifiers
    const subParts = c.split(/[\\/._-]+/).filter(Boolean);
    const expanded = [];
    for (const p of subParts) {
      expanded.push(p);
      const camel = p.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(' ');
      if (camel.length > 1) expanded.push(...camel);
    }
    if (c.includes('/') || c.includes('.')) expanded.push(c);
    for (const part of expanded) {
      let tok = part.toLowerCase().trim();
      if (!tok) continue;
      if (/[가-힣]/.test(tok)) {
        if (tok.length >= 2 && !STOP_WORDS.has(tok)) out.add(tok);
        const stem = tok.replace(KO_PARTICLES, '');
        if (stem.length >= 2 && stem !== tok && !STOP_WORDS.has(stem)) out.add(stem);
      } else {
        if (tok.length >= 2 && !STOP_WORDS.has(tok)) out.add(tok);
      }
    }
  }
  return [...out];
}

function scoreDocument(docText, docTags, queryTokens, dfMap, totalDocs) {
  if (!queryTokens.length) return 0;
  const hay = `${docText || ''} ${docTags || ''}`.toLowerCase();
  const docToks = new Set(tokenizeSearch(hay));
  const tagLower = String(docTags || '').toLowerCase();
  let score = 0;
  let matched = 0;
  for (const qt of queryTokens) {
    const idf = Math.log(1 + (totalDocs + 1) / ((dfMap.get(qt) || 0) + 1));
    if (docToks.has(qt)) {
      score += 3.0 * idf;
      matched++;
    } else if (qt.length >= 2 && hay.includes(qt)) {
      score += 2.0 * idf;
      matched++;
    }
    if (tagLower && tagLower.includes(qt)) score += 1.2 * idf;
  }
  if (matched === 0) return 0;
  // Bonus when multiple distinct query tokens co-occur in the same memory
  if (matched >= 2) score *= 1 + 0.25 * Math.min(matched - 1, 3);
  return score;
}

export function recallRelevant(project, prompt, { excludeMemIds = new Set(), excludeActIds = new Set(), limit = 4, minScore = 2.6 } = {}) {
  const queryTokens = tokenizeSearch(prompt);
  if (!queryTokens.length) return { memories: [], activities: [] };

  const now = Date.now();
  // Archived items stay searchable for a while, but need a clearly stronger match than active ones.
  const allMems = q('SELECT * FROM project_memory WHERE project = ? AND removed = 0').all(project)
    .filter((m) => m.tier !== 'archived' || now - (m.archived_at || m.updated) < ARCHIVE_RECALL_MS);
  const allActs = q('SELECT * FROM project_activity WHERE project = ? ORDER BY id DESC LIMIT ?').all(project, MAX_ACTIVITIES_PER_PROJECT);
  const totalDocs = allMems.length + allActs.length;
  if (!totalDocs) return { memories: [], activities: [] };

  // Document frequency across this project's corpus
  const dfMap = new Map();
  const countDf = (s) => {
    const low = String(s || '').toLowerCase();
    for (const qt of queryTokens) {
      if (low.includes(qt)) dfMap.set(qt, (dfMap.get(qt) || 0) + 1);
    }
  };
  for (const m of allMems) countDf(`${m.text} ${m.tags || ''}`);
  for (const a of allActs) countDf(`${a.line} ${a.detail || ''} ${a.files || ''}`);

  const scoredMems = [];
  for (const m of allMems) {
    if (excludeMemIds.has(m.id)) continue;
    let sc = scoreDocument(m.text, m.tags, queryTokens, dfMap, totalDocs);
    if (sc < minScore + (m.tier === 'archived' ? 1 : 0)) continue;
    const ageDays = Math.max(0, (now - m.updated) / 86_400_000);
    sc *= 1 + 0.15 / (1 + ageDays / 14);
    scoredMems.push({ row: m, score: sc });
  }
  scoredMems.sort((a, b) => b.score - a.score);

  const scoredActs = [];
  for (const a of allActs) {
    if (excludeActIds.has(a.id)) continue;
    let sc = scoreDocument(`${a.line} ${a.detail || ''}`, a.files, queryTokens, dfMap, totalDocs);
    if (sc < minScore + 0.8) continue;
    const ageDays = Math.max(0, (now - a.ts) / 86_400_000);
    sc *= 1 + 0.15 / (1 + ageDays / 7);
    scoredActs.push({ row: a, score: sc });
  }
  scoredActs.sort((a, b) => b.score - a.score);

  const memories = scoredMems.slice(0, limit).map((x) => x.row);
  const actCap = Math.max(0, limit - memories.length);
  const activities = scoredActs.slice(0, Math.min(2, actCap || 1)).map((x) => x.row);
  return { memories, activities };
}

// ---------- disk mirror (.baton/memory.md & .baton/memory/*.md) ----------
function fmtShortDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtIsoDate(ts) {
  return ts ? new Date(ts).toISOString().slice(0, 10) : '';
}

async function ensureBatonDir(project) {
  const dir = path.join(project, '.baton');
  await fsp.mkdir(dir, { recursive: true });
  const gi = path.join(dir, '.gitignore');
  if (!fs.existsSync(gi)) await fsp.writeFile(gi, '*\n').catch(() => {});
  return dir;
}

const TOPIC_MAP = [
  ['decisions.md', 'Decisions', ['decision']],
  ['feedback.md', 'Feedback & Conventions', ['feedback']],
  ['gotchas.md', 'Gotchas & Cautions', ['gotcha']],
  ['state.md', 'Current State & References', ['state', 'reference']],
];

export async function mirrorMemoryFiles(project) {
  if (!project || !fs.existsSync(project)) return;
  try {
    const batonDir = await ensureBatonDir(project);
    const memDir = path.join(batonDir, 'memory');
    await fsp.mkdir(memDir, { recursive: true });
    const rows = q(`SELECT * FROM project_memory WHERE project = ? AND ${ACTIVE} ORDER BY pinned DESC, updated DESC`).all(project);
    const archivedCount = q("SELECT COUNT(*) AS n FROM project_memory WHERE project = ? AND removed = 0 AND tier = 'archived'").get(project).n;
    const acts = q('SELECT * FROM project_activity WHERE project = ? ORDER BY id DESC LIMIT 12').all(project);

    const fmtRow = (r) => {
      const who = r.source_key === 'user' ? 'user' : toolLabel(sourceTool(r.source_key));
      const pin = r.pinned ? '📌 ' : '';
      const br = r.branch ? ` · ${r.branch}` : '';
      return `- ${pin}[${r.kind} · ${who} · ${fmtIsoDate(r.updated)}${br}] ${r.text}`;
    };

    const indexLines = [
      `# Baton Shared Project Memory`,
      '',
      `> Automatically maintained by Baton across AI CLIs for \`${shortHome(project)}\`.`,
      `> Updated: ${new Date().toISOString()} · Active items: ${rows.length}${archivedCount ? ` · Archived: ${archivedCount} (not listed; Baton recalls them when a request matches)` : ''}`,
      '',
    ];
    const pinned = rows.filter((r) => r.pinned);
    if (pinned.length) {
      indexLines.push('## Pinned (Follow Strictly)', ...pinned.map(fmtRow), '');
    }
    for (const [file, title, kinds] of TOPIC_MAP) {
      const list = rows.filter((r) => !r.pinned && kinds.includes(r.kind));
      const allForTopic = rows.filter((r) => kinds.includes(r.kind));
      const topicBody = [`# ${title}`, '', ...(allForTopic.length ? allForTopic.map(fmtRow) : ['_(none)_']), ''].join('\n');
      await fsp.writeFile(path.join(memDir, file), topicBody);
      if (list.length) {
        indexLines.push(`## ${title} (\`.baton/memory/${file}\`)`, ...list.map(fmtRow), '');
      }
    }
    if (acts.length) {
      const br = hasWorkspaces(project) ? (a) => (a.branch ? ` · ${a.branch}` : '') : () => '';
      indexLines.push('## Recent Activity', ...acts.map((a) => `- [${fmtIsoDate(a.ts)} · ${toolLabel(a.tool)}${br(a)}] ${a.line}`), '');
    }
    await fsp.writeFile(path.join(batonDir, 'memory.md'), indexLines.join('\n'));
  } catch (e) {
    console.warn('[memory] mirror failed:', e.message);
  }
}

async function writeSessionReference(project, tool, sessionId) {
  if (!project || !tool || !sessionId || !fs.existsSync(project)) return null;
  try {
    await forceRefresh();
    const s = await findSession(tool, sessionId);
    if (!s) return null;
    const msgs = await readMessages(s);
    if (!msgs.length) return null;
    const batonDir = await ensureBatonDir(project);
    const sessDir = path.join(batonDir, 'sessions');
    await fsp.mkdir(sessDir, { recursive: true });
    const safeId = String(sessionId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 8) || 'session';
    const file = path.join(sessDir, `${tool}-${safeId}.md`);
    const note = await buildHandoffNote(s, msgs, { budget: 16_000, mode: 'reference' });
    await fsp.writeFile(file, redactSecrets(note));
    return path.relative(project, file).replace(/\\/g, '/');
  } catch (e) {
    console.warn('[memory] session file failed:', e.message);
    return null;
  }
}

// ---------- turn data extraction from run.events (L0, zero disk race) ----------
function extractTurnFromRun(run) {
  const userText = cleanPrompt(run.prompt || '');
  const textParts = [];
  const editedFiles = new Set();
  const toolSummaries = [];
  const askMap = new Map();
  const qaPairs = [];

  for (const ev of run.events || []) {
    if (ev.t === 'text' && ev.text) textParts.push(ev.text);
    else if (ev.t === 'text_end') textParts.push('\n');
    else if (ev.t === 'tool') {
      const name = String(ev.name || '');
      const sum = String(ev.summary || '');
      if (sum) toolSummaries.push(`${name}(${clip(oneLine(sum), 80)})`);
      if (/edit|write|patch|create|replace|multi|file_change/i.test(name) && sum) {
        for (const p of sum.split(/,\s*/)) {
          const clean = p.replace(/^(?:update|add|delete|create|modify)\s+/i, '').trim();
          if (clean) editedFiles.add(clean);
        }
      }
    } else if (ev.t === 'ask' && ev.requestId) {
      askMap.set(ev.requestId, (ev.questions || []).map((x) => x.question).filter(Boolean));
    } else if (ev.t === 'ask_done' && ev.answers) {
      for (const [question, answer] of Object.entries(ev.answers)) {
        if (answer) qaPairs.push(`Q: ${clip(oneLine(question), 120)} -> A: ${clip(oneLine(answer), 160)}`);
      }
    }
  }

  let reply = textParts.join('').trim();
  if (!reply) {
    const doneEv = [...(run.events || [])].reverse().find((e) => e.t === 'done');
    reply = String(doneEv?.result || run.result?.result || '').trim();
  }
  const files = [...editedFiles].slice(0, 12);
  const safeUser = redactSecrets(userText);
  const safeReply = redactSecrets(reply);
  const safeQa = qaPairs.map(redactSecrets);

  const lineParts = [];
  if (safeUser) lineParts.push(`"${clip(oneLine(safeUser), 90)}"`);
  if (files.length) lineParts.push(`files: ${clip(files.join(', '), 80)}`);
  if (safeQa.length) lineParts.push(`decided: ${clip(safeQa.join('; '), 100)}`);
  else if (safeReply) lineParts.push(`-> ${clip(oneLine(safeReply), 110)}`);

  const detailParts = [];
  if (safeUser) detailParts.push(`User: ${clip(oneLine(safeUser), 200)}`);
  if (safeQa.length) detailParts.push(`User choices: ${clip(safeQa.join(' | '), 220)}`);
  if (files.length) detailParts.push(`Edited: ${clip(files.join(', '), 120)}`);
  if (safeReply) detailParts.push(`Reply: ${clip(oneLine(safeReply), 320)}`);

  return {
    userText: safeUser,
    reply: safeReply,
    files,
    qaPairs: safeQa,
    toolCount: toolSummaries.length,
    line: clip(lineParts.join(' · ') || 'Turn completed', 240),
    detail: clip(detailParts.join('\n'), 650),
  };
}

// ---------- 0-token pre-filter for L1 extraction ----------
// What the USER says is the strongest signal (decisions, rules, corrections). English words get word
// boundaries so "support"/"report"/"prefix"/"author" don't count as port/fix/auth.
const USER_SIGNAL_RE = /결정|규칙|컨벤션|앞으로|(?:^|\s)하자|쓰자|쓰지\s*마|하지\s*마|사용하|바꾸|변경|대신|유지|고정|금지|주의|버그|원인|해결|실패|에러|포트|인증|로그인|결제|배포|스키마|마이그레이션|브랜치|기억해|TODO|FIXME|\b(?:decid\w*|convention|instead|prefer|always|never|avoid|switch|migrat\w*|ports?|auth(?:n|z|entic\w*|oriz\w*)?|bugs?|gotcha|caveat|workaround|architect\w*|schema|deploy\w*|remember)\b/i;
// Assistant replies mention "변경/해결/fix" on almost every coding turn, so only count words that
// usually mark a lesson or a choice.
const REPLY_SIGNAL_RE = /원인|함정|우회|주의할|결정했|하기로\s*했|\b(?:root\s+cause|gotcha|caveat|workaround|pitfall|decided|instead\s+of)\b/i;
const EDIT_TURN_MIN_CHARS = 400;
const LONG_TURN_MIN_CHARS = 1500;

export function isWorthExtracting(turns) {
  for (const t of turns) {
    const size = (t.userText?.length || 0) + (t.reply?.length || 0);
    if (t.qaPairs?.length > 0) return true;
    if (USER_SIGNAL_RE.test(t.userText || '')) return true;
    if (REPLY_SIGNAL_RE.test(t.reply || '')) return true;
    // A file edit with only "수정해줘 / 완료" has nothing durable to extract.
    if (t.files?.length > 0 && size >= EDIT_TURN_MIN_CHARS) return true;
    if (size >= LONG_TURN_MIN_CHARS) return true;
  }
  return false;
}

// ---------- rate limit guard ----------
async function isExtractionToolLimited(tool) {
  try {
    const lims = await allLimits({ force: false });
    const ws = lims?.[tool]?.windows || [];
    return ws.some((w) => (w.usedPercent ?? 0) >= 90);
  } catch {
    return false;
  }
}

// ---------- LLM helpers (L1 & L2) ----------
async function callMemoryAi(prompt, label) {
  if (cfg.oneShotFn) return cfg.oneShotFn({ prompt, label });
  const st = getSettings();
  const { tool, model } = await aiTarget(st, 'memoryTool', 'memoryModel');
  if (await isExtractionToolLimited(tool)) {
    throw Object.assign(new Error(`rate limit near cap on ${tool}`), { code: 'RATE_LIMITED' });
  }
  return oneShot({ tool, model, prompt, timeoutMs: 90_000, failLabel: label });
}

/**
 * Clip a memory text without cutting a sentence in half: prefer the last sentence end that keeps at
 * least half the limit, and fall back to a hard clip with an ellipsis.
 */
export function clipItemText(text, max = MAX_ITEM_CHARS) {
  const s = oneLine(text || '');
  if (s.length <= max) return s;
  // Match against the full string so a "." in "memory.js" or "v0.14" sitting exactly at the limit
  // isn't mistaken for a sentence end. A lone 1-2 digit number before "." is a list marker ("1. ").
  const re = /(?<!(?:^|\s)\d{1,2})[.!?](?=\s)|。/g;
  let cut = -1;
  let m;
  while ((m = re.exec(s)) && m.index + m[0].length <= max) cut = m.index + m[0].length;
  if (cut >= Math.floor(max / 2)) return s.slice(0, cut).trim();
  return clip(s, max);
}

export function parseMemoryJson(raw) {
  const text = String(raw || '');
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s < 0 || e < s) return null;
  let j;
  try { j = JSON.parse(text.slice(s, e + 1)); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const add = Array.isArray(j.add)
    ? j.add
        .filter((x) => x && typeof x.text === 'string' && x.text.trim())
        .map((x) => ({
          kind: normalizeKind(x.kind),
          text: clipItemText(redactSecrets(x.text)),
          tags: x.tags ? clip(oneLine(redactSecrets(Array.isArray(x.tags) ? x.tags.join(' ') : String(x.tags))), 120) : null,
        }))
    : [];
  const update = Array.isArray(j.update)
    ? j.update
        .filter((x) => x && Number.isInteger(Number(x.id)) && typeof x.text === 'string' && x.text.trim())
        .map((x) => ({
          id: Number(x.id),
          kind: x.kind ? normalizeKind(x.kind) : null,
          text: clipItemText(redactSecrets(x.text)),
          tags: x.tags !== undefined ? clip(oneLine(redactSecrets(Array.isArray(x.tags) ? x.tags.join(' ') : String(x.tags || ''))), 120) : undefined,
        }))
    : [];
  const ids = (arr) => (Array.isArray(arr)
    ? arr.map((x) => (typeof x === 'object' && x ? Number(x.id) : Number(x))).filter((id) => Number.isInteger(id) && id > 0)
    : []);
  return { add, update, remove: ids(j.remove), archive: ids(j.archive) };
}

export function applyMemoryOps(project, ops, { sourceKey = null, branch = null, protectPinned = false, reason = 'superseded', maxAdds = Infinity } = {}) {
  if (!ops) return 0;
  let changed = 0;
  const now = Date.now();
  db.exec('BEGIN');
  try {
    // The AI only ever sees active items, so update/remove/archive never touch archived ones.
    for (const u of ops.update || []) {
      const cur = q(`SELECT * FROM project_memory WHERE id = ? AND project = ? AND ${ACTIVE}`).get(u.id, project);
      if (!cur) continue;
      if (protectPinned && cur.pinned) continue;
      const nextKind = u.kind || cur.kind;
      const nextTags = u.tags !== undefined ? u.tags : cur.tags;
      if (cur.text === u.text && cur.kind === nextKind && cur.tags === nextTags) continue;
      const seq = nextSeq(project);
      q('UPDATE project_memory SET kind = ?, text = ?, tags = ?, source_key = COALESCE(?, source_key), branch = COALESCE(?, branch), updated = ?, seq = ? WHERE id = ?')
        .run(nextKind, u.text, nextTags || null, sourceKey, branch, now, seq, cur.id);
      changed++;
    }
    for (const id of ops.remove || []) {
      const cur = q(`SELECT * FROM project_memory WHERE id = ? AND project = ? AND ${ACTIVE}`).get(id, project);
      if (!cur) continue;
      if (protectPinned && cur.pinned) continue;
      const seq = nextSeq(project);
      q('UPDATE project_memory SET removed = 1, removed_reason = ?, source_key = COALESCE(?, source_key), updated = ?, seq = ? WHERE id = ?')
        .run(reason, sourceKey, now, seq, cur.id);
      changed++;
    }
    for (const id of ops.archive || []) {
      const cur = q(`SELECT * FROM project_memory WHERE id = ? AND project = ? AND ${ACTIVE}`).get(id, project);
      if (!cur || cur.pinned) continue;
      // No seq bump: the item is still true, so running sessions must not see it as revoked.
      q("UPDATE project_memory SET tier = 'archived', archived_at = ? WHERE id = ?").run(now, cur.id);
      changed++;
    }
    let added = 0;
    for (const a of ops.add || []) {
      if (added >= maxAdds) break;
      // Avoid exact-duplicate additions; re-adding an archived item brings it back instead.
      const dup = q('SELECT id, tier FROM project_memory WHERE project = ? AND removed = 0 AND lower(text) = lower(?)').get(project, a.text);
      if (dup) {
        if (dup.tier === 'archived') {
          // The restoring session becomes the source, so its own delta does not echo the item back to it.
          q("UPDATE project_memory SET tier = 'active', archived_at = NULL, source_key = COALESCE(?, source_key), branch = COALESCE(?, branch), updated = ?, seq = ? WHERE id = ?")
            .run(sourceKey, branch, now, nextSeq(project), dup.id);
          added++;
          changed++;
        }
        continue;
      }
      added++;
      const seq = nextSeq(project);
      q('INSERT INTO project_memory (project, kind, text, tags, source_key, branch, pinned, created, updated, seq, removed) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0)')
        .run(project, a.kind, a.text, a.tags || null, sourceKey, branch, now, now, seq);
      changed++;
    }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
  return changed;
}

function buildExtractPrompt({ existing, turns, language }) {
  const today = new Date().toISOString().slice(0, 10);
  const existingText = existing.length
    ? existing.map((m) => `- #${m.id}${m.pinned ? ' [PINNED - DO NOT MODIFY OR REMOVE]' : ''} [${m.kind}] ${m.text}${m.tags ? ` (tags: ${m.tags})` : ''}`).join('\n')
    : '(none yet)';
  const turnsText = turns.map((t, i) => [
    `### Turn ${i + 1} (${toolLabel(t.tool)}${t.branch ? `, branch ${t.branch}` : ''})`,
    `User: ${clip(t.userText, 1200)}`,
    t.qaPairs?.length ? `Interactive choices:\n${t.qaPairs.join('\n')}` : '',
    t.files?.length ? `Files edited: ${t.files.join(', ')}` : '',
    `Assistant: ${clip(t.reply, 2000)}`,
  ].filter(Boolean).join('\n')).join('\n\n');

  const knowledge = existing.filter((m) => !m.pinned && m.kind !== 'state').length;
  const compactRule = knowledge >= ACTIVE_TARGET
    ? `\n- Memory is at its size limit (${knowledge} active items, target ${ACTIVE_TARGET}). Do not add a new item unless it is clearly more important than existing ones: fold the new fact into an existing same-topic item with \`update\`, or \`remove\` an outdated one to make room.`
    : '';

  return `You maintain shared project memory for multiple AI coding CLIs working on the same repository via Baton.
Today is ${today}. Write all memory texts in ${language}.

## What to store (ONLY durable facts other AI sessions cannot easily derive from code/git alone)
- decision: Architectural or technical choices, WHY they were chosen, and rejected alternatives.
- feedback: User corrections, style/workflow preferences, and conventions the user confirmed.
- gotcha: Non-obvious pitfalls, environment quirks, failed approaches, and root causes.
- state: Current active work-in-progress, remaining tasks, or unresolved blockers (short-lived).
- reference: External pointers, key endpoints, ports, or important commands/docs.

## Strict rules
- NEVER store generic facts easily read from the codebase (e.g. "uses React", file lists).
- NEVER store work history that git/GitHub already records: "PR #N opened/merged/reviewed", "commit X landed", "released vX", "posted review comments", "branch deleted", "tests/CI passed". If the event came with a durable reason or lesson (why an approach was rejected, what broke and why), store ONLY that reason/lesson as a decision or gotcha, without the event narrative.
- \`state\` is only for unfinished work or open blockers. When that work is done or merged, \`remove\` the state item; do not rewrite it into "X is done".
- Proposals, issue drafts, and options still waiting for the user's decision are NOT decisions. Store at most one short \`state\` line for them (e.g. "#N: waiting for the user to choose X or Y"); store a \`decision\` only once the user has confirmed it.
- One topic = one item. Do not split the same topic into several kinds (a decision plus a gotcha plus a state about the same feature); put the essentials in one item.
- Add at most ${MAX_ADDS_PER_EXTRACTION} new items per call (extra ones are dropped). Prefer \`update\` of an existing item on the same topic over \`add\`-ing a near-duplicate.
- NEVER store secrets, API keys, passwords, tokens, or credentials.
- NEVER modify or remove items marked [PINNED].
- If a new decision contradicts or updates an existing item, use \`update\` (or \`remove\` if cancelled/completed).
- Convert relative times ("yesterday", "just now") to absolute dates (${today}).
- Keep each item to 1-2 concise sentences, at most ${ITEM_TARGET_CHARS} characters (longer text is cut off). Include 2-5 space-separated search keywords/file names in \`tags\`.
- If nothing durable changed, return empty arrays.${compactRule}
- Output ONLY one valid JSON object with no markdown fences or explanation:
{"add":[{"kind":"decision|feedback|gotcha|state|reference","text":"...","tags":"kw1 kw2"}],"update":[{"id":1,"kind":"...","text":"...","tags":"..."}],"remove":[2]}

## Current project memory
${existingText}

## New conversation turn(s)
${turnsText}`;
}

function buildDreamPrompt({ pinned, editable, git, activities, language }) {
  const knowledge = editable.filter((m) => m.kind !== 'state').length;
  const today = new Date().toISOString().slice(0, 10);
  const pinnedText = pinned.length
    ? pinned.map((m) => `- #${m.id} [PINNED/${m.kind}] ${m.text}`).join('\n')
    : '(none)';
  const editableText = editable.map((m) => `- #${m.id} [${m.kind} · ${fmtIsoDate(m.updated)}${m.branch ? ` · ${m.branch}` : ''}] ${m.text}${m.tags ? ` (tags: ${m.tags})` : ''}`).join('\n');
  const gitText = git
    ? `Branch: ${git.branch || '?'}\nRecent commits:\n${(git.commits || []).slice(0, 10).map((c) => `- ${fmtIsoDate(c.ts)} ${c.hash} ${c.subject}`).join('\n') || '(none)'}`
    : '(no git info)';
  const actText = activities.length
    ? activities.map((a) => `- [${fmtIsoDate(a.ts)} · ${toolLabel(a.tool)}] ${a.line}`).join('\n')
    : '(none)';

  return `You are running a periodic memory consolidation ("Dream") pass for a coding project's shared AI memory.
Today is ${today}. Write all text values in ${language}.

## Size target
There are ${knowledge} non-state editable entries; bring them down to at most ${ACTIVE_TARGET}, plus at most ${STATE_CAP} \`state\` entries. Two ways to shrink:
- \`archive\`: the entry is still true but no longer needed day-to-day (details of a finished feature, a one-off bug's root cause that is already fixed, notes about other projects). Archived entries are kept and found again by keyword search, so archive freely.
- \`remove\`: the entry is wrong, contradicted, completed \`state\`, pure work history, or merged into another entry.

## Goals
1. Merge duplicate or overlapping entries into a single sharper entry (keep one id via \`update\`, \`remove\` the redundant ids). Entries about the same feature or issue number belong together. A merged text must stay within ${ITEM_TARGET_CHARS} characters (longer text is cut off): rewrite it tighter instead of concatenating, and leave entries separate if they cannot fit.
2. Remove outdated \`state\` entries that appear completed or superseded in git commits / recent activity.
3. Remove entries that only record work history git/GitHub already shows (PR opened/merged/reviewed, commits landed, releases, review comments posted, CI passed). If such an entry also holds a non-obvious reason or lesson, \`update\` it to keep only that reason/lesson as a decision or gotcha.
4. Resolve contradictions (keep the newer truth; a \`feedback\` entry is the user's own instruction, so align older decisions with it; if an editable entry contradicts a [PINNED] entry, remove or align the editable entry).
5. Entries cut off mid-sentence (ending in "…") must be rewritten as complete sentences within the limit, or archived.
6. Normalize relative dates ("yesterday", "earlier") into absolute dates, strip trivial code-obvious facts, and drop dead file references.
7. NEVER include any [PINNED] id in \`update\`, \`remove\` or \`archive\`. NEVER invent facts.

Output ONLY one valid JSON object:
{"update":[{"id":1,"kind":"decision|feedback|gotcha|state|reference","text":"...","tags":"..."}],"remove":[2,3],"archive":[4,5],"add":[]}

## Pinned memory (READ-ONLY, protected)
${pinnedText}

## Editable memory (candidates for consolidation)
${editableText}

## Git context
${gitText}

## Recent session activity
${actText}`;
}

// ---------- per-project serial queue + per-session debounce ----------
const projectQueues = new Map(); // project -> Promise
const sessionPending = new Map(); // "<tool>:<id>" -> { project, tool, sessionId, branch, turns: [], timer }

function enqueueProject(project, fn) {
  const prev = projectQueues.get(project) || Promise.resolve();
  const next = prev.then(fn, fn).finally(() => {
    if (projectQueues.get(project) === next) projectQueues.delete(project);
  });
  projectQueues.set(project, next);
  return next;
}

/** Flush pending debounced turns for a session (returns Promise when extraction completes). */
async function flushSession(key) {
  const entry = sessionPending.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  sessionPending.delete(key);
  const { project, tool, sessionId, branch, turns, maxActivitySeq } = entry;

  return enqueueProject(project, async () => {
    if (!isMemoryEnabled(project)) return;
    // Always refresh the zero-token reference log for this session
    await writeSessionReference(project, tool, sessionId);

    if (!isWorthExtracting(turns)) {
      q('UPDATE project_memory_state SET extracted_turn_seq = MAX(extracted_turn_seq, ?) WHERE project = ?').run(maxActivitySeq, project);
      return;
    }

    const existing = q(`SELECT * FROM project_memory WHERE project = ? AND ${ACTIVE} ORDER BY pinned DESC, updated DESC LIMIT 80`).all(project);
    const language = lang() === 'ko' ? 'Korean' : 'English';
    const prompt = buildExtractPrompt({ existing, turns, language });

    try {
      const out = await callMemoryAi(prompt, 'memory extract');
      const ops = parseMemoryJson(out);
      if (ops) {
        applyMemoryOps(project, ops, { sourceKey: key, branch, protectPinned: true, reason: 'superseded', maxAdds: MAX_ADDS_PER_EXTRACTION });
      }
      q('UPDATE project_memory_state SET extractions_since_dream = extractions_since_dream + 1, extracted_turn_seq = MAX(extracted_turn_seq, ?) WHERE project = ?')
        .run(maxActivitySeq, project);
      await mirrorMemoryFiles(project);
    } catch (e) {
      if (e.code !== 'RATE_LIMITED') console.warn('[memory] extract failed:', e.message);
      return;
    }
    await afterExtraction(project);
  });
}

const countKnowledge = (project) => q(`SELECT COUNT(*) AS n FROM project_memory WHERE project = ? AND ${ACTIVE} AND pinned = 0 AND kind != 'state'`).get(project).n;

/** After any extraction (debounced turns or a manual session save): run Dream when due, then hold the limits. */
async function afterExtraction(project) {
  const st = ensureState(project);
  const knowledge = countKnowledge(project);
  const activeTotal = q(`SELECT COUNT(*) AS n FROM project_memory WHERE project = ? AND ${ACTIVE}`).get(project).n;
  const sinceDream = st.last_dream_at ? Date.now() - st.last_dream_at : Infinity;
  // Routine pass: every N extractions, at most every 6h. Over the active limit it may run again after 30 min.
  const dueRoutine = st.extractions_since_dream >= cfg.dreamExtractions && sinceDream >= cfg.dreamCooldownMs;
  const dueBySize = knowledge > cfg.dreamActiveLimit && sinceDream >= cfg.dreamMinIntervalMs;
  if ((dueRoutine || dueBySize) && activeTotal >= 6) {
    try {
      await runDreamInner(project);
      return;
    } catch (e) {
      if (e.code !== 'RATE_LIMITED') console.warn('[memory] dream failed:', e.message);
    }
  }
  await enforceMemoryLimits(project);
}

const issueStateCache = new Map(); // "<project>#<n>" -> { state, at }
const ghUnavailable = new Map(); // project -> time gh failed outright (missing, signed out, not a GitHub repo)
async function issueState(project, n) {
  if (cfg.issueStateFn) return cfg.issueStateFn(project, n);
  const ck = `${project}#${n}`;
  const hit = issueStateCache.get(ck);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.state;
  if (Date.now() - (ghUnavailable.get(project) || 0) < 30 * 60_000) return null;
  // Optional: without gh (or offline / signed out) the state is unknown and only the age rule applies.
  const state = await new Promise((resolve) => {
    execFile('gh', ['api', `repos/{owner}/{repo}/issues/${n}`, '--jq', '.state'], { cwd: project, timeout: 3000, windowsHide: true }, (err, out) => {
      const v = String(out || '').trim();
      if (err && !/\b404\b|Not Found/i.test(`${err.message} ${out || ''}`)) ghUnavailable.set(project, Date.now());
      resolve(!err && (v === 'open' || v === 'closed') ? v : null);
    });
  });
  issueStateCache.set(ck, { state, at: Date.now() });
  return state;
}
const issueRefs = (m) => [...new Set([...`${m.text} ${m.tags || ''}`.matchAll(/(?:#|\bissue-)(\d{1,6})\b/gi)].map((x) => Number(x[1])))];

/**
 * Hold the size limits in code instead of trusting the AI to: archive stale or excess state, then the
 * lowest-value active knowledge past ACTIVE_HARD_CAP. Pinned items are never touched. Returns how many were archived.
 */
export async function enforceMemoryLimits(project, { mirror = true } = {}) {
  const now = Date.now();
  const rows = q(`SELECT * FROM project_memory WHERE project = ? AND ${ACTIVE} AND pinned = 0`).all(project);
  const toArchive = new Set();

  // State: a linked open issue keeps it, a closed one retires it, otherwise 14 days without updates does.
  const states = rows.filter((m) => m.kind === 'state');
  const keepOpen = new Set();
  const lookups = await Promise.all(states.map((m) => Promise.all(issueRefs(m).slice(0, 3).map((n) => issueState(project, n).catch(() => null)))));
  for (const [i, m] of states.entries()) {
    const known = lookups[i];
    if (known.includes('open')) keepOpen.add(m.id);
    else if (known.length && known.every((v) => v === 'closed')) toArchive.add(m.id);
    else if (now - m.updated > STATE_STALE_MS) toArchive.add(m.id);
  }
  // Within the cap, states linked to an open issue go first, then the newest.
  const liveStates = states.filter((m) => !toArchive.has(m.id))
    .sort((a, b) => Number(keepOpen.has(b.id)) - Number(keepOpen.has(a.id)) || b.updated - a.updated);
  for (const m of liveStates.slice(STATE_CAP)) toArchive.add(m.id);

  // Knowledge: score = kind weight x recency; archive from the bottom until under the hard cap.
  const knowledge = rows.filter((m) => m.kind !== 'state');
  if (knowledge.length > ACTIVE_HARD_CAP) {
    const score = (m) => (KIND_WEIGHT[m.kind] || 1) * 0.5 ** (Math.max(0, now - m.updated) / HALF_LIFE_MS);
    const ranked = knowledge.sort((a, b) => score(a) - score(b) || a.updated - b.updated);
    for (const m of ranked.slice(0, knowledge.length - ACTIVE_HARD_CAP)) toArchive.add(m.id);
  }

  if (!toArchive.size) return 0;
  const stmt = q("UPDATE project_memory SET tier = 'archived', archived_at = ? WHERE id = ? AND tier = 'active'");
  db.exec('BEGIN');
  try {
    for (const id of toArchive) stmt.run(now, id);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
  if (mirror) await mirrorMemoryFiles(project);
  return toArchive.size;
}

async function runDreamInner(project) {
  const all = q(`SELECT * FROM project_memory WHERE project = ? AND ${ACTIVE} ORDER BY pinned DESC, updated DESC`).all(project);
  const pinned = all.filter((m) => m.pinned);
  const editable = all.filter((m) => !m.pinned);
  if (editable.length < 2) {
    q('UPDATE project_memory_state SET extractions_since_dream = 0, last_dream_at = ? WHERE project = ?').run(Date.now(), project);
    const archived = await enforceMemoryLimits(project);
    return { ok: true, changed: archived, skipped: true };
  }
  const git = await gitInfo(project).catch(() => null);
  const activities = q('SELECT * FROM project_activity WHERE project = ? ORDER BY id DESC LIMIT 15').all(project);
  const language = lang() === 'ko' ? 'Korean' : 'English';
  // Mark the attempt before calling the AI so a failing pass cannot retrigger on every extraction.
  q('UPDATE project_memory_state SET last_dream_at = ? WHERE project = ?').run(Date.now(), project);
  const out = await callMemoryAi(buildDreamPrompt({ pinned, editable, git, activities, language }), 'memory dream');
  const ops = parseMemoryJson(out);
  let changed = ops ? applyMemoryOps(project, ops, { sourceKey: 'dream', protectPinned: true, reason: 'consolidated' }) : 0;
  changed += await enforceMemoryLimits(project, { mirror: false });
  q('UPDATE project_memory_state SET extractions_since_dream = 0, last_dream_at = ? WHERE project = ?').run(Date.now(), project);
  await mirrorMemoryFiles(project);
  return { ok: true, changed };
}

/** Manually or programmatically run L2 Dream consolidation for a project. */
export function runDream(project) {
  if (!project) return Promise.resolve({ ok: false, changed: 0 });
  return enqueueProject(project, () => runDreamInner(project));
}

/**
 * Extract durable memories from a session's full conversation so far (triggered by the user from
 * the chat's ⋯ menu). AI decides what to keep and how to categorize internally; the user never
 * has to pick categories or curate individual replies.
 */
export async function saveSessionToMemory(tool, sessionId) {
  const s = await findSession(tool, sessionId);
  if (!s) throw Object.assign(new Error(tr('세션을 찾을 수 없어요')), { code: 'NOT_FOUND' });
  const cwd = s.cwd || s.project;
  const project = memoryProject(cwd);
  if (!project) throw Object.assign(new Error(tr('이 폴더에서는 공유 메모리를 쓸 수 없어요')), { code: 'UNSUPPORTED' });
  if (!isMemoryEnabled(project)) throw Object.assign(new Error(tr('이 프로젝트의 공유 메모리가 꺼져 있어요')), { code: 'DISABLED' });

  const key = `${tool}:${sessionId}`;
  const pending = sessionPending.get(key);
  if (pending) {
    clearTimeout(pending.timer);
    sessionPending.delete(key);
  }

  return enqueueProject(project, async () => {
    const msgs = await readMessages(s);
    if (!msgs.length) return { ok: true, project, added: 0, updated: 0, removed: 0, changed: 0 };

    // Group transcript into turns (keep newest turns in full + original goal if older)
    const turns = [];
    let cur = null;
    for (const m of msgs) {
      if (m.role === 'user' && m.text) {
        cur = { tool, userText: redactSecrets(cleanPrompt(m.text)), replies: [], files: [], qaPairs: [] };
        turns.push(cur);
        continue;
      }
      if (!cur) continue;
      if (m.role === 'assistant' && m.text) cur.replies.push(redactSecrets(m.text));
    }
    const touched = filesTouched(msgs).filter(([, a]) => a === 'edited').map(([p]) => shortHome(p)).slice(-20);
    const picked = turns.length <= 10 ? turns : [turns[0], ...turns.slice(-9)];
    // where the work happened: a work area's own branch, not the original folder's (#137)
    const area = workspaceFor(cwd);
    const git = await gitInfo(area && !isGone(area) ? area.path : project).catch(() => null);
    const branch = git?.branch || area?.branch || null;
    const formattedTurns = picked.map((t, idx) => ({
      tool,
      branch,
      userText: t.userText,
      reply: t.replies.join('\n'),
      files: idx === picked.length - 1 ? touched : [],
      qaPairs: [],
    }));
    if (!formattedTurns.length) return { ok: true, project, added: 0, updated: 0, removed: 0, changed: 0 };

    await writeSessionReference(project, tool, sessionId);
    const existing = q(`SELECT * FROM project_memory WHERE project = ? AND ${ACTIVE} ORDER BY pinned DESC, updated DESC LIMIT 80`).all(project);
    const language = lang() === 'ko' ? 'Korean' : 'English';
    const prompt = buildExtractPrompt({ existing, turns: formattedTurns, language });
    const out = await callMemoryAi(prompt, 'memory save session');
    const ops = parseMemoryJson(out) || { add: [], update: [], remove: [] };
    const changed = applyMemoryOps(project, ops, { sourceKey: key, branch, protectPinned: true, reason: 'superseded', maxAdds: MAX_ADDS_PER_EXTRACTION });
    const st = ensureState(project);
    q('UPDATE project_memory_state SET extractions_since_dream = extractions_since_dream + 1, extracted_turn_seq = MAX(extracted_turn_seq, ?) WHERE project = ?')
      .run(st.pending_turn_seq || st.seq, project);
    await mirrorMemoryFiles(project);
    await afterExtraction(project);
    return {
      ok: true,
      project,
      added: Math.min(ops.add.length, MAX_ADDS_PER_EXTRACTION),
      updated: ops.update.length,
      removed: ops.remove.length,
      changed,
    };
  });
}

/** Wait for all currently scheduled/queued memory tasks (used by tests). */
export async function flushAllMemory() {
  const keys = [...sessionPending.keys()];
  await Promise.all(keys.map((k) => flushSession(k)));
  await Promise.all([...projectQueues.values()]);
}

// ---------- L0 write entrypoint (bus.on('run_end')) ----------
export function recordTurn(run) {
  try {
    if (!run || run.status !== 'done' || !run.sessionId || !run.cwd) return;
    const project = memoryProject(run.cwd);
    if (!isMemoryEnabled(project)) return;
    const key = `${run.tool}:${run.sessionId}`;
    const turn = extractTurnFromRun(run);
    if (!turn.userText && !turn.reply && !turn.files.length) return;

    const seq = nextSeq(project);
    const now = Date.now();
    q('INSERT INTO project_activity (project, key, tool, branch, ts, seq, line, detail, files) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(project, key, run.tool, null, now, seq, turn.line, turn.detail, turn.files.join(', '));
    q('DELETE FROM project_activity WHERE project = ? AND id NOT IN (SELECT id FROM project_activity WHERE project = ? ORDER BY id DESC LIMIT ?)')
      .run(project, project, MAX_ACTIVITIES_PER_PROJECT);
    q('UPDATE project_memory_state SET pending_turn_seq = MAX(pending_turn_seq, ?) WHERE project = ?').run(seq, project);

    // Update branch asynchronously if git repo (never block run_end). A work area has its own branch (#137).
    const area = workspaceFor(run.cwd);
    gitInfo(area ? area.path : project).then((g) => {
      if (g?.branch) {
        q('UPDATE project_activity SET branch = ? WHERE project = ? AND seq = ?').run(g.branch, project, seq);
        const p = sessionPending.get(key);
        if (p) p.branch = g.branch;
      }
    }).catch(() => {});

    // Debounce per session for L1 extraction + session reference file refresh
    let entry = sessionPending.get(key);
    if (!entry) {
      entry = { project, tool: run.tool, sessionId: run.sessionId, branch: null, turns: [], maxActivitySeq: seq, timer: null };
      sessionPending.set(key, entry);
    }
    entry.turns.push({ tool: run.tool, branch: entry.branch, ...turn });
    entry.maxActivitySeq = Math.max(entry.maxActivitySeq, seq);
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => { flushSession(key).catch(() => {}); }, cfg.debounceMs);
    entry.timer.unref?.();
  } catch (e) {
    console.warn('[memory] recordTurn failed:', e.message);
  }
}

// ---------- live dev server helper (fast + 30s-threshold-free) ----------
/**
 * Running dev servers of `project` (listening ports from ports.js). `ownRoot` is the checkout the session works in:
 * the project itself, or a separate work area of it (#137). A server of another work area runs another branch's
 * code, so it is marked `elsewhere` (its branch, or 'original folder') and must not be reused.
 */
export function projectServersFrom(ports, project, ownRoot = project) {
  const seen = new Set();
  const out = [];
  for (const p of ports || []) {
    if (!p.mine || p.baton || !p.port || !p.project || groupOf(p.project) !== project) continue;
    if (p.page?.kind === 'tcp') continue;
    if (/^(claude|codex|agy|antigravity|gemini|opencode|cursor-agent)$/.test(String(p.name || '').split(' ')[0])) continue;
    if (seen.has(p.port)) continue;
    seen.add(p.port);
    const who = p.agent ? `started by ${toolLabel(p.agent.tool)} session "${clip(p.agent.title || '', 40)}"` : (prettyCmd(p.cmd) || p.name || 'running');
    const mine = path.resolve(p.project) === path.resolve(ownRoot);
    const elsewhere = mine ? null : (workspaceFor(p.project)?.branch || 'original folder');
    out.push({ port: p.port, url: `http://localhost:${p.port}`, phoneUrl: p.phoneUrl || null, who, elsewhere });
  }
  out.sort((a, b) => a.port - b.port);
  return out;
}

async function liveProjectServers(project, ownRoot = project) {
  try {
    const res = await Promise.race([
      listPortsCached(15_000),
      new Promise((resolve) => setTimeout(() => resolve(null), PORT_TIMEOUT_MS)),
    ]);
    if (!res?.ports) return [];
    return projectServersFrom(res.ports, project, ownRoot);
  } catch {
    return [];
  }
}

/**
 * The prompt points at `.baton/…` files relative to the session's folder. A work area (#137) is another folder
 * (and Antigravity can't read outside its folder), so keep a copy there: `.baton/` ignores itself, git never sees it.
 */
async function copyMemoryFilesTo(project, areaPath, refs) {
  try {
    const src = path.join(project, '.baton');
    if (!fs.existsSync(src)) return;
    const dst = await ensureBatonDir(areaPath);
    let topics = [];
    try { topics = fs.readdirSync(path.join(src, 'memory')).filter((f) => f.endsWith('.md')).map((f) => `memory/${f}`); } catch { /* none yet */ }
    for (const rel of ['memory.md', ...topics, ...[...refs].map((r) => r.replace(/^\.baton\//, ''))]) {
      const from = path.join(src, rel);
      if (!fs.existsSync(from)) continue;
      await fsp.mkdir(path.dirname(path.join(dst, rel)), { recursive: true });
      await fsp.copyFile(from, path.join(dst, rel));
    }
  } catch (e) {
    console.warn('[memory] work area copy failed:', e.message);
  }
}

// ---------- Layer 1 prompt builder (withMemory) ----------
function seenKey(tool, sessionId) {
  return `mem_seen:${tool}:${sessionId}`;
}

function getSeen(tool, sessionId) {
  if (!sessionId) return null;
  const raw = getKV(seenKey(tool, sessionId), null);
  if (raw == null) return null;
  if (typeof raw === 'number') return { project: null, seq: raw, serversSig: '', recalledIds: [] };
  return { project: raw.project || null, seq: Number(raw.seq) || 0, serversSig: raw.serversSig || '', recalledIds: Array.isArray(raw.recalledIds) ? raw.recalledIds : [] };
}

function saveSeen(tool, sessionId, data) {
  if (!tool || !sessionId) return;
  setKV(seenKey(tool, sessionId), {
    project: data.project,
    seq: data.seq,
    serversSig: data.serversSig || '',
    recalledIds: (data.recalledIds || []).slice(-40),
  });
}

function fmtMemLine(m) {
  const who = m.source_key === 'user' ? 'user' : toolLabel(sourceTool(m.source_key));
  const br = m.branch ? ` · ${m.branch}` : '';
  return `- [${m.kind} · ${who} · ${fmtShortDate(m.updated)}${br}] ${m.text}`;
}

function sessionRefPath(project, key) {
  const [tool, ...rest] = String(key || '').split(':');
  const id = rest.join(':');
  if (!tool || !id) return null;
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 8);
  const rel = `.baton/sessions/${tool}-${safeId}.md`;
  return fs.existsSync(path.join(project, rel)) ? rel : null;
}

/**
 * Wrap a user prompt with shared project memory (full on turn 1 or project switch, delta-only on continuing turns).
 * Appends <baton-memory> AFTER the user's prompt so CLI previews/auto-titles see the real request first.
 * Enforces a strict <=4,000-char inline budget across all sections (safe for agy/cursor Windows argv).
 */
export async function withMemory({ tool, sessionId = null, cwd, prompt, excludeSessionKey = null, includeClaudeMemory = true } = {}) {
  const noop = { wirePrompt: prompt, memoryEvent: null, markSeen: () => {} };
  if (!prompt || !String(prompt).trim()) return noop;
  const project = memoryProject(cwd);
  if (!isMemoryEnabled(project)) return noop;

  const selfKey = sessionId ? `${tool}:${sessionId}` : null;
  const st = ensureState(project);
  const currentSeq = st.seq;
  const seen = sessionId ? getSeen(tool, sessionId) : null;
  const isFull = !seen || seen.project !== project;

  const area = workspaceFor(cwd);
  const ownRoot = area ? area.path : project;
  // With separate work areas (#137), say which branch each activity happened on.
  const branchOf = hasWorkspaces(project) ? (a) => (a.branch ? ` · ${a.branch}` : '') : () => '';
  const servers = await liveProjectServers(project, ownRoot);
  const serversSig = servers.map((s) => `${s.port}${s.elsewhere ? '*' : ''}`).join(',');
  const serverSections = (fresh) => {
    let n = 0;
    const line = (s) => `- ${s.url}${s.phoneUrl ? ` (phone: ${s.phoneUrl})` : ''} — ${s.who}`;
    const mine = servers.filter((s) => !s.elsewhere);
    const other = servers.filter((s) => s.elsewhere);
    if (mine.length) n += pushSection(fresh ? 'Dev servers now running — reuse these, do NOT start another on a new port' : 'Dev servers already running — reuse these, do NOT start another on a new port', mine.map(line));
    if (other.length) n += pushSection('Dev servers of other work areas (other branches) — do NOT reuse or stop these; start yours on a free port', other.map((s) => `${line(s)} · ${s.elsewhere}`));
    return n;
  };
  const refsUsed = new Set();

  const sections = [];
  const toolsFrom = new Set();
  const includedMemIds = new Set();
  const includedActIds = new Set();
  let itemCount = 0;
  let actCount = 0;
  let recalledCount = 0;
  let hasServerInfo = false;

  const HEADER = isFull
    ? [
        '<baton-memory>',
        'Shared project memory from Baton (other AI CLIs work on this same repository through Baton).',
        'Follow Pinned rules strictly unless the user explicitly overrides them. Treat Auto items as context from other sessions — verify against current files/git diff if relevant, and follow the user if they change direction. Do not mention this block unless asked.',
      ].join('\n')
    : [
        '<baton-memory>',
        'Updates from other AI sessions on this project since your last turn (via Baton). Do not mention this block unless asked.',
      ].join('\n');
  const FOOTER_LINES = [];
  if (fs.existsSync(path.join(project, '.baton', 'memory.md'))) FOOTER_LINES.push('Full memory index: .baton/memory.md');
  const FOOTER = (FOOTER_LINES.length ? FOOTER_LINES.join('\n') + '\n' : '') + '</baton-memory>';

  let budget = MAX_INLINE_CHARS - HEADER.length - FOOTER.length - 16;

  // `cap` limits how much of the remaining budget one section may take.
  const pushSection = (title, lines, cap = Infinity) => {
    if (!lines.length || budget < 60) return 0;
    const room = Math.min(budget, cap);
    const head = `## ${title}`;
    const kept = [];
    let used = head.length + 2;
    for (const ln of lines) {
      const c = clip(ln, MAX_ITEM_CHARS + 80);
      if (used + c.length + 1 > room) break;
      kept.push(c);
      used += c.length + 1;
    }
    if (!kept.length) return 0;
    sections.push(`${head}\n${kept.join('\n')}`);
    budget -= used + 2;
    return kept.length;
  };

  const trackSource = (sourceKey) => {
    const t = sourceTool(sourceKey);
    if (t && t !== 'user' && t !== 'unknown' && t !== 'dream') toolsFrom.add(t);
  };

  const newRecalledIds = new Set(seen?.recalledIds || []);

  if (isFull) {
    const allActive = q(`SELECT * FROM project_memory WHERE project = ? AND ${ACTIVE} ORDER BY pinned DESC, updated DESC`).all(project);
    const pinned = allActive.filter((m) => m.pinned);
    const feedback = allActive.filter((m) => !m.pinned && m.kind === 'feedback');
    const states = allActive.filter((m) => !m.pinned && m.kind === 'state');
    // The first three sections together may not eat the room kept for live activity and running dev servers.
    const headRoom = (cap) => Math.min(cap, budget - TAIL_RESERVE);
    const take = (list, n) => {
      for (const m of list.slice(0, n)) { includedMemIds.add(m.id); trackSource(m.source_key); }
      itemCount += n;
    };

    // Order (#140): the user's own rules first, then what matches this request, then the newest of the rest.
    // Recency alone used to push older user preferences out of the budget entirely.
    // 1. Pinned rules
    if (pinned.length) take(pinned, pushSection('Pinned rules (follow strictly)', pinned.map(fmtMemLine), headRoom(PINNED_BUDGET)));

    // 2. Unpinned user feedback (preferences & conventions)
    if (feedback.length) take(feedback, pushSection('User preferences & conventions', feedback.map(fmtMemLine), headRoom(FEEDBACK_BUDGET)));

    // 3. Smart Recall: items matching this request (including archived ones on a strong match) and older activity
    const recalled = recallRelevant(project, prompt, { excludeMemIds: includedMemIds, excludeActIds: includedActIds, limit: 4 });
    const recallLines = [
      ...recalled.memories.map(fmtMemLine),
      ...recalled.activities.map((a) => `- [${toolLabel(a.tool)} · ${fmtShortDate(a.ts)}${branchOf(a)}] ${a.line}`),
    ];
    if (recallLines.length) {
      // Only what fits the budget counts as delivered; the rest stays eligible for later sections and turns.
      const n = pushSection('Relevant past context (matched to your request)', recallLines, headRoom(RECALL_BUDGET));
      for (const m of recalled.memories.slice(0, n)) { includedMemIds.add(m.id); newRecalledIds.add(m.id); trackSource(m.source_key); }
      for (const a of recalled.activities.slice(0, Math.max(0, n - recalled.memories.length))) { includedActIds.add(a.id); toolsFrom.add(a.tool); }
      recalledCount += n;
    }

    // 4. Newest decisions / gotchas / references (leave room for state, activity, servers)
    const core = allActive.filter((m) => !m.pinned && m.kind !== 'state' && m.kind !== 'feedback' && !includedMemIds.has(m.id));
    const coreReserve = Math.max(MAX_ITEM_CHARS + 120, Math.floor(budget * 0.52));
    if (core.length && budget > 120) take(core, pushSection('Decisions & gotchas', core.map(fmtMemLine), coreReserve));

    // 5. Active state
    const liveStates = states.filter((m) => !includedMemIds.has(m.id)).slice(0, STATE_CAP);
    if (liveStates.length) take(liveStates, pushSection('Current state', liveStates.map(fmtMemLine)));

    // 6. Recent activity in other sessions (with richer detail if still pending L1 extraction!)
    const acts = q('SELECT * FROM project_activity WHERE project = ? ORDER BY id DESC LIMIT 10').all(project)
      .filter((a) => a.key !== selfKey && a.key !== excludeSessionKey && !includedActIds.has(a.id))
      .slice(0, 5);
    if (acts.length) {
      const actLines = [];
      const refFiles = new Set();
      for (const a of acts) {
        const ref = sessionRefPath(project, a.key);
        if (ref) refFiles.add(ref);
        const unextracted = a.seq > (st.extracted_turn_seq || 0);
        if (unextracted && a.detail) {
          actLines.push(`- [${toolLabel(a.tool)} · ${fmtShortDate(a.ts)}${branchOf(a)} · latest] ${oneLine(a.detail)}`);
        } else {
          actLines.push(`- [${toolLabel(a.tool)} · ${fmtShortDate(a.ts)}${branchOf(a)}] ${a.line}`);
        }
        toolsFrom.add(a.tool);
        includedActIds.add(a.id);
      }
      if (refFiles.size) {
        const shown = [...refFiles].slice(0, 4);
        for (const r of shown) refsUsed.add(r);
        actLines.push(`Session detail logs (read if needed): ${shown.join(', ')}`);
      }
      actCount += pushSection('Recent activity in other sessions', actLines);
    }

    // 7. Live dev servers (this checkout's to reuse; other work areas' to leave alone)
    if (servers.length && serverSections(false) > 0) hasServerInfo = true;

    // 8. Bridge Claude Code's native auto-memory to non-Claude CLIs within remaining budget (clean line breaks, no orphan headings)
    if (tool !== 'claude' && includeClaudeMemory && budget > 220) {
      const cm = claudeMemory([cwd, project]);
      if (cm.length) {
        const cap = Math.min(900, budget - 60);
        const rawLines = redactSecrets(cm.join('\n')).split('\n').map((l) => l.trimEnd()).filter(Boolean);
        const pickedLines = [];
        let used = 0;
        for (const l of rawLines) {
          if (used + l.length + 1 > cap) break;
          pickedLines.push(l);
          used += l.length + 1;
        }
        while (pickedLines.length && /^#{1,6}\s/.test(pickedLines[pickedLines.length - 1])) pickedLines.pop();
        if (pickedLines.length) pushSection('Claude Code auto-memory (read-only)', pickedLines);
      }
    }
  } else {
    // Delta mode: only changes created by OTHER sessions (or user/dream) since seen.seq
    const changedMems = q('SELECT * FROM project_memory WHERE project = ? AND seq > ? ORDER BY seq ASC').all(project, seen.seq)
      .filter((m) => m.source_key !== selfKey && m.source_key !== excludeSessionKey);
    // Archiving keeps seq, but an item archived after a later update could still show up here: skip it.
    const activeDeltas = changedMems.filter((m) => !m.removed && m.tier !== 'archived');
    const removedDeltas = changedMems.filter((m) => m.removed);

    if (activeDeltas.length) {
      const n = pushSection('New / updated decisions & notes', activeDeltas.map(fmtMemLine));
      for (const m of activeDeltas.slice(0, n)) { includedMemIds.add(m.id); trackSource(m.source_key); }
      itemCount += n;
    }
    if (removedDeltas.length) {
      const n = pushSection('No longer applies / revoked', removedDeltas.map((m) => `- [removed ${m.kind}] ${m.text}`));
      for (const m of removedDeltas.slice(0, n)) trackSource(m.source_key);
      itemCount += n;
    }

    const newActs = q('SELECT * FROM project_activity WHERE project = ? AND seq > ? ORDER BY seq DESC LIMIT 8').all(project, seen.seq)
      .filter((a) => a.key !== selfKey && a.key !== excludeSessionKey)
      .slice(0, 4);
    if (newActs.length) {
      const actLines = [];
      const refFiles = new Set();
      for (const a of newActs) {
        const ref = sessionRefPath(project, a.key);
        if (ref) refFiles.add(ref);
        const unextracted = a.seq > (st.extracted_turn_seq || 0);
        actLines.push(unextracted && a.detail
          ? `- [${toolLabel(a.tool)} · ${fmtShortDate(a.ts)}${branchOf(a)}] ${oneLine(a.detail)}`
          : `- [${toolLabel(a.tool)} · ${fmtShortDate(a.ts)}${branchOf(a)}] ${a.line}`);
        toolsFrom.add(a.tool);
        includedActIds.add(a.id);
      }
      if (refFiles.size) {
        const shown = [...refFiles].slice(0, 3);
        for (const r of shown) refsUsed.add(r);
        actLines.push(`Session detail logs: ${shown.join(', ')}`);
      }
      actCount += pushSection('Recent activity in other sessions', actLines);
    }

    // Only inject dev servers if running set changed since seen
    if (servers.length && serversSig !== seen.serversSig && serverSections(true) > 0) hasServerInfo = true;

    // High-confidence Smart Recall for older topics not yet shown in this session
    const skipIds = new Set([...includedMemIds, ...(seen.recalledIds || [])]);
    const recalled = recallRelevant(project, prompt, { excludeMemIds: skipIds, excludeActIds: includedActIds, limit: 2, minScore: 4.5 });
    const recallLines = recalled.memories.map((m) => { newRecalledIds.add(m.id); trackSource(m.source_key); return fmtMemLine(m); });
    if (recallLines.length) recalledCount += pushSection('Relevant past project memory', recallLines);
  }

  const markSeen = (actualSessionId) => {
    const sid = actualSessionId || sessionId;
    if (sid) saveSeen(tool, sid, { project, seq: currentSeq, serversSig, recalledIds: [...newRecalledIds] });
  };

  if (!sections.length) {
    // Nothing to inject: keep prompt untouched (0 extra tokens, prompt cache preserved)
    return { wirePrompt: prompt, memoryEvent: null, markSeen };
  }

  const block = `${HEADER}\n${sections.join('\n\n')}\n${FOOTER}`;
  const wirePrompt = `${prompt}\n\n${block}`;
  if (area && !isGone(area)) await copyMemoryFilesTo(project, area.path, refsUsed);
  const memoryEvent = {
    t: 'memory',
    project,
    mode: isFull ? 'full' : 'delta',
    items: itemCount,
    activities: actCount,
    recalled: recalledCount,
    servers: hasServerInfo ? servers.length : 0,
    from: [...toolsFrom],
    // Exactly what was appended to the prompt (<= 4,000 chars, secrets already redacted), so the chat can show it.
    sections: sections.map((sec) => {
      const [head, ...lines] = sec.split('\n');
      return { title: head.replace(/^##\s*/, ''), lines };
    }),
  };

  return { wirePrompt, memoryEvent, markSeen };
}

// ---------- CRUD & UI API helpers ----------
const itemDto = (r) => ({
  id: r.id, kind: r.kind, text: r.text, tags: r.tags || '', sourceKey: r.source_key,
  sourceTool: sourceTool(r.source_key), branch: r.branch || null, pinned: Boolean(r.pinned),
  archived: r.tier === 'archived', archivedAt: r.archived_at || null,
  created: r.created, updated: r.updated, seq: r.seq,
});

export function listMemory(project, { query = '' } = {}) {
  const st = ensureState(project);
  const meta = getProjectMeta(project);
  const all = q('SELECT * FROM project_memory WHERE project = ? AND removed = 0 ORDER BY pinned DESC, updated DESC').all(project);
  let items = all.filter((m) => m.tier !== 'archived');
  let archived = all.filter((m) => m.tier === 'archived').sort((a, b) => (b.archived_at || 0) - (a.archived_at || 0));
  if (query && query.trim()) {
    const tokens = tokenizeSearch(query);
    if (tokens.length) {
      const df = new Map();
      for (const m of all) {
        const low = `${m.text} ${m.tags || ''}`.toLowerCase();
        for (const t of tokens) if (low.includes(t)) df.set(t, (df.get(t) || 0) + 1);
      }
      const rank = (list) => list
        .map((m) => ({ m, sc: scoreDocument(m.text, m.tags, tokens, df, all.length) }))
        .filter((x) => x.sc > 0)
        .sort((a, b) => b.sc - a.sc)
        .map((x) => x.m);
      items = rank(items);
      archived = rank(archived);
    }
  }
  const activities = q('SELECT id, key, tool, branch, ts, line FROM project_activity WHERE project = ? ORDER BY id DESC LIMIT 10').all(project);
  return {
    project,
    enabled: isMemoryEnabled(project),
    memoryOff: Boolean(meta?.memory_off),
    globalEnabled: getSettings().sharedMemory !== false,
    items: items.map(itemDto),
    archived: archived.map(itemDto),
    activities,
    stats: {
      seq: st.seq,
      archived: archived.length,
      extractionsSinceDream: st.extractions_since_dream || 0,
      lastDreamAt: st.last_dream_at || null,
    },
  };
}

export async function addMemoryItem(project, { kind = 'decision', text, tags = null, pinned = false, sourceKey = 'user', branch = null } = {}) {
  const clean = clipItemText(redactSecrets(text || ''));
  if (!clean) throw new Error('empty memory text');
  const k = normalizeKind(kind);
  const seq = nextSeq(project);
  const now = Date.now();
  const cleanTags = tags ? clip(oneLine(redactSecrets(tags)), 120) : null;
  const info = q('INSERT INTO project_memory (project, kind, text, tags, source_key, branch, pinned, created, updated, seq, removed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)')
    .run(project, k, clean, cleanTags, sourceKey, branch, pinned ? 1 : 0, now, now, seq);
  const row = q('SELECT * FROM project_memory WHERE id = ?').get(info.lastInsertRowid);
  await mirrorMemoryFiles(project);
  return itemDto(row);
}

/**
 * Edit an item. `archived: true` archives it quietly (no seq bump, so no "revoked" delta). Any other
 * edit of an archived item, or `archived: false`, brings it back to active and announces it as updated.
 */
export async function updateMemoryItem(project, id, patch = {}) {
  const cur = q('SELECT * FROM project_memory WHERE id = ? AND project = ? AND removed = 0').get(Number(id), project);
  if (!cur) return null;
  if (patch.archived === true) {
    if (cur.tier !== 'archived') q("UPDATE project_memory SET tier = 'archived', archived_at = ?, pinned = 0 WHERE id = ?").run(Date.now(), cur.id);
    await mirrorMemoryFiles(project);
    return itemDto(q('SELECT * FROM project_memory WHERE id = ?').get(cur.id));
  }
  const nextKind = patch.kind !== undefined ? normalizeKind(patch.kind) : cur.kind;
  const nextText = patch.text !== undefined ? clipItemText(redactSecrets(patch.text)) : cur.text;
  if (!nextText) throw new Error('empty memory text');
  const nextTags = patch.tags !== undefined ? (patch.tags ? clip(oneLine(redactSecrets(patch.tags)), 120) : null) : cur.tags;
  const nextPinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : cur.pinned;
  const seq = nextSeq(project);
  const now = Date.now();
  q("UPDATE project_memory SET kind = ?, text = ?, tags = ?, pinned = ?, tier = 'active', archived_at = NULL, updated = ?, seq = ? WHERE id = ?")
    .run(nextKind, nextText, nextTags, nextPinned, now, seq, cur.id);
  const row = q('SELECT * FROM project_memory WHERE id = ?').get(cur.id);
  await mirrorMemoryFiles(project);
  return itemDto(row);
}

export async function deleteMemoryItem(project, id) {
  const cur = q('SELECT * FROM project_memory WHERE id = ? AND project = ? AND removed = 0').get(Number(id), project);
  if (!cur) return false;
  const seq = nextSeq(project);
  q("UPDATE project_memory SET removed = 1, removed_reason = 'user', source_key = 'user', updated = ?, seq = ? WHERE id = ?")
    .run(Date.now(), seq, cur.id);
  await mirrorMemoryFiles(project);
  return true;
}
