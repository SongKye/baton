import assert from 'node:assert/strict';
import { authorized, isLocal, sameSiteHost, jsonOrReadOnly, hostnameOf } from '../server/auth.js';
const req = (address, headers = {}) => ({ socket: { remoteAddress: address }, headers });
const allowed = ['owner@example.com'];
for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
  assert.equal(authorized(req(address), allowed), true);
  assert.equal(authorized(req(address, { 'tailscale-user-login': 'OWNER@example.com' }), allowed), true);
  assert.equal(authorized(req(address, { 'tailscale-user-login': 'other@example.com' }), allowed), false);
  for (const header of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto']) {
    assert.equal(authorized(req(address, { [header]: 'proxy' }), allowed), false);
    assert.equal(isLocal(req(address, { [header]: 'proxy' })), false);
  }
}
for (const address of ['100.90.8.42', '192.168.1.10', '::ffff:192.168.1.10']) {
  assert.equal(authorized(req(address), allowed), false);
  assert.equal(authorized(req(address, { 'tailscale-user-login': 'owner@example.com' }), allowed), false);
}
assert.equal(authorized(req('127.0.0.1', { 'tailscale-user-login': 'member@example.com' })), true);
assert.equal(authorized(req('127.0.0.1', { 'x-forwarded-for': 'remote', cookie: 'baton_device=old' }), allowed), false);

// #213: only pages served under Baton's own name, and changes only as JSON (DNS rebinding, CSRF)
for (const [raw, name] of [['[::1]:7400', '::1'], ['[::1]', '::1'], ['::1', '::1'], ['Me.Tail1.ts.net:8443', 'me.tail1.ts.net'], ['localhost.', 'localhost'], ['127.0.0.1', '127.0.0.1'], [undefined, '']]) assert.equal(hostnameOf(raw), name, String(raw));
const site = (headers, extra) => sameSiteHost({ headers }, extra);
for (const host of ['localhost:7400', '127.0.0.1:7400', '[::1]:7400', 'LOCALHOST', 'me.tail1.ts.net', 'me.tail1.ts.net:8443']) assert.equal(site({ host }), true, host);
for (const host of ['evil.example:7400', 'evil.example', '127.0.0.1.evil.example', 'ts.net.evil.example', '', undefined]) assert.equal(site({ host }), false, String(host));
assert.equal(site({ host: 'devbox.lan:7400' }), false, 'other names need opting in');
assert.equal(site({ host: 'devbox.lan:7400' }, ['devbox.lan']), true, 'BATON_ALLOWED_HOSTS / BATON_HOST');
assert.equal(site({ host: '127.0.0.1:7400', origin: 'http://127.0.0.1:7400' }), true, 'same origin');
assert.equal(site({ host: '127.0.0.1:7400', origin: 'http://localhost:7400' }), false, 'another origin, even a local one');
assert.equal(site({ host: '127.0.0.1:7400', origin: 'https://evil.example' }), false);
assert.equal(site({ host: '127.0.0.1:7400', origin: 'null' }), false, 'sandboxed frames and files');
assert.equal(site({ host: '127.0.0.1:7400', origin: 'https://me.tail1.ts.net:8443', 'tailscale-user-login': 'x@y' }), true, 'through Tailscale serve');
assert.equal(site({ host: '127.0.0.1:7400', origin: 'https://me.tail1.ts.net:8443' }), false, 'a tailnet origin only through the proxy');
assert.equal(site({ host: '127.0.0.1:7400', origin: 'http://me.tail1.ts.net', 'tailscale-user-login': 'x@y' }), false, 'a tailnet origin must be https');
const call = (method, type) => jsonOrReadOnly({ method, headers: type ? { 'content-type': type } : {} });
assert.equal(call('GET'), true);
assert.equal(call('HEAD'), true);
for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
  assert.equal(call(method, 'application/json'), true, method);
  assert.equal(call(method, 'Application/JSON; charset=utf-8'), true, method);
  for (const type of [undefined, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonp']) assert.equal(call(method, type), false, `${method} ${type}`);
}
console.log('Access checks passed');
