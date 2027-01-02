'use strict';
// Cross-machine lock prototype tests (priority item 4, 2027-01-02).
// Two simulated nodes share no disk for lock state; they only talk to
// the lock service over TCP. Boundary: still one physical machine,
// localhost. This does NOT close the cross-machine residual.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'),
  path = require('node:path');
const { LockService, GuardedStore, rpc, signRequest } = require('../src/lock-service.js');
const SECRETS = { 'node-A': 'secret-a', 'node-B': 'secret-b' };
let nonceSeq = 0;
function signed(req) { req.nonce = 'n' + (++nonceSeq); req.ts = Date.now();
  req.auth = signRequest(SECRETS[req.clientId], req); return req; }

const sleep = ms => new Promise(r => setTimeout(r, ms));
function tmpCounter() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-xlock-'));
  return path.join(dir, 'token-counter');
}
const acquire = (port, clientId, leaseMs = 5000) =>
  rpc(port, signed({ op: 'acquire', name: 'wal-action', clientId, leaseMs }));

test('two nodes race: exactly one grant, loser is told LOCK_HELD', async () => {
  const svc = new LockService(tmpCounter(), SECRETS);
  const port = await svc.listen();
  try {
    const [a, b] = await Promise.all([
      acquire(port, 'node-A'), acquire(port, 'node-B')]);
    const grants = [a, b].filter(r => r.ok);
    assert.equal(grants.length, 1);
    assert.equal([a, b].find(r => !r.ok).code, 'LOCK_HELD');
  } finally { await svc.close(); }
});

test('stale holder after lease expiry cannot write: fencing token rejects it', async () => {
  const svc = new LockService(tmpCounter(), SECRETS);
  const port = await svc.listen();
  const store = new GuardedStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(),'wal-xlock-')),'store.json'));
  try {
    const a = await acquire(port, 'node-A', 60); // short lease, then stalls
    assert.equal(a.ok, true);
    await sleep(120); // A's lease expires while A is "paused"
    const b = await acquire(port, 'node-B');
    assert.equal(b.ok, true);
    assert.ok(b.token > a.token, 'token must increase');
    assert.equal(store.write(b.token, 'B executes').ok, true);
    // A wakes up believing it still holds the lock and tries to write.
    const stale = store.write(a.token, 'A executes late');
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE_FENCING_TOKEN');
    assert.equal(store.writes.length, 1);
    assert.equal(store.writes[0].value, 'B executes');
  } finally { await svc.close(); }
});

test('fencing token never repeats across lock-service restart', async () => {
  const counter = tmpCounter();
  let svc = new LockService(counter, SECRETS);
  let port = await svc.listen();
  const a = await acquire(port, 'node-A');
  await svc.close();
  svc = new LockService(counter, SECRETS); // restart, same persisted counter
  port = await svc.listen();
  try {
    // F5: unexpired lease survives restart; B must not get the lock.
    const held = await acquire(port, 'node-B');
    assert.equal(held.ok, false);
    assert.equal(held.code, 'LOCK_HELD');
    const rel = await rpc(port, signed({ op: 'release',
      name: 'wal-action', clientId: 'node-A', token: a.token }));
    assert.equal(rel.ok, true);
    const b = await acquire(port, 'node-B');
    assert.ok(b.token > a.token, 'restart must not reissue old token');
  } finally { await svc.close(); }
});

test('lock service unreachable: client fails closed as UNKNOWN', async () => {
  const svc = new LockService(tmpCounter(), SECRETS);
  const port = await svc.listen();
  await svc.close(); // service gone: partition / crash
  await assert.rejects(acquire(port, 'node-A'), e =>
    e.code === 'WAL-ERR-LOCK-UNKNOWN' && e.verdict === 'UNKNOWN');
});

test('only the holder can release; a stranger release does nothing', async () => {
  const svc = new LockService(tmpCounter(), SECRETS);
  const port = await svc.listen();
  try {
    const a = await acquire(port, 'node-A');
    const bad = await rpc(port,
      signed({ op: 'release', clientId: 'node-B', token: a.token }));
    assert.equal(bad.ok, false);
    const still = await acquire(port, 'node-B');
    assert.equal(still.ok, false); // A still holds it
    const good = await rpc(port,
      signed({ op: 'release', clientId: 'node-A', token: a.token }));
    assert.equal(good.ok, true);
    const b = await acquire(port, 'node-B');
    assert.equal(b.ok, true);
    assert.ok(b.token > a.token);
  } finally { await svc.close(); }
});

test('regression: store restart does not forget maxToken (self-attack A1)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-xlock-'));
  const state = path.join(dir, 'store-state.json');
  const s1 = new GuardedStore(state);
  assert.equal(s1.write(5, 'B executes', 'w-b').ok, true);
  const s2 = new GuardedStore(state); // restart
  const stale = s2.write(3, 'A stale executes', 'w-a');
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'STALE_FENCING_TOKEN');
});

test('regression: corrupt counter fails closed, never reissues tokens (A2)', () => {
  const counter = tmpCounter();
  fs.writeFileSync(counter, '');
  assert.throws(() => new LockService(counter, SECRETS),
    e => e.code === 'WAL-ERR-LOCK-COUNTER-CORRUPT' && e.verdict === 'UNKNOWN');
});

test('regression: same writeId replay rejected, incl. after restart (A3)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-xlock-'));
  const state = path.join(dir, 'store-state.json');
  const s1 = new GuardedStore(state);
  assert.equal(s1.write(7, 'send', 'msg-1').ok, true);
  assert.equal(s1.write(7, 'send again', 'msg-1').code, 'DUPLICATE_WRITE');
  const s2 = new GuardedStore(state);
  assert.equal(s2.write(7, 'send again', 'msg-1').code, 'DUPLICATE_WRITE');
});

test('unauthenticated requests rejected: no signature, wrong secret, replayed nonce (A4)', async () => {
  const svc = new LockService(tmpCounter(), SECRETS);
  const port = await svc.listen();
  try {
    const unsigned = await rpc(port,
      { op: 'acquire', name: 'wal-action', clientId: 'node-A', leaseMs: 5000 });
    assert.equal(unsigned.ok, false);
    assert.equal(unsigned.code, 'UNAUTHENTICATED');
    const forged = { op: 'acquire', name: 'wal-action', clientId: 'node-A',
      leaseMs: 5000, nonce: 'forged-1', ts: Date.now() };
    forged.auth = signRequest('wrong-secret', forged);
    assert.equal((await rpc(port, forged)).code, 'UNAUTHENTICATED');
    const good = signed({ op: 'acquire', name: 'wal-action',
      clientId: 'node-A', leaseMs: 5000 });
    assert.equal((await rpc(port, good)).ok, true);
    // Exact replay of the signed request: nonce already seen.
    assert.equal((await rpc(port, good)).code, 'UNAUTHENTICATED');
    // A stranger cannot release A's lock even knowing the token,
    // because release must be signed as A.
    const steal = { op: 'release', clientId: 'node-A', token: 1,
      nonce: 'steal-1', ts: Date.now() };
    steal.auth = signRequest(SECRETS['node-B'], steal);
    assert.equal((await rpc(port, steal)).code, 'UNAUTHENTICATED');
  } finally { await svc.close(); }
});
