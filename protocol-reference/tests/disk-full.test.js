'use strict';
// Disk-full dynamic injection (freeze checklist item, 2027-01-02).
// auditFile=/dev/full makes every audit write fail with ENOSPC.
// Required behavior: outcome is marked auditFailed + receiptUnsigned
// and carries no receipt signature — a signed receipt must never
// claim an audit trail that does not exist. Before this test, the
// rejection path under disk-full returned unsigned with no flag.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const W = require('../src/wal.js');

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

function runGate(auditFile, request) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-df-'));
    fs.writeFileSync(path.join(dir, 'seq'), JSON.stringify({ seq: 5 }));
    const rk = kp();
    fs.writeFileSync(path.join(dir, 'rk.pem'),
      rk.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      { mode: 0o600 });
    const config = { ledgerFile: path.join(dir, 'l'),
      seqFile: path.join(dir, 'seq'), maxClaimWindow: 100,
      keyRegistry: registry, auditFile,
      gatePrivateKeyFile: path.join(dir, 'rk.pem') };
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

test('disk-full audit: success marked auditFailed, receipt unsigned',
  async () => {
    const out = await runGate('/dev/full', validRequest());
    assert.equal(out.ok, true);
    assert.equal(out.auditFailed, true);
    assert.equal(out.receiptUnsigned, true);
    assert.equal(out.receiptSignature, undefined);
  });

test('disk-full audit: rejection marked auditFailed, receipt unsigned',
  async () => {
    const out = await runGate('/dev/full', {});
    assert.equal(out.ok, false);
    assert.equal(out.auditFailed, true);
    assert.equal(out.receiptUnsigned, true);
    assert.equal(out.receiptSignature, undefined);
  });

test('healthy audit: signed receipt, no auditFailed flag', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-df-ok-'));
  const out = await runGate(path.join(dir, 'audit.log'),
    validRequest());
  assert.equal(out.ok, true);
  assert.equal(out.auditFailed, undefined);
  assert.ok(out.receiptSignature);
});
