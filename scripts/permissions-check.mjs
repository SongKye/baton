#!/usr/bin/env node
// Offline checks for per-CLI permission catalogs, validation, Codex config.toml respect,
// DNS false-positive filtering, status summaries, and settings validation.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertIsolated, createTestEnv } from './lib-test-home.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.argv.includes('--child')) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'baton-perm-check-'));
  try {
    const env = createTestEnv(tmp, import.meta.url);
    const app = path.join(tmp, 'app');
    await fs.mkdir(app, { recursive: true });
    for (const d of ['server', 'scripts']) await fs.cp(path.join(root, d), path.join(app, d), { recursive: true });
    await fs.copyFile(path.join(root, 'package.json'), path.join(app, 'package.json'));
    execFileSync(process.execPath, ['--no-warnings', path.join(app, 'scripts', 'permissions-check.mjs'), '--child'], {
      cwd: app,
      env: { ...env, BATON_NO_SHELL_ENV: '1', CODEX_HOME: path.join(env.HOME, '.codex'), CLAUDE_CONFIG_DIR: path.join(env.HOME, '.claude') },
      stdio: 'inherit',
    });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
  process.exit(0);
}

assertIsolated(import.meta.url);
const fakeHome = os.homedir();

const perms = await import('../server/permissions.js');
const store = await import('../server/store.js');

// 1. Per-CLI catalog structure & explicit validation
const catalogs = perms.permissionCatalogs();
for (const tool of ['claude', 'codex', 'agy', 'opencode', 'pi']) {
  const opts = catalogs[tool].options;
  assert(opts.some((o) => o.id === 'plan' && o.simple), `${tool} must have simple plan`);
  assert(opts.some((o) => o.id === 'auto' && o.simple), `${tool} must have simple auto`);
  assert(opts.some((o) => o.id === 'full' && o.simple && o.danger), `${tool} must have simple full`);
  assert.equal(perms.normalizePerm(tool, ''), 'auto');
  assert.equal(perms.normalizePerm(tool, null), 'auto');
  assert.throws(() => perms.normalizePerm(tool, 'nonexistent-mode'), /Unsupported permission mode/);
}
assert(perms.isValidPerm('codex', 'sandbox-offline'));
assert(perms.isValidPerm('codex', 'native'));
assert(!perms.isValidPerm('opencode', 'sandbox-offline'));
assert(!perms.isValidPerm('claude', 'sandbox-offline'));
assert(!perms.isValidPerm('pi', 'sandbox-offline'));
assert(!perms.isValidPerm('pi', 'native'));
assert.throws(() => perms.codexPermArgs('bogus', fakeHome), /Unsupported permission mode/);
assert.throws(() => perms.claudePermArgs('bogus'), /Unsupported permission mode/);
assert.throws(() => perms.agyPermArgs('bogus'), /Unsupported permission mode/);
assert.throws(() => perms.opencodePermArgs('bogus'), /Unsupported permission mode/);
assert.throws(() => perms.piPermArgs('bogus'), /Unsupported permission mode/);
assert.deepEqual(perms.piPermArgs('plan'), ['--tools', 'read,grep,find,ls', '--no-mcp', '--no-extensions', '--no-approve']);
assert.deepEqual(perms.piPermArgs('auto'), []);
assert.deepEqual(perms.piPermArgs('full'), ['--approve']);

// 2. Native modes emit zero Baton permission overrides
assert.deepEqual(perms.claudePermArgs('native'), []);
assert.deepEqual(perms.codexPermArgs('native', fakeHome, { home: fakeHome, env: process.env }), []);
assert.deepEqual(perms.agyPermArgs('native', { home: fakeHome }), []);

// 3. Codex config.toml explicit restrictions are preserved, never silently widened
const repo = path.join(fakeHome, 'repo');
await fs.mkdir(path.join(repo, '.git'), { recursive: true });
await fs.mkdir(path.join(fakeHome, '.codex', 'rules'), { recursive: true });

// 3a. No config.toml: Baton auto enables network and adds writable_roots
{
  const args = perms.codexPermArgs('auto', repo, { home: fakeHome, env: process.env });
  assert(args.includes('sandbox_mode="workspace-write"'), JSON.stringify(args));
  assert(args.includes('sandbox_workspace_write.network_access=true'), JSON.stringify(args));
  assert(args.some((a) => a.startsWith('sandbox_workspace_write.writable_roots=')), JSON.stringify(args));
  assert.equal(perms.codexNetworkBlocked('auto', repo, { home: fakeHome, env: process.env }), false);
  assert.equal(perms.codexNetworkBlocked('sandbox-offline', repo, { home: fakeHome, env: process.env }), true);
  assert.equal(perms.codexNetworkBlocked('plan', repo, { home: fakeHome, env: process.env }), true);
}

// 3b. User config.toml explicitly disables network and locks writable_roots = []
await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), [
  'sandbox_mode = "workspace-write"',
  '[sandbox_workspace_write]',
  'network_access = false # keep offline',
  'writable_roots = []',
].join('\n'));
await fs.writeFile(path.join(fakeHome, '.codex', 'rules', 'deny-push.rules'), 'prefix_rule(pattern=["git","push"], decision="forbidden")\n');
{
  const args = perms.codexPermArgs('auto', repo, { home: fakeHome, env: process.env });
  assert(args.includes('sandbox_mode="workspace-write"'), JSON.stringify(args));
  assert(!args.some((a) => a.includes('network_access=true')), `must respect network_access=false: ${JSON.stringify(args)}`);
  assert(!args.some((a) => a.startsWith('sandbox_workspace_write.writable_roots=')), `must not widen explicit writable_roots=[]: ${JSON.stringify(args)}`);
  assert.equal(perms.codexNetworkBlocked('auto', repo, { home: fakeHome, env: process.env }), true);
  const offline = perms.codexPermArgs('sandbox-offline', repo, { home: fakeHome, env: process.env });
  assert(offline.includes('sandbox_workspace_write.network_access=false'));
  assert(!offline.some((a) => a.startsWith('sandbox_workspace_write.writable_roots=')));
  const st = perms.permissionStatus('codex', { home: fakeHome, env: process.env });
  assert(st.file?.endsWith(path.join('.codex', 'config.toml')), st.file);
  assert(st.summary.includes('네트워크 차단') && st.summary.includes('쓰기 경로 0개') && st.summary.includes('.rules 파일 1개'), st.summary);
}

// 3b-2. User config.toml adds extra writable_roots (non-empty): merge with .git + caches so git commit keeps working
await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), [
  '[sandbox_workspace_write]',
  'writable_roots = ["/custom/data"]',
].join('\n'));
{
  const args = perms.codexPermArgs('auto', repo, { home: fakeHome, env: process.env });
  const rootsArg = args.find((a) => a.startsWith('sandbox_workspace_write.writable_roots='));
  assert(rootsArg && rootsArg.includes('"/custom/data"') && rootsArg.includes(JSON.stringify(path.join(repo, '.git'))), rootsArg);
}

// 3b-3. Inline table, quoted keys, [[array]] header isolation, active profile, and malformed fail-safe
for (const [label, toml] of [
  ['inline-table', 'sandbox_workspace_write = { network_access = false, writable_roots = [] }\n'],
  ['quoted-dotted-keys', '"sandbox_workspace_write"."network_access" = false\n"sandbox_workspace_write".\'writable_roots\' = []\n'],
  ['quoted-table-header', '["sandbox_workspace_write"]\n"network_access" = false\n"writable_roots" = []\n'],
  ['active-profile', 'profile = "work"\n[profiles.work.sandbox_workspace_write]\nnetwork_access = false\nwritable_roots = []\n'],
  ['malformed-failsafe', '[sandbox_workspace_write]\nnetwork_access = false\nwritable_roots = ["/unclosed\n'],
]) {
  await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), toml);
  const args = perms.codexPermArgs('auto', repo, { home: fakeHome, env: process.env });
  assert(!args.some((a) => a.includes('network_access=true')), `${label} must keep network off: ${JSON.stringify(args)}`);
  assert(!args.some((a) => a.startsWith('sandbox_workspace_write.writable_roots=')), `${label} must not widen roots: ${JSON.stringify(args)}`);
  assert.equal(perms.codexNetworkBlocked('auto', repo, { home: fakeHome, env: process.env }), true, `${label} networkBlocked`);
}

// 3b-4. [[array]] header resets section so keys under [[array]] do not bleed into [sandbox_workspace_write]
await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), [
  '[sandbox_workspace_write]',
  'network_access = true',
  '[[other_items]]',
  'network_access = false',
].join('\n'));
{
  const args = perms.codexPermArgs('auto', repo, { home: fakeHome, env: process.env });
  assert(args.includes('sandbox_workspace_write.network_access=true'), JSON.stringify(args));
}

// 3b-5. Prototype pollution guard: [__proto__] and constructor.prototype in config.toml must never pollute Object.prototype
await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), [
  '[__proto__]',
  'polluted = true',
  'constructor.prototype.polluted2 = true',
  '[sandbox_workspace_write]',
  'network_access = true',
].join('\n'));
{
  const args = perms.codexPermArgs('auto', repo, { home: fakeHome, env: process.env });
  assert.equal(({}).polluted, undefined, 'Object.prototype must not be polluted by [__proto__]');
  assert.equal(({}).polluted2, undefined, 'Object.prototype must not be polluted by constructor.prototype');
  // Forbidden keys set ok=false -> fail-safe omits network_access=true when sandbox keys exist
  assert(!args.some((a) => a.includes('network_access=true')), `forbidden key fail-safe: ${JSON.stringify(args)}`);
}

// 3b-6. native + sandbox_mode="danger-full-access" disables sandbox-block heuristics
await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), 'sandbox_mode = "danger-full-access"\n');
assert.equal(perms.codexSandboxDisabled('native', repo, { home: fakeHome, env: process.env }), true);
assert.equal(perms.codexSandboxDisabled('auto', repo, { home: fakeHome, env: process.env }), false);

// 3c. Layered project .codex/config.toml (repo root -> subdir) & trust guard
await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), '[sandbox_workspace_write]\nnetwork_access = true\n');
await fs.mkdir(path.join(repo, '.codex'), { recursive: true });
await fs.writeFile(path.join(repo, '.codex', 'config.toml'), '[sandbox_workspace_write]\nnetwork_access = false\n');
const subApp = path.join(repo, 'packages', 'app');
await fs.mkdir(path.join(subApp, '.codex'), { recursive: true });
await fs.writeFile(path.join(subApp, '.codex', 'config.toml'), 'model = "gpt-5"\n');
{
  // Closer subdir config.toml without network_access must NOT mask repo root's network_access=false
  const args = perms.codexPermArgs('auto', subApp, { home: fakeHome, env: process.env });
  assert(!args.some((a) => a.includes('network_access=true')), `root network_access=false must survive subdir config: ${JSON.stringify(args)}`);
  assert.equal(perms.codexNetworkBlocked('auto', subApp, { home: fakeHome, env: process.env }), true);
}
// Untrusted project config.toml cannot relax user's network_access=false to true
await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), '[sandbox_workspace_write]\nnetwork_access = false\n');
await fs.writeFile(path.join(repo, '.codex', 'config.toml'), '[sandbox_workspace_write]\nnetwork_access = true\n');
{
  const args = perms.codexPermArgs('auto', repo, { home: fakeHome, env: process.env });
  assert(!args.some((a) => a.includes('network_access=true')), `untrusted project must not relax user network_access=false: ${JSON.stringify(args)}`);
}
// Once trusted in ~/.codex/config.toml, project override applies
await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), [
  '[sandbox_workspace_write]',
  'network_access = false',
  `[projects.${JSON.stringify(repo)}]`,
  'trust_level = "trusted"',
].join('\n'));
{
  const args = perms.codexPermArgs('auto', repo, { home: fakeHome, env: process.env });
  assert(args.includes('sandbox_workspace_write.network_access=true'), `trusted project override should apply: ${JSON.stringify(args)}`);
}
// Explicit child `untrusted` overrides parent `trusted` (longest prefix match)
const childUntrusted = path.join(repo, 'untrusted-child');
await fs.mkdir(path.join(childUntrusted, '.git'), { recursive: true });
await fs.mkdir(path.join(childUntrusted, '.codex'), { recursive: true });
await fs.writeFile(path.join(childUntrusted, '.codex', 'config.toml'), '[sandbox_workspace_write]\nnetwork_access = true\n');
await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), [
  '[sandbox_workspace_write]',
  'network_access = false',
  `[projects.${JSON.stringify(repo)}]`,
  'trust_level = "trusted"',
  `[projects.${JSON.stringify(childUntrusted)}]`,
  'trust_level = "untrusted"',
].join('\n'));
{
  const args = perms.codexPermArgs('auto', childUntrusted, { home: fakeHome, env: process.env });
  assert(!args.some((a) => a.includes('network_access=true')), `explicit untrusted child under trusted parent must not relax network: ${JSON.stringify(args)}`);
}
// Explicit `default_permissions` profile is preserved untouched in Codex auto mode
await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), [
  'default_permissions = "team"',
  '[permissions.team.network]',
  'enabled = false',
].join('\n'));
{
  assert.deepEqual(perms.codexPermArgs('auto', repo, { home: fakeHome, env: process.env }), []);
  assert.equal(perms.codexNetworkBlocked('auto', repo, { home: fakeHome, env: process.env }), true);
  const st = perms.permissionStatus('codex', { home: fakeHome, env: process.env });
  assert(st.summary.includes('default_permissions=team'), st.summary);
}

// 4. Codex DNS false positive vs real sandbox block
const fsBlockItem = { type: 'command_execution', command: "/bin/bash -lc 'git commit -m x'", exit_code: 128, aggregated_output: 'fatal: Read-only file system' };
const dnsFailItem = { type: 'command_execution', command: "/bin/bash -lc 'curl https://example.com'", exit_code: 6, aggregated_output: 'curl: (6) Could not resolve host: example.com' };
assert.equal(perms.codexSandboxBlock(fsBlockItem, { networkBlocked: false }), 'shell: git commit');
assert.equal(perms.codexSandboxBlock(dnsFailItem, { networkBlocked: false }), null, 'DNS error with network enabled must not be misclassified as sandbox block');
assert.equal(perms.codexSandboxBlock(dnsFailItem, { networkBlocked: true }), 'shell: curl https://example.com');

// 5. Claude / Antigravity / OpenCode status summaries
await fs.mkdir(path.join(fakeHome, '.claude'), { recursive: true });
await fs.writeFile(path.join(fakeHome, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'auto', deny: ['Read(.env)'], allow: ['Bash(git *)'] } }));
const claudeSt = perms.permissionStatus('claude', { home: fakeHome, env: process.env });
assert(claudeSt.summary.includes('defaultMode=auto') && claudeSt.summary.includes('거부(deny) 1개'), claudeSt.summary);

await fs.mkdir(path.join(fakeHome, '.gemini', 'antigravity-cli'), { recursive: true });
await fs.writeFile(path.join(fakeHome, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ permissions: { deny: ['command(rm *)'], ask: ['command(npm publish)'] } }));
const agySt = perms.permissionStatus('agy', { home: fakeHome, env: process.env });
assert(agySt.summary.includes('거부(deny) 1개') && agySt.summary.includes('확인(ask) 1개'), agySt.summary);

await fs.mkdir(path.join(fakeHome, '.config', 'opencode'), { recursive: true });
await fs.writeFile(path.join(fakeHome, '.config', 'opencode', 'opencode.json'), JSON.stringify({ permission: { external_directory: 'deny' } }));
const ocSt = perms.permissionStatus('opencode', { home: fakeHome, env: process.env });
assert(ocSt.summary.includes('opencode 권한 규칙'), ocSt.summary);

// 6. Store settings validation for permUiMode, defaultPerm, toolPerms and session last_perm
assert.equal(store.getSettings().permUiMode, 'simple');
let s = store.updateSettings({ permUiMode: 'developer', defaultPerm: 'plan', toolPerms: { codex: 'sandbox-offline', claude: 'native', opencode: 'bogus', fakeTool: 'auto' } });
assert.equal(s.permUiMode, 'developer');
assert.equal(s.defaultPerm, 'plan');
assert.deepEqual(s.toolPerms, { codex: 'sandbox-offline', claude: 'native' });
s = store.updateSettings({ permUiMode: 'invalid', defaultPerm: 'invalid' });
assert.equal(s.permUiMode, 'developer');
assert.equal(s.defaultPerm, 'plan');
store.patchSessionMeta('claude:sess-1', { last_perm: 'plan' });
assert.equal(store.getSessionMeta('claude:sess-1')?.last_perm, 'plan');

// 7. sessionView() and runOnlySession() expose lastPerm so UI handoff label matches server enforcement
const indexer = await import('../server/indexer.js');
const synthetic = indexer.runOnlySession({ id: 'r1', tool: 'claude', sessionId: 'sess-1', cwd: repo, prompt: 'hi', startedAt: Date.now(), perm: 'plan' });
assert.equal(synthetic.lastPerm, 'plan');
const indexSrc = await fs.readFile(path.join(root, 'server', 'index.js'), 'utf8');
const svBody = indexSrc.slice(indexSrc.indexOf('function sessionView('), indexSrc.indexOf('function folderMissing('));
assert(svBody.includes('lastPerm:'), 'sessionView() must include lastPerm in API responses');

// 8. Simplified simple-tier exposure (plan/auto/native/full for claude/codex/agy; 3 for opencode) + defaultPerm='native'
for (const tool of ['claude', 'codex', 'agy']) {
  const simpleIds = perms.permissionCatalog(tool).filter((o) => o.simple).map((o) => o.id);
  assert.deepEqual(simpleIds, ['plan', 'auto', 'native', 'full'], `${tool} simple options`);
}
assert.deepEqual(perms.permissionCatalog('opencode').filter((o) => o.simple).map((o) => o.id), ['plan', 'auto', 'full']);
assert.deepEqual(perms.permissionCatalog('pi').filter((o) => o.simple).map((o) => o.id), ['plan', 'auto', 'full']);
assert.equal(store.updateSettings({ defaultPerm: 'native' }).defaultPerm, 'native');

// 9. CLI permission config file read/write API (allowlist, validation, .bak backup, symlink rejection)
{
  const claudeRead = perms.readCliPermConfig('claude', '', { home: fakeHome, env: process.env });
  assert.equal(claudeRead.file.id, 'settings.json');
  assert.equal(claudeRead.file.exists, true);
  assert(claudeRead.file.content.includes('defaultMode'));

  // Reject invalid JSON & non-object JSON
  assert.throws(() => perms.writeCliPermConfig('claude', 'settings.json', '{ bad json', { home: fakeHome, env: process.env }), /JSON/);
  assert.throws(() => perms.writeCliPermConfig('claude', 'settings.json', '[]', { home: fakeHome, env: process.env }), /객체/);
  assert.throws(() => perms.writeCliPermConfig('claude', '../other.json', '{}', { home: fakeHome, env: process.env }), /허용된 설정 파일/);
  assert.throws(() => perms.readCliPermConfig('unknown', '', { home: fakeHome, env: process.env }), /지원하지 않는 도구/);

  // Valid JSON write creates .bak backup and persists content
  const updated = JSON.stringify({ permissions: { allow: ['Bash(npm test)'], deny: ['Bash(rm -rf *)'] } }, null, 2);
  const res = perms.writeCliPermConfig('claude', 'settings.json', updated, { home: fakeHome, env: process.env });
  assert.equal(res.ok, true);
  assert.equal(res.backedUp, true);
  const bak = await fs.readFile(path.join(fakeHome, '.claude', 'settings.json.bak'), 'utf8');
  assert(bak.includes('defaultMode'), 'backup must contain previous file content');
  assert.equal(perms.readCliPermConfig('claude', 'settings.json', { home: fakeHome, env: process.env }).file.content, updated);

  // Codex lists config.toml and rules/*.rules, validates TOML, and rejects path traversal
  const codexRead = perms.readCliPermConfig('codex', '', { home: fakeHome, env: process.env });
  assert.equal(codexRead.file.id, 'config.toml');
  assert(codexRead.files.some((f) => f.id === 'rules/deny-push.rules'), JSON.stringify(codexRead.files));
  const ruleRead = perms.readCliPermConfig('codex', 'rules/deny-push.rules', { home: fakeHome, env: process.env });
  assert(ruleRead.file.content.includes('git'));
  assert.throws(() => perms.writeCliPermConfig('codex', 'config.toml', '[sandbox_workspace_write\nbroken = "unclosed', { home: fakeHome, env: process.env }), /TOML/);
  assert.throws(() => perms.readCliPermConfig('codex', 'rules/../config.toml', { home: fakeHome, env: process.env }), /찾을 수 없어요/);

  // OpenCode supports JSONC with comments
  await fs.writeFile(path.join(fakeHome, '.config', 'opencode', 'opencode.jsonc'), '// comment\n{\n  "permission": { "bash": "allow" },\n}\n');
  const ocRead = perms.readCliPermConfig('opencode', '', { home: fakeHome, env: process.env });
  assert.equal(ocRead.file.id, 'opencode.jsonc');
  assert.equal(ocRead.file.format, 'jsonc');
  const ocSave = perms.writeCliPermConfig('opencode', 'opencode.jsonc', '// keep comment\n{\n  "permission": { "external_directory": "deny" },\n}\n', { home: fakeHome, env: process.env });
  assert.equal(ocSave.ok, true);
  assert.throws(() => perms.writeCliPermConfig('opencode', 'opencode.jsonc', '{ broken', { home: fakeHome, env: process.env }), /JSON/);

  // Pi supports ~/.pi/agent/settings.json read/write + status detection
  const piSave = perms.writeCliPermConfig('pi', 'settings.json', JSON.stringify({ defaultTools: ['read', 'grep'], defaultProjectTrust: 'never' }, null, 2), { home: fakeHome, env: process.env });
  assert.equal(piSave.ok, true);
  assert.equal(piSave.file.id, 'settings.json');
  assert(piSave.status.summary.includes('defaultTools=read,grep') && piSave.status.summary.includes('defaultProjectTrust=never'), piSave.status.summary);
  const piRead = perms.readCliPermConfig('pi', '', { home: fakeHome, env: process.env });
  assert(piRead.file.content.includes('defaultProjectTrust'));
  assert.throws(() => perms.writeCliPermConfig('pi', 'settings.json', '{ broken', { home: fakeHome, env: process.env }), /JSON/);

  // Symlink (existing or dangling) pointing outside home is rejected
  const outsideFile = path.join(path.dirname(fakeHome), 'outside-secret.json');
  await fs.writeFile(outsideFile, '{"secret":true}');
  const agySettings = path.join(fakeHome, '.gemini', 'antigravity-cli', 'settings.json');
  await fs.unlink(agySettings);
  await fs.symlink(outsideFile, agySettings);
  assert.throws(() => perms.readCliPermConfig('agy', 'settings.json', { home: fakeHome, env: process.env }), /링크/);
  assert.throws(() => perms.writeCliPermConfig('agy', 'settings.json', '{}', { home: fakeHome, env: process.env }), /링크/);
  await fs.unlink(outsideFile); // now a dangling symlink outside home
  assert.throws(() => perms.readCliPermConfig('agy', 'settings.json', { home: fakeHome, env: process.env }), /링크/);
  assert.throws(() => perms.writeCliPermConfig('agy', 'settings.json', '{}', { home: fakeHome, env: process.env }), /링크/);
  await fs.unlink(agySettings);

  // Valid dotfiles symlink inside home is preserved on write
  const dotTarget = path.join(fakeHome, 'dotfiles-agy-settings.json');
  await fs.writeFile(dotTarget, '{"permissions":{}}');
  await fs.symlink(dotTarget, agySettings);
  perms.writeCliPermConfig('agy', 'settings.json', '{"permissions":{"allow":[]}}', { home: fakeHome, env: process.env });
  assert((await fs.lstat(agySettings)).isSymbolicLink(), 'in-home dotfiles symlink must be preserved');
  assert((await fs.readFile(dotTarget, 'utf8')).includes('"allow"'), 'dotfiles symlink target must receive update');
  await fs.unlink(agySettings);
}

// 10. OpenCode permission refusal detection (avoid false positives from ordinary OS/SSH stderr) + Codex detailed block
{
  const shouldMatch = [
    'This non-interactive run cannot ask the user for permission, so the request was rejected.',
    'Permission denied: external_directory',
    'The user rejected permission to use this specific tool call',
    'Permission rejected by user',
    'Error: Permission denied',
    'Tool denied by rule',
    'doom_loop detected',
  ];
  for (const s of shouldMatch) assert.equal(perms.isOpenCodePermissionError(s), true, `should match: ${s}`);
  const shouldIgnore = [
    "PermissionError: [Errno 13] Permission denied: '/tmp/doom_loop'",
    'cat: /tmp/external_directory/a: Permission denied',
    "Error: [Errno 13] Permission denied: '/var/run/docker.sock'",
    'bash: ./deploy.sh: Permission denied',
    'cat: /etc/shadow: Permission denied',
    "find: '/proc/1': Permission denied",
    'git@github.com: Permission denied (publickey).',
    "EACCES: permission denied, open '/etc/shadow'",
    'open /root/secret: permission denied',
    'Error: Permission denied (os error 13)',
    'remote: 403 Forbidden',
    '',
  ];
  for (const s of shouldIgnore) assert.equal(perms.isOpenCodePermissionError(s), false, `should ignore: ${s}`);

  const detail = perms.codexSandboxBlockDetail({
    type: 'command_execution',
    command: "/bin/bash -lc 'git commit -qm msg'",
    exit_code: 128,
    aggregated_output: "fatal: Unable to create '/p/.git/index.lock': Read-only file system",
  });
  assert.equal(detail?.label, 'shell: git commit');
  assert.equal(detail?.summary, 'git commit -qm msg');
  assert(detail?.reason.includes('Read-only file system'), JSON.stringify(detail));
}

console.log('PASS: permissions catalog, validation, Codex config respect, DNS filter, status summaries, settings, config file API');
