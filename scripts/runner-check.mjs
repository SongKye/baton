// Exercise actual spawning/parsing/control and the production SSE handler against local fake CLIs.
import assert from 'node:assert/strict';
import { assertIsolated, createTestEnv } from './lib-test-home.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.argv.includes('--child')) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'baton-runner-'));
  try {
    const env = createTestEnv(tmp, import.meta.url);
    const app = path.join(tmp, 'app'), bin = path.join(tmp, 'bin');
    await fs.mkdir(bin);
    for (const d of ['server', 'scripts', 'public']) await fs.cp(path.join(root, d), path.join(app, d), { recursive: true });
    await fs.copyFile(path.join(root, 'package.json'), path.join(app, 'package.json'));
    await fs.symlink(path.join(root, 'node_modules'), path.join(app, 'node_modules'), 'junction');
    const fixture = path.join(app, 'scripts', 'runner-fixture.mjs');
    const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
    for (const tool of ['claude', 'codex', 'agy', 'opencode', 'pi']) {
      const win = process.platform === 'win32';
      await fs.writeFile(path.join(bin, tool + (win ? '.cmd' : '')), win
        ? `@echo off\r\n"${process.execPath}" "${fixture}" ${tool} %*\r\n`
        : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture)} ${tool} "$@"\n`, { mode: 0o755 });
    }
    env.PATH = bin + path.delimiter + env.PATH;
    execFileSync(process.execPath, ['--no-warnings', path.join(app, 'scripts', 'runner-check.mjs'), '--child', ...process.argv.slice(2)], { cwd: app, env, stdio: 'inherit', timeout: 120000 });
  } finally { await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }); }
} else {
  assertIsolated(import.meta.url);
  const runner = await import('../server/runner.js');
  // limit wording drifts between CLI versions; a missed match hides the "send when the limit resets" card
  for (const msg of ["You've hit your 5-hour limit · resets 1:20pm (Asia/Seoul)", "You've hit your weekly limit · resets Dec 3", '5-hour limit reached ∙ resets 3pm',
    "You've hit your usage limit. Upgrade to Pro or try again in 2 hours", 'RESOURCE_EXHAUSTED: Quota exceeded', 'You have exhausted your capacity on this model', '429 Too Many Requests'])
    assert.equal(runner.isLimitError(msg), true, msg);
  for (const msg of ['Error: ENOENT: no such file or directory', 'limit the output to 10 lines']) assert.equal(runner.isLimitError(msg), false, msg);
  const util = await import('../server/util.js');
  const finished = (run, onEvent) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { runner.stopRun(run.id); reject(new Error(`fixture timed out: ${run.tool} ${run.prompt}; ${run.stderr}`)); }, 15000);
    const listener = (ev) => {
      try {
        onEvent?.(ev);
        if (ev.t === 'done') { clearTimeout(timer); run.listeners.delete(listener); resolve(ev); }
      } catch (e) { clearTimeout(timer); run.listeners.delete(listener); runner.stopRun(run.id); reject(e); }
    };
    run.listeners.add(listener);
  });
  const start = (tool, name, extra = {}, opts = {}) => runner.startRun({ tool, cwd: os.homedir(), prompt: JSON.stringify({ name, ...extra }), perm: 'plan', ...opts });
  const project = path.join(os.homedir(), '프로젝트 with spaces');
  await fs.mkdir(project);
  for (const tool of ['claude', 'codex', 'agy', 'opencode', 'pi']) {
    const cwdFile = path.join(os.homedir(), `${tool}-cwd.json`);
    assert((await finished(start(tool, 'tools', { cwdFile }, { cwd: project }))).ok);
    const location = JSON.parse(await fs.readFile(cwdFile, 'utf8'));
    assert.equal(await fs.realpath(location.cwd), await fs.realpath(project));
    assert.equal(await fs.realpath(location.pwd), await fs.realpath(project));
    for (const name of ['tools', 'no-newline', 'incomplete', 'error', 'nonzero']) {
      const run = start(tool, name);
      const end = await finished(run);
      assert.equal(end.ok, ['tools', 'no-newline'].includes(name), `${tool}/${name}: ${end.error}`);
      assert(run.events.some((e) => e.t === 'text' && e.text.includes('한글 😀')));
      if (name === 'tools') {
        assert(run.events.some((e) => e.t === 'tool'));
        assert(run.events.some((e) => e.t === 'tool_done' && !e.error));
      }
      if (name === 'error') assert.equal(end.limited, true);
      assert.equal(runner.activeRunFor(`${tool}:${run.sessionId}`), null);
    }
    for (const perm of ['plan', 'auto', 'full']) {
      const argsFile = path.join(os.homedir(), 'args.json');
      const run = start(tool, 'tools', { argsFile }, { perm, sessionId: `${tool}-test`, model: 'fixture-model', effort: 'low' });
      assert((await finished(run)).ok);
      const args = JSON.parse(await fs.readFile(argsFile, 'utf8'));
      // OpenCode 2 takes the reasoning level as part of the model: "provider/model#variant"
      assert(args.includes(tool === 'opencode' ? 'fixture-model#low' : 'fixture-model') && args.includes(`${tool}-test`), `${tool} args: ${JSON.stringify(args)}`);
      const has = (...xs) => xs.every((x) => args.some((a) => a.includes(x)));
      const lacks = (...xs) => xs.every((x) => !args.some((a) => a.includes(x)));
      // the same meaning for every CLI: plan = read only, auto = everyday project work, full = no limits
      const ok = {
        claude: { plan: () => has('plan') && lacks('--dangerously'), auto: () => has('auto') && lacks('--dangerously'), full: () => has('--dangerously-skip-permissions') },
        codex: {
          plan: () => has('sandbox_mode="read-only"') && lacks('network_access', '--dangerously'),
          auto: () => has('sandbox_mode="workspace-write"', 'sandbox_workspace_write.network_access=true', 'sandbox_workspace_write.writable_roots=') && lacks('--dangerously'),
          full: () => has('--dangerously-bypass-approvals-and-sandbox') && lacks('sandbox_mode'),
        },
        agy: {
          plan: () => has('plan') && lacks('--settings', '--dangerously'),
          auto: () => { const i = args.indexOf('--settings'); const allow = i > 0 ? JSON.parse(args[i + 1]).permissions.allow : []; return has('accept-edits') && ['command(git)', 'command(npm)', 'command(node)'].every((r) => allow.includes(r)) && !allow.includes('command(rm)') && !allow.includes('command(*)') && lacks('--dangerously'); },
          full: () => has('--dangerously-skip-permissions') && lacks('accept-edits'),
        },
        opencode: {
          plan: () => has('plan', '--standalone') && lacks('--auto', '--variant'),
          auto: () => has('build', '--standalone') && lacks('--auto', '--variant'),
          full: () => has('build', '--auto', '--standalone') && lacks('--variant'),
        },
        pi: {
          plan: () => has('--mode', 'json', '--tools', 'read,grep,find,ls', '--no-mcp', '--no-extensions', '--no-approve', '--thinking', 'low') && lacks('--approve'),
          auto: () => has('--mode', 'json', '--thinking', 'low') && lacks('--tools', '--no-mcp', '--no-extensions', '--no-approve', '--approve'),
          full: () => has('--mode', 'json', '--approve', '--thinking', 'low') && lacks('--tools', '--no-mcp', '--no-extensions', '--no-approve'),
        },
      };
      assert(ok[tool][perm](), `${tool}/${perm} args: ${JSON.stringify(args)}`);
    }
  }
  {
    // Codex sandbox refusals arrive as failed commands; in auto they are reported as blocked, in full they are not
    const blocked = await finished(start('codex', 'sandboxed', {}, { perm: 'auto' }));
    assert.deepEqual(blocked.denied, ['shell: git commit'], JSON.stringify(blocked.denied));
    assert.equal(blocked.perm, 'auto');
    assert.equal(blocked.deniedDetails?.[0]?.tool, 'shell');
    assert.equal(blocked.deniedDetails?.[0]?.summary, 'git commit -qm x');
    assert(blocked.deniedDetails?.[0]?.reason?.includes('Read-only file system'), JSON.stringify(blocked.deniedDetails));
    assert.deepEqual((await finished(start('codex', 'sandboxed', {}, { perm: 'full' }))).denied, []);
    // DNS errors with network enabled (auto) must not be flagged as sandbox blocks, whereas offline sandbox flags them
    assert.deepEqual((await finished(start('codex', 'dns_fail', {}, { perm: 'auto' }))).denied, []);
    assert.deepEqual((await finished(start('codex', 'dns_fail', {}, { perm: 'sandbox-offline' }))).denied, ['shell: curl https://example.com']);
    // OpenCode permission errors populate denied + details while OS/SSH/403/ENOENT errors do not
    const ocDenied = await finished(start('opencode', 'opencode_denied', {}, { perm: 'auto' }));
    assert.deepEqual(ocDenied.denied, ['bash']);
    assert.equal(ocDenied.deniedDetails?.length, 1, JSON.stringify(ocDenied.deniedDetails));
    assert.equal(ocDenied.deniedDetails?.[0]?.summary, 'rm -rf /tmp/x');
    assert(ocDenied.deniedDetails?.[0]?.reason?.includes('cannot ask the user for permission'), JSON.stringify(ocDenied.deniedDetails));
    // Antigravity denied_actions falls back to command/target when parameters/args/input are absent
    const agyDenied = await finished(start('agy', 'agy_denied', {}, { perm: 'auto' }));
    assert.deepEqual(agyDenied.denied, ['run_command']);
    assert.equal(agyDenied.deniedDetails?.[0]?.summary, 'printf hello');
    assert.equal(agyDenied.deniedDetails?.[0]?.reason, 'Not in allow list');
    const oc403 = await finished(start('opencode', 'opencode_403', {}, { perm: 'auto' }));
    assert.deepEqual(oc403.denied, []);
    assert(oc403.error?.includes('403 Forbidden'), oc403.error);
    // Session last_perm is recorded only after the CLI actually runs a turn; an aborted/incomplete resume keeps the prior value
    const storeMod = await import('../server/store.js');
    const planRun = start('claude', 'ok', {}, { perm: 'plan', sessionId: 'claude-1' });
    await finished(planRun);
    assert.equal(storeMod.getSessionMeta(`claude:${planRun.sessionId}`)?.last_perm, 'plan');
    const failedResume = start('claude', 'incomplete', {}, { perm: 'auto', sessionId: planRun.sessionId });
    await finished(failedResume);
    assert.equal(storeMod.getSessionMeta(`claude:${planRun.sessionId}`)?.last_perm, 'plan');
    // Unknown permission modes are rejected before spawn
    assert.throws(() => start('codex', 'tools', {}, { perm: 'no-such-perm' }), /Unsupported permission mode/);
    // a git repository's folder becomes writable for Codex in auto, found from a subfolder too
    const repo = path.join(os.homedir(), 'repo'), sub = path.join(repo, 'src', 'deep');
    await fs.mkdir(path.join(repo, '.git'), { recursive: true }); await fs.mkdir(sub, { recursive: true });
    const argsFile = path.join(os.homedir(), 'args-repo.json');
    assert((await finished(start('codex', 'tools', { argsFile }, { perm: 'auto', cwd: sub }))).ok);
    const roots = JSON.parse(await fs.readFile(argsFile, 'utf8')).find((a) => a.startsWith('sandbox_workspace_write.writable_roots='));
    assert(roots.includes(JSON.stringify(path.join(repo, '.git'))), roots);
  }
  for (const answer of [{ 'Pick?': 'Yes' }, { 'Pick?': 'free text' }, null]) {
    const run = start('claude', 'ask');
    const end = await finished(run, (ev) => {
      if (ev.t !== 'ask') return;
      assert.equal(runner.answerRun(run.id, 'wrong-id', answer), false);
      assert.equal(runner.answerRun(run.id, ev.requestId, answer), true);
      assert.equal(runner.answerRun(run.id, ev.requestId, answer), false);
    });
    assert(end.ok);
    const text = run.events.filter((e) => e.t === 'text').map((e) => e.text).join('');
    assert(text.includes(answer ? 'updatedInput' : 'deny'));
    assert.equal(runner.answerRun(run.id, 'question-1', answer), false);
  }
  {
    // "Needs you": a brand-new run asks before its session file exists — the badge, the Home list and the chat must agree.
    const indexer = await import('../server/indexer.js');
    let askEv = null, gotAsk;
    const asked = new Promise((r) => { gotAsk = r; });
    const run = start('claude', 'ask');
    const ended = finished(run, (ev) => { if (ev.t === 'ask') { askEv = ev; gotAsk(); } });
    await asked;
    const summary = await indexer.attentionSummary();
    const list = await indexer.attentionList();
    const row = list.find((s) => s.key === `claude:${run.sessionId}`);
    assert.equal(summary.count, list.length, 'badge count matches the Home list');
    assert.equal(summary.sig, indexer.attentionSig(list), 'badge and Home list describe the same items');
    assert.ok(row?.runOnly, 'unindexed waiting run is listed');
    assert.equal(row.attention.kind, 'question');
    assert.equal(row.attention.detail, 'Pick?');
    assert.ok(row.attention.at >= run.startedAt, 'question time is when it was asked');
    assert.equal(runner.answerRun(run.id, askEv.requestId, { 'Pick?': 'Yes' }), true);
    assert((await ended).ok);
    assert.equal((await indexer.attentionList()).some((s) => s.key === `claude:${run.sessionId}`), false, 'answered run leaves the list');
  }
  // Permission suggestion sanitization & scope mapping
  {
    const raw = [
      { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'git push:*' }, { toolName: 'Read', ruleContent: null }], behavior: 'allow', destination: 'localSettings' },
      { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm:*' }], behavior: 'deny', destination: 'localSettings' },
      { type: 'addDirectories', directories: ['/tmp/work'], destination: 'localSettings' },
      { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      { type: 'removeRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' },
    ];
    assert.equal(runner.buildUpdatedPermissions(raw, 'once'), null);
    const sess = runner.buildUpdatedPermissions(raw, 'session');
    assert.equal(sess?.length, 3, JSON.stringify(sess));
    assert(sess.every((u) => u.destination === 'session'));
    assert.equal('ruleContent' in sess[0].rules[1], false, 'null ruleContent must be stripped');
    // always only sends persistent updates matching the selected destination (never session setMode)
    const always = runner.buildUpdatedPermissions(raw, 'always');
    assert.equal(always?.length, 2, JSON.stringify(always));
    assert(always.every((u) => u.destination === 'localSettings'));
    assert.equal(runner.buildUpdatedPermissions(raw, 'always', { suppressAlwaysAllow: true }), null);
    assert.equal(runner.buildUpdatedPermissions(raw, 'always', { destination: 'userSettings' }), null);
    // Long rule patterns (>160 chars) and directory paths (>200 chars) are preserved verbatim in describePermissionSuggestion
    const longRule = 'npm run ' + 'a'.repeat(210) + ':tail-rule';
    const longDir = '/workspace/' + 'nested/'.repeat(35) + 'final-dir';
    const descRule = runner.describePermissionSuggestion({ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: longRule }], behavior: 'allow', destination: 'localSettings' });
    assert.equal(descRule.rules[0], `Bash(${longRule})`, 'long ruleContent must not be truncated');
    const descDir = runner.describePermissionSuggestion({ type: 'addDirectories', directories: [longDir], destination: 'localSettings' });
    assert.equal(descDir.directories[0], longDir, 'long directory path must not be truncated');
  }
  // Live Claude tool approvals: allow once, allow session (suggestions -> session), allow always (localSettings), deny with reason
  for (const decision of [
    { behavior: 'allow', scope: 'once' },
    { behavior: 'allow', scope: 'session' },
    { behavior: 'allow', scope: 'always' },
    { behavior: 'deny', reason: 'Use staging branch instead' },
  ]) {
    let busFired = 0;
    const onBus = () => { busFired++; };
    runner.bus.on('run_approval', onBus);
    try {
      const run = start('claude', 'approval', {}, { perm: 'auto' });
      const end = await finished(run, (ev) => {
        if (ev.t !== 'approval') return;
        assert.equal(ev.tool, 'Bash');
        assert.equal(ev.summary, 'git push --force origin main');
        assert.equal(ev.reason, 'Protected branch rule');
        assert.equal(ev.suggestions?.[0]?.rules?.[0], 'Bash(git push:*)');
        assert.equal(runner.publicRun(run).waiting, true);
        assert.equal(runner.publicRun(run).waitingKind, 'approval');
        assert.equal(runner.respondApproval(run.id, 'wrong-id', decision), false);
        assert.equal(runner.respondApproval(run.id, ev.requestId, { behavior: 'invalid' }), false);
        assert.equal(runner.respondApproval(run.id, ev.requestId, decision), true);
        assert.equal(runner.respondApproval(run.id, ev.requestId, decision), false);
      });
      assert.equal(busFired, 1, 'run_approval bus event fires once');
      assert(end.ok);
      assert.deepEqual(end.denied, [], 'interactively handled approval must not trigger post-turn denied banner');
      const reply = JSON.parse(run.events.filter((e) => e.t === 'text').map((e) => e.text).join(''));
      assert.equal(reply.response.behavior, decision.behavior);
      if (decision.behavior === 'allow') {
        assert.equal(reply.response.updatedInput?.command, 'git push --force origin main');
        if (decision.scope === 'once') assert.equal(reply.response.updatedPermissions, undefined);
        else if (decision.scope === 'session') assert.equal(reply.response.updatedPermissions?.[0]?.destination, 'session');
        else if (decision.scope === 'always') assert.equal(reply.response.updatedPermissions?.[0]?.destination, 'localSettings');
      } else {
        assert(reply.response.message.includes('Use staging branch instead'), reply.response.message);
      }
      assert(run.events.some((e) => e.t === 'approval_done' && e.behavior === decision.behavior));
      assert.equal(runner.respondApproval(run.id, 'question-1', decision), false);
    } finally {
      runner.bus.off('run_approval', onBus);
    }
  }
  {
    // Long truncated input: allow is blocked until full input is fetched, while deny always works.
    const run = start('claude', 'approval_long', {}, { perm: 'auto' });
    const end = await finished(run, (ev) => {
      if (ev.t !== 'approval') return;
      assert.equal(ev.inputTruncated, true);
      assert(!ev.input.command.includes('TAIL_MARKER_END'));
      const blocked = runner.respondApprovalResult(run.id, ev.requestId, { behavior: 'allow', scope: 'once' });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.code, 'FULL_INPUT_REQUIRED');
      const full = runner.getPendingApprovalInput(run.id, ev.requestId);
      assert(full?.input?.command?.includes('TAIL_MARKER_END'), 'full input endpoint returns complete command');
      assert.equal(runner.respondApprovalResult(run.id, ev.requestId, { behavior: 'allow', scope: 'once' }).ok, true);
    });
    assert(end.ok);
    const reply = JSON.parse(run.events.filter((e) => e.t === 'text').map((e) => e.text).join(''));
    assert(reply.response.updatedInput?.command?.includes('TAIL_MARKER_END'));

    const denyTrunc = start('claude', 'approval_long', {}, { perm: 'auto' });
    const denyTruncEnd = await finished(denyTrunc, (ev) => {
      if (ev.t !== 'approval') return;
      assert.equal(runner.respondApprovalResult(denyTrunc.id, ev.requestId, { behavior: 'deny', reason: 'Too long' }).ok, true);
    });
    assert(denyTruncEnd.ok);
  }
  {
    // suppress_always_allow_rule: hides always options and rejects always requests on the server.
    const run = start('claude', 'approval_suppressed', {}, { perm: 'auto' });
    const end = await finished(run, (ev) => {
      if (ev.t !== 'approval') return;
      assert.equal(ev.suppressAlwaysAllow, true);
      assert.deepEqual(ev.alwaysOptions, []);
      const rej = runner.respondApprovalResult(run.id, ev.requestId, { behavior: 'allow', scope: 'always' });
      assert.equal(rej.ok, false);
      assert.equal(rej.status, 400);
      assert.equal(rej.code, 'ALWAYS_ALLOW_SUPPRESSED');
      assert.equal(runner.respondApprovalResult(run.id, ev.requestId, { behavior: 'allow', scope: 'once' }).ok, true);
    });
    assert(end.ok);
  }
  {
    // Mixed destinations: alwaysOptions separates destinations and rejects ambiguous/mismatched always scopes.
    const run = start('claude', 'approval_mixed', {}, { perm: 'auto' });
    const end = await finished(run, (ev) => {
      if (ev.t !== 'approval') return;
      assert.deepEqual(ev.alwaysOptions.map((o) => o.destination), ['localSettings', 'userSettings']);
      assert.equal(ev.alwaysOptions[0].suggestions.length, 1);
      assert.equal(ev.alwaysOptions[1].suggestions.length, 1);
      const amb = runner.respondApprovalResult(run.id, ev.requestId, { behavior: 'allow', scope: 'always' });
      assert.equal(amb.ok, false);
      assert.equal(amb.status, 400);
      assert.equal(amb.code, 'INVALID_SCOPE');
      assert.equal(runner.respondApprovalResult(run.id, ev.requestId, { behavior: 'allow', scope: 'always', destination: 'localSettings' }).ok, true);
    });
    assert(end.ok);
    const reply = JSON.parse(run.events.filter((e) => e.t === 'text').map((e) => e.text).join(''));
    assert.equal(reply.response.updatedPermissions?.length, 1, 'only localSettings update must be sent');
    assert.equal(reply.response.updatedPermissions[0].destination, 'localSettings');
    assert.equal(reply.response.updatedPermissions[0].type, 'addRules');
  }
  {
    // control_cancel_request: removes withdrawn request, emits canceled approval_done, and rejects subsequent submissions with 409.
    let sawCanceled = false;
    const run = start('claude', 'approval_cancel', {}, { perm: 'auto' });
    const end = await finished(run, (ev) => {
      if (ev.t === 'approval_done' && ev.requestId === 'req-cancel' && ev.behavior === 'canceled') {
        sawCanceled = true;
        const stale = runner.respondApprovalResult(run.id, 'req-cancel', { behavior: 'allow', scope: 'once' });
        assert.equal(stale.ok, false);
        assert.equal(stale.status, 409);
        assert.equal(runner.respondApprovalResult(run.id, 'req-keep', { behavior: 'allow', scope: 'once' }).ok, true);
      }
    });
    assert(end.ok);
    assert.equal(sawCanceled, true);
  }
  {
    // "Needs you": a brand-new Claude run waiting on tool approval appears in Home inbox and leaves once resolved.
    const indexer = await import('../server/indexer.js');
    let apprEv = null, gotAppr;
    const waited = new Promise((r) => { gotAppr = r; });
    const run = start('claude', 'approval', {}, { perm: 'auto' });
    const ended = finished(run, (ev) => { if (ev.t === 'approval') { apprEv = ev; gotAppr(); } });
    await waited;
    const summary = await indexer.attentionSummary();
    const list = await indexer.attentionList();
    const row = list.find((s) => s.key === `claude:${run.sessionId}`);
    assert.equal(summary.count, list.length, 'badge count matches Home list for live approval');
    assert.equal(summary.sig, indexer.attentionSig(list));
    assert.ok(row?.runOnly, 'unindexed approval-waiting run is listed');
    assert.equal(row.attention.kind, 'permission');
    assert.equal(row.attention.live, true);
    assert.equal(row.attention.detail, 'Bash: git push --force origin main');
    assert.equal(runner.respondApproval(run.id, apprEv.requestId, { behavior: 'allow', scope: 'once' }), true);
    assert((await ended).ok);
    assert.equal((await indexer.attentionList()).some((s) => s.key === `claude:${run.sessionId}`), false, 'resolved approval leaves Home list');
  }
  {
    // Full-access mode: safety-policy can_use_tool can be approved mid-turn without aborting; unavailable scopes are rejected.
    const run = start('claude', 'approval_full', {}, { perm: 'full' });
    const end = await finished(run, (ev) => {
      if (ev.t !== 'approval') return;
      assert.equal(ev.perm, 'full');
      assert.equal(ev.blockedPath, '.git/config');
      assert.deepEqual(ev.suggestions, []);
      assert.deepEqual(ev.alwaysOptions, []);
      assert.equal(runner.respondApprovalResult(run.id, ev.requestId, { behavior: 'allow', scope: 'session' }).status, 400);
      assert.equal(runner.respondApprovalResult(run.id, ev.requestId, { behavior: 'allow', scope: 'always' }).status, 400);
      assert.equal(runner.respondApprovalResult(run.id, ev.requestId, { behavior: 'allow', scope: 'once' }).ok, true);
    });
    assert(end.ok);
    assert.equal(end.perm, 'full');
    assert.deepEqual(end.denied, []);
    const doneEv = run.events.find((e) => e.t === 'approval_done');
    assert.equal(doneEv?.scope, 'once');
  }
  {
    // Multiple concurrent approvals resolved out-of-order: user-denied tu-1 excluded from deniedDetails, unprompted tu-hard retained.
    const seen = [];
    const run = start('claude', 'approval_multi', {}, { perm: 'auto' });
    const end = await finished(run, (ev) => {
      if (ev.t !== 'approval') return;
      seen.push(ev);
      if (seen.length === 2) {
        assert.equal(runner.respondApproval(run.id, 'req-2', { behavior: 'allow', scope: 'once' }), true);
        assert.equal(runner.publicRun(run).waiting, true, 'still waiting while req-1 is open');
        assert.equal(runner.respondApproval(run.id, 'req-1', { behavior: 'deny', reason: 'Skip first' }), true);
        assert.equal(runner.publicRun(run).waiting, false, 'no longer waiting once all approvals resolved');
      }
    });
    assert(end.ok);
    assert.deepEqual(end.deniedDetails, [
      { tool: 'Bash', summary: 'cat /etc/shadow', reason: 'Hard deny rule' },
    ], JSON.stringify(end.deniedDetails));
  }
  {
    // Unprompted hard denials from settings.json still populate denied + deniedDetails for post-turn banner.
    const hard = await finished(start('claude', 'hard_deny', {}, { perm: 'full' }));
    assert(hard.ok);
    assert.equal(hard.perm, 'full');
    assert.deepEqual(hard.denied, ['Bash']);
    assert.deepEqual(hard.deniedDetails, [{ tool: 'Bash', summary: 'rm -rf /', reason: 'Denied by settings.json' }]);
  }
  const pidFile = path.join(os.homedir(), 'child.pid');
  const stopped = start('codex', 'hang', { pidFile }, { sessionId: 'busy' });
  assert.throws(() => start('codex', 'tools', {}, { sessionId: 'busy' }), (e) => e.code === 'BUSY');
  const other = start('claude', 'tools');
  const otherDone = finished(other);
  const end = await finished(stopped, (ev) => { if (ev.t === 'text') runner.stopRun(stopped.id); });
  assert.equal(end.ok, false);
  assert.equal(stopped.stopped, true);
  assert((await otherDone).ok, 'stopping one session must not stop another');
  assert.equal(runner.activeRunFor('codex:busy'), null);
  assert((await finished(start('codex', 'tools', {}, { sessionId: 'busy' }))).ok);

  if (process.platform !== 'win32') {
    // Runs are detached into their own process group; Baton exiting must still end them and their tools.
    const orphanPid = path.join(os.homedir(), 'orphan.pid');
    const script = `const r = await import(${JSON.stringify(new URL('../server/runner.js', import.meta.url).href)});
      r.startRun({ tool: 'codex', cwd: process.env.HOME, perm: 'plan', prompt: JSON.stringify({ name: 'hang', pidFile: ${JSON.stringify(orphanPid)} }) });
      const fs = await import('node:fs');
      const wait = setInterval(() => { if (fs.existsSync(${JSON.stringify(orphanPid)})) { clearInterval(wait); process.exit(0); } }, 50);`;
    execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], { timeout: 20000 });
    const pid = Number(await fs.readFile(orphanPid, 'utf8'));
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
    assert(!alive(), 'a run\'s tool process must not outlive Baton');
  }

  for (const tool of ['claude', 'codex', 'opencode', 'pi']) {
    const oneShotArgs = path.join(os.homedir(), `oneshot-${tool}.json`);
    await assert.rejects(runner.oneShot({ tool, model: 'fixture-model', effort: 'low', prompt: JSON.stringify({ name: 'error', argsFile: oneShotArgs }) }));
    const args = JSON.parse(await fs.readFile(oneShotArgs, 'utf8'));
    if (tool === 'opencode') {
      // own short-lived server, kept out of OpenCode's session lists, effort as the model's variant
      for (const a of ['fixture-model#low', '--standalone', '--archived', 'plan']) assert(args.includes(a), `opencode one-shot args: ${JSON.stringify(args)}`);
      assert(!args.includes('--variant'));
    } else if (tool === 'pi') {
      for (const a of ['--mode', 'json', '--no-session', '--no-tools', '--no-approve', 'fixture-model', '--thinking', 'low']) assert(args.includes(a), `pi one-shot args: ${JSON.stringify(args)}`);
    } else {
      assert(args.includes('fixture-model'));
      assert(args.includes(tool === 'codex' ? 'model_reasoning_effort="low"' : 'low'));
    }

    // One-shot calls always run in Baton's own folder, outside every project (CLIs that keep one-shot sessions
    // would otherwise file them under whatever folder the caller passed, e.g. ~/baton/data -> the "baton" project)
    const where = path.join(os.homedir(), `oneshot-${tool}-cwd.json`);
    await assert.rejects(runner.oneShot({ tool, cwd: os.homedir(), prompt: JSON.stringify({ name: 'error', cwdFile: where }) }));
    const loc = JSON.parse(await fs.readFile(where, 'utf8'));
    assert.equal(await fs.realpath(loc.cwd), await fs.realpath(util.ONESHOT_DIR), `${tool}: one-shot ran in ${loc.cwd}`);
    assert.equal(path.resolve(loc.pwd), path.resolve(util.ONESHOT_DIR), `${tool}: one-shot $PWD`);
  }
  {
    // Pi: auto-retry recovery turns an initial error into ok=true; images are passed as `-- @path`;
    // parallel tool events preserve toolCallId; stopReason='length' fails honestly (chat & oneShot); oneShot succeeds on normal output
    const retried = await finished(start('pi', 'pi_retry_ok'));
    assert.equal(retried.ok, true, `pi retry should succeed: ${retried.error}`);
    const parRun = start('pi', 'pi_parallel_tools');
    const parEnd = await finished(parRun);
    assert.equal(parEnd.ok, true);
    const toolEvs = parRun.events.filter((e) => e.t === 'tool' || e.t === 'tool_done');
    assert.deepEqual(toolEvs.map((e) => [e.t, e.id, e.error ?? null]), [
      ['tool', 'tc-first', null],
      ['tool', 'tc-second', null],
      ['tool_done', 'tc-first', false],
      ['tool_done', 'tc-second', true],
    ], `parallel tool events must preserve toolCallId: ${JSON.stringify(toolEvs)}`);
    const truncEnd = await finished(start('pi', 'pi_truncated'));
    assert.equal(truncEnd.ok, false, 'stopReason=length must not be reported as clean completion');
    assert.equal(truncEnd.limited, false, 'stopReason=length must not be misclassified as quota rate limit');
    assert.match(truncEnd.error || '', /잘렸|truncat/i, truncEnd.error);
    await assert.rejects(runner.oneShot({ tool: 'pi', prompt: JSON.stringify({ name: 'pi_truncated' }) }), /잘렸|truncat/i);
    const imgArgsFile = path.join(os.homedir(), 'pi-img-args.json');
    const imgRun = await finished(start('pi', 'tools', { argsFile: imgArgsFile }, { images: [{ path: '/tmp/sample-1.png', mime: 'image/png' }] }));
    assert.equal(imgRun.ok, true);
    const imgArgs = JSON.parse(await fs.readFile(imgArgsFile, 'utf8'));
    const sep = imgArgs.indexOf('--');
    assert(sep >= 0 && imgArgs[sep + 1] === '@/tmp/sample-1.png', `pi image args: ${JSON.stringify(imgArgs)}`);
    const oneShotOk = await runner.oneShot({ tool: 'pi', prompt: JSON.stringify({ name: 'tools' }) });
    assert.equal(oneShotOk, '한글 😀 OK');
  }
  {
    // OpenCode 1 rejects OpenCode 2's flags with its usage text: say what to do instead of showing that text
    const end = await finished(start('opencode', 'opencode-v1'));
    assert.equal(end.ok, false);
    assert.match(end.error, /OpenCode 1/, end.error);
    await assert.rejects(runner.oneShot({ tool: 'opencode', prompt: JSON.stringify({ name: 'opencode-v1' }) }), /OpenCode 1/);
    // any other failure keeps its own message
    assert.doesNotMatch((await finished(start('opencode', 'nonzero'))).error || '', /OpenCode 1/);
  }
  // The session a one-shot call leaves behind is found from the CLI's JSON output, however the event is named
  assert.equal(runner.oneShotSessionId('opencode', '{"type":"step_start","sessionID":"ses_a","part":{}}\n{"type":"text","sessionID":"ses_a"}'), 'ses_a');
  assert.equal(runner.oneShotSessionId('opencode', 'not json\n{"type":"x","part":{"sessionID":"ses_b"}}'), 'ses_b');
  assert.equal(runner.oneShotSessionId('agy', '{"conversation_id":"c-1","status":"SUCCESS","response":"OK"}'), 'c-1');
  assert.equal(runner.oneShotSessionId('claude', '{"session_id":"x"}'), null, 'claude/codex do not keep one-shot sessions');
  assert.equal(runner.oneShotSessionId('opencode', 'garbage'), null);
  // Sessions recorded in Baton's own folders are never listed
  assert(util.isInternalCwd(util.ONESHOT_DIR) && util.isInternalCwd(path.join(util.ONESHOT_DIR, '/')) && util.isInternalCwd(util.DATA_DIR));
  assert(!util.isInternalCwd(path.join(util.DATA_DIR, 'skill-backups')) && !util.isInternalCwd(util.ROOT) && !util.isInternalCwd(os.homedir()) && !util.isInternalCwd(null));
  // Run the actual SSE route function with the real run object, over HTTP.
  const source = await fs.readFile(path.join(root, 'server', 'index.js'), 'utf8');
  const code = source.slice(source.indexOf('function streamRun('), source.indexOf('// ---------- the agent asked'));
  const ctx = vm.createContext({ getRun: runner.getRun, publicRun: runner.publicRun, setInterval, clearInterval, send: (res, status, body) => { res.writeHead(status); res.end(JSON.stringify(body)); } });
  vm.runInContext(code, ctx);
  if (process.argv.includes('--browser')) {
    const { checkBrowser } = await import('./browser-run-check.mjs');
    await checkBrowser({ root, runner, streamRun: ctx.streamRun, start, finished, home: os.homedir() });
  }
  const many = start('claude', 'many');
  assert((await finished(many)).ok);
  const server = http.createServer((req, res) => {
    const params = new URL(req.url, 'http://local').searchParams;
    ctx.streamRun(req, res, params.get('run') || many.id, Number(params.get('from')));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    for (const from of [0, 5000, 20000]) {
      const response = await fetch(`${url}?from=${from}`);
      const events = (await response.text()).split('\n\n').filter((s) => s.startsWith('data: ')).map((s) => JSON.parse(s.slice(6)));
      assert.equal(events.filter((e) => e.t === 'text').map((e) => e.text).join(''), [...many.eventLog.replay(from)].filter((e) => e.t === 'text').map((e) => e.text).join(''));
      assert.equal(events.at(-1).t, 'done');
      assert.equal(events.at(-1).ok, true);
    }
    const releaseFile = path.join(os.homedir(), 'release-slow');
    const slow = start('claude', 'slow', { releaseFile });
    const slowDone = finished(slow);
    const response = await fetch(`${url}?run=${slow.id}`);
    const reader = response.body.getReader();
    let received = '', last = -1;
    while (!received.slice(0, received.lastIndexOf('\n\n')).includes('first')) received += new TextDecoder().decode((await reader.read()).value);
    for (const frame of received.slice(0, received.lastIndexOf('\n\n')).split('\n\n')) if (frame.startsWith('data: ')) last = JSON.parse(frame.slice(6)).i;
    await reader.cancel(); // phone disconnects while the run continues
    await fs.writeFile(releaseFile, 'continue');
    assert((await slowDone).ok);
    const remaining = await (await fetch(`${url}?run=${slow.id}&from=${last + 1}`)).text();
    const replayed = remaining.split('\n\n').filter((s) => s.startsWith('data: ')).map((s) => JSON.parse(s.slice(6)));
    assert(!replayed.some((e) => e.t === 'text' && e.text.includes('first')));
    assert(replayed.some((e) => e.t === 'text' && e.text.includes('second')));
    assert.equal(replayed.at(-1).t, 'done');
  } finally { await new Promise((resolve) => server.close(resolve)); many.eventLog.dispose(); }
  console.log('PASS: four CLI parsers, permissions, incomplete/nonzero exits, questions, cancellation/concurrency, one-shot failures, HTTP SSE replay');
}
