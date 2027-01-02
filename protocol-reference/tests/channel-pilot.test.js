'use strict';
// Real-channel pilot harness tests. A local HTTP sink stands in for
// the channel transport so the contract is exercised over real TCP;
// this is NOT the real-service pilot and does not close the residual.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { sendViaChannel } = require('../src/channel-pilot.js');

const entry = { upstreamId: 'msg-1', to: 'x@example.com',
  bodyDigest: 'b', authorizationId: 'auth-1' };

test('confirmed with matching upstreamId -> CONFIRMED', async () => {
  const r = await sendViaChannel(entry,
    async req => ({ confirmed: true, upstreamId: req.upstreamId }));
  assert.equal(r.state, 'CONFIRMED');
});

test('confirmation for a different message -> UNKNOWN, never CONFIRMED', async () => {
  const r = await sendViaChannel(entry,
    async () => ({ confirmed: true, upstreamId: 'someone-else' }));
  assert.equal(r.state, 'UNKNOWN');
  assert.equal(r.code, 'WAL-ERR-CH-002');
});

test('explicit rejection -> FAILED; vague success -> UNKNOWN', async () => {
  assert.equal((await sendViaChannel(entry,
    async () => ({ rejected: true }))).state, 'FAILED');
  assert.equal((await sendViaChannel(entry,
    async () => ({ ok: true }))).state, 'UNKNOWN');
});

test('timeout after send began -> UNKNOWN, not retryable FAILED', async () => {
  const r = await sendViaChannel(entry,
    () => new Promise(() => {}), 50);
  assert.equal(r.state, 'UNKNOWN');
  assert.equal(r.code, 'WAL-ERR-CH-TIMEOUT');
});

test('over real TCP to a local sink: idempotency key reaches channel', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const parsed = JSON.parse(body);
      seen.push(parsed.upstreamId);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ confirmed: true,
        upstreamId: parsed.upstreamId }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const transport = req => fetch(`http://127.0.0.1:${port}/send`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(req),
    }).then(r => r.json());
    const r = await sendViaChannel(entry, transport);
    assert.equal(r.state, 'CONFIRMED');
    assert.deepEqual(seen, ['msg-1']);
  } finally { server.close(); }
});
