'use strict';
// Replayable test vectors from Protocol Conversion Preparation
// Package section 5. Expected verdict/error fixed in advance.
// Passing proves tested paths only. SECURITY UNPROVEN.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const W = require('../src/wal.js');

const DG = 'a'.repeat(64);
function expectError(fn, code, verdict) {
  try { fn(); } catch (e) {
    assert.strictEqual(e.code, code, `code ${e.code} != ${code}`);
    assert.strictEqual(e.verdict, verdict);
    return;
  }
  assert.fail(`expected ${code}/${verdict}, got success`);
}
function makeKey() {
  const { publicKey, privateKey } =
    crypto.generateKeyPairSync('ed25519');
  const raw = W.rawPublicKey(publicKey);
  return { privateKey, rawHex: raw.toString('hex'),
           keyId: W.keyIdFromRaw(raw) };
}
function signedWitness(key, over = {}) {
  const rec = {
    domainSeparator: 'WAL-WITNESS-COMMITMENT',
    protocolVersion: '1.0', schemaVersion: '1.0',
    purpose: 'WITNESS_COMMITMENT', governanceDomain: 'example-domain',
    witnessIdentity: 'witness-1', witnessKeyId: key.keyId,
    witnessEpoch: 1, monotonicSeq: 1,
    previousStateDigest: '0'.repeat(64), aggregateStateDigest: DG,
    dependencyManifestDigest: DG, observationId: 'obs-1',
    observationDigest: DG, authorizationReference: DG,
    commitmentTimestamp: '2026-12-30T00:00:00Z', ...over };
  rec.signature = W.signRecord('WAL-WITNESS-COMMITMENT',
    W.unsignedPart({ ...rec, signature: '0'.repeat(128) }),
    key.privateKey);
  return rec;
}

// 5.1 format & crypto
test('TV-FMT-001 canonical byte equality', () => {
  const s = '{"a":1,"b":[true,null,"x"]}';
  assert.deepStrictEqual(W.parseStrict(s), { a: 1, b: [true, null, 'x'] });
});
test('TV-FMT-002 unsorted keys', () =>
  expectError(() => W.parseStrict('{"b":1,"a":2}'),
    'WAL-ERR-FMT-001', 'INVALID'));
test('TV-FMT-003 duplicate keys', () =>
  expectError(() => W.parseStrict('{"a":1,"a":2}'),
    'WAL-ERR-FMT-001', 'INVALID'));
test('TV-FMT-004 unknown field', () => {
  const k = makeKey(); const r = signedWitness(k, { extra: 1 });
  expectError(() => W.validateRecord('WitnessSignedRecord', r),
    'WAL-ERR-FMT-001', 'INVALID');
});
test('TV-FMT-005 float', () =>
  expectError(() => W.parseStrict('{"a":1.5}'),
    'WAL-ERR-FMT-001', 'INVALID'));
test('TV-FMT-006 missing field', () => {
  const k = makeKey(); const r = signedWitness(k);
  delete r.monotonicSeq;
  expectError(() => W.validateRecord('WitnessSignedRecord', r),
    'WAL-ERR-FMT-002', 'INVALID');
});
test('TV-FMT-007 unknown enum', () => {
  const k = makeKey(); const r = signedWitness(k, { purpose: 'BOGUS' });
  expectError(() => W.validateRecord('WitnessSignedRecord', r),
    'WAL-ERR-FMT-003', 'INVALID');
});
test('TV-FMT-008 unsorted scope set', () => {
  const rec = { authorizationId: 'a-1', governanceDomain: 'd-1',
    subjectId: 's-1', issuerId: 'i-1', rootAnchorRef: DG,
    authorityScope: ['UNFREEZE', 'DELEGATE'], purpose: 'EXECUTION',
    constraints: [], validFrom: 1, validUntil: 9, governanceEpoch: 1,
    policyDigest: DG, dependencyDigest: DG, revocationStatus: 'ACTIVE',
    authorizationEvidence: [DG], issuerKeyId: DG,
    signature: 'b'.repeat(128) };
  expectError(() => W.validateRecord('GovernanceAuthorizationRecord', rec),
    'WAL-ERR-FMT-001', 'INVALID');
});
test('TV-DIG-001 known-answer domain digest', () => {
  const rec = { domainSeparator: 'WAL-WITNESS-COMMITMENT',
    governanceDomain: 'example-domain', monotonicSeq: 1,
    previousStateDigest: '0'.repeat(64), protocolVersion: '1.0',
    purpose: 'witness-commitment', schemaVersion: '1.0',
    witnessEpoch: 1, witnessIdentity: 'witness-1' };
  assert.strictEqual(
    W.digestRecord('WAL-WITNESS-COMMITMENT', rec),
    '669634dae8fa334aa49821c1ebfa3a711ec68ebc542ad0d58bbee735e31eb8f6');
});
test('TV-SIG-001 signed witness verifies', () => {
  const k = makeKey(); const r = signedWitness(k);
  assert.strictEqual(
    W.verifySignedRecord('WitnessSignedRecord', r, k.rawHex, undefined, undefined, { allowUnregisteredKey: true }).verdict,
    'VALID');
});
test('TV-SIG-002 tamper after signing', () => {
  const k = makeKey(); const r = signedWitness(k);
  r.aggregateStateDigest = 'c'.repeat(64);
  expectError(() => W.verifySignedRecord('WitnessSignedRecord', r, k.rawHex, undefined, undefined, { allowUnregisteredKey: true }),
    'WAL-ERR-FMT-005', 'INVALID');
});
test('TV-SIG-004 keyId mismatch', () => {
  const k = makeKey(); const other = makeKey();
  const r = signedWitness(k);
  expectError(() => W.verifySignedRecord('WitnessSignedRecord', r, other.rawHex, undefined, undefined, { allowUnregisteredKey: true }),
    'WAL-ERR-FMT-005', 'INVALID');
});

// 5.2 governance / authorization
const AUTH = { subjectId: 's-1', governanceDomain: 'd-1',
  purpose: 'EXECUTION', governanceEpoch: 1, validFrom: 1, validUntil: 9,
  authorityScope: ['EXECUTE'], revocationStatus: 'ACTIVE' };
const CTX = { subjectId: 's-1', scope: ['EXECUTE'], purpose: 'EXECUTION',
  domain: 'd-1', epoch: 1, seq: 5, revocationKnown: true,
  dependenciesValid: true, consumed: false };
test('TV-GOV-006 revocation unknown', () =>
  expectError(() => W.validateCurrentAuthorization(AUTH,
    { ...CTX, revocationKnown: false }),
    'WAL-ERR-GOV-115', 'UNKNOWN'));
test('TV-GOV-004 consumed replay', () =>
  expectError(() => W.validateCurrentAuthorization(AUTH,
    { ...CTX, consumed: true }), 'WAL-ERR-GOV-117', 'INVALID'));
test('TV-GOV-003 revoked auth use (old snapshot)', () =>
  expectError(() => W.validateCurrentAuthorization(
    { ...AUTH, revocationStatus: 'REVOKED' }, CTX),
    'WAL-ERR-GOV-113', 'INVALID'));
test('TV-GOV-000 valid current authorization', () =>
  assert.strictEqual(W.validateCurrentAuthorization(AUTH, CTX).verdict,
    'VALID'));

// 5.3 delegation
const PARENT = { scope: ['DELEGATE', 'EXECUTE'], purpose: 'EXECUTION',
  domain: 'd-1', validFrom: 1, validUntil: 9, epoch: 1, status: 'ACTIVE' };
const CHILD = { governanceDomain: 'd-1', parentEpoch: 1,
  delegatedScope: ['EXECUTE'], delegatedPurpose: 'EXECUTION',
  validFrom: 2, validUntil: 8 };
test('TV-DEL-000 valid delegation', () =>
  assert.strictEqual(W.validateDelegation(PARENT, CHILD).verdict, 'VALID'));
test('TV-DEL-001 child scope exceeds parent', () =>
  expectError(() => W.validateDelegation(PARENT,
    { ...CHILD, delegatedScope: ['MODIFY_SPEC'] }),
    'WAL-ERR-DEL-102', 'INVALID'));
test('TV-DEL-003 cross-domain', () =>
  expectError(() => W.validateDelegation(PARENT,
    { ...CHILD, governanceDomain: 'd-2' }),
    'WAL-ERR-DEL-105', 'INVALID'));
test('TV-DEL-004 cycle', () =>
  expectError(() => W.checkDelegationGraph([['a','b'],['b','a']]),
    'WAL-ERR-DEL-107', 'INVALID'));
test('TV-DEL-007 parent revoked', () =>
  expectError(() => W.validateDelegation(
    { ...PARENT, status: 'REVOKED' }, CHILD),
    'WAL-ERR-CON-106', 'INVALID'));
test('TV-DEL-009 epoch mismatch', () =>
  expectError(() => W.validateDelegation(PARENT,
    { ...CHILD, parentEpoch: 2 }), 'WAL-ERR-DEL-114', 'INVALID'));

// 5.4/5.6 witness advance, keys, freshness
const WCTX = { domain: 'example-domain', purpose: 'WITNESS_COMMITMENT',
  epoch: 1, keyStatus: 'ACTIVE', observationComplete: true };
test('TV-WIT-000 valid advance', () => {
  const k = makeKey();
  const prev = signedWitness(k);
  const next = signedWitness(k, { monotonicSeq: 2,
    previousStateDigest: DG, aggregateStateDigest: 'd'.repeat(64) });
  assert.strictEqual(W.validateWitnessAdvance(prev, next, WCTX).verdict,
    'VALID');
});
test('TV-CON-001 same seq different digest', () => {
  const k = makeKey(); const prev = signedWitness(k);
  const next = signedWitness(k, { aggregateStateDigest: 'e'.repeat(64) });
  expectError(() => W.validateWitnessAdvance(prev, next, WCTX),
    'WAL-ERR-CON-101', 'CONFLICT');
});
test('TV-WIT-001 partial observation', () => {
  const k = makeKey();
  expectError(() => W.validateWitnessAdvance(null, signedWitness(k),
    { ...WCTX, observationComplete: false }),
    'WAL-ERR-WIT-108', 'UNKNOWN');
});
test('TV-WIT-005 cross-domain replay', () => {
  const k = makeKey();
  expectError(() => W.validateWitnessAdvance(null, signedWitness(k),
    { ...WCTX, domain: 'other-domain' }),
    'WAL-ERR-KEY-103', 'INVALID');
});
test('TV-KEY-001 revoked key', () => {
  const k = makeKey();
  expectError(() => W.validateWitnessAdvance(null, signedWitness(k),
    { ...WCTX, keyStatus: 'REVOKED' }), 'WAL-ERR-KEY-105', 'INVALID');
});
test('TV-KEY-002 compromise time unknown frozen', () => {
  const k = makeKey();
  expectError(() => W.validateWitnessAdvance(null, signedWitness(k),
    { ...WCTX, keyStatus: 'FROZEN' }), 'WAL-ERR-KEY-108', 'FROZEN');
});
test('TV-KEY-004 key status unknown', () => {
  const k = makeKey();
  expectError(() => W.validateWitnessAdvance(null, signedWitness(k),
    { ...WCTX, keyStatus: undefined }), 'WAL-ERR-KEY-113', 'UNKNOWN');
});
test('TV-FRS-002 challenge replay + TV-FRS-004 joint unknown', () => {
  const store = new W.ChallengeStore();
  const ch = { challengeId: 'c-1', randomNonce: DG,
    governanceDomain: 'd-1', witnessIdentity: 'witness-1',
    expectedEpoch: 1 };
  const resp = { challengeId: 'c-1', randomNonce: DG,
    governanceDomain: 'd-1', witnessIdentity: 'witness-1',
    witnessEpoch: 1 };
  const ok = { expired: false, sequenceValid: true,
    timeValid: true, anchorCurrent: true };
  assert.strictEqual(store.consume(ch, resp, ok).verdict, 'VALID');
  expectError(() => store.consume(ch, resp, ok),
    'WAL-ERR-FRS-104', 'INVALID');
  const store2 = new W.ChallengeStore();
  expectError(() => store2.consume(ch, resp,
    { ...ok, anchorCurrent: undefined }),
    'WAL-ERR-FRS-108', 'UNKNOWN');
});

// 5.5 spec & verifier
test('TV-SPC-001 undisclosed relaxation', () =>
  expectError(() => W.validateSpecChange(
    { changeClassification: 'RELAXATION', relaxedConditions: [],
      removedRules: [] }, { authorized: true, impactKnown: true }),
    'WAL-ERR-SPC-103', 'INVALID'));
test('TV-SPC-003 impact unknown', () =>
  expectError(() => W.validateSpecChange(
    { changeClassification: 'CLARIFICATION', relaxedConditions: [],
      removedRules: [] }, { authorized: true, impactKnown: false }),
    'WAL-ERR-SPC-108', 'UNKNOWN'));
test('TV-VER-001 verifier conflict', () =>
  expectError(() => W.verifierConflict(['VALID', 'INVALID']),
    'WAL-ERR-VER-105', 'CONFLICT'));

// Vectors not machine-testable in this local reference:
// TV-GEN-*, TV-GOV-001/002/007/008, TV-DEL-005/006/008,
// TV-CON-002..006, TV-ERR-*, TV-SPC-002/004, TV-VER-002..006,
// TV-WIT-002/003/004/006, TV-KEY-003, TV-RUN-*, TV-FRS-001/003,
// TV-IND-*  => NOT_TESTED / UNPROVEN (see status report).
