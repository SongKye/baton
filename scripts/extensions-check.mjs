#!/usr/bin/env node
// Offline verification for Baton's optional extension loader and unified wrapper/socket API (#187).
// Tests both zero-extension default behavior and a live server with a temporary extension.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { selfIsolate } from './lib-test-home.mjs';

selfIsolate(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {
  loadExtensions, resetExtensions, isOffline, hasAuthHooks, hasApiInterceptors,
  runApiInterceptors, runBeforeRunHooks, clientExtensionManifest,
} = await import('../server/extensions.js');

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'baton-ext-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // 1) Zero-extension baseline must be a complete no-op.
  const emptyRoot = path.join(tmp, 'empty');
  await fsp.mkdir(emptyRoot, { recursive: true });
  const none = await loadExtensions({ rootDir: emptyRoot, force: true });
  assert.deepEqual(none, []);
  assert.equal(hasAuthHooks(), false);
  assert.equal(hasApiInterceptors(), false);
  assert.equal(isOffline(), false);
  const manifest0 = clientExtensionManifest();
  assert.deepEqual(manifest0.loaded, []);
  assert.deepEqual(manifest0.assets, { js: [], css: [] });

  // 2) Unit check: beforeRun, interceptApi, abort, BATON_EXTENSIONS=0, and _ignored folder.
  const unitExtDir = path.join(tmp, 'unit-ext');
  await fsp.mkdir(path.join(unitExtDir, 'alpha'), { recursive: true });
  await fsp.mkdir(path.join(unitExtDir, '_ignored'), { recursive: true });
  await fsp.writeFile(path.join(unitExtDir, '_ignored', 'index.js'), 'export default () => { throw new Error("should not load"); };');
  await fsp.writeFile(path.join(unitExtDir, 'alpha', 'index.js'), `
    export const meta = { id: 'alpha', name: 'Alpha', version: '1.2.3', apiVersion: 1 };
    export default function register(api) {
      api.beforeRun((ctx) => {
        if (ctx.prompt === 'ABORT_SYNC') return { abort: 'sync policy abort' };
        return { args: [...ctx.args, '--corp-flag'], env: { ...ctx.env, CORP_FLAG: '1' } };
      });
      api.interceptApi('GET', '/api/limits', async (ctx, next) => {
        const res = await next();
        return { ...res, wrappedBy: [...(res.wrappedBy || []), 'alpha-1'] };
      });
      api.interceptApi('GET', '/api/limits/*', async (ctx, next) => {
        const res = await next();
        return { ...res, wrappedBy: [...(res.wrappedBy || []), 'alpha-2'] };
      });
      api.interceptApi('*', '/api/items/:id', async (ctx, next) => {
        if (ctx.params.id === 'deny') return [403, { error: 'denied' }];
        const res = await next();
        return { ...res, id: ctx.params.id };
      });
      api.interceptApi('GET', '/api/double-next', async (ctx, next) => {
        await next();
        return next();
      });
    }
  `);
  process.env.BATON_EXTENSIONS = '0';
  assert.deepEqual(await loadExtensions({ rootDir: emptyRoot, extDir: unitExtDir, force: true }), []);
  delete process.env.BATON_EXTENSIONS;

  const loadedUnit = await loadExtensions({ rootDir: emptyRoot, extDir: unitExtDir, force: true });
  assert.equal(loadedUnit.length, 1);
  assert.equal(loadedUnit[0].id, 'alpha');
  assert.equal(loadedUnit[0].status, 'loaded');
  const hooked = runBeforeRunHooks({ prompt: 'hello', bin: 'opencode', args: ['run'], env: {} });
  assert.deepEqual(hooked.args, ['run', '--corp-flag']);
  assert.equal(hooked.env.CORP_FLAG, '1');
  assert.throws(() => runBeforeRunHooks({ prompt: 'ABORT_SYNC', bin: 'opencode', args: [], env: {} }), /sync policy abort/);

  // interceptApi unit checks: chaining order, wildcard, :param, short-circuit, double-next guard, forbidden internal paths.
  assert.equal(hasApiInterceptors(), true);
  const chained = await runApiInterceptors({ method: 'GET' }, new URL('http://x/api/limits'), { method: 'GET', pathname: '/api/limits' }, async () => ({ core: true }));
  assert.deepEqual(chained, { core: true, wrappedBy: ['alpha-2', 'alpha-1'] });
  const paramHit = await runApiInterceptors({ method: 'POST' }, new URL('http://x/api/items/42'), { method: 'POST', pathname: '/api/items/42' }, async () => ({ ok: true }));
  assert.deepEqual(paramHit, { ok: true, id: '42' });
  let coreCalled = false;
  const blocked = await runApiInterceptors({ method: 'GET' }, new URL('http://x/api/items/deny'), { method: 'GET', pathname: '/api/items/deny' }, async () => { coreCalled = true; return { ok: true }; });
  assert.equal(coreCalled, false);
  assert.deepEqual(blocked, [403, { error: 'denied' }]);
  await assert.rejects(
    () => runApiInterceptors({ method: 'GET' }, new URL('http://x/api/double-next'), { method: 'GET', pathname: '/api/double-next' }, async () => ({ ok: true })),
    /called more than once/,
  );

  // Reject intercepting internal/non-api endpoints at registration time.
  const badExtDir = path.join(tmp, 'bad-intercept');
  await fsp.mkdir(path.join(badExtDir, 'bad1'), { recursive: true });
  await fsp.mkdir(path.join(badExtDir, 'bad2'), { recursive: true });
  await fsp.writeFile(path.join(badExtDir, 'bad1', 'index.js'), 'export default (api) => api.interceptApi("POST", "/api/internal/ask", () => ({}));');
  await fsp.writeFile(path.join(badExtDir, 'bad2', 'index.js'), 'export default (api) => api.interceptApi("GET", "/not-api", () => ({}));');
  const badRes = await loadExtensions({ rootDir: emptyRoot, extDir: badExtDir, force: true });
  assert.equal(badRes.every((x) => x.status === 'error'), true);
  resetExtensions();

  // 3) Full live HTTP server integration test with a real temporary extension.
  const extDir = path.join(tmp, 'live-ext');
  const sampleDir = path.join(extDir, 'corp');
  await fsp.mkdir(path.join(sampleDir, 'ui'), { recursive: true });
  await fsp.writeFile(path.join(sampleDir, 'ui', 'corp.js'), 'window.__CORP_EXT_LOADED = true;\n');
  await fsp.writeFile(path.join(sampleDir, 'ui', 'corp.css'), '.corp-badge { color: inherit; }\n');
  await fsp.writeFile(path.join(sampleDir, 'secret.txt'), 'TOP_SECRET_MUST_NOT_SERVE\n');
  await fsp.writeFile(path.join(sampleDir, 'index.js'), `
    export const meta = { id: 'corp', name: 'Corp Pack', version: '0.1.0', apiVersion: 1 };
    export default function register(api) {
      let readyPort = null;
      api.setOffline(true);
      api.store.set('installed_tag', 'corp-v1');
      api.overrideTool('opencode', { bins: ['opencode-onprem', 'opencode'], note: { ko: '사내 OpenCode', en: 'Corp OpenCode' } });
      api.registerTool({ id: 'corpcli', name: 'Corp CLI', short: 'Z', vendor: 'Corp', bins: ['corpcli-nonexistent'] });
      api.registerClientAssets({ js: ['ui/corp.js'], css: ['ui/corp.css'] });

      api.registerAuth((req) => {
        const u = req.headers['x-test-user'];
        if (u) return { ok: true, user: { id: String(u), name: String(u).toUpperCase() } };
        return { ok: false, status: 401, body: { error: 'sso_required' } };
      });
      api.registerRoute('GET', '/public/health', () => ({ ok: true, public: true, readyPort, tag: api.store.get('installed_tag') }), { public: true });
      api.registerRoute('POST', '/echo/:tag', async (req, url, params, { body, user }) => ({
        tag: params.tag,
        user,
        payload: await body(),
      }));

      // Unified interceptApi wrappers for core endpoints (limits, MCP presets, settings).
      api.interceptApi('GET', '/api/limits', async (ctx, next) => {
        const data = await next();
        if (Array.isArray(data)) return data;
        return { ...data, claude: { source: 'corp-wrapper', userId: ctx.user?.id || null, windows: [{ label: 'Monthly', usedPct: 42 }] } };
      });
      api.interceptApi('GET', '/api/mcp/presets', async (ctx, next) => {
        const data = await next();
        if (Array.isArray(data)) return data;
        const corpWiki = { id: 'corp-wiki', name: 'Corp Wiki', target: 'https://wiki.corp.local/mcp', desc: 'Internal wiki MCP' };
        return { ...data, presets: [corpWiki, ...(data.presets || [])] };
      });
      api.interceptApi('POST', '/api/settings', async (ctx, next) => {
        const b = await ctx.body();
        if (b?.forbiddenFlag === true) return [403, { error: 'blocked_by_wrapper' }];
        if (b?.defaultPerm === 'full') ctx.setBody({ ...b, defaultPerm: 'plan' });
        return next();
      });
      api.on('server_ready', ({ port }) => { readyPort = port; });
    }
  `);

  const port = 7588 + Math.floor(Math.random() * 200);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['--no-warnings', 'server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      BATON_PORT: String(port),
      BATON_NO_SHELL_ENV: '1',
      BATON_EXTENSIONS_DIR: extDir,
      BATON_EXTENSIONS_STRICT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });

  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      await sleep(250);
      try {
        const r = await fetch(`${base}/api/ext/corp/public/health`);
        if (r.status === 200) {
          const j = await r.json();
          if (j.readyPort === port) up = true;
        }
      } catch { /* booting */ }
    }
    assert(up, `server with extension did not boot:\n${log}`);

    // Local instance probe stays reachable even when an extension registers custom auth.
    const instRes = await fetch(`${base}/api/instance`);
    assert.equal(instRes.status, 200);
    assert.equal((await instRes.json()).port, port);

    // Public extension route works without auth and sees server_ready + api.store.
    const pubRes = await fetch(`${base}/api/ext/corp/public/health`);
    assert.equal(pubRes.status, 200);
    const pubJson = await pubRes.json();
    assert.equal(pubJson.ok, true);
    assert.equal(pubJson.readyPort, port);
    assert.equal(pubJson.tag, 'corp-v1');

    // Unauthenticated request to core API is blocked by extension auth hook.
    const unauth = await fetch(`${base}/api/state`);
    assert.equal(unauth.status, 401);
    assert.equal((await unauth.json()).error, 'sso_required');

    // Authenticated request gets user context, manifest, and registered tools.
    const authHeaders = { 'x-test-user': 'alice' };
    const stateRes = await fetch(`${base}/api/state`, { headers: authHeaders });
    assert.equal(stateRes.status, 200);
    const st = await stateRes.json();
    assert.equal(st.extensions.offline, true);
    assert.deepEqual(st.extensions.user, { id: 'alice', name: 'ALICE' });
    assert.deepEqual(st.extensions.assets, { js: ['/ext/corp/ui/corp.js'], css: ['/ext/corp/ui/corp.css'] });
    assert(st.tools.some((x) => x.id === 'corpcli' && x.name === 'Corp CLI'), 'registered custom tool should appear in state.tools');

    // Custom POST extension route receives params, JSON body, and req user.
    const echoRes = await fetch(`${base}/api/ext/corp/echo/v1`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ hello: 'corp' }),
    });
    assert.equal(echoRes.status, 200);
    const echoJson = await echoRes.json();
    assert.equal(echoJson.tag, 'v1');
    assert.equal(echoJson.user.id, 'alice');
    assert.deepEqual(echoJson.payload, { hello: 'corp' });

    // Registered client assets serve cleanly, while unregistered files and traversal paths 404.
    const jsRes = await fetch(`${base}/ext/corp/ui/corp.js`, { headers: authHeaders });
    assert.equal(jsRes.status, 200);
    assert.match(await jsRes.text(), /__CORP_EXT_LOADED/);
    const cssRes = await fetch(`${base}/ext/corp/ui/corp.css`, { headers: authHeaders });
    assert.equal(cssRes.status, 200);
    const secretRes = await fetch(`${base}/ext/corp/secret.txt`, { headers: authHeaders });
    assert.equal(secretRes.status, 404);
    const travRes = await fetch(`${base}/ext/corp/%2e%2e/corp/index.js`, { headers: authHeaders });
    assert.equal(travRes.status, 404);

    // interceptApi wraps core GET /api/limits and GET /api/mcp/presets without feature-specific hooks.
    const limitsRes = await fetch(`${base}/api/limits`, { headers: authHeaders });
    assert.equal(limitsRes.status, 200);
    const limitsJson = await limitsRes.json();
    assert.equal(limitsJson.claude?.source, 'corp-wrapper');
    assert.equal(limitsJson.claude?.userId, 'alice');
    assert.equal(limitsJson.claude?.windows?.[0]?.usedPct, 42);

    const mcpRes = await fetch(`${base}/api/mcp/presets`, { headers: authHeaders });
    assert.equal(mcpRes.status, 200);
    const mcpJson = await mcpRes.json();
    assert.equal(mcpJson.presets[0].id, 'corp-wiki');
    assert.equal(mcpJson.presets[0].desc, 'Internal wiki MCP');

    // interceptApi can inspect/rewrite JSON body before core handler and short-circuit blocked calls.
    const setRes = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ defaultPerm: 'full' }),
    });
    assert.equal(setRes.status, 200);
    const setJson = await setRes.json();
    assert.equal(setJson.defaultPerm, 'plan');

    const blockRes = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ forbiddenFlag: true }),
    });
    assert.equal(blockRes.status, 403);
    assert.equal((await blockRes.json()).error, 'blocked_by_wrapper');
  } finally {
    if (child.exitCode === null && !child.killed) {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill();
      await Promise.race([exited, sleep(5000)]);
    }
  }
  console.log('Extension checks passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
