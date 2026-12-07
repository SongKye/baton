#!/usr/bin/env node
// Offline verification for Baton's optional extension loader and hook registry (#187).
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
  loadExtensions, resetExtensions, isOffline, hasAuthHooks,
  runBeforeRunHooks, runPrepareHooks, clientExtensionManifest, mergeMcpPresets,
  runLimitsProviders, registeredLimitsTools,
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
  assert.equal(isOffline(), false);
  const manifest0 = clientExtensionManifest();
  assert.deepEqual(manifest0.loaded, []);
  assert.deepEqual(manifest0.assets, { js: [], css: [] });
  assert.deepEqual(manifest0.connectPresets, []);
  const sampleBuiltin = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(mergeMcpPresets(sampleBuiltin), sampleBuiltin);
  assert.deepEqual(registeredLimitsTools(), []);
  assert.equal(await runLimitsProviders('claude'), null);

  // 2) Unit check: beforeRun, prepareRun, abort, BATON_EXTENSIONS=0, and _ignored folder.
  const unitExtDir = path.join(tmp, 'unit-ext');
  await fsp.mkdir(path.join(unitExtDir, 'alpha'), { recursive: true });
  await fsp.mkdir(path.join(unitExtDir, '_ignored'), { recursive: true });
  await fsp.writeFile(path.join(unitExtDir, '_ignored', 'index.js'), 'export default () => { throw new Error("should not load"); };');
  await fsp.writeFile(path.join(unitExtDir, 'alpha', 'index.js'), `
    export const meta = { id: 'alpha', name: 'Alpha', version: '1.2.3', apiVersion: 1 };
    export default function register(api) {
      api.prepareRun(async (ctx) => {
        if (ctx.prompt === 'BLOCK_ME') return { abort: 'blocked by policy' };
        return { env: { PREP_TOKEN: 'tok-123' } };
      });
      api.beforeRun((ctx) => {
        if (ctx.prompt === 'ABORT_SYNC') return { abort: 'sync policy abort' };
        return { args: [...ctx.args, '--corp-flag'], env: { ...ctx.env, CORP_FLAG: '1' } };
      });
      api.registerLimitsProvider('claude', () => { throw new Error('provider boom'); });
      api.registerLimitsProvider('claude', async () => null);
      api.registerLimitsProvider('claude', async () => ({ plan: 'Empty', windows: [] }));
      api.registerLimitsProvider('claude', async (ctx) => ({
        plan: 'Gateway',
        provider: ctx.provider?.label || 'LLM gateway',
        windows: [{ id: 'budget', label: 'Gateway Budget', sub: '$54.34 / $90.00', usedPercent: 60 }],
      }));
      api.registerLimitsProvider('claude', async () => ({
        plan: 'Shadowed',
        windows: [{ id: 'second', label: 'Should Not Win', usedPercent: 99 }],
      }));
      api.registerLimitsProvider('codex', async () => null);
    }
  `);
  process.env.BATON_EXTENSIONS = '0';
  assert.deepEqual(await loadExtensions({ rootDir: emptyRoot, extDir: unitExtDir, force: true }), []);
  delete process.env.BATON_EXTENSIONS;

  const loadedUnit = await loadExtensions({ rootDir: emptyRoot, extDir: unitExtDir, force: true });
  assert.equal(loadedUnit.length, 1);
  assert.equal(loadedUnit[0].id, 'alpha');
  assert.equal(loadedUnit[0].status, 'loaded');
  const prepOk = await runPrepareHooks({ prompt: 'hello', env: {} });
  assert.equal(prepOk.env.PREP_TOKEN, 'tok-123');
  await assert.rejects(() => runPrepareHooks({ prompt: 'BLOCK_ME', env: {} }), /blocked by policy/);
  const hooked = runBeforeRunHooks({ prompt: 'hello', bin: 'opencode', args: ['run'], env: {} });
  assert.deepEqual(hooked.args, ['run', '--corp-flag']);
  assert.equal(hooked.env.CORP_FLAG, '1');
  assert.throws(() => runBeforeRunHooks({ prompt: 'ABORT_SYNC', bin: 'opencode', args: [], env: {} }), /sync policy abort/);
  assert.deepEqual(registeredLimitsTools(), ['claude', 'codex']);
  const claudeLim = await runLimitsProviders('claude', { provider: { kind: 'gateway', label: 'LLM gateway', subscription: false } });
  assert.equal(claudeLim.plan, 'Gateway');
  assert.equal(claudeLim.provider, 'LLM gateway');
  assert.equal(claudeLim.windows.length, 1);
  assert.equal(claudeLim.windows[0].usedPercent, 60);
  assert.equal(await runLimitsProviders('codex', { provider: { kind: 'custom', subscription: false } }), null);
  assert.equal(await runLimitsProviders('agy'), null);
  resetExtensions();
  assert.deepEqual(registeredLimitsTools(), []);
  assert.equal(await runLimitsProviders('claude'), null);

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
      api.registerMcpPresets([
        { id: 'corp-wiki', name: 'Corp Wiki', url: 'https://wiki.corp.local/mcp', desc: 'Internal wiki MCP' },
      ], { prepend: true });
      api.registerConnectPresets([
        { id: 'corp-gw', tool: 'opencode', name: 'Corp Gateway', kind: 'gateway', baseUrl: 'https://llm.corp.local/v1', model: 'corp-m1' },
      ]);
      api.registerSkillCatalog(async () => [
        { id: 'corp-review', name: 'corp-review', description: 'Internal review skill' },
      ]);
      api.registerLimitsProvider('claude', async (ctx) => ({
        plan: 'Gateway',
        provider: ctx.provider?.label || 'LLM gateway',
        windows: [{ id: 'gw-budget', label: 'Gateway Budget', sub: '$54.34 / $90.00', usedPercent: 60 }],
      }));
      api.registerLimitsProvider('codex', async () => null);
      api.registerLimitsProvider('opencode', async () => ({
        plan: 'Gateway',
        windows: [{ id: 'oc-budget', label: 'OpenCode Budget', usedPercent: 25 }],
      }));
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
      ANTHROPIC_BASE_URL: 'https://llm.corp.local',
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

    // Authenticated request gets user context, manifest, overridden/registered tools, and presets.
    const authHeaders = { 'x-test-user': 'alice' };
    const stateRes = await fetch(`${base}/api/state`, { headers: authHeaders });
    assert.equal(stateRes.status, 200);
    const st = await stateRes.json();
    assert.equal(st.extensions.offline, true);
    assert.deepEqual(st.extensions.user, { id: 'alice', name: 'ALICE' });
    assert.deepEqual(st.extensions.assets, { js: ['/ext/corp/ui/corp.js'], css: ['/ext/corp/ui/corp.css'] });
    assert.equal(st.extensions.connectPresets.length, 1);
    assert.equal(st.extensions.connectPresets[0].id, 'corp-gw');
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

    // Extension MCP preset is prepended to /api/mcp/presets.
    const mcpRes = await fetch(`${base}/api/mcp/presets`, { headers: authHeaders });
    assert.equal(mcpRes.status, 200);
    const mcpJson = await mcpRes.json();
    assert.equal(mcpJson.presets[0].id, 'corp-wiki');
    assert.equal(mcpJson.presets[0].desc, 'Internal wiki MCP');

    // Extension skill catalog is served at /api/skills/catalog.
    const skillCatRes = await fetch(`${base}/api/skills/catalog`, { headers: authHeaders });
    assert.equal(skillCatRes.status, 200);
    const skillCat = await skillCatRes.json();
    assert.equal(skillCat.items.length, 1);
    assert.equal(skillCat.items[0].id, 'corp-review');

    // Extension limits provider overrides non-subscription noLimits for claude, falls back for codex, and supports extra tools.
    const limRes = await fetch(`${base}/api/limits?force=1`, { headers: authHeaders });
    assert.equal(limRes.status, 200);
    const limJson = await limRes.json();
    assert.equal(limJson.claude.plan, 'Gateway');
    assert.equal(limJson.claude.noLimits, undefined);
    assert.equal(limJson.claude.windows.length, 1);
    assert.equal(limJson.claude.windows[0].label, 'Gateway Budget');
    assert.equal(limJson.claude.windows[0].sub, '$54.34 / $90.00');
    assert.equal(limJson.claude.windows[0].usedPercent, 60);
    assert(limJson.codex && typeof limJson.codex === 'object', 'codex limits should fall back cleanly when provider returns null');
    assert.equal(limJson.opencode.plan, 'Gateway');
    assert.equal(limJson.opencode.windows[0].usedPercent, 25);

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
