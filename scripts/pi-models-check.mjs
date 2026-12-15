// Regression: Pi model catalog (RPC `get_available_models` + `--list-models` fallback, exact per-model
// thinking levels without speculating xhigh/max, settings.json defaults, clearing stale models when
// the last provider is removed, and preserving cache on transient CLI failure).
import assert from 'node:assert/strict';
import { assertIsolated, createTestEnv } from './lib-test-home.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unavailableCliPath } from './lib-check-clis.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const child = process.argv[2] === '--child';
const tmp = child ? null : await fs.mkdtemp(path.join(os.tmpdir(), 'baton-pi-models-'));
try {
  if (!child) {
    const app = path.join(tmp, 'app');
    await fs.mkdir(path.join(app, 'public'), { recursive: true });
    for (const d of ['server', 'scripts', path.join('public', 'locales')]) await fs.cp(path.join(repo, d), path.join(app, d), { recursive: true });
    await fs.copyFile(path.join(repo, 'package.json'), path.join(app, 'package.json'));
    await fs.symlink(path.join(repo, 'node_modules'), path.join(app, 'node_modules'), 'junction').catch(() => {});
    const env = createTestEnv(tmp, import.meta.url);
    const home = env.HOME;
    const cliPath = unavailableCliPath(tmp, ['claude', 'codex', 'agy', 'opencode']);
    const clean = { ...env, PI_CODING_AGENT_DIR: path.join(home, '.pi', 'agent'), PATH: cliPath };
    for (const k of Object.keys(clean)) {
      if (/_(API_KEY|OAUTH_TOKEN|AUTH_TOKEN|TOKEN)$/.test(k) || /^(AWS_|GOOGLE_CLOUD_|ANTHROPIC_)/.test(k)) delete clean[k];
    }
    execFileSync(process.execPath, ['--no-warnings', path.join(app, 'scripts', 'pi-models-check.mjs'), '--child'], {
      stdio: 'inherit', cwd: app, env: clean,
    });
  } else {
    assertIsolated(import.meta.url);
    const home = os.homedir();
    const agentDir = path.join(home, '.pi', 'agent');
    await fs.mkdir(agentDir, { recursive: true });

    const { parsePiModels, parsePiModelsResult, parsePiRpcModels, piSupportedThinkingLevels, catalogs, invalidateModels } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'models.js')));
    const { clearWhichCache } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'platform.js')));
    const { TOOLS } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'tools.js')));
    const { piSignedIn } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'sources', 'pi.js')));

    // 1) Thinking level filtering (matches Pi getSupportedThinkingLevels)
    assert.deepEqual(piSupportedThinkingLevels(false), []);
    assert.deepEqual(piSupportedThinkingLevels(true), ['off', 'minimal', 'low', 'medium', 'high'], 'never speculate xhigh/max without thinkingLevelMap');
    assert.deepEqual(piSupportedThinkingLevels(true, { xhigh: 'xhigh', minimal: null }), ['off', 'low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(piSupportedThinkingLevels(true, { xhigh: 'xhigh', max: 'max' }), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

    // 2) Table parsing (ANSI, CRLF, thinkingLevelMap from models.json, empty vs invalid output)
    const sample = [
      'provider   model                  context  max-out  thinking  images',
      'anthropic  claude-sonnet-4-5      200K     64K      yes       yes',
      'ollama     qwen2.5-coder:7b       32K      8K       no        no',
    ].join('\n');
    const parsed = parsePiModels(sample);
    assert.deepEqual(parsed.map((m) => [m.id, m.context, m.thinking, m.images, m.efforts]), [
      ['anthropic/claude-sonnet-4-5', '200K', true, true, ['off', 'minimal', 'low', 'medium', 'high']],
      ['ollama/qwen2.5-coder:7b', '32K', false, false, []],
    ]);
    assert.deepEqual(parsePiModels(`\x1b[1m${sample.replace(/\n/g, '\r\n')}\x1b[0m\r\n`), parsed, 'ANSI + CRLF parses identically');
    assert.deepEqual(parsePiModelsResult('No models available. Run /login to configure a provider.\n'), { ok: true, models: [] });
    assert.deepEqual(parsePiModelsResult('unexpected crash traceback'), { ok: false, models: [] });

    // 3) RPC get_available_models parsing (exact thinkingLevelMap, drops secrets, handles valid empty list)
    const rpcLine = JSON.stringify({
      id: 'baton-models', type: 'response', command: 'get_available_models', success: true,
      data: {
        models: [
          { provider: 'openai', id: 'gpt-5.6', name: 'GPT-5.6', contextWindow: 272000, maxTokens: 128000, reasoning: true, input: ['text', 'image'], thinkingLevelMap: { xhigh: 'xhigh', max: 'max' }, apiKey: 'must-not-leak' },
          { provider: 'anthropic', id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', contextWindow: 200000, maxTokens: 64000, reasoning: true, input: ['text', 'image'] },
          { provider: 'ollama', id: 'qwen2.5-coder:7b', name: 'Qwen', contextWindow: 32000, maxTokens: 8192, reasoning: false, input: ['text'] },
        ],
      },
    });
    const rpcParsed = parsePiRpcModels(rpcLine);
    assert.equal(rpcParsed.ok, true);
    assert.deepEqual(rpcParsed.models.map((m) => [m.id, m.efforts]), [
      ['openai/gpt-5.6', ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']],
      ['anthropic/claude-sonnet-4-5', ['off', 'minimal', 'low', 'medium', 'high']],
      ['ollama/qwen2.5-coder:7b', []],
    ]);
    assert(!JSON.stringify(rpcParsed).includes('must-not-leak'));
    assert.deepEqual(parsePiRpcModels(JSON.stringify({ id: '1', type: 'response', command: 'get_available_models', success: true, data: { models: [] } })), { ok: true, models: [] });

    // 4) loggedIn detection
    assert.equal(await TOOLS.pi.loggedIn(), false);
    assert.equal(piSignedIn({ OPENAI_API_KEY: 'sk-test' }), true);
    await fs.writeFile(path.join(agentDir, 'models.json'), JSON.stringify({ providers: { ollama: { baseUrl: 'http://localhost:11434/v1' } } }));
    assert.equal(await TOOLS.pi.loggedIn(), true);
    await fs.unlink(path.join(agentDir, 'models.json'));
    assert.equal(await TOOLS.pi.loggedIn(), false);

    // 5) Live refresh via RPC + table fallback + clearing stale models when last provider is deleted
    const ids = () => catalogs().pi.models.map((m) => m.id).filter(Boolean);
    const waitFor = async (want, what) => {
      for (let i = 0; i < 100; i++) { if (want(ids(), catalogs().pi)) return; await new Promise((r) => setTimeout(r, 100)); }
      assert.fail(`${what}: got ${JSON.stringify(ids())}`);
    };
    assert.deepEqual(ids(), []);

    const binDir = path.join(agentDir, 'bin');
    await fs.mkdir(binDir, { recursive: true });
    const fake = path.join(binDir, 'fake-pi.mjs');
    const authFile = path.join(agentDir, 'auth.json');
    const failFlag = path.join(agentDir, 'force-fail.flag');
    await fs.writeFile(fake, `import fs from 'node:fs';
const args = process.argv.slice(2);
if (fs.existsSync(${JSON.stringify(failFlag)})) { process.exit(1); }
const signedIn = fs.existsSync(${JSON.stringify(authFile)});
if (args.includes('rpc')) {
  process.stdin.setEncoding('utf8');
  let buf = '';
  process.stdin.on('data', (c) => {
    buf += c;
    if (buf.includes('\\n')) {
      const models = signedIn ? [
        { provider: 'anthropic', id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', contextWindow: 200000, maxTokens: 64000, reasoning: true, input: ['text', 'image'] },
        { provider: 'openai', id: 'gpt-5.6', name: 'GPT-5.6', contextWindow: 272000, maxTokens: 128000, reasoning: true, input: ['text', 'image'], thinkingLevelMap: { xhigh: 'xhigh', max: 'max' } },
      ] : [];
      process.stdout.write(JSON.stringify({ id: 'baton-models', type: 'response', command: 'get_available_models', success: true, data: { models } }) + '\\n');
      process.exit(0);
    }
  });
} else {
  if (!signedIn) { process.stdout.write('No models available. Run /login to configure a provider.\\n'); process.exit(0); }
  const rows = [
    'provider   model              context  max-out  thinking  images',
    'anthropic  claude-sonnet-4-5  200K     64K      yes       yes',
  ];
  process.stdout.write(rows.join(process.platform === 'win32' ? '\\r\\n' : '\\n') + '\\n');
}
`);
    if (process.platform === 'win32') await fs.writeFile(path.join(binDir, 'pi.cmd'), `@"${process.execPath}" --no-warnings "%~dp0fake-pi.mjs" %*\r\n`);
    else await fs.writeFile(path.join(binDir, 'pi'), `#!/bin/sh\nexec "${process.execPath}" --no-warnings "\${0%/*}/fake-pi.mjs" "$@"\n`, { mode: 0o755 });

    // Sign in -> RPC populates exact per-model efforts
    await fs.writeFile(authFile, JSON.stringify({ anthropic: { type: 'api_key', key: 'sk-ant-secret' } }));
    await fs.writeFile(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'anthropic', defaultModel: 'claude-sonnet-4-5', defaultThinkingLevel: 'high' }));
    clearWhichCache();
    invalidateModels();
    await waitFor((l) => l.includes('anthropic/claude-sonnet-4-5'), 'models after RPC sign-in');
    const cat = catalogs().pi;
    assert.equal(cat.defaults.model, 'anthropic/claude-sonnet-4-5');
    assert.equal(cat.defaults.effort, 'high');
    assert.deepEqual(cat.models.find((m) => m.id === 'anthropic/claude-sonnet-4-5').efforts, ['off', 'minimal', 'low', 'medium', 'high']);
    assert.deepEqual(cat.models.find((m) => m.id === 'openai/gpt-5.6').efforts, ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    assert.ok(!JSON.stringify(cat).includes('sk-ant-secret'), 'secrets never appear in model catalog');

    // Transient CLI failure keeps prior cache
    await fs.writeFile(failFlag, '1');
    invalidateModels();
    await new Promise((r) => setTimeout(r, 400));
    assert(ids().includes('anthropic/claude-sonnet-4-5'), 'transient failure preserves previous cached models');

    // Removing the last provider returns valid empty list -> clears stale models cleanly!
    await fs.unlink(failFlag);
    await fs.unlink(authFile);
    await waitFor((l) => l.length === 0, 'removing last provider clears stale model cache');
    assert.equal(await TOOLS.pi.loggedIn(), false);

    console.log('PASS: Pi model list (RPC + table fallback, exact thinking levels, empty-list cache clearing, transient failure preservation)');
    process.exit(0);
  }
} finally {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
}
