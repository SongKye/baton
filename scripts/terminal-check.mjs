// Web terminal (#164): a real shell in a pseudo-terminal opens in the chosen folder, takes keystrokes, resizes,
// replays its output, and closes with what runs in it. The API asks once before the first terminal and refuses
// requests another website could make the browser send.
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(50); } return false; };
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');

const term = await import('../server/terminal.js');
const be = term.terminalBackend();
const dir = fs.mkdtempSync(path.join(os.homedir(), 'term-'));

if (process.platform === 'win32') {
  assert.equal(be.kind, null, 'Windows has no pseudo-terminal without native modules');
  assert.throws(() => term.openTerminal(dir), /WSL/);
} else if (!be.kind) {
  console.log('No python3 or script on this machine: skipping the shell checks.');
} else {
  let out = '';
  process.env.AI_AGENT = 'some-agent'; // e.g. Baton started from an AI CLI: installers must still show their menus
  const t = term.openTerminal(dir, { rows: 24, cols: 80 });
  t.listeners.add((ev) => { if (ev.o) out += ev.o; });
  assert.ok(term.listTerminals().some((x) => x.id === t.id && x.title === path.basename(dir)), 'listed with its folder');
  term.writeTerminal(t.id, 'echo "hi-$((1+2))"; pwd; [ -t 0 ] && echo IS-A-TTY; echo "agent:${AI_AGENT:-none}"\r');
  assert.ok(await until(() => /hi-3/.test(plain(out)) && /IS-A-TTY/.test(plain(out)) && /agent:none/.test(plain(out))), `runs in a real terminal, not marked as an agent: ${JSON.stringify(plain(out).slice(-300))}`);
  assert.match(plain(out), new RegExp(path.basename(dir)), 'starts in the chosen folder');

  if (t.resizable) {
    assert.ok(term.resizeTerminal(t.id, 40, 132));
    await sleep(100);
    term.writeTerminal(t.id, 'stty size\r');
    assert.ok(await until(() => /40 132/.test(plain(out))), 'resizes');
  }

  // a page that (re)connects gets the output again, from where it left off
  const all = term.outputSince(t, 0);
  assert.equal(all.reset, false);
  assert.ok(all.text.includes('hi-3'));
  assert.equal(term.outputSince(t, all.n).text, '', 'nothing new since the latest offset');

  // closing ends the shell and what runs in it
  const marker = path.join(dir, 'pid');
  term.writeTerminal(t.id, `sh -c 'echo $$ > "${marker}"; exec sleep 60'\r`);
  assert.ok(await until(() => fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim()));
  const pid = Number(fs.readFileSync(marker, 'utf8'));
  assert.ok(term.closeTerminal(t.id));
  assert.ok(await until(() => t.exited), 'the shell ends');
  assert.ok(await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 5000), 'the command running in it ends too');
  assert.ok(!term.listTerminals().some((x) => x.id === t.id), 'forgotten after closing');

  // typing exit ends it too
  const t2 = term.openTerminal(dir);
  term.writeTerminal(t2.id, 'exit 0\r');
  assert.ok(await until(() => t2.exited), 'exit ends the terminal');
  term.closeTerminal(t2.id);
  assert.throws(() => term.openTerminal(path.join(dir, 'missing')), /폴더|folder/i);
}

// ---- HTTP: asks once, and only same-site JSON requests reach a terminal
const PORT = 7496;
const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], {
  cwd: ROOT, env: { ...process.env, BATON_PORT: String(PORT), BATON_NO_SHELL_ENV: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (c) => { log += c; });
server.stderr.on('data', (c) => { log += c; });
const request = (method, p, { body, headers = {}, stream = false } = {}) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
    let text = '';
    res.on('data', (c) => { text += c; if (stream && /READY-7/.test(text)) { req.destroy(); resolve({ status: res.statusCode, text }); } });
    res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not json */ } resolve({ status: res.statusCode, json, text }); });
  });
  req.on('error', (e) => (stream ? resolve({ status: 0, text: '' }) : reject(e)));
  if (stream) setTimeout(() => { req.destroy(); }, 10000);
  if (data) req.write(data);
  req.end();
});
try {
  assert.ok(await until(() => /listening on/.test(log), 30000), 'server starts');
  const cwd = `~/${path.basename(dir)}`;
  let r = await request('GET', '/api/terminals');
  assert.equal(r.status, 200);
  assert.equal(r.json.ack, false, 'not confirmed yet');
  if (!r.json.supported) { console.log(`Terminal unsupported here (${r.json.reason}); API guard checks only.`); }

  r = await request('POST', '/api/settings', { body: { terminalAck: true } });
  assert.equal(r.status, 200);
  assert.equal(r.json.terminalAck, false, 'settings cannot skip the confirmation');
  r = await request('POST', '/api/terminals', { body: { cwd } });
  assert.equal(r.status, 409, 'the first terminal asks first');
  assert.equal(r.json.needAck, true);
  r = await request('POST', '/api/terminals', { body: JSON.stringify({ cwd, ack: true }), headers: { 'content-type': 'text/plain' } });
  assert.equal(r.status, 403, 'needs a JSON body');
  r = await request('POST', '/api/terminals', { body: { cwd, ack: true }, headers: { host: `evil.example:${PORT}` } });
  assert.equal(r.status, 403, 'refuses a rebound domain');
  r = await request('POST', '/api/terminals', { body: { cwd, ack: true }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403, 'refuses another origin');
  r = await request('POST', '/api/terminals', { body: { cwd, ack: true }, headers: { host: 'me.tail1.ts.net', origin: 'https://evil.ts.net' } });
  assert.equal(r.status, 403, 'another tailnet name is another site');
  r = await request('POST', '/api/terminals', { body: { cwd, ack: true }, headers: { host: 'me.tail1.ts.net', 'tailscale-user-login': 'x@y', origin: 'http://other.tail1.ts.net' } });
  assert.equal(r.status, 403, 'a tailnet origin must be https');
  // #213: the same guard covers every API call and page, not only the terminal
  r = await request('GET', '/api/state', { headers: { host: `evil.example:${PORT}` } });
  assert.equal(r.status, 403, 'state is not readable through a rebound domain');
  r = await request('GET', '/', { headers: { host: `evil.example:${PORT}` } });
  assert.equal(r.status, 403, 'nor the page');
  assert.match(r.text, /BATON_ALLOWED_HOSTS/, 'says how to allow another name');
  r = await request('POST', '/api/settings', { body: JSON.stringify({ lang: 'en' }), headers: { 'content-type': 'text/plain' } });
  assert.equal(r.status, 403, 'changes need JSON');
  r = await request('POST', '/api/refresh');
  assert.equal(r.status, 403, 'even without a body');
  r = await request('POST', '/api/refresh', { headers: { 'content-type': 'application/json' } });
  assert.equal(r.status, 200, 'what the page sends for a POST without a body');
  r = await request('POST', '/api/settings', { body: {}, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403, 'refuses another origin');
  r = await request('GET', '/api/instance', { headers: { host: `evil.example:${PORT}` } });
  assert.equal(r.status, 200, 'the instance probe (used to find an already running Baton) stays open');

  r = await request('POST', '/api/terminals', { body: { cwd: '/', ack: true } });
  assert.equal(r.status, 400, 'stays inside the home folder');

  if (process.platform !== 'win32' && be.kind) {
    r = await request('POST', '/api/terminals', { body: { cwd, ack: true, rows: 20, cols: 90 }, headers: { origin: `http://127.0.0.1:${PORT}` } });
    assert.equal(r.status, 200, r.text);
    const id = r.json.terminal.id;
    assert.equal((await request('GET', '/api/terminals')).json.ack, true, 'asked once, remembered');
    r = await request('POST', `/api/terminals/${id}/input`, { body: JSON.stringify({ data: 'echo pwned\r' }), headers: { 'content-type': 'text/plain' } });
    assert.equal(r.status, 403, 'typing needs a same-site JSON request too');
    r = await request('GET', `/api/terminals/${id}/stream`, { headers: { host: `evil.example:${PORT}` } });
    assert.equal(r.status, 403, 'output is not readable through another domain');
    r = await request('POST', `/api/terminals/${id}/input`, { body: { data: 'echo READY-$((3+4))\r' } });
    assert.equal(r.json.ok, true);
    r = await request('GET', `/api/terminals/${id}/stream?from=0`, { stream: true });
    assert.match(r.text, /READY-7/, 'output streams to the page');
    r = await request('POST', `/api/terminals/${id}/close`, { body: {} });
    assert.equal(r.json.ok, true);
    assert.ok(!(await request('GET', '/api/terminals')).json.terminals.some((x) => x.id === id));
  }
  console.log('Web terminal: shell, folder, resize, replay, close and request checks OK.');
} catch (e) {
  console.log('--- server log ---\n' + log.slice(-3000));
  throw e;
} finally {
  server.kill();
  await sleep(200);
}
