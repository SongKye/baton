import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import { mock } from 'node:test';
import { selfIsolate } from './lib-test-home.mjs';

selfIsolate(import.meta.url);

const { addPushSub } = await import('../server/store.js');
const { notify, vapidPublicKey } = await import('../server/push.js');

addPushSub({
  endpoint: 'https://push.example.test/subscription',
  keys: {
    p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  },
});

// Exercise VAPID and encryption with the real library while keeping the test offline.
const request = mock.method(https, 'request', (_options, onResponse) => {
  const outgoing = new PassThrough();
  outgoing.on('finish', () => {
    const response = new PassThrough();
    response.statusCode = 201;
    response.headers = {};
    onResponse(response);
    response.end();
  });
  return outgoing;
});

try {
  await notify({ kind: 'test', title: 'Push test', body: 'Sent offline', url: '/#/' });
  assert.equal(request.mock.callCount(), 1);
  const [options] = request.mock.calls[0].arguments;
  assert.equal(options.hostname, 'push.example.test');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['Content-Encoding'], 'aes128gcm');
  assert.ok(options.headers['Content-Length'] > 0);
  assert.ok(options.headers.Authorization.endsWith(`k=${vapidPublicKey}`));
} finally {
  request.mock.restore();
}

console.log('PASS: web push sends an encrypted request signed with the Baton VAPID key');
