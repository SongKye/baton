// Local CLI double used only by runner-check.mjs. No network or model calls.
import readline from 'node:readline';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const [tool, ...args] = process.argv.slice(2);
const emit = (e, newline = true) => process.stdout.write(JSON.stringify(e) + (newline ? '\n' : ''));
const sid = tool + '-test';
let scenario, lines;
const init = () => emit(tool === 'claude' ? { type: 'system', subtype: 'init', session_id: sid }
  : tool === 'codex' ? { type: 'thread.started', thread_id: sid }
    : tool === 'agy' ? { event: 'init', conversation_id: sid }
      : tool === 'pi' ? { type: 'session', version: 3, id: sid, timestamp: '2026-12-15T00:00:00.000Z', cwd: process.cwd() }
        : { type: 'start', sessionID: sid });
const text = (value) => emit(tool === 'claude' ? { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: value } } }
  : tool === 'codex' ? { type: 'item.completed', item: { type: 'agent_message', text: value } }
    : tool === 'agy' ? { event: 'step_update', step_update: { step_type: 'agent_response', text_delta: value, state: 'DONE' } }
      : tool === 'pi' ? { type: 'message_update', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: value } }
        : { type: 'text', sessionID: sid, part: { text: value } });
function done(ok = true, newline = true) {
  if (tool === 'pi') {
    const msg = {
      role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5',
      content: [{ type: 'text', text: ok ? '한글 😀 OK' : '' }],
      usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 } },
      stopReason: ok ? 'stop' : 'error',
      ...(ok ? {} : { errorMessage: 'rate limit exceeded' }),
      timestamp: Date.now(),
    };
    emit({ type: 'message_end', message: msg });
    emit({ type: 'agent_end', messages: [msg], willRetry: false });
    emit({ type: 'agent_settled', aborted: false }, newline);
    lines?.close();
    process.stdin.destroy();
    if (scenario?.name === 'nonzero') process.exitCode = 3;
    return;
  }
  const e = tool === 'claude' ? { type: 'result', session_id: sid, is_error: !ok, result: ok ? 'OK' : 'rate limit exceeded', usage: { input_tokens: 1, output_tokens: 2 } }
    : tool === 'codex' ? { type: ok ? 'turn.completed' : 'turn.failed', usage: { input_tokens: 1, output_tokens: 2 }, error: { message: 'rate limit exceeded' } }
      : tool === 'agy' ? { event: 'result', result: { status: ok ? 'SUCCESS' : 'ERROR', response: 'OK', error: ok ? null : 'rate limit exceeded' } }
        : ok ? { type: 'step_finish', part: { tokens: { input: 1, output: 2 } } } : { type: 'error', error: { message: 'rate limit exceeded' } };
  emit(e, newline);
  lines?.close();
  process.stdin.destroy();
  if (scenario?.name === 'nonzero') process.exitCode = 3;
}
function tools() {
  if (tool === 'claude') {
    emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'fixture.txt' } }] } });
    emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'read', is_error: false }] } });
  } else if (tool === 'codex') {
    emit({ type: 'item.started', item: { type: 'command_execution', command: 'echo OK' } });
    emit({ type: 'item.completed', item: { type: 'command_execution', exit_code: 0 } });
  } else if (tool === 'agy') {
    emit({ event: 'step_update', step_update: { step_type: 'tool', step_index: 1, tool_name: 'read_file', state: 'RUNNING' } });
    emit({ event: 'step_update', step_update: { step_type: 'tool', step_index: 1, tool_name: 'read_file', state: 'DONE' } });
  } else if (tool === 'pi') {
    emit({ type: 'tool_execution_start', toolCallId: 'tc-1', toolName: 'read', args: { path: 'fixture.txt' } });
    emit({ type: 'tool_execution_end', toolCallId: 'tc-1', toolName: 'read', result: { content: [{ type: 'text', text: 'read' }] }, isError: false });
  } else emit({ type: 'tool_use', part: { tool: 'read', state: { status: 'completed' } } });
}
function run(input) {
  scenario = JSON.parse(input);
  if (scenario.argsFile) fs.writeFileSync(scenario.argsFile, JSON.stringify(args));
  if (scenario.cwdFile) fs.writeFileSync(scenario.cwdFile, JSON.stringify({ cwd: process.cwd(), pwd: process.env.PWD }));
  if (scenario.name === 'opencode-v1') { // OpenCode 1 refusing OpenCode 2's flags: yargs usage on stderr, exit 1
    process.stderr.write('opencode run [message..]\n\nrun opencode with a message\n\nPositionals:\n  message  message to send\n');
    process.exit(1);
  }
  init();
  if (scenario.name === 'delayed-tool') {
    emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'slow-tool', name: 'Bash', input: { command: 'fixture' } }] } });
    const timer = setInterval(() => {
      if (!fs.existsSync(scenario.releaseFile)) return;
      clearInterval(timer);
      emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'slow-tool', content: 'failed', is_error: true }] } });
      done();
    }, 20);
    return;
  }
  if (scenario.name === 'ask' || scenario.name === 'approval' || scenario.name === 'approval_full') {
    const req = scenario.name === 'ask'
      ? { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Pick?', header: 'Pick', options: [{ label: 'Yes' }, { label: 'No' }] }] } }
      : {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          tool_use_id: 'tu-1',
          input: { command: 'git push --force origin main', description: 'Force push branch' },
          decision_reason: 'Protected branch rule',
          blocked_path: scenario.name === 'approval_full' ? '.git/config' : undefined,
          permission_suggestions: scenario.name === 'approval_full' ? [] : [
            { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'git push:*' }], behavior: 'allow', destination: 'localSettings' },
          ],
        };
    emit({ type: 'control_request', request_id: 'question-1', request: req });
    return;
  }
  if (scenario.name === 'approval_long' && tool === 'claude') {
    const longCmd = 'echo ' + 'X'.repeat(4200) + ' TAIL_MARKER_END';
    emit({
      type: 'control_request',
      request_id: 'long-1',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        tool_use_id: 'tu-long',
        input: { command: longCmd },
        decision_reason: 'Long command review',
      },
    });
    return;
  }
  if (scenario.name === 'approval_suppressed' && tool === 'claude') {
    emit({
      type: 'control_request',
      request_id: 'sup-1',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        tool_use_id: 'tu-sup',
        input: { command: 'rm -rf tmp-dir' },
        suppress_always_allow_rule: true,
        permission_suggestions: [
          { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm -rf:*' }], behavior: 'allow', destination: 'localSettings' },
        ],
      },
    });
    return;
  }
  if (scenario.name === 'approval_mixed' && tool === 'claude') {
    emit({
      type: 'control_request',
      request_id: 'mix-1',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        tool_use_id: 'tu-mix',
        input: { command: 'git push origin feature' },
        permission_suggestions: [
          { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'git push:*' }], behavior: 'allow', destination: 'localSettings' },
          { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          { type: 'addDirectories', directories: ['/tmp/shared'], destination: 'userSettings' },
        ],
      },
    });
    return;
  }
  if (scenario.name === 'approval_cancel' && tool === 'claude') {
    emit({ type: 'control_request', request_id: 'req-cancel', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-cancel', input: { command: 'echo withdrawn' } } });
    emit({ type: 'control_request', request_id: 'req-keep', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-keep', input: { command: 'echo still-needed' } } });
    emit({ type: 'control_cancel_request', request_id: 'req-cancel' });
    return;
  }
  if (scenario.name === 'approval_multi' && tool === 'claude') {
    emit({ type: 'control_request', request_id: 'req-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-1', input: { command: 'printf first' }, decision_reason: 'Reason one' } });
    emit({ type: 'control_request', request_id: 'req-2', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-2', input: { command: 'printf second' }, decision_reason: 'Reason two' } });
    return;
  }
  if (scenario.name === 'hard_deny' && tool === 'claude') {
    emit({
      type: 'result',
      session_id: sid,
      is_error: false,
      result: 'Blocked by settings deny rule',
      usage: { input_tokens: 1, output_tokens: 2 },
      permission_denials: [
        { tool_name: 'Bash', tool_use_id: 'tu-hard', tool_input: { command: 'rm -rf /' }, reason: 'Denied by settings.json' },
      ],
    });
    lines?.close();
    process.stdin.destroy();
    return;
  }
  if (scenario.name === 'agy_denied' && tool === 'agy') {
    emit({
      event: 'result',
      result: {
        status: 'SUCCESS',
        response: 'Blocked',
        denied_actions: [{ display_name: 'run_command', command: 'printf hello', reason: 'Not in allow list' }],
      },
    });
    return;
  }
  if (scenario.name === 'hang') {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
    fs.writeFileSync(scenario.pidFile, String(child.pid));
    text('waiting');
    setInterval(() => {}, 1000);
    return;
  }
  if (scenario.name === 'tools') tools();
  if (scenario.name === 'sandboxed' && tool === 'codex') {
    // what Codex's workspace sandbox looks like: an ordinary failed command, never a denial event
    emit({ type: 'item.started', item: { type: 'command_execution', command: "/bin/bash -lc 'git commit -qm x'" } });
    emit({ type: 'item.completed', item: { type: 'command_execution', command: "/bin/bash -lc 'git commit -qm x'", exit_code: 128, aggregated_output: "fatal: Unable to create '/p/.git/index.lock': Read-only file system" } });
    emit({ type: 'item.completed', item: { type: 'command_execution', command: "/bin/bash -lc 'npm test'", exit_code: 1, aggregated_output: '1 failing' } });
  }
  if (scenario.name === 'dns_fail' && tool === 'codex') {
    emit({ type: 'item.completed', item: { type: 'command_execution', command: "/bin/bash -lc 'curl https://example.com'", exit_code: 6, aggregated_output: 'curl: (6) Could not resolve host: example.com' } });
  }
  if (scenario.name === 'opencode_denied' && tool === 'opencode') {
    emit({ type: 'tool_use', sessionID: 'oc-1', part: { tool: 'bash', state: { status: 'error', input: { command: 'rm -rf /tmp/x' }, error: 'This non-interactive run cannot ask the user for permission, so the request was rejected.' } } });
    emit({ type: 'tool_use', sessionID: 'oc-1', part: { tool: 'bash', state: { status: 'error', input: { command: 'python3 check.py' }, error: "PermissionError: [Errno 13] Permission denied: '/tmp/doom_loop'" } } });
    emit({ type: 'tool_use', sessionID: 'oc-1', part: { tool: 'bash', state: { status: 'error', input: { command: './deploy.sh' }, error: 'bash: ./deploy.sh: Permission denied' } } });
    emit({ type: 'tool_use', sessionID: 'oc-1', part: { tool: 'bash', state: { status: 'error', input: { command: 'ssh host' }, error: 'git@github.com: Permission denied (publickey).' } } });
    emit({ type: 'tool_use', sessionID: 'oc-1', part: { tool: 'bash', state: { status: 'error', input: { command: 'git push' }, error: 'remote: 403 Forbidden' } } });
    emit({ type: 'tool_use', sessionID: 'oc-1', part: { tool: 'read', state: { status: 'error', input: { filePath: '/etc/shadow' }, error: 'EACCES: permission denied, open \'/etc/shadow\'' } } });
    emit({ type: 'tool_use', sessionID: 'oc-1', part: { tool: 'read', state: { status: 'error', input: { filePath: 'missing.txt' }, error: 'ENOENT: no such file' } } });
  }
  if (scenario.name === 'opencode_403' && tool === 'opencode') {
    emit({ type: 'error', sessionID: 'oc-403', error: { message: 'HTTP 403 Forbidden: invalid API key' } });
    return;
  }
  if (scenario.name === 'pi_retry_ok' && tool === 'pi') {
    // Attempt 1 fails -> Pi auto-retries -> Attempt 2 succeeds
    emit({ type: 'message_end', message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', content: [], stopReason: 'error', errorMessage: '529 overloaded', usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 1, cost: { total: 0 } }, timestamp: Date.now() } });
    emit({ type: 'agent_end', messages: [], willRetry: true });
    emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 100, errorMessage: '529 overloaded' });
    emit({ type: 'auto_retry_end', success: true, attempt: 2 });
    text('한글 😀 OK');
    done(true);
    return;
  }
  if (scenario.name === 'pi_parallel_tools' && tool === 'pi') {
    // Two parallel calls: first starts & succeeds FIRST; second starts later & fails SECOND (FIFO completion)
    emit({ type: 'tool_execution_start', toolCallId: 'tc-first', toolName: 'read', args: { path: 'a.txt' } });
    emit({ type: 'tool_execution_start', toolCallId: 'tc-second', toolName: 'bash', args: { command: 'false' } });
    emit({ type: 'tool_execution_end', toolCallId: 'tc-first', toolName: 'read', result: { content: [{ type: 'text', text: 'ok' }] }, isError: false });
    emit({ type: 'tool_execution_end', toolCallId: 'tc-second', toolName: 'bash', result: { content: [{ type: 'text', text: 'boom' }] }, isError: true });
    text('한글 😀 OK');
    done(true);
    return;
  }
  if (scenario.name === 'pi_truncated' && tool === 'pi') {
    text('partial truncated output');
    const msg = {
      role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5',
      content: [{ type: 'text', text: 'partial truncated output' }],
      usage: { input: 5, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 105, cost: { total: 0.002 } },
      stopReason: 'length', timestamp: Date.now(),
    };
    emit({ type: 'message_end', message: msg });
    emit({ type: 'agent_end', messages: [msg], willRetry: false });
    emit({ type: 'agent_settled', aborted: false });
    lines?.close();
    process.stdin.destroy();
    return;
  }
  if (scenario.name === 'slow') {
    text('first');
    const timer = setInterval(() => {
      if (!fs.existsSync(scenario.releaseFile)) return;
      clearInterval(timer); text('second'); done();
    }, 20);
    return;
  }
  if (scenario.name === 'many') { for (let i = 0; i < 21000; i++) text('x'); }
  else text('한글 😀 OK');
  if (scenario.name === 'incomplete') { lines?.close(); process.stdin.destroy(); return; }
  done(scenario.name !== 'error', scenario.name !== 'no-newline');
}
if (tool === 'claude' && args.includes('--input-format')) {
  const ctrlReplies = [];
  lines = readline.createInterface({ input: process.stdin });
  lines.on('line', (line) => {
    const e = JSON.parse(line);
    if (e.type === 'user') run(e.message.content[0].text);
    if (e.type === 'control_response') {
      if (scenario?.name === 'approval_multi') {
        ctrlReplies.push(e.response);
        if (ctrlReplies.length < 2) return;
        text(JSON.stringify(ctrlReplies));
        emit({
          type: 'result',
          session_id: sid,
          is_error: false,
          result: 'OK',
          usage: { input_tokens: 1, output_tokens: 2 },
          permission_denials: [
            // tu-1 was interactively denied by the user; tu-hard was hard-blocked without a prompt
            { tool_name: 'Bash', tool_use_id: 'tu-1', tool_input: { command: 'printf first' } },
            { tool_name: 'Bash', tool_use_id: 'tu-hard', tool_input: { command: 'cat /etc/shadow' }, reason: 'Hard deny rule' },
          ],
        });
        lines?.close();
        process.stdin.destroy();
        return;
      }
      text(JSON.stringify(e.response));
      if (scenario?.name === 'approval' && e.response?.response?.behavior === 'deny') {
        emit({
          type: 'result',
          session_id: sid,
          is_error: false,
          result: 'OK',
          usage: { input_tokens: 1, output_tokens: 2 },
          permission_denials: [{ tool_name: 'Bash', tool_use_id: 'tu-1', tool_input: { command: 'git push --force origin main' } }],
        });
        lines?.close();
        process.stdin.destroy();
        return;
      }
      done();
    }
  });
} else if (tool === 'agy') {
  run(args.find((a) => a.startsWith('-p='))?.slice(3) || args[args.indexOf('-p') + 1]);
} else {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  if (tool === 'claude') { const s = JSON.parse(input); if (s.argsFile) fs.writeFileSync(s.argsFile, JSON.stringify(args)); if (s.cwdFile) fs.writeFileSync(s.cwdFile, JSON.stringify({ cwd: process.cwd(), pwd: process.env.PWD })); emit({ result: 'OK', is_error: s.name === 'error' }); }
  else run(input);
}
