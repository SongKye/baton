// Pi coding-agent sessions (earendil-works/pi, npm @earendil-works/pi-coding-agent):
//   ~/.pi/agent/sessions/--<encoded-path>--/<timestamp>_<session-id>.jsonl
//
// Each JSONL file starts with a SessionHeader (`type: "session"`) followed by tree entries linked via
// `id` / `parentId` (v2/v3) or a flat linear sequence (v1). Branching (/tree, /fork) appends new leaves
// in place; Baton reconstructs the active linear timeline by walking from the latest leaf back to root,
// matching Pi's SessionManager.buildSessionPath().
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PI_AGENT_DIR, PI_SESSIONS_DIR } from '../env.js';
import { getKV } from '../store.js';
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

async function walkJsonl(dir, out) {
  let ents = [];
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walkJsonl(p, out);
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
  await walkJsonl(PI_SESSIONS_DIR, files);
  const ids = batonIds();
  const seen = new Set(files);
  const out = [];
  for (const file of files) {
    const st = await statSafe(file);
    if (!st) continue;
    const c = cache.get(file);
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size && !(c.summary?.automated && ids.has(c.summary.id))) {
      if (c.summary) out.push(c.summary);
      continue;
    }
    let summary = null;
    try { summary = await summarize(file, st, ids); } catch { summary = null; }
    cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, summary });
    if (summary) out.push(summary);
  }
  for (const k of cache.keys()) if (!seen.has(k)) cache.delete(k);
  return out;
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
      if ((m.stopReason === 'error' || m.stopReason === 'aborted') && m.errorMessage) {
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
