'use strict';
// Gate + lock-service wiring (2027-01-02). Two gate processes share
// one lock service; same authorization raced concurrently must not
// commit twice. Lock service unreachable => UNKNOWN, fail closed.
// Boundary: same physical machine, localhost; residual not closed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'),
  path = require('node:path'), cp = require('node:child_process'),
  crypto = require('node:crypto');
const W = require('../src/wal.js');
const { LockService } = require('../src/lock-service.js');

const kp = () => {
  const k = crypto.generateKeyPairSync('ed25519');
  const raw = k.publicKey.export({ type: 'spki', format: 'der' })
    .subarray(-32).toString('hex');
  return { ...k, raw, id: W.keyIdFromRaw(Buffer.from(raw, 'hex')) };
};
const gov = kp(), ver = kp(), d = 'a'.repeat(64);
const registry = {
  [gov.id]: { rawPubHex: gov.raw, purpose: 'GOVERNANCE' },
  [ver.id]: { rawPubHex: ver.raw, purpose: 'VERIFICATION' } };

function validRequest() {
  const action = { type: 'RECORD', params: { note: 'x' } };
  const auth = { authorizationId: 'auth-1', issuerId: 'gov',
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
  const ev = { authorizationId: 'auth-1',
    actionDigest: auth.actionDigest, verifierKeyId: ver.id };
  claim.evidence = { ...ev, signature: W.signRecord(
    'WAL-EXPRESSION-EVIDENCE', { ...claim, ...ev }, ver.privateKey) };
  return { auth, action, basisClaim: claim, ctx: {
    subjectId: 's-1', actionId: 'act-1', scope: ['RECORD'],
    purpose: 'EXECUTION', domain: 'd-1', epoch: 1,
    revocationKnown: true, dependenciesValid: true } };
}

function runGate(lock, request) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-gl-'));
    fs.writeFileSync(path.join(dir, 'seq'), JSON.stringify({ seq: 5 }));
    const config = { ledgerFile: path.join(dir, 'l'),
      seqFile: path.join(dir, 'seq'), maxClaimWindow: 100,
      keyRegistry: registry, auditFile: path.join(dir, 'audit.log'),
      lock };
    const child = cp.spawn('node',
      [path.join(__dirname, '..', 'src', 'gate-server.js')],
      { env: { ...process.env,
        WAL_GATE_CONFIG: JSON.stringify(config) } });
    let out = '';
    child.stdout.on('data', x => out += x);
    child.on('error', reject);
    child.stdin.end(JSON.stringify({ op: 'commit', request }) + '\n');
    child.on('close', () => {
      try { resolve(JSON.parse(out.trim().split('\n')[0])); }
      catch (e) { reject(new Error('bad gate output: ' + out)); }
    });
  });
}

test('two gates race same authorization via lock: at most one commits',
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-gl-svc-'));
    const svc = new LockService(path.join(dir, 'counter'),
      { 'gate-A': 'sa', 'gate-B': 'sb' });
    const port = await svc.listen();
    try {
      const req = validRequest();
      const [a, b] = await Promise.all([
        runGate({ port, clientId: 'gate-A', secret: 'sa' }, req),
        runGate({ port, clientId: 'gate-B', secret: 'sb' }, req)]);
      const oks = [a, b].filter(r => r.ok);
      assert.ok(oks.length <= 1, JSON.stringify([a, b]));
      const loser = [a, b].find(r => !r.ok);
      assert.ok(loser, 'one gate must not commit');
    } finally { await svc.close(); }
  });

test('lock service unreachable: UNKNOWN fail closed, no commit',
  async () => {
    const out = await runGate(
      { port: 1, clientId: 'gate-A', secret: 'sa' }, validRequest());
    assert.equal(out.ok, false);
    assert.equal(out.verdict, 'UNKNOWN');
    assert.equal(out.code, 'WAL-ERR-LOCK-002');
  });
