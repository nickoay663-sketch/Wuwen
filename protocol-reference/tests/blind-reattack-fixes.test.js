'use strict';
// Regression tests for blind re-attack findings F1-F10 (2027-01-02,
// baseline dee69dd). Each test names the finding it pins.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'),
  path = require('node:path'), crypto = require('node:crypto');
const W = require('../src/wal.js');
const X = require('../src/extensions.js');
const O = require('../src/outbox.js');
const { LockService, rpc, signRequest } = require('../src/lock-service.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wal-blind-'));
const kp = () => {
  const k = crypto.generateKeyPairSync('ed25519');
  const raw = k.publicKey.export({ type: 'spki', format: 'der' })
    .subarray(-32).toString('hex');
  return { ...k, raw, id: W.keyIdFromRaw(Buffer.from(raw, 'hex')) };
};

test('F1b async transport awaited once, not resent every consume', async () => {
  const f = path.join(tmp(), 'o.log');
  fs.writeFileSync(f, JSON.stringify({ upstreamId: 'u1' }) + '\n');
  let sent = 0;
  const send = async e => { sent++; return { confirmed: true, upstreamId: e.upstreamId }; };
  assert.equal((await O.consumeOutbox(f, send, 'k'))[0].state, 'CONFIRMED');
  assert.equal((await O.consumeOutbox(f, send, 'k'))[0].state, 'CONFIRMED');
  assert.equal(sent, 1);
});

test('F3 entry appended during consume is merged, not lost', async () => {
  const f = path.join(tmp(), 'o.log');
  fs.writeFileSync(f, JSON.stringify({ upstreamId: 'u1' }) + '\n');
  await O.consumeOutbox(f, e => {
    fs.appendFileSync(f, JSON.stringify({ upstreamId: 'u2' }) + '\n');
    return { confirmed: true, upstreamId: e.upstreamId };
  }, 'k');
  const ids = fs.readFileSync(f, 'utf8').trim().split('\n')
    .map(l => JSON.parse(l).upstreamId);
  assert.ok(ids.includes('u2'), 'appended entry lost: ' + ids);
});

test('F4 nonce replay rejected after lock-service restart', async () => {
  const counter = path.join(tmp(), 'counter');
  const secrets = { 'node-A': 'sa' };
  let svc = new LockService(counter, secrets);
  let port = await svc.listen();
  const req = { op: 'acquire', name: 'x', clientId: 'node-A',
    leaseMs: 5000, nonce: 'fixed-nonce', ts: Date.now() };
  req.auth = signRequest('sa', req);
  assert.equal((await rpc(port, req)).ok, true);
  await svc.close();
  svc = new LockService(counter, secrets);
  port = await svc.listen();
  try {
    const replay = await rpc(port, req);
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'UNAUTHENTICATED');
  } finally { await svc.close(); }
});

test('F10 GovernorAssumptionRecord verifies with registered key', () => {
  const gov = kp();
  const registry = { [gov.id]: { rawPubHex: gov.raw,
    purpose: 'GOVERNANCE' } };
  const d = 'a'.repeat(64);
  const rec = { claimDigest: d, actionDigest: d, reasonDigest: d,
    validUntil: 50, issuerKeyId: gov.id };
  rec.signature = W.signRecord('WAL-GOVERNOR-ASSUMPTION', rec,
    gov.privateKey);
  const out = W.verifySignedRecord('GovernorAssumptionRecord', rec,
    gov.raw, undefined, registry);
  assert.ok(out);
});

test('F9 audit hook throwing: rejection unsigned + auditFailed', async () => {
  const gov = kp(), ver = kp(), d = 'a'.repeat(64);
  const registry = {
    [gov.id]: { rawPubHex: gov.raw, purpose: 'GOVERNANCE' },
    [ver.id]: { rawPubHex: ver.raw, purpose: 'VERIFICATION' } };
  const gate = new X.ExpressionGate({ seqOf: () => 5,
    maxClaimWindow: 100,
    ledger: new X.ConsumptionLedger(path.join(tmp(), 'l')),
    keyRegistry: registry, requireAuthSignature: true,
    signReceipt: r => crypto.sign(null,
      Buffer.from(JSON.stringify(r)), gov.privateKey).toString('hex'),
    executors: { RECORD: () => 'ok' } });
  const out = await gate.commit({ auth: {}, action: {}, ctx: {},
    onAudit: () => { throw new Error('disk full'); } });
  assert.equal(out.ok, false);
  assert.equal(out.auditFailed, true);
  assert.equal(out.receiptSignature, undefined);
});

test('F7 revokeEpoch: prior-epoch authorization no longer passes', async () => {
  const gov = kp(), ver = kp(), d = 'a'.repeat(64);
  const registry = {
    [gov.id]: { rawPubHex: gov.raw, purpose: 'GOVERNANCE' },
    [ver.id]: { rawPubHex: ver.raw, purpose: 'VERIFICATION' } };
  const gate = new X.ExpressionGate({ seqOf: () => 5,
    maxClaimWindow: 100,
    ledger: new X.ConsumptionLedger(path.join(tmp(), 'l')),
    keyRegistry: registry, requireAuthSignature: true,
    executors: { RECORD: () => 'ok' } });
  const action = { type: 'RECORD', params: {} };
  const auth = { authorizationId: 'a1', issuerId: 'gov',
    subjectId: 's-1', rootAnchorRef: d, governanceDomain: 'd-1',
    purpose: 'EXECUTION', governanceEpoch: 1, validFrom: 1,
    validUntil: 9, authorityScope: ['RECORD'], constraints: [],
    policyDigest: d, dependencyDigest: d, authorizationEvidence: [d],
    revocationStatus: 'ACTIVE', issuerKeyId: gov.id,
    actionDigest: W.digestRecord('WAL-ACTION-DESCRIPTOR', action) };
  auth.signature = W.signRecord('WAL-GOV-AUTHORIZATION', auth,
    gov.privateKey);
  gate.revokeEpoch();
  const out = await gate.commit({ auth, action, basisClaim: {},
    ctx: { subjectId: 's-1', actionId: 'x', scope: ['RECORD'],
      purpose: 'EXECUTION', domain: 'd-1', epoch: 1,
      revocationKnown: true, dependenciesValid: true } });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'WAL-ERR-GOV-118');
});

test('GAP ctx authority fields gate-derived, caller forgery ignored', async () => {
  const gov = kp(), ver = kp(), d = 'a'.repeat(64);
  const registry = {
    [gov.id]: { rawPubHex: gov.raw, purpose: 'GOVERNANCE' },
    [ver.id]: { rawPubHex: ver.raw, purpose: 'VERIFICATION' } };
  const gate = new X.ExpressionGate({ seqOf: () => 5,
    maxClaimWindow: 100,
    ledger: new X.ConsumptionLedger(path.join(tmp(), 'l')),
    keyRegistry: registry, requireAuthSignature: true,
    executors: { RECORD: () => 'ok' } });
  const action = { type: 'RECORD', params: {} };
  const auth = { authorizationId: 'a1', issuerId: 'gov',
    subjectId: 's-1', rootAnchorRef: d, governanceDomain: 'd-1',
    purpose: 'EXECUTION', governanceEpoch: 1, validFrom: 1,
    validUntil: 9, authorityScope: ['RECORD'], constraints: [],
    policyDigest: d, dependencyDigest: d, authorizationEvidence: [d],
    revocationStatus: 'ACTIVE', issuerKeyId: gov.id,
    actionDigest: W.digestRecord('WAL-ACTION-DESCRIPTOR', action) };
  auth.signature = W.signRecord('WAL-GOV-AUTHORIZATION', auth,
    gov.privateKey);
  const claim = { claimId: 'c1', speakerId: 'ai', statementDigest: d,
    claimKind: 'FACT', correspondentRef: 'r', validUntil: 50,
    governanceDomain: 'd-1' };
  const ev = { authorizationId: 'a1', actionDigest: auth.actionDigest,
    verifierKeyId: ver.id };
  claim.evidence = { ...ev, signature: W.signRecord(
    'WAL-EXPRESSION-EVIDENCE', { ...claim, ...ev }, ver.privateKey) };
  // Caller forges every ctx authority field; gate must derive its own
  // from the signed authorization and still commit exactly once.
  const out = await gate.commit({ auth, action, basisClaim: claim,
    ctx: { subjectId: 'mallory', actionId: 'x', scope: ['SEND_MESSAGE'],
      purpose: 'HACK', domain: 'evil', epoch: 99,
      revocationKnown: false, dependenciesValid: true } });
  assert.equal(out.ok, true, JSON.stringify(out));
});

test('GAP lock counter deleted while state remains: refuse to start', async () => {
  const counter = path.join(tmp(), 'counter');
  const svc = new LockService(counter, { 'node-A': 'sa' });
  const port = await svc.listen();
  const req = { op: 'acquire', name: 'x', clientId: 'node-A',
    leaseMs: 5000, nonce: 'n1', ts: Date.now() };
  req.auth = signRequest('sa', req);
  assert.equal((await rpc(port, req)).ok, true);
  await svc.close();
  fs.unlinkSync(counter);
  assert.throws(() => new LockService(counter, { 'node-A': 'sa' }),
    /refusing to start/);
});

test('DS-Inv1 commitProtectedAction rejects actionDigest mismatch', () => {
  const auth = { authorizationId: 'a1', subjectId: 's',
    governanceDomain: 'd', purpose: 'EXECUTION', governanceEpoch: 1,
    revocationStatus: 'ACTIVE', validFrom: 1, validUntil: 99,
    authorityScope: ['RECORD'], actionDigest: '0'.repeat(64) };
  const ctx = { subjectId: 's', domain: 'd', purpose: 'EXECUTION',
    epoch: 1, seq: 5, revocationKnown: true, dependenciesValid: true,
    scope: ['RECORD'], actionId: 'act1',
    basisClaimDigest: '1'.repeat(64), actionDigest: '2'.repeat(64) };
  const ledger = new X.ConsumptionLedger(
    path.join(tmp(), 'l'));
  let ran = false;
  const r = X.commitProtectedAction({ auth, ctx, ledger,
    execute: () => { ran = true; return { ran: true }; } });
  assert.equal(r.ok, false);
  assert.equal(ran, false);
});

test('DS-Inv6 async audit rejection: unsigned + auditFailed', async () => {
  const gov = kp(), ver = kp();
  const registry = {
    [gov.id]: { rawPubHex: gov.raw, purpose: 'GOVERNANCE' },
    [ver.id]: { rawPubHex: ver.raw, purpose: 'VERIFICATION' } };
  const gate = new X.ExpressionGate({ seqOf: () => 5,
    maxClaimWindow: 100,
    ledger: new X.ConsumptionLedger(path.join(tmp(), 'l')),
    keyRegistry: registry, requireAuthSignature: true,
    signReceipt: () => 'SIG', executors: { RECORD: () => 'ok' } });
  const out = await gate.commit({ auth: {}, action: {}, ctx: {},
    onAudit: async () => { throw new Error('audit down'); } });
  assert.equal(out.ok, false);
  assert.equal(out.auditFailed, true);
  assert.equal(out.receiptSignature, undefined);
});

test('DS-Inv7 confirmation without matching echo is UNKNOWN', async () => {
  const f = path.join(tmp(), 'o.log');
  fs.writeFileSync(f, JSON.stringify({ upstreamId: 'u1' }) + '\n');
  const r = await O.consumeOutbox(f,
    async () => ({ confirmed: true }), 'k');
  assert.equal(r[0].state, 'UNKNOWN');
});

test('DS-Inv4 ConsumptionLedger(null) refused without explicit inMemory', () => {
  assert.throws(() => new X.ConsumptionLedger(null));
  assert.ok(new X.ConsumptionLedger(null, { inMemory: true }));
});
