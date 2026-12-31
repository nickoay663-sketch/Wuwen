'use strict';
// Second vector batch + self-attack suite (local only).
// Self-attack is NOT external attack review. SECURITY UNPROVEN.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const W = require('../src/wal.js');
const X = require('../src/extensions.js');
const DG = 'a'.repeat(64);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wal-'));
function expectError(fn, code, verdict) {
  try { fn(); } catch (e) {
    assert.strictEqual(e.code, code, `${e.code} != ${code}`);
    assert.strictEqual(e.verdict, verdict); return;
  }
  assert.fail(`expected ${code}/${verdict}`);
}
function makeKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = W.rawPublicKey(publicKey);
  return { privateKey, rawHex: raw.toString('hex'),
           keyId: W.keyIdFromRaw(raw) };
}

// state machines: every listed transition + illegal ones
test('SM all machines: listed transitions work, unlisted INVALID', () => {
  for (const [machine, table] of Object.entries(X.MACHINES))
    for (const [key, next] of Object.entries(table)) {
      const [state, event] = key.split('+');
      assert.strictEqual(X.transition(machine, state, event), next);
    }
  expectError(() => X.transition('witness', 'FROZEN', 'advance_pass'),
    'WAL-ERR-FMT-007', 'INVALID');
  expectError(() => X.transition('authorization', 'REVOKED', 'resume'),
    'WAL-ERR-FMT-007', 'INVALID');
  expectError(() => X.transition('genesis', 'REVOKED', 'verify_pass'),
    'WAL-ERR-FMT-007', 'INVALID');
});

// genesis / spec / correction / independence / runtime / historical
test('TV-GEN-001 self-signed genesis', () =>
  expectError(() => X.validateGenesis(
    { initialSpecificationDigest: DG },
    { selfSignedOnly: true, humanDeclaration: true,
      identityEvidenceIndependent: true, externalEvidence: true,
      expectedSpecDigest: DG }), 'WAL-ERR-GEN-103', 'UNKNOWN'));
test('TV-GEN-002 no identity evidence', () =>
  expectError(() => X.validateGenesis(
    { initialSpecificationDigest: DG },
    { selfSignedOnly: false, humanDeclaration: true,
      identityEvidenceIndependent: false,
      externalEvidence: true, expectedSpecDigest: DG }),
    'WAL-ERR-GEN-102', 'UNKNOWN'));
test('TV-DEL-006 composition expansion', () =>
  expectError(() => X.delegationComposition(['EXECUTE'],
    [['EXECUTE'], ['MODIFY_SPEC']]), 'WAL-ERR-DEL-109', 'INVALID'));
test('TV-WIT-002 spliced observation', () =>
  expectError(() => X.validateObservation(
    { completenessStatus: 'COMPLETE', snapshotSequence: 5,
      extractionStartBoundary: 1, extractionEndBoundary: 5 },
    { singleSnapshot: false, authorityHeadSeq: 5,
      dependencyComplete: true }), 'WAL-ERR-WIT-107', 'INVALID'));
test('TV-WIT-003 stale snapshot', () =>
  expectError(() => X.validateObservation(
    { completenessStatus: 'COMPLETE', snapshotSequence: 4,
      extractionStartBoundary: 1, extractionEndBoundary: 4 },
    { singleSnapshot: true, authorityHeadSeq: 5,
      dependencyComplete: true }), 'WAL-ERR-WIT-110', 'UNKNOWN'));
test('TV-KEY-003 historical signature no current authority', () =>
  expectError(() => X.historicalSignatureUse(
    { cryptoValid: true, authorityAtTime: 'ACTIVE',
      currentAuthority: 'REVOKED' }), 'WAL-ERR-KEY-107', 'INVALID'));
test('TV-RUN-001 runtime drift freezes', () =>
  expectError(() => X.runtimeMeasurement(
    { approvedDigest: DG, measuredDigest: 'b'.repeat(64),
      proofFresh: true }), 'WAL-ERR-RUN-102', 'FROZEN'));
test('TV-RUN-002 expired proof unknown', () =>
  expectError(() => X.runtimeMeasurement(
    { approvedDigest: DG, measuredDigest: DG, proofFresh: false }),
    'WAL-ERR-RUN-103', 'UNKNOWN'));
test('TV-IND-001 shared admin claims independence', () =>
  expectError(() => X.independenceClaim(
    { sharedAdmin: true, claimsIndependent: true,
      disclosesSingleGovernance: true }),
    'WAL-ERR-IND-102', 'INVALID'));
test('TV-IND-003 undisclosed single governance', () =>
  expectError(() => X.independenceClaim(
    { claimsIndependent: false, disclosesSingleGovernance: false }),
    'WAL-ERR-IND-104', 'INVALID'));
test('TV-ERR-001 correction deletes history', () =>
  expectError(() => X.errorCorrection(
    { deletesHistory: true, independentAuthorization: true,
      impactKnown: true }), 'WAL-ERR-ERR-101', 'INVALID'));
test('TV-ERR-003 impact unknown freezes', () =>
  expectError(() => X.errorCorrection(
    { independentAuthorization: true, impactKnown: false }),
    'WAL-ERR-ERR-104', 'FROZEN'));

// audit log: append, persist, tamper detection (self-attack)
function auditEvent(key, seq, prev, type = 'COMMIT_ACCEPTED') {
  const rec = { eventId: 'ev-' + seq, governanceDomain: 'd-1',
    eventType: type, sequence: seq, previousEventDigest: prev,
    candidateDigest: DG, stage: 'commit', verdict: 'VALID',
    errorCode: null, evidenceRefs: [DG],
    issuerKeyId: key.keyId };
  rec.signature = W.signRecord('WAL-AUDIT-EVENT', rec, key.privateKey);
  return rec;
}
test('AUDIT append + reload + verify', () => {
  const dir = tmp(); const file = path.join(dir, 'audit.jsonl');
  const k = makeKey(); const log = new X.AuditLog(file, undefined, { allowUnverified: true });
  log.append(auditEvent(k, 1, '0'.repeat(64)));
  log.append(auditEvent(k, 2, log.headDigest(), 'UNKNOWN'));
  const reloaded = new X.AuditLog(file, undefined, { allowUnverified: true });
  assert.strictEqual(reloaded.verify().count, 2);
});
test('ATTACK audit tamper detected on reload', () => {
  const dir = tmp(); const file = path.join(dir, 'audit.jsonl');
  const k = makeKey(); const log = new X.AuditLog(file, undefined, { allowUnverified: true });
  log.append(auditEvent(k, 1, '0'.repeat(64)));
  log.append(auditEvent(k, 2, log.headDigest()));
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const tampered = W.parseStrict(lines[0]);
  tampered.verdict = 'INVALID';
  fs.writeFileSync(file,
    W.canonicalize(tampered) + '\n' + lines[1] + '\n');
  expectError(() => new X.AuditLog(file, undefined, { allowUnverified: true }),
    'WAL-ERR-VER-112', 'INVALID');
});
test('ATTACK audit deletion (gap) detected', () => {
  const dir = tmp(); const file = path.join(dir, 'audit.jsonl');
  const k = makeKey(); const log = new X.AuditLog(file, undefined, { allowUnverified: true });
  log.append(auditEvent(k, 1, '0'.repeat(64)));
  log.append(auditEvent(k, 2, log.headDigest()));
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  fs.writeFileSync(file, lines[1] + '\n');
  expectError(() => new X.AuditLog(file, undefined, { allowUnverified: true }),
    'WAL-ERR-VER-112', 'INVALID');
});

// persistent challenge: replay after restart (self-attack)
test('ATTACK challenge replay after restart rejected', () => {
  const dir = tmp(); const file = path.join(dir, 'consumed.txt');
  const ch = { challengeId: 'c-9', randomNonce: DG,
    governanceDomain: 'd-1', witnessIdentity: 'witness-1',
    expectedEpoch: 1 };
  const resp = { challengeId: 'c-9', randomNonce: DG,
    governanceDomain: 'd-1', witnessIdentity: 'witness-1',
    witnessEpoch: 1 };
  const ok = { expired: false, sequenceValid: true,
    timeValid: true, anchorCurrent: true };
  new X.PersistentChallengeStore(file).consume(ch, resp, ok);
  expectError(() =>
    new X.PersistentChallengeStore(file).consume(ch, resp, ok),
    'WAL-ERR-FRS-104', 'INVALID');
});

// file anchor: rollback + fork (self-attack)
test('ATTACK anchor rollback frozen, fork conflict', () => {
  const dir = tmp();
  const anchor = new X.FileAnchor(path.join(dir, 'anchor.json'));
  anchor.advance(5, DG);
  expectError(() => anchor.advance(4, DG),
    'WAL-ERR-FRS-103', 'FROZEN');
  expectError(() => anchor.advance(5, 'b'.repeat(64)),
    'WAL-ERR-CON-101', 'CONFLICT');
  assert.strictEqual(anchor.advance(5, DG).idempotent, true);
  assert.strictEqual(anchor.advance(6, 'c'.repeat(64)).verdict, 'VALID');
});

// remaining schemas validate
test('SCHEMA remaining record types', () => {
  const k = makeKey();
  const head = { governanceDomain: 'd-1', governanceEpoch: 1,
    sequence: 1, stateDigest: DG, previousDigest: '0'.repeat(64),
    specificationDigest: DG, authorizationDigest: DG,
    revocationDigest: DG, freezeStatus: 'NOT_FROZEN',
    externalAnchorRef: null, issuerKeyId: k.keyId };
  head.signature = W.signRecord('WAL-GOVERNANCE-HEAD', head, k.privateKey);
  assert.strictEqual(
    W.verifySignedRecord('GovernanceStateHead', head, k.rawHex, undefined, undefined, { allowUnregisteredKey: true }).verdict,
    'VALID');
});

// cross-implementation: Python independent implementation
test('XIMPL python canonical/digest/signature agree with JS', () => {
  const k = makeKey();
  const rec = { domainSeparator: 'WAL-WITNESS-COMMITMENT',
    protocolVersion: '1.0', schemaVersion: '1.0',
    purpose: 'WITNESS_COMMITMENT', governanceDomain: 'example-domain',
    witnessIdentity: 'witness-1', witnessKeyId: k.keyId,
    witnessEpoch: 1, monotonicSeq: 1,
    previousStateDigest: '0'.repeat(64), aggregateStateDigest: DG,
    dependencyManifestDigest: DG, observationId: 'obs-1',
    observationDigest: DG, authorizationReference: DG,
    commitmentTimestamp: '2026-12-30T00:00:00Z' };
  rec.signature = W.signRecord('WAL-WITNESS-COMMITMENT', rec, k.privateKey);
  const out = execFileSync('python3',
    [path.join(__dirname, '..', 'independent', 'wal_py.py')],
    { input: JSON.stringify({ domain: 'WAL-WITNESS-COMMITMENT',
        record: rec, pubkey: k.rawHex }), encoding: 'utf8' });
  const py = JSON.parse(out);
  assert.strictEqual(py.canonical, W.canonicalize(W.unsignedPart(rec)));
  assert.strictEqual(py.digest,
    W.digestRecord('WAL-WITNESS-COMMITMENT', W.unsignedPart(rec)));
  assert.strictEqual(py.signatureValid, true);
  // tampered record must fail in Python too
  const bad = { ...rec, aggregateStateDigest: 'e'.repeat(64) };
  const out2 = execFileSync('python3',
    [path.join(__dirname, '..', 'independent', 'wal_py.py')],
    { input: JSON.stringify({ domain: 'WAL-WITNESS-COMMITMENT',
        record: bad, pubkey: k.rawHex }), encoding: 'utf8' });
  assert.strictEqual(JSON.parse(out2).signatureValid, false);
});
