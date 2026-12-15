// Model catalogs for each CLI, with the *actual* default model/effort spelled out.
// Defaults come from (1) what a Baton run without --model/--effort really used (recorded on run end),
// (2) the CLI's own config file, (3) recent session logs.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { HOME } from './util.js';
import { childEnv } from './runner.js';
import { getKV, setKV } from './store.js';
import { binFor, TOOLS } from './tools.js';
import { runCli, spawnCli } from './platform.js';
import { tr } from './i18n.js';
import { claudeProviderCached, codexProvider } from './providers.js';
import { CLAUDE_HOME, CODEX_HOME, PI_AGENT_DIR } from './env.js';
import { opencodeCredentialStamp } from './sources/opencode.js';
import { piAuthStamp } from './sources/pi.js';

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };

// ---------------------------------------------------------------- claude
const CLAUDE_KNOWN = ['claude-fable-5-1', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];

/** "claude-opus-5-5" -> "Opus 5.5"; "claude-sonnet-4-5-20250929" -> "Sonnet 4.5" */
/** Bedrock / Vertex / ARN spellings -> plain "claude-<family>-<ver>" so they can be prettified. */
export function normalizeClaudeId(id) {
  return String(id || '')
    .replace(/^.*\//, '') // ARN / inference-profile path
    .replace(/^(?:us|eu|apac|global|jp|au)\./, '') // cross-region inference prefix
    .replace(/^anthropic\./, '')
    .replace(/-v\d+(?::\d+)?$/, '') // Bedrock version suffix
    .replace(/@\d{8}$/, ''); // Vertex date suffix
}
export function prettyClaude(id) {
  const n = normalizeClaudeId(id);
  const cap = (f) => `${f[0].toUpperCase()}${f.slice(1)}`;
  let m = n.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/);
  if (m) return `${cap(m[1])} ${m[2]}${m[3] ? '.' + m[3] : ''}${m[4] ? ' (1M)' : ''}`;
  m = n.match(/^claude-(\d+)(?:-(\d{1,2}))?-([a-z]+)(?:-\d{8})?$/); // older "claude-3-5-sonnet" naming
  if (m) return `${cap(m[3])} ${m[1]}${m[2] ? '.' + m[2] : ''}`;
  return id;
}
const ver = (id) => { const m = String(id).match(/-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/); return m ? +m[1] * 100 + +(m[2] || 0) : 0; };

function claudeKnownIds() {
  const seen = new Set(CLAUDE_KNOWN);
  for (const id of getKV('claude_seen_models', []) || []) seen.add(id);
  return [...seen];
}
/** Newest concrete model id for an alias (opus -> claude-opus-5-5). */
export function resolveClaudeAlias(alias) {
  if (!FAMILIES.includes(alias)) return alias;
  const ids = claudeKnownIds().filter((id) => id.startsWith(`claude-${alias}-`) && !id.includes('['));
  return ids.sort((a, b) => ver(b) - ver(a))[0] || alias;
}
export function noteClaudeModels(ids) {
  const cur = new Set(getKV('claude_seen_models', []) || []);
  const before = cur.size;
  for (const id of ids) if (/^claude-[a-z]+-\d/.test(id)) cur.add(id);
  if (cur.size !== before) setKV('claude_seen_models', [...cur]);
}

function claudeCatalog() {
  const prov = claudeProviderCached();
  if (prov && !prov.subscription) return claudeCompanyCatalog(prov);
  const settings = readJson(path.join(CLAUDE_HOME, 'settings.json')) || {};
  const obs = getKV('observed_default_claude', null);
  const cfgModel = settings.model || null;
  const defModel = obs?.model || (cfgModel ? resolveClaudeAlias(cfgModel) : null);
  const defEffort = obs?.effort || settings.effortLevel || null;
  const ids = claudeKnownIds().sort((a, b) => (FAMILIES.indexOf(a.split('-')[1]) - FAMILIES.indexOf(b.split('-')[1])) || ver(b) - ver(a));
  const models = [{
    id: '', label: tr('기본값 · {model}', { model: defModel ? prettyClaude(defModel) : tr('알 수 없음') }), short: defModel ? prettyClaude(defModel) : tr('기본'),
    desc: cfgModel ? tr('~/.claude/settings.json의 "{v}"', { v: cfgModel }) + (obs ? ` · ${tr('실제 실행에서 확인됨')}` : '') : tr('Claude Code 계정 기본값'),
  }];
  for (const f of FAMILIES) {
    const r = resolveClaudeAlias(f);
    if (r === f) continue;
    models.push({ id: f, label: tr('{family} 최신', { family: `${f[0].toUpperCase()}${f.slice(1)}` }), short: prettyClaude(r), desc: tr('지금은 {name} ({id}) · 새 버전이 나오면 자동으로 바뀌어요', { name: prettyClaude(r), id: r }) });
  }
  for (const id of ids) models.push({ id, label: prettyClaude(id), short: prettyClaude(id), desc: `${id} · ${tr('버전 고정')}` });
  return {
    models,
    efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'],
    defaults: { model: defModel, effort: defEffort },
  };
}

/** Bedrock / Vertex / Foundry / gateway: first-party ids may not exist there — use aliases and configured ids. */
function claudeCompanyCatalog(prov) {
  const m = prov.models || {};
  const obs = getKV('observed_default_claude', null);
  const def = m.main || obs?.model || null;
  const models = [{ id: '', label: tr('기본값 · {model}', { model: def ? prettyClaude(def) : prov.label }), short: def ? prettyClaude(def) : tr('기본'), desc: `${prov.label}${prov.region ? ` · ${prov.region}` : ''}${def ? ` · ${def}` : ''}` }];
  for (const f of ['opus', 'sonnet', 'haiku']) {
    models.push({ id: f, label: `${f[0].toUpperCase()}${f.slice(1)}`, short: m[f] ? prettyClaude(m[f]) : `${f[0].toUpperCase()}${f.slice(1)}`, desc: m[f] ? m[f] : tr('{provider}에서 Claude Code가 고르는 {family} 모델', { provider: prov.label, family: f }) });
  }
  const seen = new Set(models.map((x) => x.id));
  for (const id of [m.main, m.opus, m.sonnet, m.haiku].filter(Boolean)) if (!seen.has(id)) { seen.add(id); models.push({ id, label: prettyClaude(id), short: prettyClaude(id), desc: id }); }
  return { models, efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'], defaults: { model: def, effort: obs?.effort || null }, provider: prov.label, freeform: true };
}

// ---------------------------------------------------------------- codex
// Codex only writes models_cache.json after it has run once, so right after signing in there was no
// list at all. `codex debug models` fetches the catalog for the signed-in account (and refreshes that
// file), so run it in the background: every 6h once it works, every 2 min while it doesn't.
const codexList = { at: 0, ok: false, models: null };
function refreshCodexModels() {
  if (Date.now() - codexList.at < (codexList.ok ? 6 * 3600 * 1000 : 120 * 1000)) return;
  codexList.at = Date.now();
  const bin = binFor('codex');
  if (!bin) return;
  runCli(bin, ['debug', 'models'], { timeout: 60000, cwd: HOME }).then(({ stdout, code }) => {
    if (code !== 0) { codexList.ok = false; return; }
    let models = null;
    try { models = JSON.parse(stdout).models; } catch { /* not json */ }
    codexList.ok = Boolean(models?.length);
    if (codexList.ok) codexList.models = models;
  }).catch(() => { codexList.ok = false; });
}

function codexCatalog() {
  let cfgModel = null; let cfgEffort = null;
  try {
    const cfg = fs.readFileSync(path.join(CODEX_HOME, 'config.toml'), 'utf8').split(/^\[/m)[0]; // top-level keys only
    cfgModel = cfg.match(/^model\s*=\s*"([^"]+)"/m)?.[1] || null;
    cfgEffort = cfg.match(/^model_reasoning_effort\s*=\s*"([^"]+)"/m)?.[1] || null;
  } catch { /* ignore */ }
  const prov = codexProvider();
  if (prov.kind === 'custom' && getKV('codex_default_fallback', null)) setKV('codex_default_fallback', null);
  if (prov.kind === 'custom') {
    return {
      models: [{ id: '', label: tr('기본값 · {model}', { model: cfgModel || prov.label }), short: cfgModel || tr('기본'), desc: `${prov.label}${prov.baseUrl ? ` · ${prov.baseUrl}` : ''}` }],
      efforts: ['', 'minimal', 'low', 'medium', 'high'], defaults: { model: cfgModel, effort: cfgEffort }, provider: prov.label, freeform: true,
    };
  }
  refreshCodexModels();
  const cached = readJson(path.join(CODEX_HOME, 'models_cache.json'))?.models;
  const list = (codexList.models || cached || [])
    .filter((m) => m.slug && m.visibility !== 'hide' && !/auto-review/.test(m.slug))
    .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
  const name = (slug) => list.find((m) => m.slug === slug)?.display_name || slug;
  const obs = getKV('observed_default_codex', null);
  // An old config.toml can pin a model the account no longer offers (e.g. "gpt-5-codex": "not supported
  // when using Codex with a ChatGPT account"), which makes every default run fail. When the account's
  // list is known and doesn't have it, the default sends the account's first model instead (runner reads
  // codexDefaultFallback(), which re-checks provider/account/config). config.toml itself is left alone.
  const offered = new Set((codexList.models || cached || []).map((m) => m.slug));
  const stale = Boolean(prov.subscription && cfgModel && list.length && !offered.has(cfgModel));
  const fallback = stale ? list[0].slug : null;
  const want = fallback ? { model: fallback, accountId: prov.accountId, configModel: cfgModel } : null;
  if (JSON.stringify(getKV('codex_default_fallback', null)) !== JSON.stringify(want)) setKV('codex_default_fallback', want);
  const defModel = fallback || cfgModel || obs?.model || list[0]?.slug || null;
  const effortFor = (slug) => cfgEffort || list.find((m) => m.slug === slug)?.default_reasoning_level || null;
  const models = [{
    id: '', label: tr('기본값 · {model}', { model: defModel ? name(defModel) : tr('알 수 없음') }), short: defModel ? name(defModel) : tr('기본'),
    desc: stale ? tr('~/.codex/config.toml의 "{v}"는 이 계정에서 쓸 수 없어서 대신 써요', { v: cfgModel })
      : cfgModel ? tr('~/.codex/config.toml의 model = "{v}"', { v: cfgModel }) : tr('Codex 계정 기본값'), defaultEffort: effortFor(defModel),
  }];
  const efforts = new Set(['']);
  for (const m of list) {
    const levels = (m.supported_reasoning_levels || []).map((x) => x.effort);
    levels.forEach((e) => efforts.add(e));
    models.push({ id: m.slug, label: m.display_name || m.slug, short: m.display_name || m.slug, desc: [m.slug !== m.display_name ? m.slug : '', m.description].filter(Boolean).join(' · ').slice(0, 120), efforts: levels, defaultEffort: effortFor(m.slug) });
  }
  return {
    models,
    efforts: efforts.size > 1 ? [...efforts] : ['', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    defaults: { model: defModel, effort: effortFor(defModel), effortSource: cfgEffort ? 'config' : 'model' },
  };
}

// ---------------------------------------------------------------- agy
let agyCache = { at: 0, models: [], ok: false };
function refreshAgy() {
  execFile('agy', ['models'], { timeout: 30000, env: childEnv() }, (err, stdout) => {
    if (err) { agyCache.ok = false; return; }
    const models = [];
    for (const line of stdout.split('\n')) {
      const m = line.match(/^(\S+)\t(.+)$/);
      if (m) models.push({ id: m[1], label: m[2].trim() });
    }
    agyCache.ok = models.length > 0;
    if (models.length) agyCache = { at: Date.now(), models, ok: true };
  });
}
const agyEffortOf = (id) => String(id || '').match(/-(minimal|low|medium|high|xhigh|max)$/)?.[1] || null;

export function groupAgyModels(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const effort = agyEffortOf(entry.id);
    const base = effort ? entry.id.slice(0, -effort.length - 1) : entry.id;
    if (!groups.has(base)) {
      const label = effort ? entry.label.replace(/\s*\((minimal|low|medium|high|xhigh|max)\)$/i, '') : entry.label;
      groups.set(base, { id: entry.id, label, short: label, desc: base,
        defaultEffort: effort, efforts: [], variants: {} });
    }
    const group = groups.get(base);
    if (effort) { group.efforts.push(effort); group.variants[effort] = entry.id; }
  }
  const order = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  return [...groups.values()].map((group) => ({ ...group, efforts: group.efforts.sort((a, b) => order.indexOf(a) - order.indexOf(b)) }));
}

function agyCatalog() {
  if (Date.now() - agyCache.at > 6 * 3600 * 1000) { agyCache.at = Date.now(); refreshAgy(); }
  const obs = getKV('observed_default_agy', null);
  const grouped = groupAgyModels(agyCache.models);
  const groupFor = (id) => grouped.find((m) => m.id === id || Object.values(m.variants).includes(id));
  const label = (id) => groupFor(id)?.label || id;
  const settings = readJson(path.join(HOME, '.gemini', 'antigravity-cli', 'settings.json')) || {};
  const defModel = obs?.model || null;
  const models = [{
    id: '', label: tr('기본값 · {model}', { model: defModel ? label(defModel) : settings.model || tr('알 수 없음') }), short: defModel ? label(defModel) : (settings.model || tr('기본')),
    desc: defModel ? tr('기본값으로 보냈을 때 실제로 쓰인 모델') : tr('아직 확인 전 · 한 번 보내면 실제 모델을 알려드려요'), defaultEffort: agyEffortOf(defModel), efforts: groupFor(defModel)?.efforts,
  }];
  models.push(...grouped);
  return {
    models,
    efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'],
    defaults: { model: defModel, effort: agyEffortOf(defModel) },
  };
}

// ---------------------------------------------------------------- opencode (fallback)
// Lists models with `opencode models --standalone`; refreshed in the background every 6h (every minute
// while the list is still empty). Nothing is cached while the CLI isn't installed, so the list loads as
// soon as it shows up — no Baton restart needed after installing.
const listCache = { opencode: { at: 0, models: [], bin: null } };
function refreshList(tool) {
  const c = listCache[tool];
  const bin = binFor(tool);
  if (!bin) return;
  if (bin === c.bin && Date.now() - c.at < (c.models.length ? 6 * 3600 * 1000 : 60 * 1000)) return;
  c.at = Date.now(); c.bin = bin;
  runCli(bin, ['models', '--standalone'], { timeout: 30000 }).then(({ stdout }) => {
    const models = [];
    for (const raw of stdout.split(/\r?\n/)) {
      const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (!line || /^(available|models|usage|error)/i.test(line)) continue;
      const m = line.match(/^([\w./:@-]+)(?:\s+[-–—]\s+(.+)|\s{2,}(.+))?$/);
      if (m) models.push({ id: m[1], label: (m[2] || m[3] || m[1]).trim() });
    }
    if (models.length) c.models = models;
  });
}
function simpleCatalog(tool, note) {
  refreshList(tool);
  return {
    models: [{ id: '', label: tr('기본값'), short: tr('기본'), desc: note }, ...listCache[tool].models.map((m) => ({ ...m, short: m.label, desc: m.id }))],
    efforts: [''],
    defaults: { model: null, effort: null },
  };
}

// OpenCode 2: `opencode api model.list` returns every connected provider's models as JSON:
// { data: [{ id, providerID, name, type, cost: [{ input, output }], variants: [{ id }], status, enabled, settings }] }.
// A variant is a reasoning level, passed as "provider/model#variant" (server/runner.js). Only id, name, cost and
// variants are kept: `settings` can hold a provider's API key. --standalone so listing never starts OpenCode's
// background service. Falls back to the plain `opencode models` list if this can't be parsed.
const EFFORT_ORDER = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const effortRank = (e) => (e === '' ? -1 : EFFORT_ORDER.includes(e) ? EFFORT_ORDER.indexOf(e) : 99);
const ocList = { at: 0, ok: false, models: null, sig: '' };
let ocBusy = false;
// Which models OpenCode offers depends on the binary and the providers it's signed in to (`opencode auth
// login` in the user's own terminal, or Baton's "connect a server" writing opencode.json). Any change
// there refetches the list on the next poll instead of waiting out the cache.
const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
const XDG_CONFIG = process.platform !== 'win32' && process.env.XDG_CONFIG_HOME ? process.env.XDG_CONFIG_HOME : path.join(HOME, '.config');
function opencodeSig(bin) {
  const cfg = path.join(XDG_CONFIG, 'opencode');
  return [bin, opencodeCredentialStamp(), mtime(path.join(cfg, 'opencode.json')), mtime(path.join(cfg, 'opencode.jsonc'))].join('|');
}
/** Forget cached model lists (after an install / sign-in job) so the next /api/state refetches them. */
export function invalidateModels() {
  ocList.at = 0; ocList.sig = '';
  piList.at = 0; piList.sig = '';
  for (const c of Object.values(listCache)) { c.at = 0; c.bin = null; }
  codexList.at = 0;
  refreshOpencodeModels(); // start now so the list is usually ready by the UI's next poll
  refreshPiModels();
}
export function parseOpencodeModels(text) {
  let j = null;
  try { j = JSON.parse(String(text).trim()); } catch { return []; }
  const list = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : [];
  const out = [];
  const seen = new Set();
  for (const m of list) {
    if (!m || typeof m.id !== 'string' || typeof m.providerID !== 'string' || !m.id || !m.providerID) continue;
    if (m.status === 'deprecated' || m.enabled === false || (m.type && m.type !== 'chat')) continue;
    const id = `${m.providerID}/${m.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const costs = Array.isArray(m.cost) ? m.cost : m.cost && typeof m.cost === 'object' ? [m.cost] : [];
    const free = !costs.some((c) => c && (c.input || c.output));
    const variants = Array.isArray(m.variants) ? m.variants.map((v) => (typeof v === 'string' ? v : v?.id)) : Object.keys(m.variants || {});
    const efforts = [...new Set(variants.filter((v) => typeof v === 'string' && /^[\w.-]+$/.test(v)))].sort((a, b) => effortRank(a) - effortRank(b));
    const name = String(m.name || id).replace(free ? /[\s(-]*free\)?$/i : /$^/, '').trim() || id; // "Beam Free" -> "Beam" + our own tag
    out.push({ id, name, free, efforts });
  }
  return out;
}
function refreshOpencodeModels() {
  const bin = binFor('opencode');
  if (!bin || ocBusy) return;
  const sig = opencodeSig(bin);
  if (sig === ocList.sig && Date.now() - ocList.at < (ocList.ok ? 6 * 3600 * 1000 : 30 * 1000)) return;
  ocList.at = Date.now(); ocList.sig = sig; ocBusy = true;
  runCli(bin, ['api', '--standalone', 'model.list'], { timeout: 60000 }).then(({ stdout, code }) => {
    if (code !== 0) { ocList.ok = false; return; }
    const models = parseOpencodeModels(stdout);
    ocList.ok = models.length > 0;
    if (ocList.ok) ocList.models = models;
  }).catch(() => { ocList.ok = false; }).finally(() => { ocBusy = false; });
}
function opencodeCatalog() {
  refreshOpencodeModels();
  if (!ocList.models) return simpleCatalog('opencode', tr('OpenCode가 고르는 기본 모델 · 따로 설정하지 않아도 돼요'));
  const list = [...ocList.models.filter((m) => m.free), ...ocList.models.filter((m) => !m.free)];
  const efforts = new Set(['']);
  for (const m of list) m.efforts.forEach((e) => efforts.add(e));
  return {
    models: [
      { id: '', label: tr('기본값'), short: tr('기본'), desc: tr('OpenCode가 고르는 기본 모델 · 따로 설정하지 않아도 돼요'), efforts: [] },
      ...list.map((m) => ({ id: m.id, label: m.free ? tr('{name} · 무료', { name: m.name }) : m.name, short: m.name, desc: m.id, efforts: m.efforts })),
    ],
    efforts: [...efforts].sort((a, b) => effortRank(a) - effortRank(b)),
    defaults: { model: null, effort: null },
  };
}

// ---------------------------------------------------------------- pi
// Pi exposes exact per-model metadata (including `thinkingLevelMap` for xhigh/max support) via RPC
// `get_available_models`, and also provides a tabular fallback via `pi --list-models`.
// Matches Pi's `getSupportedThinkingLevels` (packages/ai/src/models.ts):
//   - reasoning=false -> []
//   - reasoning=true  -> off, minimal, low, medium, high (minus any level mapped to null)
//                        + xhigh / max ONLY when explicitly defined in `thinkingLevelMap`.
const PI_BASE_THINKING = ['off', 'minimal', 'low', 'medium', 'high'];
const PI_ALL_THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const piList = { at: 0, ok: false, models: null, sig: '' };
let piBusy = false;
const piSig = (bin) => [bin, piAuthStamp()].join('|');

function fmtPiTokens(count) {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) return '';
  if (count >= 1_000_000) { const m = count / 1_000_000; return m % 1 === 0 ? `${m}M` : `${m.toFixed(1)}M`; }
  if (count >= 1_000) { const k = count / 1_000; return k % 1 === 0 ? `${k}K` : `${k.toFixed(1)}K`; }
  return String(count);
}

/** Exact Pi thinking-level capability filter matching `@earendil-works/pi-ai` getSupportedThinkingLevels(). */
export function piSupportedThinkingLevels(reasoning, thinkingLevelMap = null) {
  if (!reasoning) return [];
  const map = thinkingLevelMap && typeof thinkingLevelMap === 'object' ? thinkingLevelMap : null;
  return PI_ALL_THINKING.filter((level) => {
    const mapped = map?.[level];
    if (mapped === null) return false;
    if (level === 'xhigh' || level === 'max') return mapped !== undefined;
    return true;
  });
}

function lookupPiThinkingMap(modelsJson, provider, modelId) {
  const prov = modelsJson?.providers?.[provider];
  if (!prov || typeof prov !== 'object') return null;
  const ov = prov.modelOverrides?.[modelId]?.thinkingLevelMap;
  if (ov && typeof ov === 'object') return ov;
  const entry = Array.isArray(prov.models) ? prov.models.find((m) => m && m.id === modelId) : null;
  return entry?.thinkingLevelMap && typeof entry.thinkingLevelMap === 'object' ? entry.thinkingLevelMap : null;
}

/** Parse Pi RPC `get_available_models` response JSONL -> { ok, models }. Keeps only safe non-secret fields. */
export function parsePiRpcModels(text) {
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] !== '{') continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg?.type !== 'response' || msg?.command !== 'get_available_models') continue;
    if (!msg.success || !Array.isArray(msg.data?.models)) return { ok: false, models: [] };
    const out = [];
    const seen = new Set();
    for (const m of msg.data.models) {
      if (!m || typeof m.provider !== 'string' || typeof m.id !== 'string' || !m.provider || !m.id) continue;
      const id = `${m.provider}/${m.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const reasoning = Boolean(m.reasoning);
      out.push({
        id,
        provider: m.provider,
        model: m.id,
        name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : m.id,
        context: fmtPiTokens(m.contextWindow),
        maxOut: fmtPiTokens(m.maxTokens),
        thinking: reasoning,
        images: Array.isArray(m.input) && m.input.includes('image'),
        efforts: piSupportedThinkingLevels(reasoning, m.thinkingLevelMap),
      });
    }
    return { ok: true, models: out };
  }
  return { ok: false, models: [] };
}

/** Parse `pi --list-models` tabular output -> { ok, models }. Distinguishes valid empty output from CLI errors. */
export function parsePiModelsResult(text, modelsJson = null) {
  const out = [];
  const seen = new Set();
  let sawHeader = false;
  let sawEmptyNotice = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!line) continue;
    if (!sawHeader) {
      const cols = line.split(/\s{2,}/);
      if (cols.length >= 2 && cols[0].toLowerCase() === 'provider' && cols[1].toLowerCase() === 'model') { sawHeader = true; continue; }
      if (/\bno models available\b|^no models matching\b/i.test(line)) sawEmptyNotice = true;
      continue;
    }
    const cols = line.split(/\s{2,}/);
    if (cols.length < 2) continue;
    const [provider, model, context = '', maxOut = '', thinking = '', images = ''] = cols;
    if (!/^[\w.-]+$/.test(provider) || !/^[\w./:@-]+$/.test(model)) continue;
    const id = `${provider}/${model}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const hasThinking = thinking.toLowerCase() === 'yes';
    const map = lookupPiThinkingMap(modelsJson, provider, model);
    out.push({
      id, provider, model, name: model, context, maxOut,
      thinking: hasThinking,
      images: images.toLowerCase() === 'yes',
      efforts: piSupportedThinkingLevels(hasThinking, map),
    });
  }
  return { ok: sawHeader || sawEmptyNotice, models: out };
}

export function parsePiModels(text, modelsJson = null) {
  return parsePiModelsResult(text, modelsJson).models;
}

/** Query Pi's RPC `get_available_models` in an ephemeral no-extension subprocess; resolves { ok, models }. */
function queryPiRpcModels(bin, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const args = ['--mode', 'rpc', '--no-session', '--no-tools', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-approve'];
    let child;
    try {
      child = spawnCli(bin, args, { cwd: HOME, env: childEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
    } catch { resolve({ ok: false, models: [] }); return; }
    let out = '';
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch { /* ignore */ }
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      resolve(res);
    };
    const timer = setTimeout(() => finish({ ok: false, models: [] }), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (out.includes('"get_available_models"')) {
        const parsed = parsePiRpcModels(out);
        if (parsed.ok) finish(parsed);
      }
    });
    child.on('error', () => finish({ ok: false, models: [] }));
    child.on('close', (code) => {
      if (code === 0) finish(parsePiRpcModels(out));
      else finish({ ok: false, models: [] });
    });
    child.stdin.on('error', () => {});
    child.stdin.write('{"id":"baton-models","type":"get_available_models"}\n');
  });
}

function refreshPiModels() {
  const bin = binFor('pi');
  if (!bin || piBusy) return;
  const sig = piSig(bin);
  if (sig === piList.sig && Date.now() - piList.at < (piList.ok ? 6 * 3600 * 1000 : 30 * 1000)) return;
  piList.at = Date.now(); piList.sig = sig; piBusy = true;
  (async () => {
    const rpc = await queryPiRpcModels(bin);
    if (rpc.ok) {
      piList.ok = true;
      piList.models = rpc.models;
      return;
    }
    const { stdout, code } = await runCli(bin, ['--list-models'], { timeout: 30000, cwd: HOME });
    if (code !== 0) { piList.ok = false; return; }
    const modelsJson = readJson(path.join(PI_AGENT_DIR, 'models.json'));
    const parsed = parsePiModelsResult(stdout, modelsJson);
    piList.ok = parsed.ok;
    if (parsed.ok) piList.models = parsed.models; // clears stale models when Pi legitimately returns an empty list
  })().catch(() => { piList.ok = false; }).finally(() => { piBusy = false; });
}

function piCatalog() {
  refreshPiModels();
  const settings = readJson(path.join(PI_AGENT_DIR, 'settings.json')) || {};
  const obs = getKV('observed_default_pi', null);
  const cfgModel = settings.defaultModel
    ? (settings.defaultProvider && !String(settings.defaultModel).includes('/') ? `${settings.defaultProvider}/${settings.defaultModel}` : String(settings.defaultModel))
    : null;
  const defModel = obs?.model || cfgModel || null;
  const defEffort = obs?.effort || settings.defaultThinkingLevel || null;
  const list = piList.models || [];
  const defEntry = defModel ? list.find((m) => m.id === defModel) : null;
  const defEfforts = defEntry
    ? defEntry.efforts
    : [...new Set([...PI_BASE_THINKING, ...(defEffort && PI_ALL_THINKING.includes(defEffort) ? [defEffort] : [])])].sort((a, b) => effortRank(a) - effortRank(b));
  const defShort = defModel ? defModel.split('/').pop() : tr('기본');
  const allEfforts = new Set(['']);
  for (const e of defEfforts) allEfforts.add(e);
  for (const m of list) for (const e of m.efforts) allEfforts.add(e);
  const models = [{
    id: '',
    label: defModel ? tr('기본값 · {model}', { model: defModel }) : tr('기본값'),
    short: defShort,
    desc: cfgModel
      ? tr('~/.pi/agent/settings.json의 "{v}"', { v: cfgModel })
      : tr('Pi가 고르는 기본 모델 · 따로 설정하지 않아도 돼요'),
    efforts: defEfforts,
    defaultEffort: defEffort,
  }, ...list.map((m) => ({
    id: m.id,
    label: m.model,
    short: m.model,
    desc: m.context ? `${m.id} · ${m.context}` : m.id,
    efforts: m.efforts,
  }))];
  return {
    models,
    efforts: [...allEfforts].sort((a, b) => effortRank(a) - effortRank(b)),
    defaults: { model: defModel, effort: defEffort },
    freeform: true,
  };
}

/** "From Claude Code - Opus 5.5": who answered, for notifications. */
export function fromLine(tool, model) {
  let cat = null;
  try { cat = catalogs()[tool]; } catch { /* ignore */ }
  const id = model || cat?.defaults?.model || null;
  const m = cat?.models?.find((x) => x.id && x.id === id);
  const label = m?.short || (id ? (tool === 'claude' ? prettyClaude(id) : id) : null);
  const name = TOOLS[tool]?.name || tool;
  return label ? `From ${name} - ${label}` : `From ${name}`;
}

export function catalogs() {
  return {
    claude: claudeCatalog(), codex: codexCatalog(), agy: agyCatalog(),
    opencode: opencodeCatalog(), pi: piCatalog(),
  };
}

/** Evidence for compatibility checks: built-in defaults must not masquerade as a live model list. */
export function modelCatalogStatus(tool) {
  if (tool === 'claude') return { source: 'built-in', ok: true };
  const state = { codex: codexList, agy: agyCache, opencode: ocList, pi: piList }[tool];
  return { source: 'cli', ok: Boolean(state?.ok), at: state?.at || null };
}
