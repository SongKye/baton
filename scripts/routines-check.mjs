// Offline end-to-end tests for user-customizable Routines (Stage 1, #184).
// Uses local fake CLIs inside an isolated temp home (never touches user data or network).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertIsolated, createTestEnv } from './lib-test-home.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (!process.argv.includes('--child')) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'baton-routines-'));
  try {
    const env = createTestEnv(tmp, import.meta.url);
    const app = path.join(tmp, 'app');
    const bin = path.join(tmp, 'bin');
    await fs.mkdir(app, { recursive: true });
    await fs.mkdir(bin);
    for (const d of ['server', 'scripts', 'public']) {
      await fs.cp(path.join(root, d), path.join(app, d), { recursive: true });
    }
    await fs.copyFile(path.join(root, 'package.json'), path.join(app, 'package.json'));
    await fs.symlink(path.join(root, 'node_modules'), path.join(app, 'node_modules'), 'junction');

    // Minimal fake CLI that echoes behavior controlled by markers inside the prompt text.
    const fakeCli = path.join(tmp, 'fake-cli.mjs');
    await fs.writeFile(fakeCli, `
import readline from 'node:readline';
const [tool, ...args] = process.argv.slice(2);
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const resumeAt = args.indexOf('--resume');
const sid = resumeAt >= 0 ? args[resumeAt + 1] : tool + '-rt-' + Math.random().toString(36).slice(2, 8);
function respond(prompt) {
  emit(tool === 'claude' ? { type: 'system', subtype: 'init', session_id: sid } : { type: 'thread.started', thread_id: sid });
  let out = 'DEFAULT_OK';
  let ok = true;
  if (prompt.includes('Classify the following AI routine step output')) {
    if (prompt.includes('__AI_PASS__')) out = JSON.stringify({ verdict: 'PASS', summary: '' });
    else if (prompt.includes('__AI_RETRY__')) out = JSON.stringify({ verdict: 'RETRY', summary: 'ai found issue' });
    else out = JSON.stringify({ verdict: 'UNCLEAR', summary: 'ambiguous output' });
  } else if (prompt.includes('__FAIL_ONCE__')) {
    ok = false;
    out = 'simulated failure';
  } else if (prompt.includes('__LOOP_PR_REVIEW__')) {
    const r = /ROUND=(\\d+)/.exec(prompt)?.[1] || '1';
    if (r === '1') out = 'Found null deref in auth.js https://github.com/SongKye/baton/pull/189#issuecomment-101\\nVERDICT: RETRY — fix null check in auth.js';
    else out = 'Round ' + r + ' looks solid! https://github.com/SongKye/baton/pull/189#issuecomment-10' + r + '\\nVERDICT: PASS';
  } else if (prompt.includes('__ALWAYS_RETRY__')) {
    out = 'Still failing edge case\\nVERDICT: RETRY — still broken';
  } else if (prompt.includes('__NO_PR_COMMENT__')) {
    out = 'Reviewed locally without posting\\nVERDICT: PASS';
  } else if (prompt.includes('__NO_MARKER_AI_PASS__')) {
    out = 'Everything looks clean and tests are green. __AI_PASS__';
  } else if (prompt.includes('__NO_MARKER_UNCLEAR__')) {
    out = 'Maybe okay, maybe not. __AI_UNCLEAR__';
  } else if (prompt.includes('__LONG_6K__')) {
    out = 'HEAD_6K ' + 'A'.repeat(6200) + ' https://github.com/SongKye/baton/pull/172#issuecomment-12345 TAIL_ERROR_MARKER_999';
  } else if (prompt.includes('__HUGE_52K__')) {
    out = 'HEAD_MARKER_52K ' + 'B'.repeat(52000) + ' END_STACK_TRACE_777';
  } else if (prompt.includes('__ECHO_PROMPT__')) {
    out = 'RECEIVED::' + prompt;
  } else if (prompt.includes('__ANSWER__')) {
    out = 'ANSWERED_RESULT_42';
  } else if (prompt.includes('__WAIT_LONG__')) {
    setTimeout(() => finish(true, 'LONG_DONE'), 1200);
    return;
  } else if (prompt.includes('__WAIT_SLOW__')) {
    setTimeout(() => finish(true, 'SLOW_DONE'), 150);
    return;
  }
  finish(ok, out);
}
function finish(ok, out) {
  if (tool === 'claude') {
    emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: out } } });
    emit({ type: 'stream_event', event: { type: 'content_block_stop' } });
    emit({ type: 'result', session_id: sid, is_error: !ok, result: out });
  } else {
    if (ok) {
      emit({ type: 'item.completed', item: { type: 'agent_message', text: out } });
      emit({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
    } else {
      emit({ type: 'turn.failed', error: { message: out } });
    }
  }
}
if (tool === 'claude' && args.includes('--input-format')) {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const m = JSON.parse(line);
    if (m.type === 'user') { rl.close(); process.stdin.destroy(); respond(m.message.content[0].text); }
  });
} else {
  let buf = '';
  for await (const c of process.stdin) buf += c;
  respond(buf);
}
`);
    const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
    for (const tool of ['claude', 'codex']) {
      const win = process.platform === 'win32';
      await fs.writeFile(
        path.join(bin, tool + (win ? '.cmd' : '')),
        win ? `@echo off\r\n"${process.execPath}" "${fakeCli}" ${tool} %*\r\n` : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fakeCli)} ${tool} "$@"\n`,
        { mode: 0o755 },
      );
    }
    env.PATH = bin + path.delimiter + env.PATH;
    execFileSync(process.execPath, ['--no-warnings', path.join(app, 'scripts', 'routines-check.mjs'), '--child'], {
      cwd: app, env, stdio: 'inherit', timeout: 60000,
    });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
} else {
  assertIsolated(import.meta.url);
  const routines = await import('../server/routines.js');
  const { db } = await import('../server/store.js');

  const waitForRun = async (id, pred, timeoutMs = 15000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const r = routines.getRoutineRun(id);
      if (r && pred(r)) return r;
      await new Promise((res) => setTimeout(res, 40));
    }
    throw new Error(`Timed out waiting for routine run ${id}: ${JSON.stringify(routines.getRoutineRun(id)?.status)}`);
  };

  // 1. Template rendering (single-pass safety) + artifact extraction + headTailClip
  const rendered = routines.renderTemplate('Log: {{log}} | Prev: {{prev.output}} | Step1: {{steps.1.output}} | Br: {{branch}}', {
    inputs: { log: 'contains {{prev.output}} literally' },
    prevOutput: 'STEP1_RESULT',
    stepOutputs: ['STEP1_RESULT'],
    context: { branch: 'feat/x' },
  });
  assert.equal(rendered, 'Log: contains {{prev.output}} literally | Prev: STEP1_RESULT | Step1: STEP1_RESULT | Br: feat/x');

  const arts = routines.extractArtifacts('Posted comment: https://github.com/SongKye/baton/pull/172#issuecomment-999 and https://example.com/report.');
  assert.equal(arts.length, 2);
  assert.equal(arts[0].kind, 'pr_comment');
  assert.equal(arts[0].url, 'https://github.com/SongKye/baton/pull/172#issuecomment-999');

  const clipped = routines.headTailClip('START_LINE ' + 'x'.repeat(60000) + ' FINAL_CAUSE', 48000);
  assert(clipped.includes('START_LINE') && clipped.includes('FINAL_CAUSE') && clipped.length <= 48500);

  // 2. Built-in starters & CRUD + validation
  const listed = routines.listRoutines();
  assert(listed.starters.some((s) => s.id === 'builtin:log-analysis'));
  assert(listed.starters.some((s) => s.id === 'builtin:pr-review'));
  assert.throws(() => routines.updateRoutine('builtin:log-analysis', { name: 'x' }));
  assert.throws(() => routines.deleteRoutine('builtin:log-analysis'));
  assert.throws(() => routines.createRoutine({ name: '', steps: [{ tool: 'claude', perm: 'plan', prompt: 'hi' }] }));
  assert.throws(() => routines.createRoutine({ name: 'bad', inputs: [{ key: '1bad' }], steps: [{ tool: 'claude', perm: 'plan', prompt: 'hi' }] }));
  assert.throws(() => routines.createRoutine({ name: 'bad', steps: [{ tool: 'unknown', perm: 'plan', prompt: 'hi' }] }));
  assert.throws(() => routines.createRoutine({ name: 'bad', scope: 'project', project: '/etc', steps: [{ tool: 'claude', perm: 'plan', prompt: 'hi' }] }));

  const cloned = routines.cloneRoutine('builtin:log-analysis', { name: 'My Log Routine' });
  assert.equal(cloned.builtin, false);
  assert.equal(cloned.version, 1);
  assert.equal(cloned.steps.length, 2);

  const updated = routines.updateRoutine(cloned.id, { name: 'My Log Routine v2' });
  assert.equal(updated.version, 2);
  assert.equal(updated.name, 'My Log Routine v2');

  // Create a temporary git repo inside test HOME
  const repoDir = path.join(os.homedir(), 'demo-repo');
  await fs.mkdir(repoDir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
  await fs.writeFile(path.join(repoDir, 'app.txt'), 'v1\n');
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

  // 3. Multi-step sequential run: full >4,000-char output handoff + artifact extraction + snapshot immutability
  const multi = routines.createRoutine({
    name: 'Full Output Pipeline',
    actionLabel: 'Run Pipeline',
    inputs: [{ key: 'tag', label: 'Tag', kind: 'text', required: true }],
    steps: [
      { name: 'Analyze', tool: 'claude', perm: 'plan', sessionMode: 'new', prompt: '__LONG_6K__ {{tag}}' },
      { name: 'Followup', tool: 'codex', perm: 'plan', sessionMode: 'new', prompt: '__ECHO_PROMPT__ {{prev.output}}' },
    ],
  });

  const started = await routines.startRoutineRun(multi.id, { cwd: repoDir, inputs: { tag: 'ISSUE-184' } });
  // Edit routine while run is in flight -> snapshot must stay version 1
  routines.updateRoutine(multi.id, { name: 'Renamed While Running' });

  const done = await waitForRun(started.id, (r) => r.status === 'completed' || r.status === 'failed');
  assert.equal(done.status, 'completed', `expected completed, got ${done.status}: ${done.error}`);
  assert.equal(done.routineVersion, 1);
  assert.equal(done.steps.length, 2);
  assert(done.steps[0].outputText.length > 6000, `expected >6000 chars, got ${done.steps[0].outputText.length}`);
  assert(done.steps[0].outputText.includes('TAIL_ERROR_MARKER_999'), 'tail marker lost in step 1 output');
  assert.equal(done.steps[0].artifacts[0]?.kind, 'pr_comment');
  assert(done.steps[1].renderedPrompt.includes('TAIL_ERROR_MARKER_999'), 'step 2 did not receive full step 1 output');
  assert(done.steps[1].outputText.includes('TAIL_ERROR_MARKER_999'), 'step 2 echo missing tail marker');

  // 4. Large output budget guard (>48k chars -> pause -> continue with head_tail)
  const huge = routines.createRoutine({
    name: 'Huge Output Guard',
    steps: [
      { name: 'Emit Huge', tool: 'claude', perm: 'plan', sessionMode: 'new', prompt: '__HUGE_52K__' },
      { name: 'Consume', tool: 'codex', perm: 'plan', sessionMode: 'new', prompt: '__ECHO_PROMPT__ {{prev.output}}' },
    ],
  });
  const hugeRun = await routines.startRoutineRun(huge.id, { cwd: repoDir });
  const pausedHuge = await waitForRun(hugeRun.id, (r) => r.status === 'paused' || r.status === 'completed' || r.status === 'failed');
  assert.equal(pausedHuge.status, 'paused');
  assert.equal(pausedHuge.pauseReason, 'output_too_large');
  assert(pausedHuge.pauseDetail.outputChars > 50000);

  await routines.continueRoutineRun(hugeRun.id, { mode: 'continue', outputMode: 'head_tail' });
  const hugeDone = await waitForRun(hugeRun.id, (r) => r.status === 'completed' || r.status === 'failed');
  assert.equal(hugeDone.status, 'completed');
  assert(hugeDone.steps[1].renderedPrompt.includes('HEAD_MARKER_52K'));
  assert(hugeDone.steps[1].renderedPrompt.includes('END_STACK_TRACE_777'));

  // 5. External git working-tree conflict detection before write step
  const writePipe = routines.createRoutine({
    name: 'Conflict Guard',
    steps: [
      { name: 'Slow Review', tool: 'claude', perm: 'plan', sessionMode: 'new', prompt: '__WAIT_SLOW__' },
      { name: 'Apply Fix', tool: 'codex', perm: 'auto', sessionMode: 'new', prompt: '__ECHO_PROMPT__ fix' },
    ],
  });
  const cRun = await routines.startRoutineRun(writePipe.id, { cwd: repoDir });
  routines.pauseRoutineRun(cRun.id);
  const pausedManual = await waitForRun(cRun.id, (r) => r.status === 'paused');
  assert.equal(pausedManual.pauseReason, 'manual');
  // Simulate external file edit in the same folder
  await fs.writeFile(path.join(repoDir, 'app.txt'), 'externally edited\n');
  const conflictCheck = await routines.continueRoutineRun(cRun.id, { mode: 'continue' });
  assert.equal(conflictCheck.status, 'paused');
  assert.equal(conflictCheck.pauseReason, 'conflict_dirty');
  assert(conflictCheck.pauseDetail.changed.some((l) => l.includes('app.txt')));
  // User verifies changes and forces continue
  await routines.continueRoutineRun(cRun.id, { mode: 'continue', forceContinue: true });
  const cDone = await waitForRun(cRun.id, (r) => r.status === 'completed' || r.status === 'failed');
  assert.equal(cDone.status, 'completed');

  // 6. Restart recovery (initRoutines) + Resume (skip_as_done) vs Retry
  const failPipe = routines.createRoutine({
    name: 'Recovery Test',
    steps: [
      { name: 'Step1', tool: 'claude', perm: 'plan', sessionMode: 'new', prompt: '__FAIL_ONCE__' },
      { name: 'Step2', tool: 'codex', perm: 'plan', sessionMode: 'new', prompt: '__ECHO_PROMPT__ after-skip' },
    ],
  });
  const fRun = await routines.startRoutineRun(failPipe.id, { cwd: repoDir });
  const failed = await waitForRun(fRun.id, (r) => r.status === 'failed');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.currentStep, 0);

  // Retry creates attempt 2
  await routines.continueRoutineRun(fRun.id, { mode: 'retry' });
  const failedAgain = await waitForRun(fRun.id, (r) => r.status === 'failed' && r.steps.length === 2);
  assert.equal(failedAgain.steps.length, 2);
  assert.equal(failedAgain.steps[1].attempt, 2);

  // Simulate server restart during running step
  db.prepare("UPDATE routine_runs SET status = 'running' WHERE id = ?").run(fRun.id);
  db.prepare("UPDATE routine_run_steps SET status = 'running' WHERE id = ?").run(failedAgain.steps[1].id);
  const recoveredCount = routines.initRoutines();
  assert.equal(recoveredCount, 1);
  const interrupted = routines.getRoutineRun(fRun.id);
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.steps[1].status, 'interrupted');

  // Skip-as-done advances straight to Step 2 without re-running Step 1!
  await routines.continueRoutineRun(fRun.id, { mode: 'skip_as_done', outputText: 'Confirmed posted' });
  const resumedDone = await waitForRun(fRun.id, (r) => r.status === 'completed' || r.status === 'failed');
  assert.equal(resumedDone.status, 'completed');
  assert.equal(resumedDone.steps.filter((s) => s.stepIndex === 0).length, 2); // did NOT create attempt 3
  assert.equal(resumedDone.steps.filter((s) => s.stepIndex === 1).length, 1);

  // 8. Review fixes (#189): regression scenarios
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const twoStep = (name, second = { perm: 'auto', prompt: '__WAIT_SLOW__' }) => routines.createRoutine({
    name,
    steps: [
      { name: 'Read', tool: 'claude', perm: 'plan', sessionMode: 'new', prompt: '__WAIT_SLOW__' },
      { name: 'Write', tool: 'codex', sessionMode: 'new', ...second },
    ],
  });
  const pausedAfterStep1 = async (routine) => {
    const r = await routines.startRoutineRun(routine.id, { cwd: repoDir });
    routines.pauseRoutineRun(r.id);
    await waitForRun(r.id, (x) => x.status === 'paused');
    return r;
  };
  const settle = (id) => waitForRun(id, (r) => r.status !== 'running');

  // 8a. A double tap on "continue" launches the step once and never flips the run to failed.
  const dbl = await pausedAfterStep1(twoStep('Double Continue', { perm: 'plan', prompt: '__WAIT_SLOW__' }));
  const both = await Promise.allSettled([routines.continueRoutineRun(dbl.id), routines.continueRoutineRun(dbl.id)]);
  assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(both.find((x) => x.status === 'rejected').reason.code, 'BUSY');
  assert.equal(routines.getRoutineRun(dbl.id).status, 'running');
  assert.equal((await settle(dbl.id)).status, 'completed');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM routine_run_steps WHERE routine_run_id = ? AND step_index = 1').get(dbl.id).n, 1);

  // 8b. Re-editing a file that was already dirty is still an external change.
  await fs.writeFile(path.join(repoDir, 'app.txt'), 'dirty before start\n');
  const reEdit = await pausedAfterStep1(twoStep('Re-edit Dirty File'));
  await fs.writeFile(path.join(repoDir, 'app.txt'), 'edited again while paused, longer\n');
  const reEditCheck = await routines.continueRoutineRun(reEdit.id);
  assert.equal(reEditCheck.pauseReason, 'conflict_dirty');
  assert(reEditCheck.pauseDetail.changed.some((l) => l.includes('app.txt') && !l.includes('\t')));
  await routines.stopRoutineRun(reEdit.id);

  // 8c. Edits made WHILE a read-only step runs are caught before the next write step (no manual pause involved).
  const during = await routines.startRoutineRun(twoStep('Edit During Read Step', { perm: 'auto', prompt: '__WAIT_SLOW__' }).id, { cwd: repoDir });
  await fs.writeFile(path.join(repoDir, 'app.txt'), 'edited during step 1\n');
  const duringDone = await waitForRun(during.id, (r) => r.status !== 'running');
  assert.equal(duringDone.pauseReason, 'conflict_dirty');
  await routines.stopRoutineRun(during.id);

  // 8d. Two routines writing in one folder: the second waits, then resumes by itself when the first finishes.
  const writer = routines.createRoutine({ name: 'Writer', steps: [{ name: 'W', tool: 'codex', perm: 'auto', sessionMode: 'new', prompt: '__WAIT_LONG__' }] });
  const w1 = await routines.startRoutineRun(writer.id, { cwd: repoDir });
  const w2 = await routines.startRoutineRun(writer.id, { cwd: repoDir });
  assert.equal(w1.status, 'running');
  assert.equal(w2.status, 'paused');
  assert.equal(w2.pauseReason, 'conflict_busy');
  assert.equal(w2.pauseDetail.reason, 'same_folder');
  assert.equal((await settle(w1.id)).status, 'completed');
  assert.equal((await waitForRun(w2.id, (r) => r.status === 'completed' || r.status === 'failed')).status, 'completed');

  // 8e. "Already done" can't skip a step that never started (restart while preparing it).
  const gap = await pausedAfterStep1(twoStep('Never Started Step', { perm: 'plan', prompt: '__WAIT_SLOW__' }));
  db.prepare("UPDATE routine_runs SET status = 'running' WHERE id = ?").run(gap.id);
  routines.initRoutines();
  await assert.rejects(routines.continueRoutineRun(gap.id, { mode: 'skip_as_done', forceContinue: true }));
  await routines.continueRoutineRun(gap.id, { mode: 'retry' });
  const gapDone = await settle(gap.id);
  assert.equal(gapDone.status, 'completed');
  assert.deepEqual(gapDone.steps.map((x) => x.stepIndex), [0, 1]);

  // 8f. Stop can't rewrite a finished run.
  assert.throws(() => routines.stopRoutineRun(gap.id));
  assert.equal(routines.getRoutineRun(gap.id).status, 'completed');

  // 8g. After the user answers a step's question in the chat, that reply becomes the step's output and the run goes on.
  const ask = await pausedAfterStep1(routines.createRoutine({
    name: 'Answer Capture',
    steps: [
      { name: 'Ask', tool: 'claude', perm: 'plan', sessionMode: 'new', prompt: '__WAIT_SLOW__' },
      { name: 'Use', tool: 'codex', perm: 'plan', sessionMode: 'new', prompt: '__ECHO_PROMPT__ {{prev.output}}' },
    ],
  }));
  const askStep = routines.getRoutineRun(ask.id).steps[0];
  db.prepare("UPDATE routine_run_steps SET status = 'interrupted', output_text = 'Which option?' WHERE id = ?").run(askStep.id);
  db.prepare("UPDATE routine_runs SET current_step = 0, pause_reason = 'needs_answer', pause_detail = ? WHERE id = ?")
    .run(JSON.stringify({ stepIndex: 0, sessionKey: askStep.sessionKey, question: 'Which option?' }), ask.id);
  const { startRun } = await import('../server/runner.js');
  startRun({ tool: 'claude', sessionId: askStep.sessionKey.split(':')[1], cwd: repoDir, prompt: '__ANSWER__ option A', perm: 'plan' });
  const answered = await waitForRun(ask.id, (r) => r.status === 'completed' || r.status === 'failed');
  assert.equal(answered.status, 'completed');
  assert.equal(answered.steps[0].outputText, 'ANSWERED_RESULT_42');
  assert(answered.steps[1].renderedPrompt.includes('ANSWERED_RESULT_42'));

  // 8h. Antigravity gets the prompt on the command line: its handoff budget is smaller and "full" isn't offered.
  assert(routines.handoffBudget('agy') < routines.handoffBudget('claude'));
  await sleep(10);

  // 7. Context inspection returns git branch & folder info
  const ctx = await routines.inspectRoutineContext({ cwd: repoDir });
  assert.equal(ctx.branch, 'main');
  assert.equal(ctx.dirtyCount, 1); // app.txt

  // ---------- Stage 2 tests: conditional loops, verdicts, commit-pinned approval gates, PR starter ----------

  // 9a. Verdict parsing (explicit markers + last-line precedence)
  assert.equal(routines.parseVerdict('All good\nVERDICT: PASS')?.verdict, 'PASS');
  const retryV = routines.parseVerdict('First mentioned VERDICT: PASS in guide\n**BATON_VERDICT**: RETRY — fix null guard');
  assert.equal(retryV?.verdict, 'RETRY');
  assert.equal(retryV?.summary, 'fix null guard');
  assert.equal(routines.parseVerdict('VERDICT: NEEDS_USER: confirm copy')?.verdict, 'NEEDS_USER');
  assert.equal(routines.parseVerdict('no marker here'), null);

  // 9b. Stage 2 built-in starters & loop validation
  const starters2 = routines.listRoutines().starters;
  const prCross = starters2.find((s) => s.id === 'builtin:pr-cross-review');
  const testLoop = starters2.find((s) => s.id === 'builtin:test-fix-loop');
  assert(prCross && prCross.steps.length === 3 && prCross.loop?.enabled);
  assert.equal(prCross.steps[0].expectArtifact, 'pr_comment');
  assert.equal(prCross.steps[2].approval?.required, true);
  assert.equal(prCross.steps[2].approval?.autoApprove, false);
  assert(testLoop && testLoop.steps.length === 2 && testLoop.loop?.enabled);

  const clonedCross = routines.cloneRoutine('builtin:pr-cross-review', { name: 'My Cross Review' });
  assert.equal(clonedCross.loop?.maxRounds, 3);
  assert.equal(clonedCross.steps[2].approval?.required, true);
  routines.deleteRoutine(clonedCross.id);

  assert.throws(() => routines.createRoutine({
    name: 'bad loop range',
    steps: [{ tool: 'claude', perm: 'plan', prompt: 'a' }],
    loop: { enabled: true, fromStep: 0, toStep: 2, checkStep: 0, maxRounds: 3 },
  }));
  assert.throws(() => routines.createRoutine({
    name: 'bad max rounds',
    steps: [{ tool: 'claude', perm: 'plan', prompt: 'a' }],
    loop: { enabled: true, fromStep: 0, toStep: 0, checkStep: 0, maxRounds: 1 },
  }));

  // 9c. Opt-in auto-approve resets safely when a gated step's action/permission changes
  const autoGateRt = routines.createRoutine({
    name: 'Auto Gate Reset Check',
    steps: [{
      id: 'merge',
      name: 'Merge',
      tool: 'claude',
      perm: 'auto',
      sessionMode: 'new',
      approval: { required: true, autoApprove: true, guardCommit: true, label: 'Merge now' },
      prompt: '__ECHO_PROMPT__ SHA={{approved.sha}}',
    }],
  });
  assert.equal(autoGateRt.steps[0].approval.autoApprove, true);
  // Metadata-only edit preserves autoApprove
  const metaOnly = routines.updateRoutine(autoGateRt.id, { name: 'Auto Gate Reset Check v2' });
  assert.equal(metaOnly.steps[0].approval.autoApprove, true);
  // Changing prompt without reconfirmed resets autoApprove
  const promptChanged = routines.updateRoutine(autoGateRt.id, {
    steps: [{ ...metaOnly.steps[0], prompt: '__ECHO_PROMPT__ NEW_ACTION SHA={{approved.sha}}' }],
  });
  assert.equal(promptChanged.steps[0].approval.autoApprove, false);
  assert.deepEqual(promptChanged.autoApproveResetSteps, [0]);
  // Re-enabling explicitly keeps autoApprove true
  const reEnabled = routines.updateRoutine(autoGateRt.id, {
    steps: [{ ...promptChanged.steps[0], approval: { ...promptChanged.steps[0].approval, autoApprove: true } }],
  });
  assert.equal(reEnabled.steps[0].approval.autoApprove, true);
  // Running an auto-approved gated step executes immediately without pausing
  const autoGateRun = await routines.startRoutineRun(reEnabled.id, { cwd: repoDir });
  const autoGateDone = await waitForRun(autoGateRun.id, (r) => r.status === 'completed' || r.status === 'failed');
  assert.equal(autoGateDone.status, 'completed');
  assert.equal(autoGateDone.steps[0].approval?.mode, 'auto');
  assert(autoGateDone.steps[0].renderedPrompt.includes('SHA=') && autoGateDone.steps[0].approval.sha.length >= 7);
  routines.deleteRoutine(autoGateRt.id);

  // 9d. Full PR cross-review loop: R1 RETRY -> R1 Fix -> R2 PASS (skip R2 Fix) -> awaiting_approval
  //     -> commit drift blocks approval (approval_stale) -> review_new_commit (R3 PASS) -> approve -> completed!
  const crossPipe = routines.createRoutine({
    name: 'Cross Loop E2E',
    steps: [
      { id: 'rev', name: 'Review', tool: 'codex', perm: 'auto', sessionMode: 'reuse', expectArtifact: 'pr_comment', prompt: '__LOOP_PR_REVIEW__ ROUND={{round}}/{{maxRounds}} PREV={{prev.output}}' },
      { id: 'fix', name: 'Fix', tool: 'claude', perm: 'auto', sessionMode: 'new', prompt: '__ECHO_PROMPT__ FIX_R{{round}} {{prev.output}}' },
      { id: 'merge', name: 'Merge', tool: 'claude', perm: 'auto', sessionMode: 'new', approval: { required: true, autoApprove: false, guardCommit: true, label: 'Approve merge' }, prompt: '__ECHO_PROMPT__ MERGE_SHA={{approved.sha}}' },
    ],
    loop: { enabled: true, fromStep: 0, toStep: 1, checkStep: 0, maxRounds: 3, useAiFallback: true },
  });
  const crossRun = await routines.startRoutineRun(crossPipe.id, { cwd: repoDir });
  const awaitingGate = await waitForRun(crossRun.id, (r) => r.status === 'paused' || r.status === 'failed');
  assert.equal(awaitingGate.status, 'paused');
  assert.equal(awaitingGate.pauseReason, 'awaiting_approval');
  assert.equal(awaitingGate.currentStep, 2);
  assert.equal(awaitingGate.currentRound, 2);
  // Steps run so far: R1 Review (RETRY), R1 Fix, R2 Review (PASS) -> R2 Fix was skipped!
  assert.deepEqual(awaitingGate.steps.map((s) => `${s.round}:${s.stepIndex}:${s.verdict || '-'}`), ['1:0:RETRY', '1:1:-', '2:0:PASS']);
  assert(awaitingGate.steps[2].renderedPrompt.includes('FIX_R1'), 'R2 Review should receive R1 Fix output as prev.output');
  const firstCommitSha = awaitingGate.pauseDetail.commit.sha;
  assert(firstCommitSha && firstCommitSha.length >= 7);

  // Generic continue cannot bypass approval gate
  await assert.rejects(routines.continueRoutineRun(crossRun.id, { mode: 'continue' }));

  // Push a new commit while user is opening approval notification -> approval MUST become stale!
  await fs.writeFile(path.join(repoDir, 'app.txt'), 'new commit before approval\n');
  execFileSync('git', ['add', 'app.txt'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'second commit'], { cwd: repoDir, stdio: 'ignore' });

  const staleRes = await routines.continueRoutineRun(crossRun.id, { mode: 'approve', expectedSha: firstCommitSha });
  assert.equal(staleRes.status, 'paused');
  assert.equal(staleRes.pauseReason, 'approval_stale');
  assert.equal(staleRes.pauseDetail.expectedSha, firstCommitSha);
  assert.notEqual(staleRes.pauseDetail.currentSha, firstCommitSha);

  // User clicks "Review new commit" -> runs Round 3 Review (PASS) -> pauses again at approval pinned to new commit
  await routines.continueRoutineRun(crossRun.id, { mode: 'review_new_commit' });
  const awaitingNew = await waitForRun(crossRun.id, (r) => r.status === 'paused' && r.pauseReason === 'awaiting_approval');
  assert.equal(awaitingNew.currentRound, 3);
  const newCommitSha = awaitingNew.pauseDetail.commit.sha;
  assert.notEqual(newCommitSha, firstCommitSha);

  // User approves pinned to the new commit -> Merge runs with {{approved.sha}} and completes!
  await routines.continueRoutineRun(crossRun.id, { mode: 'approve', expectedSha: newCommitSha });
  const crossDone = await waitForRun(crossRun.id, (r) => r.status === 'completed' || r.status === 'failed');
  assert.equal(crossDone.status, 'completed');
  const mergeStep = crossDone.steps.find((s) => s.stepIndex === 2);
  assert.equal(mergeStep.approval?.mode, 'manual');
  assert.equal(mergeStep.approval?.sha, newCommitSha);
  assert(mergeStep.renderedPrompt.includes(`MERGE_SHA=${newCommitSha}`));
  routines.deleteRoutine(crossPipe.id);

  // 9e. Loop exhaustion on last round (checkStep < toStep -> unexecuted Fix shown + extra_round + finish_loop)
  const exhPipe = routines.createRoutine({
    name: 'Exhaust Loop',
    steps: [
      { name: 'Review', tool: 'codex', perm: 'plan', sessionMode: 'new', prompt: '__ALWAYS_RETRY__' },
      { name: 'Fix', tool: 'claude', perm: 'plan', sessionMode: 'new', prompt: '__ECHO_PROMPT__ fix' },
    ],
    loop: { enabled: true, fromStep: 0, toStep: 1, checkStep: 0, maxRounds: 2, useAiFallback: false },
  });
  const exhRun = await routines.startRoutineRun(exhPipe.id, { cwd: repoDir });
  const exhausted = await waitForRun(exhRun.id, (r) => r.status === 'paused' || r.status === 'failed');
  assert.equal(exhausted.status, 'paused');
  assert.equal(exhausted.pauseReason, 'loop_exhausted');
  assert.equal(exhausted.currentRound, 2);
  assert.deepEqual(exhausted.pauseDetail.unexecutedSteps, ['Fix']);
  assert(exhausted.pauseDetail.summary.includes('still broken'));
  assert(exhausted.pauseDetail.fixSessionKey, 'expected fixSessionKey for Open Fix Session action');

  // +1 extra round runs R2 Fix -> R3 Review -> exhausts at round 3
  await routines.continueRoutineRun(exhRun.id, { mode: 'extra_round' });
  const exhausted3 = await waitForRun(exhRun.id, (r) => r.status === 'paused' && r.currentRound === 3);
  assert.equal(exhausted3.pauseReason, 'loop_exhausted');
  assert.equal(exhausted3.maxRounds, 3);
  // Finish loop completes cleanly (no post-loop steps)
  const exhFinished = await routines.continueRoutineRun(exhRun.id, { mode: 'finish_loop' });
  assert.equal(exhFinished.status, 'completed');
  routines.deleteRoutine(exhPipe.id);

  // 9f. Missing PR comment artifact -> artifact_posted continues without re-running step
  const artPipe = routines.createRoutine({
    name: 'Missing Comment Guard',
    steps: [
      { name: 'Review', tool: 'codex', perm: 'auto', sessionMode: 'new', expectArtifact: 'pr_comment', prompt: '__NO_PR_COMMENT__' },
      { name: 'After', tool: 'claude', perm: 'plan', sessionMode: 'new', prompt: '__ECHO_PROMPT__ after' },
    ],
  });
  const artRun = await routines.startRoutineRun(artPipe.id, { cwd: repoDir });
  const missingArt = await waitForRun(artRun.id, (r) => r.status === 'paused' || r.status === 'failed');
  assert.equal(missingArt.pauseReason, 'missing_artifact');
  await routines.continueRoutineRun(artRun.id, { mode: 'artifact_posted' });
  const artDone = await waitForRun(artRun.id, (r) => r.status === 'completed' || r.status === 'failed');
  assert.equal(artDone.status, 'completed');
  assert.equal(artDone.steps.filter((s) => s.stepIndex === 0).length, 1, 'should not re-run review after artifact_posted');
  routines.deleteRoutine(artPipe.id);

  // 9g. Missing VERDICT marker -> oneShot() AI fallback PASS, and UNCLEAR -> manual verdict PASS
  const aiPassPipe = routines.createRoutine({
    name: 'AI Fallback Pass',
    steps: [
      { name: 'Check', tool: 'codex', perm: 'plan', sessionMode: 'new', prompt: '__NO_MARKER_AI_PASS__' },
      { name: 'Fix', tool: 'claude', perm: 'plan', sessionMode: 'new', prompt: '__ECHO_PROMPT__ fix' },
    ],
    loop: { enabled: true, fromStep: 0, toStep: 1, checkStep: 0, maxRounds: 2, useAiFallback: true },
  });
  const aiPassRun = await routines.startRoutineRun(aiPassPipe.id, { cwd: repoDir });
  const aiPassDone = await waitForRun(aiPassRun.id, (r) => r.status === 'completed' || r.status === 'failed');
  assert.equal(aiPassDone.status, 'completed');
  assert.equal(aiPassDone.steps.length, 1, 'AI fallback PASS should exit loop without running Fix');
  assert.equal(aiPassDone.steps[0].verdict, 'PASS');
  assert.equal(aiPassDone.steps[0].verdictSource, 'ai_fallback');
  routines.deleteRoutine(aiPassPipe.id);

  const unclearPipe = routines.createRoutine({
    name: 'Unclear Verdict Manual',
    steps: [
      { name: 'Check', tool: 'codex', perm: 'plan', sessionMode: 'new', prompt: '__NO_MARKER_UNCLEAR__' },
      { name: 'Fix', tool: 'claude', perm: 'plan', sessionMode: 'new', prompt: '__ECHO_PROMPT__ fix' },
    ],
    loop: { enabled: true, fromStep: 0, toStep: 1, checkStep: 0, maxRounds: 2, useAiFallback: true },
  });
  const unclearRun = await routines.startRoutineRun(unclearPipe.id, { cwd: repoDir });
  const pausedUnclear = await waitForRun(unclearRun.id, (r) => r.status === 'paused' || r.status === 'failed');
  assert.equal(pausedUnclear.pauseReason, 'verdict_unclear');
  const judgedDone = await routines.continueRoutineRun(unclearRun.id, { mode: 'verdict', verdict: 'PASS' });
  assert.equal(judgedDone.status, 'completed');
  assert.equal(judgedDone.steps.length, 1, 'manual PASS should complete without re-running step');
  assert.equal(judgedDone.steps[0].verdict, 'PASS');
  assert.equal(judgedDone.steps[0].verdictSource, 'manual');
  routines.deleteRoutine(unclearPipe.id);

  routines.deleteRoutine(updated.id);
  assert.equal(routines.getRoutine(updated.id), null);
  console.log('routines-check OK');
}
