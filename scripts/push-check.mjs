import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import { mock } from 'node:test';
import { selfIsolate } from './lib-test-home.mjs';

selfIsolate(import.meta.url);

const { addPushSub, listPushSubs } = await import('../server/store.js');
const { notify, vapidPublicKey } = await import('../server/push.js');

const ENDPOINT = 'https://push.example.test/subscription';
function subscribe() {
  addPushSub({
    endpoint: ENDPOINT,
    keys: {
      p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  });
}

// Exercise VAPID and encryption with the real library while keeping the test offline.
// Each queued reply is an HTTP status code, or 'network' to fail the request without a response.
let replies = [];
const request = mock.method(https, 'request', (_options, onResponse) => {
  const reply = replies.shift() ?? 201;
  const outgoing = new PassThrough();
  outgoing.on('finish', () => {
    if (reply === 'network') { outgoing.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })); return; }
    const response = new PassThrough();
    response.statusCode = reply;
    response.headers = {};
    onResponse(response);
    response.end();
  });
  return outgoing;
});
const silence = (method) => mock.method(console, method, () => {});
const send = () => notify({ kind: 'test', title: 'Push test', body: 'Sent offline', url: '/#/' });

try {
  // 1. A normal send is encrypted and signed with Baton's VAPID key.
  subscribe();
  silence('log');
  await send();
  assert.equal(request.mock.callCount(), 1);
  const [options] = request.mock.calls[0].arguments;
  assert.equal(options.hostname, 'push.example.test');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['Content-Encoding'], 'aes128gcm');
  assert.ok(options.headers['Content-Length'] > 0);
  assert.ok(options.headers.Authorization.endsWith(`k=${vapidPublicKey}`));
  console.log.mock.restore();
  console.log('PASS: web push sends an encrypted request signed with the Baton VAPID key');

  // 2. An expired subscription (404/410) is removed instead of retried.
  for (const status of [404, 410]) {
    request.mock.resetCalls();
    subscribe();
    replies = [status];
    await send();
    assert.equal(request.mock.callCount(), 1);
    assert.equal(listPushSubs().length, 0, `subscription should be removed after ${status}`);
  }
  console.log('PASS: web push removes subscriptions the push service reports as gone (404/410)');

  // 3. A network error (no HTTP status) is retried, and the subscription is kept.
  request.mock.resetCalls();
  subscribe();
  replies = ['network', 'network', 201];
  const timers = mock.method(globalThis, 'setTimeout', (fn) => { queueMicrotask(fn); return 0; }); // skip retry backoff
  silence('log');
  try { await send(); } finally { timers.mock.restore(); console.log.mock.restore(); }
  assert.equal(request.mock.callCount(), 3);
  assert.equal(listPushSubs().length, 1);
  console.log('PASS: web push retries network errors and keeps the subscription');

  // 4. Other HTTP errors are logged once and the subscription is kept.
  request.mock.resetCalls();
  replies = [500];
  silence('warn');
  try { await send(); } finally { console.warn.mock.restore(); }
  assert.equal(request.mock.callCount(), 1);
  assert.equal(listPushSubs().length, 1);
  console.log('PASS: web push gives up on other HTTP errors without removing the subscription');
} finally {
  request.mock.restore();
}
