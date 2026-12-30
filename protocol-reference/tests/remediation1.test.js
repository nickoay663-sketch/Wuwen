'use strict';
// Regression tests for external attack round 1 findings.
// Local MACHINE_PASS only; not external verification.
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
function signedWitness(key, over = {}) {
  const rec = { domainSeparator: 'WAL-WITNESS-COMMITMENT',
    protocolVersion: '1.0', schemaVersion: '1.0',
    purpose: 'WITNESS_COMMITMENT', governanceDomain: 'example-domain',
    witnessIdentity: 'witness-1', witnessKeyId: key.keyId,
    witnessEpoch: 1, monotonicSeq: 1,
    previousStateDigest: '0'.repeat(64), aggregateStateDigest: DG,
    dependencyManifestDigest: DG, observationId: 'obs-1',
    observationDigest: DG, authorizationReference: DG,
    commitmentTimestamp: '2026-12-30T00:00:00Z', ...over };
  rec.signature = W.signRecord('WAL-WITNESS-COMMITMENT', rec, key.privateKey);
  return rec;
}

test('A1 lone surrogate rejected in canonicalize', () =>
  expectError(() => W.canonicalize({ a: '\ud800' }),
    'WAL-ERR-FMT-001', 'INVALID'));
test('A1 non-BMP raw character canonicalizes', () =>
  assert.strictEqual(W.canonicalize({ a: '😀' }), '{"a":"😀"}'));
test('J2 deep nesting rejected', () => {
  let v = 1; for (let i = 0; i < 100; i++) v = [v];
  expectError(() => W.canonicalize(v), 'WAL-ERR-FMT-006', 'INVALID');
  expectError(() => W.parseStrict('['.repeat(100) + '1' + ']'.repeat(100)),
    'WAL-ERR-FMT-006', 'INVALID');
});
test('B1 key purpose confusion rejected', () => {
  const k = makeKey(); const r = signedWitness(k);
  const registry = { [k.keyId]: { rawPubHex: k.rawHex,
    purpose: 'GOVERNANCE' } };
  expectError(() => W.verifySignedRecord('WitnessSignedRecord', r,
    k.rawHex, undefined, registry), 'WAL-ERR-FMT-005', 'INVALID');
  registry[k.keyId].purpose = 'WITNESS';
  assert.strictEqual(W.verifySignedRecord('WitnessSignedRecord', r,
    k.rawHex, undefined, registry).verdict, 'VALID');
});
test('B2 small-order public key rejected', () =>
  expectError(() => W.verifyRecord('WAL-WITNESS-COMMITMENT', {},
    'b'.repeat(128), '0'.repeat(64)), 'WAL-ERR-FMT-005', 'INVALID'));
test('C1 consumption ledger blocks second use across restart', () => {
  const file = path.join(tmp(), 'consumed.txt');
  const auth = { authorizationId: 'auth-1', subjectId: 's-1',
    governanceDomain: 'd-1', purpose: 'EXECUTION', governanceEpoch: 1,
    validFrom: 1, validUntil: 9, authorityScope: ['EXECUTE'],
    revocationStatus: 'ACTIVE' };
  const ctx = { actionId: 'act-1', subjectId: 's-1', scope: ['EXECUTE'],
    purpose: 'EXECUTION', domain: 'd-1', epoch: 1, seq: 5,
    revocationKnown: true, dependenciesValid: true };
  assert.strictEqual(new X.ConsumptionLedger(file)
    .validateAndConsume(auth, ctx).verdict, 'VALID');
  expectError(() => new X.ConsumptionLedger(file)
    .validateAndConsume(auth, ctx), 'WAL-ERR-GOV-117', 'INVALID');
});
test('C2 compromise suspension cannot resume', () =>
  expectError(() => X.guardedTransition('authorization',
    'REVALIDATION', 'pass', { compromiseRelated: true }),
    'WAL-ERR-GOV-119', 'INVALID'));
test('D1 alias cycle + revocation closure', () => {
  const g = new X.DelegationGraph({ aliasA: 'a', aliasB: 'b' });
  g.addEdge('a', 'b'); g.addEdge('b', 'c');
  expectError(() => g.addEdge('aliasB', 'aliasA'),
    'WAL-ERR-DEL-107', 'INVALID');
  const { revokedClosure } = g.revoke('a');
  assert.deepStrictEqual(revokedClosure.sort(), ['a', 'b', 'c']);
  expectError(() => g.assertActive('c'),
    'WAL-ERR-CON-106', 'INVALID');
});
test('E1 witness fork freezes domain + audit hook', () => {
  const k = makeKey(); const events = [];
  const ctx = { domain: 'example-domain', purpose: 'WITNESS_COMMITMENT',
    epoch: 1, keyStatus: 'ACTIVE', observationComplete: true,
    keyRegistry: { [k.keyId]: { rawPubHex: k.rawHex, purpose: 'WITNESS' } } };
  const dom = new X.WitnessDomain(ctx, e => events.push(e.type));
  dom.advance(signedWitness(k));
  expectError(() => dom.advance(signedWitness(k,
    { aggregateStateDigest: 'e'.repeat(64) })),
    'WAL-ERR-CON-101', 'CONFLICT');
  assert.strictEqual(dom.frozen, true);
  assert.deepStrictEqual(events, ['COMMIT_ACCEPTED', 'FORK_DETECTED']);
  expectError(() => dom.advance(signedWitness(k, { monotonicSeq: 2 })),
    'WAL-ERR-CON-105', 'FROZEN');
});
test('G1 audit signature verified + tail truncation vs anchor', () => {
  const dir = tmp(); const file = path.join(dir, 'audit.jsonl');
  const k = makeKey();
  const registry = { [k.keyId]: { rawPubHex: k.rawHex,
    purpose: 'VERIFICATION' } };
  const mk = (seq, prev) => {
    const rec = { eventId: 'ev-' + seq, governanceDomain: 'd-1',
      eventType: 'COMMIT_ACCEPTED', sequence: seq,
      previousEventDigest: prev, candidateDigest: DG, stage: 'commit',
      verdict: 'VALID', errorCode: null, evidenceRefs: [DG],
      issuerKeyId: k.keyId };
    rec.signature = W.signRecord('WAL-AUDIT-EVENT', rec, k.privateKey);
    return rec;
  };
  const log = new X.AuditLog(file, registry);
  log.append(mk(1, '0'.repeat(64)));
  log.append(mk(2, log.headDigest()));
  const head = log.headDigest();
  // forged signature rejected on reload
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const forged = W.parseStrict(lines[1]);
  forged.signature = 'f'.repeat(128);
  fs.writeFileSync(file, lines[0] + '\n' + W.canonicalize(forged) + '\n');
  expectError(() => new X.AuditLog(file, registry),
    'WAL-ERR-FMT-005', 'INVALID');
  // tail truncation detected against anchored head/count
  fs.writeFileSync(file, lines[0] + '\n');
  const truncated = new X.AuditLog(file, registry);
  expectError(() => truncated.verifyAgainstAnchor(head, 2),
    'WAL-ERR-VER-112', 'INVALID');
});
test('H2 guardedExecute never converts UNKNOWN to success', () => {
  const r = X.guardedExecute(() => {
    throw new W.WalError('WAL-ERR-GEN-001', 'UNKNOWN', 'GEN-00', 'x');
  });
  assert.deepStrictEqual(r,
    { ok: false, verdict: 'UNKNOWN', code: 'WAL-ERR-GEN-001' });
});
test('I1 schema drift fields accepted per spec 2.5', () => {
  const k = makeKey();
  const head = { governanceDomain: 'd-1', governanceEpoch: 1,
    sequence: 1, stateDigest: DG, previousDigest: '0'.repeat(64),
    specificationDigest: DG, authorizationDigest: DG,
    revocationDigest: DG, freezeStatus: 'NOT_FROZEN',
    externalAnchorRef: DG, issuerKeyId: k.keyId };
  head.signature = W.signRecord('WAL-GOVERNANCE-HEAD', head, k.privateKey);
  assert.strictEqual(W.verifySignedRecord('GovernanceStateHead', head,
    k.rawHex, undefined, undefined, { allowUnregisteredKey: true }).verdict, 'VALID');
});
test('I1 semantic reinterpretation needs higher review', () =>
  expectError(() => W.validateSpecChange(
    { changeClassification: 'SEMANTIC_REINTERPRETATION',
      relaxedConditions: [], removedRules: [] },
    { authorized: true, impactKnown: true }),
    'WAL-ERR-SPC-103', 'INVALID'));
test('J1 python strict parser rejects duplicate keys', () => {
  assert.throws(() => execFileSync('python3', ['-c',
    'import sys; sys.path.insert(0, "independent");' +
    'import wal_py;' +
    'print(wal_py.parse_strict("{\\"a\\":1,\\"a\\":2}"))'],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'] }));
});
