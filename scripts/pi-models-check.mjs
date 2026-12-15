// Regression: Pi model catalog (`pi --list-models` tabular output, thinking levels, settings.json defaults,
// automatic refresh after install / auth.json change without restarting Baton) and `TOOLS.pi.loggedIn()`.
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
    // Strip provider API keys so loggedIn() tests start cleanly logged out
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

    const { parsePiModels, catalogs, invalidateModels } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'models.js')));
    const { clearWhichCache } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'platform.js')));
    const { TOOLS } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'tools.js')));
    const { piSignedIn } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'sources', 'pi.js')));

    const sample = [
      'provider   model                  context  max-out  thinking  images',
      'anthropic  claude-sonnet-4-5      200K     64K      yes       yes',
      'ollama     qwen2.5-coder:7b       32K      8K       no        no',
    ].join('\n');

    // 1) Parsing (ANSI, CRLF, thinking yes/no, empty/status messages)
    const parsed = parsePiModels(sample);
    assert.deepEqual(parsed.map((m) => [m.id, m.context, m.thinking, m.images, m.efforts.length > 0]), [
      ['anthropic/claude-sonnet-4-5', '200K', true, true, true],
      ['ollama/qwen2.5-coder:7b', '32K', false, false, false],
    ]);
    assert.deepEqual(parsePiModels(`\x1b[1m${sample.replace(/\n/g, '\r\n')}\x1b[0m\r\n`), parsed, 'ANSI + CRLF parses identically');
    assert.deepEqual(parsePiModels('No models available. Run /login to configure a provider.\n'), []);

    // 2) loggedIn detection (logged out -> env var -> models.json -> auth.json)
    assert.equal(await TOOLS.pi.loggedIn(), false, 'logged out initially');
    assert.equal(piSignedIn({ OPENAI_API_KEY: 'sk-test' }), true, 'provider env var counts as signed in');
    await fs.writeFile(path.join(agentDir, 'models.json'), JSON.stringify({ providers: { ollama: { baseUrl: 'http://localhost:11434/v1' } } }));
    assert.equal(await TOOLS.pi.loggedIn(), true, 'custom provider in models.json counts as signed in');
    await fs.unlink(path.join(agentDir, 'models.json'));
    assert.equal(await TOOLS.pi.loggedIn(), false);

    // 3) Before install -> only default; after fake CLI installs in ~/.pi/agent/bin -> live list without restart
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
    await fs.writeFile(fake, `import fs from 'node:fs';
const signedIn = fs.existsSync(${JSON.stringify(authFile)});
const rows = [
  'provider   model              context  max-out  thinking  images',
  'ollama     qwen2.5-coder:7b   32K      8K       no        no',
  ...(signedIn ? ['anthropic  claude-sonnet-4-5  200K     64K      yes       yes'] : []),
];
process.stdout.write(rows.join(process.platform === 'win32' ? '\\r\\n' : '\\n') + '\\n');
`);
    if (process.platform === 'win32') await fs.writeFile(path.join(binDir, 'pi.cmd'), `@"${process.execPath}" --no-warnings "%~dp0fake-pi.mjs" %*\r\n`);
    else await fs.writeFile(path.join(binDir, 'pi'), `#!/bin/sh\nexec "${process.execPath}" --no-warnings "\${0%/*}/fake-pi.mjs" "$@"\n`, { mode: 0o755 });

    clearWhichCache();
    invalidateModels();
    await waitFor((l) => l.includes('ollama/qwen2.5-coder:7b'), 'models after install');

    // 4) Signing in (auth.json + settings.json written) triggers automatic refresh and default display
    await fs.writeFile(authFile, JSON.stringify({ anthropic: { type: 'api_key', key: 'sk-ant-secret' } }));
    await fs.writeFile(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'anthropic', defaultModel: 'claude-sonnet-4-5', defaultThinkingLevel: 'high' }));
    assert.equal(await TOOLS.pi.loggedIn(), true, 'auth.json counts as signed in');
    await waitFor((l) => l.includes('anthropic/claude-sonnet-4-5'), 'models after auth.json sign-in');
    const cat = catalogs().pi;
    assert.equal(cat.defaults.model, 'anthropic/claude-sonnet-4-5');
    assert.equal(cat.defaults.effort, 'high');
    assert.ok(!JSON.stringify(cat).includes('sk-ant-secret'), 'secrets never appear in model catalog');

    console.log('PASS: Pi model list (table, ANSI/CRLF, thinking levels, settings defaults, auto-refresh on install/auth)');
    process.exit(0);
  }
} finally {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
}
