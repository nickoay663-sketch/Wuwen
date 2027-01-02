// One rule: every non-ok outcome leaves exactly one audit entry and a
// verifiable signed receipt. Add a case here for every new code.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const W = require('../src/wal.js');
const X = require('../src/extensions.js');

const kp = () => {
  const k = crypto.generateKeyPairSync('ed25519');
  const raw = k.publicKey.export({ type: 'spki', format: 'der' })
    .subarray(-32).toString('hex');
  return { ...k, raw, id: W.keyIdFromRaw(Buffer.from(raw, 'hex')) };
};
const gov = kp(), ver = kp(), rk = kp(), d = 'a'.repeat(64);
const registry = {
  [gov.id]: { rawPubHex: gov.raw, purpose: 'GOVERNANCE' },
  [ver.id]: { rawPubHex: ver.raw, purpose: 'VERIFICATION' } };
const dig = a => W.digestRecord('WAL-ACTION-DESCRIPTOR', a);
const SEND = { type: 'SEND_MESSAGE', params: { to: 'alice', bodyDigest: d } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wal-exit-'));

// o: { scope, approved, action, auth(a), claim(c), req(r) }
function build(o = {}) {
  const action = o.action || SEND, approved = o.approved || action;
  const safeDig = a => { try { return dig(a); } catch { return d; } };
  const auth = { authorizationId: 'auth-1', issuerId: 'gov',
    subjectId: 's-1', rootAnchorRef: d, governanceDomain: 'd-1',
    purpose: 'EXECUTION', governanceEpoch: 1, validFrom: 1, validUntil: 9,
    authorityScope: [o.scope || approved.type], constraints: [],
    policyDigest: d, dependencyDigest: d, authorizationEvidence: [d],
    revocationStatus: 'ACTIVE', issuerKeyId: gov.id,
    actionDigest: safeDig(approved) };
  if (o.noDigest) delete auth.actionDigest;
  auth.signature = W.signRecord('WAL-GOV-AUTHORIZATION', auth, gov.privateKey);
  if (o.auth) o.auth(auth);
  const claim = { claimId: 'c1', speakerId: 'ai', statementDigest: d,
    claimKind: 'FACT', correspondentRef: 'r', validUntil: 50,
    governanceDomain: 'd-1' };
  const ev = { authorizationId: 'auth-1', actionDigest: safeDig(action),
    verifierKeyId: ver.id };
  claim.evidence = { ...ev, signature: W.signRecord(
    'WAL-EXPRESSION-EVIDENCE', { ...claim, ...ev }, ver.privateKey) };
  if (o.claim) o.claim(claim);
  const req = { auth, action, basisClaim: claim, ctx: {
    subjectId: 's-1', actionId: 'act-1', scope: [...auth.authorityScope],
    purpose: 'EXECUTION', domain: 'd-1', epoch: 1,
    revocationKnown: true, dependenciesValid: true } };
  if (o.req) o.req(req);
  return req;
}
const sign = r => crypto.sign(null, Buffer.from(JSON.stringify(r)),
  rk.privateKey).toString('hex');
function checkSigned(out) {
  const { receiptSignature, ...body } = out;
  assert.ok(receiptSignature, 'unsigned');
  assert.ok(crypto.verify(null, Buffer.from(JSON.stringify(body)),
    rk.publicKey, Buffer.from(receiptSignature, 'hex')), 'bad signature');
}
function gate(extra = {}) {
  return new X.ExpressionGate({ seqOf: () => 5, maxClaimWindow: 100,
    ledger: new X.ConsumptionLedger(path.join(tmp(), 'l')),
    keyRegistry: registry, requireAuthSignature: true, signReceipt: sign,
    executors: { SEND_MESSAGE: () => 'queued', RECORD: () => 'ok' },
    ...extra });
}
async function expectOne(g, req, code) {
  const log = [];
  const out = await g.commit({ ...req, onAudit: e => log.push(e) });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.code, code);
  assert.strictEqual(log.length, 1, JSON.stringify(log));
  assert.strictEqual(log[0].code, code);
  checkSigned(out);
  return { out, entry: log[0] };
}

const CASES = [
  ['WAL-ERR-EXP-107', { req: r => delete r.auth.authorizationId }],
  ['WAL-ERR-EXP-107', { req: r => delete r.action }],
  ['WAL-ERR-EXP-107', { req: r => delete r.ctx }],
  ['WAL-ERR-EXP-107', { req: r => { r.ctx = 'x'; } }],
  ['WAL-ERR-EXP-107', { req: r => { r.ctx = 1; } }],
  ['WAL-ERR-GOV-101', { auth: a => delete a.rootAnchorRef }],
  ['WAL-ERR-KEY-104', { auth: a => { a.issuerKeyId = d; } }],
  ['WAL-ERR-FMT-005', { auth: a => { a.signature = '0'.repeat(128); } }],
  ['WAL-ERR-FMT-001', { action: { type: 'SEND_MESSAGE', params: { n: 1.5 } } }],
  ['WAL-ERR-GOV-119', { scope: 'RECORD' }],
  ['WAL-ERR-GOV-121', { noDigest: true }],
  ['WAL-ERR-GOV-120', { approved: { type: 'SEND_MESSAGE', params: {} } }],
  ['WAL-ERR-EXP-101', { req: r => delete r.basisClaim }],
  ['WAL-ERR-EXP-102', { claim: c => { c.claimKind = 'X'; } }],
  ['WAL-ERR-EXP-103', { claim: c => { c.evidence.signature = '00'; } }],
  ['WAL-ERR-EXP-105', { action: { type: 'EXECUTE', params: {} } }],
  ['WAL-ERR-FMT-002', { req: r => { r.ctx = {}; } }],
  ['WAL-ERR-GEN-001', { req: r => { r.self = r; } }], // circular: snapshot throws; ctx.scope is gate-derived now
];
CASES.forEach(([code, o], i) => test(`EXIT ${i} ${code}`, async () => {
  await expectOne(gate(), build(o), code);
}));

test('EXIT GOV-117 replay keeps identity', async () => {
  const g = gate(), req = build();
  assert.strictEqual((await g.commit(req)).ok, true);
  const { entry } = await expectOne(g, req, 'WAL-ERR-GOV-117');
  assert.strictEqual(entry.authorizationId, 'auth-1');
  assert.ok(entry.actionDigest);
});
test('EXIT GOV-118 idempotent replay after epoch revocation', async () => {
  const g = gate(), req = { ...build(), idempotencyKey: 'k' };
  assert.strictEqual((await g.commit(req)).ok, true);
  g.revokeEpoch();
  await expectOne(g, req, 'WAL-ERR-GOV-118');
});
test('EXIT sequence source failure', async () => {
  const g = gate({ seqOf: () => { throw Object.assign(new Error('seq'),
    { verdict: 'UNKNOWN', code: 'WAL-ERR-EXP-108' }); } });
  await expectOne(g, build(), 'WAL-ERR-EXP-108');
});
for (const [name, fn] of [['sync', () => { throw new Error('boom'); }],
  ['async', async () => { throw new Error('boom'); }]]) {
  test(`EXIT ${name} executor failure is FAILED, not REJECTED`, async () => {
    const g = gate({ executors: { SEND_MESSAGE: fn } });
    const { out, entry } = await expectOne(g, build(), 'WAL-ERR-GEN-001');
    assert.strictEqual(out.executionStarted, true);
    assert.strictEqual(entry.type, 'COMMIT_FAILED');
  });
}
test('EXIT identity is only claimed until signature verifies', async () => {
  const { entry } = await expectOne(gate(), build({ auth: a => {
    a.authorizationId = 'someone-else'; } }), 'WAL-ERR-FMT-005');
  assert.strictEqual(entry.authVerified, false);
  assert.strictEqual(entry.claimedAuthorizationId, 'someone-else');
  assert.strictEqual(entry.authorizationId, undefined);
});
test('EXIT gate-server audits and signs input that never reaches commit', () => {
  const dir = tmp(), f = n => path.join(dir, n);
  fs.writeFileSync(f('seq'), '{"seq":5}');
  fs.writeFileSync(f('key'), rk.privateKey.export(
    { type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  for (const [line, code] of [['not json', 'WAL-ERR-GEN-001'],
    ['null', 'WAL-ERR-GEN-001'], ['{"op":"x"}', 'WAL-ERR-EXP-106']]) {
    fs.rmSync(f('audit'), { force: true });
    const r = cp.spawnSync('node',
      [path.join(__dirname, '..', 'src', 'gate-server.js')], {
        input: line + '\n', encoding: 'utf8', env: { ...process.env,
          WAL_GATE_CONFIG: JSON.stringify({ ledgerFile: f('l'),
            seqFile: f('seq'), maxClaimWindow: 100, auditFile: f('audit'),
            gatePrivateKeyFile: f('key'), keyRegistry: registry }) } });
    const out = JSON.parse(r.stdout);
    assert.strictEqual(out.code, code);
    checkSigned(out);
    assert.strictEqual(
      fs.readFileSync(f('audit'), 'utf8').trim().split('\n').length, 1);
  }
});
