// Optional extension loader and hook registry (#187).
// When no extensions are present (default upstream install), every hook is a zero-cost no-op.
// Downstream / self-hosted deployments place organization-specific code under `extensions/<id>/index.js`
// so core files stay untouched and upstream updates merge cleanly.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './util.js';

export const API_VERSION = 1;
const EXT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v || '').trim());
const falsy = (v) => /^(0|false|no|off)$/i.test(String(v || '').trim());

const state = {
  loaded: [],        // [{ id, name, version, dir, status: 'loaded'|'error', error? }]
  authHandlers: [],  // [{ extId, fn }]
  routes: [],        // [{ extId, method, pattern, re, fn, public, allowRemote }]
  apiInterceptors: [], // [{ extId, method, pattern, re, fn }]
  prepareRuns: [],   // [{ extId, fn }]
  beforeRuns: [],    // [{ extId, fn }]
  eventListeners: [],// [{ extId, event, fn }]
  toolOverrides: [], // [{ extId, id, patch }]
  toolRegistrations: [], // [{ extId, def }]
  mcpPresets: [],    // [{ extId, presets, replace, prepend }]
  connectPresets: [],// [{ extId, presets }]
  skillCatalogs: [], // [{ extId, fn }]
  clientAssets: { js: [], css: [] }, // URLs served under /ext/<id>/...
  staticRoots: new Map(), // extId -> { root, publicDir, files: Set<absPath> }
  allowedHosts: [],       // [{ extId, match }]
  offlineOverride: null,
};

let initialized = false;

/** True when BATON_OFFLINE=1 or an extension enabled offline/on-prem mode. */
export function isOffline() {
  if (state.offlineOverride !== null) return state.offlineOverride;
  return truthy(process.env.BATON_OFFLINE);
}

/** Resolve safe absolute path inside `baseDir`, or null if traversal escapes `baseDir`. */
function safeResolveInside(baseDir, relPath) {
  const clean = String(relPath || '').replace(/^\/+/, '');
  if (!clean || clean.includes('\0')) return null;
  const base = path.resolve(baseDir);
  const full = path.resolve(base, clean);
  const rel = path.relative(base, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return full;
}

function compileRoute(extId, subpath) {
  const norm = String(subpath || '').replace(/^\/+/, '').replace(/\/+$/, '');
  const full = norm ? `/api/ext/${extId}/${norm}` : `/api/ext/${extId}`;
  const escaped = full.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:(\w+)/g, '(?<$1>[^/]+)');
  return { pattern: full, re: new RegExp(`^${escaped}$`) };
}

function compileApiPattern(pattern) {
  if (pattern instanceof RegExp) return { pattern: pattern.source, re: pattern };
  const raw = String(pattern || '').trim();
  const norm = (raw.startsWith('/') ? raw : `/${raw}`).replace(/\/+$/, '');
  if (!norm.startsWith('/api/')) throw new Error(`interceptApi pattern must start with "/api/": ${pattern}`);
  if (norm === '/api/instance' || norm === '/api/internal' || norm.startsWith('/api/internal/')) {
    throw new Error(`interceptApi cannot intercept local-only internal endpoint: ${norm}`);
  }
  const hasWildcard = norm.endsWith('/*');
  const base = hasWildcard ? norm.slice(0, -2) : norm;
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:(\w+)/g, '(?<$1>[^/]+)');
  return { pattern: norm, re: new RegExp(`^${escaped}${hasWildcard ? '(?:\\/.*)?' : ''}$`) };
}

function registerStaticAsset(extId, extDir, relPath, kind) {
  const full = safeResolveInside(extDir, relPath);
  if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    throw new Error(`client ${kind} asset not found or outside extension dir: ${relPath}`);
  }
  let entry = state.staticRoots.get(extId);
  if (!entry) {
    entry = { root: path.resolve(extDir), publicDir: null, files: new Set() };
    state.staticRoots.set(extId, entry);
  }
  entry.files.add(full);
  const urlRel = path.relative(entry.root, full).split(path.sep).map(encodeURIComponent).join('/');
  const url = `/ext/${extId}/${urlRel}`;
  const list = state.clientAssets[kind];
  if (!list.includes(url)) list.push(url);
  return url;
}

function createExtensionApi(extId, extDir, rootDir, toolRegistry, kvStore) {
  return {
    apiVersion: API_VERSION,
    id: extId,
    root: rootDir,
    extDir,
    get offline() { return isOffline(); },
    setOffline(flag) { state.offlineOverride = Boolean(flag); },

    // Namespaced persistent KV storage inside Baton's SQLite DB (no schema changes required).
    store: {
      get(key, fallback = null) { return kvStore.getKV(`ext:${extId}:${String(key)}`, fallback); },
      set(key, value) { kvStore.setKV(`ext:${extId}:${String(key)}`, value); },
    },

    // Allow an additional internal hostname (string, suffix like '.corp.local', or predicate) for same-site checks.
    allowHost(matcher) {
      if (typeof matcher === 'string' && matcher.trim()) {
        const s = matcher.trim().toLowerCase();
        state.allowedHosts.push({ extId, match: s.startsWith('.') ? (h) => h.endsWith(s) : (h) => h === s });
      } else if (typeof matcher === 'function') {
        state.allowedHosts.push({ extId, match: matcher });
      } else throw new Error('allowHost expects a hostname string or predicate function');
    },

    // Custom authentication / SSO handler: (req, ctx) => { ok, user?, status?, redirect?, body?, headers? } | null
    registerAuth(fn) {
      if (typeof fn !== 'function') throw new Error('registerAuth expects a function');
      state.authHandlers.push({ extId, fn });
    },

    // Custom HTTP API route mounted under /api/ext/<extId>/<subpath>.
    registerRoute(method, subpath, fn, opts = {}) {
      if (typeof fn !== 'function') throw new Error('registerRoute expects a handler function');
      const m = String(method || 'GET').toUpperCase();
      const { pattern, re } = compileRoute(extId, subpath);
      state.routes.push({ extId, method: m, pattern, re, fn, public: Boolean(opts?.public), allowRemote: Boolean(opts?.allowRemote) });
    },

    // Generic wrapper around core /api/* JSON endpoints: (ctx, next) => modifiedResult.
    // Lets downstream customize responses (e.g. /api/limits, /api/state) without adding feature-specific core hooks.
    interceptApi(method, pattern, fn) {
      if (typeof fn !== 'function') throw new Error('interceptApi expects (method, pattern, handler)');
      const m = String(method || '*').trim().toUpperCase() || '*';
      const { pattern: norm, re } = compileApiPattern(pattern);
      state.apiInterceptors.push({ extId, method: m, pattern: norm, re, fn });
    },

    // Async hook executed before startRun() in POST /api/runs (e.g. SSO / Bedrock credential refresh).
    prepareRun(fn) {
      if (typeof fn !== 'function') throw new Error('prepareRun expects a function');
      state.prepareRuns.push({ extId, fn });
    },

    // Sync hook executed in runner.js right before spawning any CLI process (chat, routines, schedules, handoffs).
    beforeRun(fn) {
      if (typeof fn !== 'function') throw new Error('beforeRun expects a function');
      state.beforeRuns.push({ extId, fn });
    },

    // Subscribe to Baton lifecycle events: 'run_start' | 'run_end' | 'run_ask' | 'server_ready' | '*'.
    on(event, fn) {
      if (typeof fn !== 'function') throw new Error('on expects a listener function');
      state.eventListeners.push({ extId, event: String(event || '*'), fn });
    },
    onEvent(fn) {
      if (typeof fn !== 'function') throw new Error('onEvent expects a listener function');
      state.eventListeners.push({ extId, event: '*', fn });
    },

    // Patch an existing CLI tool definition (e.g. custom on-prem binary, login check, install command).
    overrideTool(id, patch) {
      if (!id || !patch || typeof patch !== 'object') throw new Error('overrideTool expects (id, patch)');
      state.toolOverrides.push({ extId, id: String(id), patch });
      if (toolRegistry?.overrideTool) toolRegistry.overrideTool(String(id), patch);
    },

    // Register a new CLI tool definition (for heavily customized on-prem CLIs).
    registerTool(def) {
      if (!def?.id) throw new Error('registerTool expects a definition with id');
      state.toolRegistrations.push({ extId, def });
      if (toolRegistry?.registerTool) toolRegistry.registerTool(def);
    },

    // Add or replace MCP install presets shown in Baton's MCP installer.
    registerMcpPresets(presets, opts = {}) {
      if (!Array.isArray(presets)) throw new Error('registerMcpPresets expects an array');
      state.mcpPresets.push({ extId, presets, replace: Boolean(opts?.replace), prepend: opts?.prepend !== false });
    },

    // Register guided LLM / gateway connection presets exposed to the setup UI and extension UIs.
    registerConnectPresets(presets) {
      if (!Array.isArray(presets)) throw new Error('registerConnectPresets expects an array');
      state.connectPresets.push({ extId, presets: presets.map((p) => ({ ...p, extId })) });
    },

    // Register an external/internal skill catalog provider: async () => [{ id, name, description, ... }]
    registerSkillCatalog(fn) {
      if (typeof fn !== 'function') throw new Error('registerSkillCatalog expects a function');
      state.skillCatalogs.push({ extId, fn });
    },

    // Register browser JS/CSS assets loaded automatically by Baton's UI, and/or a public static folder.
    registerClientAssets({ js = [], css = [], publicDir = null } = {}) {
      for (const rel of [].concat(css || []).filter(Boolean)) registerStaticAsset(extId, extDir, rel, 'css');
      for (const rel of [].concat(js || []).filter(Boolean)) registerStaticAsset(extId, extDir, rel, 'js');
      if (publicDir) {
        const full = safeResolveInside(extDir, publicDir);
        if (!full || !fs.existsSync(full) || !fs.statSync(full).isDirectory()) {
          throw new Error(`client publicDir not found or outside extension dir: ${publicDir}`);
        }
        const entry = state.staticRoots.get(extId) || { root: path.resolve(extDir), publicDir: null, files: new Set() };
        entry.publicDir = full;
        state.staticRoots.set(extId, entry);
      }
    },
  };
}

function readConfigFile(rootDir) {
  const file = path.join(rootDir, 'baton.extensions.json');
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { console.error(`[ext] failed to parse baton.extensions.json: ${e.message}`); return null; }
}

/** Discover extension entry points to load from env / baton.extensions.json / extensions directory. */
function discoverExtensionEntries({ rootDir, extDir, list }) {
  const envVal = process.env.BATON_EXTENSIONS;
  if (list === false || falsy(envVal)) return [];

  const resolvedDir = path.resolve(extDir || process.env.BATON_EXTENSIONS_DIR || path.join(rootDir, 'extensions'));
  const explicit = Array.isArray(list)
    ? list
    : (envVal && !truthy(envVal) ? envVal.split(',').map((s) => s.trim()).filter(Boolean) : null);

  if (explicit) {
    return explicit.map((item) => {
      const asPath = path.isAbsolute(item) || item.includes(path.sep) || item.includes('/');
      const dir = asPath ? path.resolve(rootDir, item) : path.join(resolvedDir, item);
      const id = path.basename(dir).replace(/\.m?js$/, '');
      const entry = fs.existsSync(dir) && fs.statSync(dir).isFile() ? dir : path.join(dir, 'index.js');
      return { id, dir: fs.existsSync(dir) && fs.statSync(dir).isFile() ? path.dirname(dir) : dir, entry };
    });
  }

  const cfg = readConfigFile(rootDir);
  if (cfg?.disabled === true) return [];
  if (Array.isArray(cfg?.enabled)) {
    return cfg.enabled.map((item) => {
      const dir = path.isAbsolute(item) ? item : path.join(resolvedDir, String(item));
      return { id: path.basename(dir), dir, entry: path.join(dir, 'index.js') };
    });
  }

  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) return [];
  const disabled = new Set(Array.isArray(cfg?.disabled) ? cfg.disabled.map(String) : []);
  const entries = [];
  for (const ent of fs.readdirSync(resolvedDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
    if (ent.name.startsWith('.') || ent.name.startsWith('_')) continue;
    if (disabled.has(ent.name)) continue;
    const dir = path.join(resolvedDir, ent.name);
    const entry = path.join(dir, 'index.js');
    if (fs.existsSync(entry)) entries.push({ id: ent.name, dir, entry });
  }
  return entries;
}

/** Load extensions once at server startup. Safe to call when no extensions exist (no-op). */
export async function loadExtensions({ rootDir = ROOT, extDir = null, list = null, toolRegistry = null, kvStore = null, force = false } = {}) {
  if (initialized && !force) return state.loaded;
  if (force) resetExtensions();
  initialized = true;

  const entries = discoverExtensionEntries({ rootDir, extDir, list });
  if (!entries.length) return state.loaded;

  const storeApi = kvStore || await import('./store.js');
  const strict = truthy(process.env.BATON_EXTENSIONS_STRICT);
  for (const item of entries) {
    try {
      if (!fs.existsSync(item.entry)) throw new Error(`entry file not found: ${item.entry}`);
      const modUrl = pathToFileURL(item.entry).href + (force ? `?t=${Date.now()}-${Math.random()}` : '');
      const mod = await import(modUrl);
      const meta = mod.meta || {};
      const extId = String(meta.id || item.id);
      if (!EXT_ID_RE.test(extId)) throw new Error(`invalid extension id "${extId}" (use lowercase letters, digits, -, _)`);
      if (state.loaded.some((x) => x.id === extId)) throw new Error(`duplicate extension id "${extId}"`);
      const register = typeof mod.default === 'function' ? mod.default : typeof mod.register === 'function' ? mod.register : null;
      if (!register) throw new Error('extension must export default or named register(api) function');

      const api = createExtensionApi(extId, item.dir, rootDir, toolRegistry, storeApi);
      await register(api);
      state.loaded.push({ id: extId, name: String(meta.name || extId), version: String(meta.version || '0.0.0'), dir: item.dir, status: 'loaded' });
      console.log(`[ext] loaded ${extId}${meta.version ? ` v${meta.version}` : ''}`);
    } catch (e) {
      state.loaded.push({ id: item.id, name: item.id, version: '0.0.0', dir: item.dir, status: 'error', error: e.message });
      console.error(`[ext:${item.id}] failed to load: ${e.message}`);
      if (strict) throw e;
    }
  }
  return state.loaded;
}

export function loadedExtensions() {
  return state.loaded.map(({ id, name, version, status, error }) => ({ id, name, version, status, ...(error ? { error } : {}) }));
}

export function hasAuthHooks() {
  return state.authHandlers.length > 0;
}

/** True when an extension explicitly allowed this hostname for same-site checks. */
export function isAllowedExtensionHost(hostname) {
  if (!state.allowedHosts.length || !hostname) return false;
  const h = String(hostname).toLowerCase();
  for (const { extId, match } of state.allowedHosts) {
    try { if (match(h)) return true; } catch (e) { console.error(`[ext:${extId}] allowHost error: ${e.message}`); }
  }
  return false;
}

/** Find a matching extension route under /api/ext/<id>/*. */
export function matchExtensionRoute(method, pathname) {
  if (!state.routes.length || !pathname.startsWith('/api/ext/')) return null;
  for (const r of state.routes) {
    if (r.method !== method) continue;
    const m = pathname.match(r.re);
    if (m) return { route: r, params: m.groups || {} };
  }
  return null;
}

export function hasApiInterceptors() {
  return state.apiInterceptors.length > 0;
}

/** Run matching interceptApi wrappers around a core /api/* handler in registration order. */
export async function runApiInterceptors(req, url, ctxBase, coreNext) {
  if (!state.apiInterceptors.length) return coreNext();
  const matched = [];
  for (const item of state.apiInterceptors) {
    if (item.method !== '*' && item.method !== req.method) continue;
    const m = url.pathname.match(item.re);
    if (m) matched.push({ item, params: m.groups || {} });
  }
  if (!matched.length) return coreNext();

  const dispatch = async (idx) => {
    if (idx >= matched.length) return coreNext();
    const { item, params } = matched[idx];
    let called = false;
    const next = () => {
      if (called) throw new Error(`[ext:${item.extId}] interceptApi next() called more than once`);
      called = true;
      return dispatch(idx + 1);
    };
    return item.fn({ ...ctxBase, params }, next);
  };
  return dispatch(0);
}

/** Evaluate extension auth hooks. Returns null to fall back to core authorized(). */
export async function checkExtensionAuth(req, ctx) {
  if (!state.authHandlers.length) return null;
  for (const { extId, fn } of state.authHandlers) {
    try {
      const res = await fn(req, ctx);
      if (res != null) return res;
    } catch (e) {
      console.error(`[ext:${extId}] auth hook error: ${e.message}`);
      return { ok: false, status: 500, body: { error: 'authentication error' } };
    }
  }
  return null;
}

/** Async pre-run hooks (called in POST /api/runs before startRun). */
export async function runPrepareHooks(ctx) {
  if (!state.prepareRuns.length) return ctx;
  const out = { ...ctx, env: { ...(ctx.env || {}) } };
  for (const { extId, fn } of state.prepareRuns) {
    const res = await fn(out);
    if (res && typeof res === 'object') {
      if (res.abort) throw new Error(String(res.abort));
      if (res.env && typeof res.env === 'object') Object.assign(out.env, res.env);
      if (res.model !== undefined) out.model = res.model;
      if (res.prompt !== undefined) out.prompt = res.prompt;
      if (res.wirePrompt !== undefined) out.wirePrompt = res.wirePrompt;
    }
  }
  return out;
}

/** Sync beforeRun hooks (called in runner.js right before spawnCli). */
export function runBeforeRunHooks(ctx) {
  if (!state.beforeRuns.length) return ctx;
  const out = { ...ctx, args: [...(ctx.args || [])], env: { ...(ctx.env || {}) } };
  for (const { extId, fn } of state.beforeRuns) {
    const res = fn(out);
    if (res && typeof res === 'object') {
      if (res.abort) throw new Error(String(res.abort));
      if (typeof res.bin === 'string' && res.bin) out.bin = res.bin;
      if (Array.isArray(res.args)) out.args = [...res.args];
      if (res.env && typeof res.env === 'object') Object.assign(out.env, res.env);
    }
  }
  return out;
}

/** Emit a lifecycle event to extension listeners without ever crashing core execution. */
export function emitExtensionEvent(event, payload = {}) {
  if (!state.eventListeners.length) return;
  for (const { extId, event: sub, fn } of state.eventListeners) {
    if (sub !== '*' && sub !== event) continue;
    try {
      const r = fn({ event, ...payload });
      if (r && typeof r.catch === 'function') r.catch((e) => console.error(`[ext:${extId}] event "${event}" error: ${e.message}`));
    } catch (e) {
      console.error(`[ext:${extId}] event "${event}" error: ${e.message}`);
    }
  }
}

/** Merge built-in MCP presets with extension-registered presets. */
export function mergeMcpPresets(builtin) {
  if (!state.mcpPresets.length) return builtin;
  let list = [...builtin];
  for (const entry of state.mcpPresets) {
    if (entry.replace) list = [...entry.presets];
    else if (entry.prepend) {
      const ids = new Set(entry.presets.map((p) => p.id));
      list = [...entry.presets, ...list.filter((p) => !ids.has(p.id))];
    } else {
      const ids = new Set(entry.presets.map((p) => p.id));
      list = [...list.filter((p) => !ids.has(p.id)), ...entry.presets];
    }
  }
  return list;
}

/** All extension-registered LLM / gateway connect presets. */
export function extensionConnectPresets() {
  return state.connectPresets.flatMap((x) => x.presets);
}

/** Query all extension-registered skill catalog providers. */
export async function extensionSkillCatalog() {
  if (!state.skillCatalogs.length) return [];
  const items = [];
  for (const { extId, fn } of state.skillCatalogs) {
    try {
      const res = await fn();
      if (Array.isArray(res)) {
        for (const item of res) if (item && typeof item === 'object') items.push({ ...item, extId });
      }
    } catch (e) {
      console.error(`[ext:${extId}] skill catalog error: ${e.message}`);
    }
  }
  return items;
}

/** Resolve a static asset file for GET /ext/<id>/<path>, or null if forbidden / missing. */
export async function resolveExtensionAsset(pathname) {
  const m = pathname.match(/^\/ext\/([a-z0-9][a-z0-9_-]{0,47})\/(.+)$/);
  if (!m) return null;
  const [, extId, rawRel] = m;
  const entry = state.staticRoots.get(extId);
  if (!entry) return null;
  let rel;
  try { rel = decodeURIComponent(rawRel); } catch { return null; }
  const full = safeResolveInside(entry.root, rel);
  if (!full) return null;
  const allowedByExplicit = entry.files.has(full);
  const allowedByPublicDir = Boolean(entry.publicDir && safeResolveInside(entry.publicDir, path.relative(entry.publicDir, full)) === full);
  if (!allowedByExplicit && !allowedByPublicDir) return null;
  try {
    const st = await fsp.stat(full);
    if (!st.isFile()) return null;
    return full;
  } catch { return null; }
}

/** Manifest returned to the browser in /api/state (empty arrays when no extensions are loaded). */
export function clientExtensionManifest(user = null) {
  return {
    apiVersion: API_VERSION,
    loaded: state.loaded.filter((x) => x.status === 'loaded').map(({ id, name, version }) => ({ id, name, version })),
    assets: { js: [...state.clientAssets.js], css: [...state.clientAssets.css] },
    connectPresets: extensionConnectPresets(),
    offline: isOffline(),
    user: user || null,
  };
}

/** Test helper: clears all registered hooks so isolated test runs start clean. */
export function resetExtensions() {
  state.loaded = [];
  state.authHandlers = [];
  state.routes = [];
  state.apiInterceptors = [];
  state.prepareRuns = [];
  state.beforeRuns = [];
  state.eventListeners = [];
  state.toolOverrides = [];
  state.toolRegistrations = [];
  state.mcpPresets = [];
  state.connectPresets = [];
  state.skillCatalogs = [];
  state.clientAssets = { js: [], css: [] };
  state.staticRoots.clear();
  state.allowedHosts = [];
  state.offlineOverride = null;
  initialized = false;
}
