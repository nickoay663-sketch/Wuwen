'use strict';
// Regression tests for external re-attack (RA-1..RA-7) on 47d3bb54.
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
test('RA2 no registry is UNKNOWN, not silent downgrade', () => {
  const k = makeKey(); const r = signedWitness(k);
  expectError(() => W.verifySignedRecord('WitnessSignedRecord', r, k.rawHex),
    'WAL-ERR-KEY-104', 'UNKNOWN');
});
test('RA2 torsion public key rejected mathematically', () =>
  expectError(() => W.verifyRecord('WAL-WITNESS-COMMITMENT', {},
    'b'.repeat(128),
    'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a'),
    'WAL-ERR-FMT-005', 'INVALID'));
test('RA2 non-canonical y >= p rejected', () =>
  expectError(() => W.verifyRecord('WAL-WITNESS-COMMITMENT', {},
    'b'.repeat(128), 'ff'.repeat(31) + '7f'),
    'WAL-ERR-FMT-005', 'INVALID'));
test('RA3 consumption ledger second instance sees first write', () => {
  const file = path.join(tmp(), 'consumed.txt');
  const auth = { authorizationId: 'auth-1', subjectId: 's-1',
    governanceDomain: 'd-1', purpose: 'EXECUTION', governanceEpoch: 1,
    validFrom: 1, validUntil: 9, authorityScope: ['EXECUTE'],
    revocationStatus: 'ACTIVE' };
  const ctx = { actionId: 'act-1', subjectId: 's-1', scope: ['EXECUTE'],
    purpose: 'EXECUTION', domain: 'd-1', epoch: 1, seq: 5,
    revocationKnown: true, dependenciesValid: true };
  const a = new X.ConsumptionLedger(file);
  const b = new X.ConsumptionLedger(file); // constructed before a writes
  a.validateAndConsume(auth, ctx);
  expectError(() => b.validateAndConsume(auth, ctx),
    'WAL-ERR-GOV-117', 'INVALID');
});
test('RA3 file anchor second instance cannot roll back', () => {
  const file = path.join(tmp(), 'anchor.json');
  const a = new X.FileAnchor(file); const b = new X.FileAnchor(file);
  a.advance(6, DG);
  expectError(() => b.advance(5, DG), 'WAL-ERR-FRS-103', 'FROZEN');
  expectError(() => b.advance(6, 'b'.repeat(64)),
    'WAL-ERR-CON-101', 'CONFLICT');
});
test('RA4 revoke-then-add-edge rejected; alias cycle rejected', () => {
  const g = new X.DelegationGraph({});
  g.revoke('a');
  expectError(() => g.addEdge('a', 'b'), 'WAL-ERR-CON-106', 'INVALID');
  expectError(() => new X.DelegationGraph({ x: 'y', y: 'x' }),
    'WAL-ERR-DEL-107', 'INVALID');
});
test('RA5 audit log without registry is UNKNOWN', () => {
  const file = path.join(tmp(), 'audit.jsonl');
  expectError(() => new X.AuditLog(file), 'WAL-ERR-KEY-104', 'UNKNOWN');
});
test('RA7 witness freeze persists across restart with stateFile', () => {
  const stateFile = path.join(tmp(), 'witness-state.json');
  const k = makeKey();
  const ctx = { domain: 'example-domain', purpose: 'WITNESS_COMMITMENT',
    epoch: 1, keyStatus: 'ACTIVE', observationComplete: true };
  const dom = new X.WitnessDomain(ctx, () => {}, stateFile);
  dom.advance(signedWitness(k));
  expectError(() => dom.advance(signedWitness(k,
    { aggregateStateDigest: 'e'.repeat(64) })),
    'WAL-ERR-CON-101', 'CONFLICT');
  const restarted = new X.WitnessDomain(ctx, () => {}, stateFile);
  assert.strictEqual(restarted.frozen, true);
  expectError(() => restarted.advance(signedWitness(k,
    { monotonicSeq: 2 })), 'WAL-ERR-CON-105', 'FROZEN');
});
test('RA6 python depth + surrogate + torsion rejected', () => {
  const out = execFileSync('python3', ['-c',
    'import sys; sys.path.insert(0, "independent"); import wal_py as p;' +
    'res=[];' +
    '\nfor f in [lambda: p.parse_strict("["*200+"1"+"]"*200),' +
    ' lambda: p.canon(chr(0xD800)),' +
    ' lambda: p.parse_strict(chr(34)+chr(92)+"ud800"+chr(34))]:' +
    '\n try: f(); res.append("ACCEPT")' +
    '\n except ValueError as e: res.append(str(e))' +
    '\nres.append(str(p.ed25519_verify("00"*64, b"x",' +
    ' "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a")))' +
    '\nprint(",".join(res))'],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.strictEqual(out.trim(),
    'WAL-ERR-FMT-006,WAL-ERR-FMT-001,WAL-ERR-FMT-001,False');
});
test('RA4 alias map mutation after construction has no effect', () => {
  const m = { aliasA: 'a' };
  const g = new X.DelegationGraph(m);
  m.aliasA = 'evil'; m.x = 'y'; m.y = 'x';
  assert.strictEqual(g.canon('aliasA'), 'a');
  assert.strictEqual(g.canon('x'), 'x');
});
test('RA1 python prescan ignores brackets inside strings', () => {
  const out = execFileSync('python3', ['-c',
    'import sys; sys.path.insert(0, "independent"); import wal_py as p;' +
    'print(len(p.parse_strict(chr(34) + "[" * 200 + chr(34))))'],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.strictEqual(out.trim(), '200');
});
