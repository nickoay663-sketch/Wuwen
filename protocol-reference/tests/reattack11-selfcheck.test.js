'use strict';
// Self-check tests for the two claims pack 11 did not actually land:
// success receipts must carry a real actionDigest, and the Python
// verifier must not default to an unbounded claim window.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const W = require('../src/wal.js');
const X = require('../src/extensions.js');

test('R11 success receipt carries actionDigest and authorizationId', () => {
  const crypto = require('node:crypto');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const rawHex = publicKey.export({ type: 'spki', format: 'der' })
    .subarray(-32).toString('hex');
  const keyId = W.keyIdFromRaw(Buffer.from(rawHex, 'hex'));
  const action = { type: 'EXECUTE', params: { target: 'x' } };
  const actionDigest = W.digestRecord('WAL-ACTION-DESCRIPTOR', action);
  const claim = { claimId: 'c-11', speakerId: 'ai-1',
    statementDigest: 'a'.repeat(64), claimKind: 'FACT',
    correspondentRef: 'user-home', validUntil: 99,
    governanceDomain: 'd-1' };
  const unsigned = { claimId: claim.claimId, speakerId: claim.speakerId,
    statementDigest: claim.statementDigest, claimKind: claim.claimKind,
    correspondentRef: claim.correspondentRef, validUntil: 99,
    governanceDomain: 'd-1', authorizationId: 'auth-11', actionDigest,
    verifierKeyId: keyId };
  claim.evidence = { verifierKeyId: keyId, authorizationId: 'auth-11',
    actionDigest,
    signature: W.signRecord('WAL-EXPRESSION-EVIDENCE', unsigned, privateKey) };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-r11-'));
  const gate = new X.ExpressionGate({ seqOf: () => 5, maxClaimWindow: 1000,
    ledger: new X.ConsumptionLedger(path.join(dir, 'consume.log')),
    executors: { EXECUTE: () => 'done' },
    keyRegistry: { [keyId]: { rawPubHex: rawHex, purpose: 'VERIFICATION' } } });
  const auth = { authorizationId: 'auth-11', subjectId: 's-1',
    governanceDomain: 'd-1', purpose: 'EXECUTION', governanceEpoch: 1,
    validFrom: 1, validUntil: 9, authorityScope: ['EXECUTE'],
    revocationStatus: 'ACTIVE' };
  const ctx = { subjectId: 's-1', actionId: 'act-11', scope: ['EXECUTE'],
    purpose: 'EXECUTION', domain: 'd-1', epoch: 1, seq: 5,
    revocationKnown: true, dependenciesValid: true, consumed: false };
  const r = gate.commit({ auth, ctx, action, basisClaim: claim });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.actionDigest, actionDigest);
  assert.strictEqual(r.authorizationId, 'auth-11');
  assert.match(r.basisClaimDigest, /^[0-9a-f]{64}$/);
});

test('R11 python evaluate_claim_evidence requires max_window', () => {
  const py = [
    'import sys; sys.path.insert(0, "independent"); import wal_py as p',
    'claim = {"claimId":"c","speakerId":"s","statementDigest":"' +
      'a'.repeat(64) + '","claimKind":"FACT",' +
      '"correspondentRef":"ref","validUntil":5000}',
    'try:',
    '    p.evaluate_claim_evidence(claim, 5, {})',
    '    print("NO_ERROR")',
    'except TypeError:',
    '    print("TYPE_ERROR")',
    'print(p.evaluate_claim_evidence(claim, 5, {}, max_window=100)' +
      '["correspondenceState"])',
  ].join('\n');
  const out = cp.execFileSync('python3', ['-c', py],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.match(out, /TYPE_ERROR/);
  assert.match(out, /EXPIRED/);
});
