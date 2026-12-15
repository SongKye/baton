// Pi coding-agent sessions (earendil-works/pi, npm @earendil-works/pi-coding-agent):
//   Default:  ~/.pi/agent/sessions/--<encoded-path>--/<timestamp>_<session-id>.jsonl
//   Custom:   PI_CODING_AGENT_SESSION_DIR or `sessionDir` in ~/.pi/agent/settings.json / <cwd>/.pi/settings.json
//
// Each JSONL file starts with a SessionHeader (`type: "session"`) followed by tree entries linked via
// `id` / `parentId` (v2/v3) or a flat linear sequence (v1). Branching (/tree, /fork) appends new leaves
// in place; Baton reconstructs the active linear timeline by walking from the latest leaf back to root,
// matching Pi's SessionManager.buildSessionPath().
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PI_AGENT_DIR, PI_SESSIONS_DIR } from '../env.js';
import { getKV, setKV } from '../store.js';
import { isTempCwd } from '../projects.js';
import { cleanPrompt, clip, oneLine, statSafe } from '../util.js';
import { summarizeTool, toolOutputText } from './common.js';
import { tr } from '../i18n.js';

const cache = new Map(); // file -> { mtimeMs, size, summary }
const batonIds = () => new Set(getKV('baton_pi_ids', []) || []);

// Common provider credential env vars recognized by Pi's built-in providers.
const PI_AUTH_ENV_KEYS = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_FEDERATION_RULE_ID',
  'OPENAI_API_KEY', 'AZURE_OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
  'OPENROUTER_API_KEY', 'GROQ_API_KEY', 'MISTRAL_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY',
  'CEREBRAS_API_KEY', 'HF_TOKEN', 'VERCEL_AI_GATEWAY_API_KEY',
  'AWS_ACCESS_KEY_ID', 'AWS_PROFILE', 'AWS_BEARER_TOKEN_BEDROCK', 'GOOGLE_CLOUD_PROJECT',
];

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const fileMtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
const expandUserPath = (p, base = null) => {
  const s = String(p || '').trim();
  if (!s) return null;
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) {
    return path.resolve(s.replace(/^~(?=$|[\\/])/, os.homedir()));
  }
  return base && !path.isAbsolute(s) ? path.resolve(base, s) : path.resolve(s);
};

/** Match Pi SessionManager.getDefaultSessionDirPath encoding byte-for-byte. */
export function encodePiCwd(cwd) {
  const resolved = path.resolve(String(cwd || ''));
  return `--${resolved.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;
}

/** Resolve Pi's active session storage directory for a working folder (matches Pi main.ts priority). */
export function piEffectiveSessionDir(cwd, { agentDir = PI_AGENT_DIR, env = process.env } = {}) {
  const envDir = expandUserPath(env.PI_CODING_AGENT_SESSION_DIR);
  if (envDir) return { dir: envDir, isCustom: true };
  if (cwd) {
    const projCfg = readJson(path.join(path.resolve(cwd), '.pi', 'settings.json'));
    const projDir = expandUserPath(projCfg?.sessionDir, path.resolve(cwd));
    if (projDir) return { dir: projDir, isCustom: true };
  }
  const globalCfg = readJson(path.join(agentDir, 'settings.json'));
  const globalDir = expandUserPath(globalCfg?.sessionDir);
  if (globalDir) return { dir: globalDir, isCustom: true };
  return { dir: path.join(agentDir, 'sessions', encodePiCwd(cwd || os.homedir())), isCustom: false };
}

/** Remember any project-local `.pi/settings.json` `sessionDir` so listPi() discovers sessions saved there. */
export function rememberPiSessionDir(cwd, { agentDir = PI_AGENT_DIR, env = process.env } = {}) {
  if (!cwd) return null;
  try {
    const projCfg = readJson(path.join(path.resolve(cwd), '.pi', 'settings.json'));
    const projDir = expandUserPath(projCfg?.sessionDir, path.resolve(cwd));
    if (!projDir) return null;
    const defaultRoot = path.join(agentDir, 'sessions');
    const envDir = expandUserPath(env.PI_CODING_AGENT_SESSION_DIR);
    if (projDir === defaultRoot || projDir === envDir) return projDir;
    const cur = new Set(getKV('pi_extra_session_dirs', []) || []);
    if (!cur.has(projDir)) {
      cur.add(projDir);
      setKV('pi_extra_session_dirs', [...cur].slice(-64));
    }
    return projDir;
  } catch { return null; }
}

/** All session roots listPi() should scan (default + env + global settings.json sessionDir + remembered project dirs). */
export function piSessionScanDirs({ agentDir = PI_AGENT_DIR, env = process.env } = {}) {
  const raw = [];
  const add = (p) => { const r = expandUserPath(p); if (r) raw.push(r); };
  add(PI_SESSIONS_DIR);
  add(path.join(agentDir, 'sessions'));
  if (env.PI_CODING_AGENT_SESSION_DIR) add(env.PI_CODING_AGENT_SESSION_DIR);
  const globalCfg = readJson(path.join(agentDir, 'settings.json'));
  if (globalCfg?.sessionDir) add(globalCfg.sessionDir);
  for (const extra of getKV('pi_extra_session_dirs', []) || []) add(extra);

  // Deduplicate and drop paths nested inside another scanned ancestor
  const unique = [...new Set(raw)].sort((a, b) => a.length - b.length);
  const out = [];
  for (const dir of unique) {
    if (out.some((anc) => {
      const rel = path.relative(anc, dir);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    })) continue;
    out.push(dir);
  }
  return out;
}

/**
 * Move/update a Pi session `.jsonl` file so Pi natively resolves it as local in `target`:
 * rewrites line 1 (`SessionHeader.cwd = target`) atomically and moves the file to `piEffectiveSessionDir(target)`.
 * Returns the new file path, or null when already at `target` with matching `header.cwd`.
 */
export async function movePiSessionFile(s, target, { agentDir = PI_AGENT_DIR, env = process.env } = {}) {
  if (!s?.file || !fs.existsSync(s.file)) return null;
  const targetCwd = path.resolve(target);
  const raw = await fsp.readFile(s.file, 'utf8');
  const nl = raw.indexOf('\n');
  const firstRaw = nl >= 0 ? raw.slice(0, nl) : raw;
  const rest = nl >= 0 ? raw.slice(nl) : '';
  const hasCr = firstRaw.endsWith('\r');
  let header;
  try { header = JSON.parse(hasCr ? firstRaw.slice(0, -1) : firstRaw); } catch {
    throw new Error(tr('Pi 세션 헤더를 읽을 수 없어요'));
  }
  if (!header || header.type !== 'session') throw new Error(tr('올바른 Pi 세션 파일이 아니에요'));

  const { dir: destDir } = piEffectiveSessionDir(targetCwd, { agentDir, env });
  const dest = path.join(destDir, path.basename(s.file));
  const samePath = path.resolve(dest) === path.resolve(s.file);
  const sameCwd = header.cwd && path.resolve(header.cwd) === targetCwd;
  if (samePath && sameCwd) return null;

  header.cwd = targetCwd;
  const updated = JSON.stringify(header) + (hasCr ? '\r' : '') + rest;
  await fsp.mkdir(destDir, { recursive: true });
  const tmp = path.join(destDir, `.${path.basename(dest)}.baton-${process.pid}-${Date.now()}.tmp`);
  try {
    await fsp.writeFile(tmp, updated, 'utf8');
    await fsp.rename(tmp, dest);
  } catch (e) {
    await fsp.unlink(tmp).catch(() => {});
    throw e;
  }
  if (!samePath) {
    await fsp.unlink(s.file).catch(() => {});
  }
  cache.delete(s.file);
  cache.delete(dest);
  rememberPiSessionDir(targetCwd, { agentDir, env });
  return dest;
}

/** Strict LF-only JSONL reader (Pi's spec warns Node readline splits on U+2028/U+2029 inside JSON strings). */
async function readPiEntries(file) {
  const entries = [];
  let buf = '';
  const stream = fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 17 });
  const pushLine = (raw) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1).trim() : raw.trim();
    if (!line || line[0] !== '{') return;
    try { entries.push(JSON.parse(line)); } catch { /* skip malformed line */ }
  };
  try {
    for await (const chunk of stream) {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        pushLine(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    if (buf) pushLine(buf);
  } finally {
    stream.destroy();
  }
  return entries;
}

/**
 * Reconstruct the active linear path from the newest leaf to the root (matching Pi's SessionManager).
 * Supports v1 linear files (entries without `id`) and guards against cycles.
 */
export function buildPiBranch(entries) {
  const nodes = entries.filter((e) => e && e.type !== 'session');
  if (!nodes.length) return [];
  const leaf = nodes[nodes.length - 1];
  if (!leaf.id) return nodes; // v1 linear session
  const byId = new Map();
  for (const e of nodes) if (e.id) byId.set(e.id, e);
  const pathOut = [];
  const visited = new Set();
  let cur = leaf;
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    pathOut.push(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : null;
  }
  pathOut.reverse();
  return pathOut;
}

function cleanPiUserText(content) {
  return cleanPrompt(contentText(content).replace(/\s*<file name="[^"]*"><\/file>\s*/g, '\n')).trim();
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((p) => p?.type === 'text' && p.text).map((p) => p.text).join('\n');
  return '';
}

function formatModel(provider, modelId) {
  const m = String(modelId || '').trim();
  if (!m) return null;
  const p = String(provider || '').trim();
  if (!p || m.includes('/')) return m;
  return `${p}/${m}`;
}

function fallbackSessionId(file) {
  const base = path.basename(file, '.jsonl');
  // Pi filenames are "<timestamp>_<session-id>.jsonl" (e.g. "2026-12-15T10-00-00-000Z_019...jsonl")
  const idx = base.indexOf('_');
  return idx > 0 && idx < base.length - 1 ? base.slice(idx + 1) : base;
}

function entryTs(e) {
  if (typeof e?.message?.timestamp === 'number' && Number.isFinite(e.message.timestamp)) return e.message.timestamp;
  if (e?.timestamp) {
    const parsed = Date.parse(e.timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

async function walkJsonl(dir, out, seenDirs) {
  let real = dir;
  try { real = await fsp.realpath(dir); } catch { return; }
  if (seenDirs.has(real)) return;
  seenDirs.add(real);
  let ents = [];
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walkJsonl(p, out, seenDirs);
    else if (e.name.endsWith('.jsonl')) out.push(p);
  }
}

async function summarize(file, st, ids) {
  const entries = await readPiEntries(file);
  if (!entries.length) return null;
  const header = entries.find((e) => e.type === 'session') || null;
  const id = (typeof header?.id === 'string' && header.id.trim()) || fallbackSessionId(file);
  const cwd = typeof header?.cwd === 'string' && header.cwd.trim() ? header.cwd : null;
  const created = (header?.timestamp && Date.parse(header.timestamp)) || st.birthtimeMs || st.mtimeMs;
  const branch = buildPiBranch(entries);

  let sessionName = null;
  let firstPrompt = null;
  let lastPrompt = null;
  let lastReply = null;
  let updated = created;
  let progress = 0;
  let model = null;

  for (const e of branch) {
    const ts = entryTs(e);
    if (ts && ts > updated) updated = ts;
    if (e.type === 'session_info') {
      sessionName = typeof e.name === 'string' && e.name.trim() ? e.name.trim() : null;
      continue;
    }
    if (e.type === 'model_change') {
      const m = formatModel(e.provider, e.modelId);
      if (m) model = m;
      continue;
    }
    if (e.type !== 'message' || !e.message) continue;
    const m = e.message;
    if (m.role === 'user') {
      const raw = cleanPiUserText(m.content);
      if (raw) {
        if (!firstPrompt) firstPrompt = raw;
        lastPrompt = raw;
      }
      if (ts && ts > progress) progress = ts;
    } else if (m.role === 'assistant') {
      const txt = contentText(m.content).trim();
      if (txt) lastReply = txt;
      const fmt = formatModel(m.provider, m.model);
      if (fmt) model = fmt;
      if (ts && ts > progress) progress = ts;
    }
  }

  if (!firstPrompt && !lastPrompt && !lastReply && !sessionName) return null;
  const isTmp = isTempCwd(cwd);
  return {
    tool: 'pi',
    id,
    title: sessionName || clip(oneLine(firstPrompt || lastPrompt), 80) || tr('(제목 없음)'),
    cwd,
    created,
    updated: updated || st.mtimeMs,
    progress,
    firstPrompt: clip(oneLine(firstPrompt), 240),
    lastPrompt: clip(oneLine(lastPrompt), 240),
    lastReply: clip(oneLine(lastReply), 400),
    model,
    automated: !ids.has(id) && Boolean(isTmp),
    file,
    size: st.size,
  };
}

export async function listPi() {
  const files = [];
  const seenDirs = new Set();
  for (const dir of piSessionScanDirs()) await walkJsonl(dir, files, seenDirs);
  const ids = batonIds();
  const seen = new Set();
  const byId = new Map();
  for (const file of files) {
    const key = path.resolve(file);
    if (seen.has(key)) continue;
    seen.add(key);
    const st = await statSafe(file);
    if (!st) continue;
    let summary;
    const c = cache.get(file);
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size && !(c.summary?.automated && ids.has(c.summary.id))) {
      summary = c.summary;
    } else {
      try { summary = await summarize(file, st, ids); } catch { summary = null; }
      cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, summary });
    }
    if (!summary) continue;
    const prev = byId.get(summary.id);
    if (!prev || (summary.updated || 0) >= (prev.updated || 0)) byId.set(summary.id, summary);
  }
  for (const k of cache.keys()) if (!seen.has(path.resolve(k))) cache.delete(k);
  return [...byId.values()];
}

/** Full active-branch transcript as unified Baton messages. */
export async function readPi(file) {
  const entries = await readPiEntries(file);
  const branch = buildPiBranch(entries);
  const msgs = [];
  const toolById = new Map();

  for (const e of branch) {
    const ts = entryTs(e);
    if (e.type === 'compaction') {
      msgs.push({ role: 'system', text: tr('대화가 압축(compact)되었어요'), ts });
      continue;
    }
    if (e.type === 'branch_summary' && typeof e.summary === 'string' && e.summary.trim()) {
      msgs.push({ role: 'system', text: e.summary.trim(), ts });
      continue;
    }
    if (e.type === 'custom_message' && e.display !== false) {
      const text = contentText(e.content).trim();
      if (text) msgs.push({ role: 'system', text, ts });
      continue;
    }
    if (e.type !== 'message' || !e.message) continue;
    const m = e.message;

    if (m.role === 'user') {
      const c = m.content;
      const images = Array.isArray(c) ? c.filter((p) => p?.type === 'image').length : 0;
      const text = cleanPiUserText(c);
      if (text || images) msgs.push({ role: 'user', text, ts, ...(images ? { images } : {}) });
    } else if (m.role === 'assistant') {
      const model = formatModel(m.provider, m.model) || undefined;
      const blocks = Array.isArray(m.content) ? m.content : [];
      for (const p of blocks) {
        if (!p || typeof p !== 'object') continue;
        if (p.type === 'thinking' && p.thinking?.trim()) {
          msgs.push({ role: 'thinking', text: p.thinking, ts });
        } else if (p.type === 'text' && p.text?.trim()) {
          msgs.push({ role: 'assistant', text: p.text, ts, ...(model ? { model } : {}) });
        } else if (p.type === 'toolCall') {
          const name = p.name || 'tool';
          const input = p.arguments ?? {};
          const row = { role: 'tool', ts, tool: { name, summary: summarizeTool(name, input), input } };
          if (p.id) toolById.set(p.id, row);
          msgs.push(row);
        }
      }
      if (m.stopReason === 'length') {
        msgs.push({ role: 'system', text: tr('출력 토큰 한도에 도달해 응답이 중간에 잘렸어요'), ts });
      } else if ((m.stopReason === 'error' || m.stopReason === 'aborted') && m.errorMessage) {
        msgs.push({ role: 'system', text: String(m.errorMessage), ts });
      }
    } else if (m.role === 'toolResult') {
      const target = m.toolCallId ? toolById.get(m.toolCallId) : null;
      if (target) {
        target.tool.output = toolOutputText(m.content);
        target.tool.error = Boolean(m.isError);
      }
    } else if (m.role === 'bashExecution') {
      const input = { command: m.command || '' };
      const failed = Boolean(m.cancelled || (typeof m.exitCode === 'number' && m.exitCode !== 0));
      msgs.push({
        role: 'tool',
        ts,
        tool: { name: 'bash', summary: summarizeTool('bash', input), input, output: m.output || undefined, error: failed },
      });
    } else if (m.role === 'custom' && m.display !== false) {
      const text = contentText(m.content).trim();
      if (text) msgs.push({ role: 'system', text, ts });
    }
  }
  return msgs;
}

/** Whether Pi has at least one configured provider (auth.json, models.json custom providers, or provider API key env). */
export function piSignedIn(env = process.env) {
  const auth = readJson(path.join(PI_AGENT_DIR, 'auth.json'));
  if (auth && typeof auth === 'object' && !Array.isArray(auth)) {
    if (Object.values(auth).some((v) => v && (typeof v === 'object' ? Object.keys(v).length > 0 : String(v).trim().length > 0))) return true;
  }
  const models = readJson(path.join(PI_AGENT_DIR, 'models.json'));
  if (models?.providers && typeof models.providers === 'object' && Object.keys(models.providers).length > 0) return true;
  return PI_AUTH_ENV_KEYS.some((k) => Boolean(env[k] && String(env[k]).trim()));
}

/** Changes whenever Pi auth, models or settings files change (so the model list refreshes without restarting). Never reads secrets. */
export function piAuthStamp() {
  return [
    fileMtime(path.join(PI_AGENT_DIR, 'auth.json')),
    fileMtime(path.join(PI_AGENT_DIR, 'models.json')),
    fileMtime(path.join(PI_AGENT_DIR, 'settings.json')),
  ].join(':');
}
