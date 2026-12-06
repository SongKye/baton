// Tools › Run a command (#164): typed commands run in the chosen folder with live output, answers reach stdin,
// Stop ends what the shell started, and the API stays closed until turned on and to requests from other sites.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { selfIsolate } from './lib-test-home.mjs';

selfIsolate(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(50); } return false; };

const setup = await import('../server/setup.js');
const text = (job) => job.lines.filter((l) => l.t === 'line' && l.stream !== 'cmd').map((l) => l.text).join('\n');
const ended = (job) => until(() => job.status !== 'running');

// ---- runs in the chosen folder, output streams line by line
const dir = fs.mkdtempSync(path.join(os.homedir(), 'cmd-'));
let job = setup.startCommand(IS_WIN ? 'Get-Location; echo hello' : 'pwd; echo hello', dir);
assert.ok(await ended(job), 'finishes');
assert.equal(job.status, 'done');
assert.match(text(job), new RegExp(path.basename(dir)), 'runs in the chosen folder');
assert.match(text(job), /^hello$/m);
assert.equal(job.lines[0].stream, 'cmd', 'the command itself is the first line');
assert.ok(setup.commandJobs().some((j) => j.id === job.id && j.cwd), 'listed with its folder');

// ---- a failing command reports its exit code
job = setup.startCommand('exit 3', dir);
assert.ok(await ended(job));
assert.equal(job.status, 'error');
assert.equal(job.exit, 3);

// ---- bad input
assert.throws(() => setup.startCommand('   ', dir), /명령어|command/i);
assert.throws(() => setup.startCommand('echo hi', path.join(dir, 'missing')), /폴더|folder/i);

if (!IS_WIN) {
  // ---- a prompt without a newline still shows, and the answer box reaches stdin
  job = setup.startCommand("printf 'Continue? (y/N) '; read a; echo got:$a", dir);
  assert.ok(await until(() => /^Continue\? \(y\/N\)/m.test(text(job))), 'the prompt shows before it is answered');
  assert.ok(setup.jobInput(job.id, 'y'));
  assert.ok(await ended(job));
  assert.match(text(job), /^got:y$/m);

  // ---- a line split across two chunks stays one line
  job = setup.startCommand("printf 'abc'; sleep 0.1; printf 'def\\n'", dir);
  assert.ok(await ended(job));
  assert.match(text(job), /^abcdef$/m);

  // ---- Stop also ends what the shell started
  const marker = path.join(dir, 'pid');
  job = setup.startCommand(`sh -c 'echo $$ > "${marker}"; sleep 30'`, dir);
  assert.ok(await until(() => fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim()));
  const pid = Number(fs.readFileSync(marker, 'utf8'));
  assert.ok(setup.stopJob(job.id));
  assert.ok(await ended(job), 'stops');
  assert.ok(await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 5000), 'the child process is gone too');

  // ---- endless output is capped, the command still runs to the end
  job = setup.startCommand('seq 1 6000', dir);
  assert.ok(await ended(job));
  assert.equal(job.status, 'done');
  assert.ok(job.lines.length <= 5002, `capped (${job.lines.length})`); // 5000 lines, the note, the end
  assert.match(job.lines.at(-2)?.text || '', /5000/, 'says the rest was left out');
}

// ---- HTTP: off by default, then only same-site JSON requests may run commands
const PORT = 7497;
const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], {
  cwd: ROOT, env: { ...process.env, BATON_PORT: String(PORT), BATON_NO_SHELL_ENV: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (c) => { log += c; });
server.stderr.on('data', (c) => { log += c; });
const request = (method, p, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
    let out = '';
    res.on('data', (c) => { out += c; });
    res.on('end', () => { let json = null; try { json = JSON.parse(out); } catch { /* not json */ } resolve({ status: res.statusCode, json, text: out }); });
  });
  req.on('error', reject);
  if (data) req.write(data);
  req.end();
});
try {
  assert.ok(await until(() => /listening on/.test(log), 30000), 'server starts');
  const cwd = `~/${path.basename(dir)}`;
  let r = await request('GET', '/api/commands');
  assert.equal(r.status, 200);
  assert.equal(r.json.enabled, false, 'off by default');
  r = await request('POST', '/api/commands', { body: { cmd: 'echo hi', cwd } });
  assert.equal(r.status, 403, 'refused while off');

  // another site can send text/plain without a preflight: it must not be able to turn this on
  r = await request('POST', '/api/settings', { body: JSON.stringify({ commandRunner: true }), headers: { 'content-type': 'text/plain' } });
  assert.equal(r.status, 403, 'a cross-site style request cannot turn it on');
  r = await request('POST', '/api/settings', { body: { commandRunner: true } });
  assert.equal(r.status, 200);
  assert.equal(r.json.commandRunner, true);

  r = await request('POST', '/api/commands', { body: JSON.stringify({ cmd: 'echo hi', cwd }), headers: { 'content-type': 'text/plain' } });
  assert.equal(r.status, 403, 'needs a JSON body');
  r = await request('POST', '/api/commands', { body: { cmd: 'echo hi', cwd }, headers: { host: `evil.example:${PORT}` } });
  assert.equal(r.status, 403, 'refuses a rebound domain');
  r = await request('POST', '/api/commands', { body: { cmd: 'echo hi', cwd }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403, 'refuses another origin');
  r = await request('POST', '/api/commands', { body: { cmd: 'echo hi', cwd: '/' } });
  assert.equal(r.status, 400, 'stays inside the home folder');

  r = await request('POST', '/api/commands', { body: { cmd: 'echo from-http', cwd }, headers: { origin: `http://127.0.0.1:${PORT}` } });
  assert.equal(r.status, 200, r.text);
  const id = r.json.job.id;
  r = await request('GET', `/api/setup/jobs/${id}/stream`);
  assert.match(r.text, /from-http/);
  assert.match(r.text, /"t":"end","ok":true/);
  r = await request('GET', '/api/commands');
  assert.ok(r.json.jobs.some((j) => j.id === id));
  console.log('Run a command: folder, output, answers, stop, output cap and request checks OK.');
} catch (e) {
  console.log('--- server log ---\n' + log.slice(-3000));
  throw e;
} finally {
  server.kill();
  await sleep(200);
}
