'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
test('R28 anchor external head required', () => {
  const A = require('../src/anchor.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-'));
  const f = path.join(dir, 'a.log');
  A.anchorAppend(f, 'a'.repeat(64));
  assert.strictEqual(A.anchorVerifyExternal(f).ok, false);
  assert.strictEqual(A.anchorVerifyExternal(f,
    A.anchorVerify(f).head).ok, true);
});
test('R28 outbox forged CONFIRMED not trusted: UNKNOWN, never resend (F2)', async () => {
  const O = require('../src/outbox.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-'));
  const f = path.join(dir, 'o.log');
  fs.writeFileSync(f, JSON.stringify({ upstreamId: 'u1',
    state: 'CONFIRMED', to: 'x' }) + '\n');
  let sent = 0;
  const r = await O.consumeOutbox(f, () => { sent++; return { sent: true }; }, 'k');
  assert.strictEqual(sent, 0);
  assert.strictEqual(r[0].state, 'UNKNOWN');
});
test('R28 anchor corrupt line structured', () => {
  const A = require('../src/anchor.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-'));
  const f = path.join(dir, 'a.log');
  fs.writeFileSync(f, 'not json\n');
  assert.strictEqual(A.anchorVerify(f).ok, false);
});
test('R30 outbox HMAC tag forged without key fails: UNKNOWN, never resend (F2)', async () => {
  const O = require('../src/outbox.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-'));
  const f = path.join(dir, 'o.log');
  fs.writeFileSync(f, JSON.stringify({ upstreamId: 'u2',
    state: 'CONFIRMED', to: 'x', stateTag: 'deadbeef' }) + '\n');
  let sent = 0;
  const r = await O.consumeOutbox(f, () => { sent++; return { sent: true }; }, 'secret');
  assert.strictEqual(sent, 0);
  assert.strictEqual(r[0].state, 'UNKNOWN');
});
test('R31 auditFailed flag present in gate source', () => {
  const src = fs.readFileSync(require('node:path').join(__dirname,
    '../src/gate-server.js'), 'utf8');
  assert.ok(src.includes('auditFailed'));
});
