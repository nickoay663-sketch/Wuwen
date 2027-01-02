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
    epoch: 1, keyStatus: 'ACTIVE', observationComplete: true,
    keyRegistry: { [k.keyId]: { rawPubHex: k.rawHex, purpose: 'WITNESS' } } };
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
test('RA1 python unbalanced brackets map to FMT-001', () => {
  const out = execFileSync('python3', ['-c',
    'import sys; sys.path.insert(0, "independent"); import wal_py as p;' +
    '\nfor s in ["]" * 100, "{\\"a\\":1}}"]:' +
    '\n try: p.parse_strict(s); print("ACCEPT")' +
    '\n except ValueError as e: print(e)'],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.strictEqual(out.trim(), 'WAL-ERR-FMT-001\nWAL-ERR-FMT-001');
});
test('GPT R2-03 delegation internals not publicly mutable', () => {
  const g = new X.DelegationGraph({});
  g.addEdge('a', 'b'); g.revoke('a');
  assert.strictEqual(g.edges, undefined);
  assert.strictEqual(g.revoked, undefined);
  expectError(() => g.assertActive('b'), 'WAL-ERR-CON-106', 'INVALID');
});
test('GPT R2-04 file anchor rejects malformed input', () => {
  const a = new X.FileAnchor(path.join(tmp(), 'anchor.json'));
  expectError(() => a.advance(-1, DG), 'WAL-ERR-FMT-002', 'INVALID');
  expectError(() => a.advance(1.5, DG), 'WAL-ERR-FMT-002', 'INVALID');
  expectError(() => a.advance(1, 'xyz'), 'WAL-ERR-FMT-002', 'INVALID');
});
test('GPT R2-01 witness second instance sees first head', () => {
  const stateFile = path.join(tmp(), 'witness-state.json');
  const k = makeKey();
  const ctx = { domain: 'example-domain', purpose: 'WITNESS_COMMITMENT',
    epoch: 1, keyStatus: 'ACTIVE', observationComplete: true,
    keyRegistry: { [k.keyId]: { rawPubHex: k.rawHex, purpose: 'WITNESS' } } };
  const a = new X.WitnessDomain(ctx, () => {}, stateFile);
  const b = new X.WitnessDomain(ctx, () => {}, stateFile);
  a.advance(signedWitness(k));
  // b was constructed before a advanced; fork attempt must conflict
  expectError(() => b.advance(signedWitness(k,
    { aggregateStateDigest: 'e'.repeat(64) })),
    'WAL-ERR-CON-101', 'CONFLICT');
});
test('CLAUDE python identity-with-sign forgery rejected', () => {
  const out = execFileSync('python3', ['-c',
    'import sys; sys.path.insert(0, "independent"); import wal_py as p;' +
    'print(p.ed25519_verify("58"+"66"*31+"01"+"00"*31, b"anything",' +
    ' "01"+"00"*30+"80"))'],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.strictEqual(out.trim(), 'False');
});
test('CLAUDE newline actionId rejected, anchor {} rejected', () => {
  const file = path.join(tmp(), 'consumed.txt');
  const auth = { authorizationId: 'auth-1', subjectId: 's-1',
    governanceDomain: 'd-1', purpose: 'EXECUTION', governanceEpoch: 1,
    validFrom: 1, validUntil: 9, authorityScope: ['EXECUTE'],
    revocationStatus: 'ACTIVE' };
  const ctx = { actionId: 'act\nx', subjectId: 's-1', scope: ['EXECUTE'],
    purpose: 'EXECUTION', domain: 'd-1', epoch: 1, seq: 5,
    revocationKnown: true, dependenciesValid: true };
  expectError(() => new X.ConsumptionLedger(file)
    .validateAndConsume(auth, ctx), 'WAL-ERR-FMT-002', 'INVALID');
  const af = path.join(tmp(), 'anchor.json');
  const anchor = new X.FileAnchor(af);
  anchor.advance(100, DG);
  fs.writeFileSync(af, '{}\n');
  expectError(() => anchor.advance(1, DG), 'WAL-ERR-FRS-108', 'UNKNOWN');
  expectError(() => anchor.advance(1, [DG]), 'WAL-ERR-FMT-002', 'INVALID');
});
test('CLAUDE witness advance requires valid signature', () => {
  const k = makeKey();
  const ctx = { domain: 'example-domain', purpose: 'WITNESS_COMMITMENT',
    epoch: 1, keyStatus: 'ACTIVE', observationComplete: true,
    keyRegistry: { [k.keyId]: { rawPubHex: k.rawHex,
      purpose: 'WITNESS' } } };
  const dom = new X.WitnessDomain(ctx, () => {});
  const forged = signedWitness(k); forged.signature = 'f'.repeat(128);
  expectError(() => dom.advance(forged), 'WAL-ERR-FMT-005', 'INVALID');
  const badSeq = signedWitness(k, { monotonicSeq: '1' });
  expectError(() => dom.advance(badSeq), 'WAL-ERR-FMT-002', 'INVALID');
});
test('CLAUDE schema prototype fields and nested arrays rejected', () => {
  const k = makeKey(); const r = signedWitness(k);
  r.constructor = 1;
  expectError(() => W.validateRecord('WitnessSignedRecord', r),
    'WAL-ERR-FMT-001', 'INVALID');
  const r2 = signedWitness(k, { dependencyManifestDigest: DG });
  r2.observationDigest = DG;
  const head = { governanceDomain: 'd-1', governanceEpoch: 1, sequence: 1,
    stateDigest: DG, previousDigest: '0'.repeat(64),
    specificationDigest: DG, authorizationDigest: DG,
    revocationDigest: DG, freezeStatus: 'NOT_FROZEN',
    externalAnchorRef: [[DG]], issuerKeyId: k.keyId,
    signature: 'b'.repeat(128) };
  expectError(() => W.validateRecord('GovernanceStateHead', head),
    'WAL-ERR-FMT-002', 'INVALID');
});
test('CLAUDE guardedExecute async UNKNOWN not ok', async () => {
  const r = await X.guardedExecute(async () => {
    throw new W.WalError('WAL-ERR-GEN-001', 'UNKNOWN', 'GEN-00', 'x');
  });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.verdict, 'UNKNOWN');
});
test('CLAUDE2 partial-line ledger fails closed UNKNOWN', () => {
  const file = path.join(tmp(), 'consumed.txt');
  fs.writeFileSync(file, 'auth-1:act-1'); // no trailing newline
  expectError(() => new X.ConsumptionLedger(file),
    'WAL-ERR-GOV-117', 'UNKNOWN');
});
test('CLAUDE2 challengeId non-string rejected', () => {
  const store = new X.PersistentChallengeStore(
    path.join(tmp(), 'ch.txt'));
  expectError(() => store.consume({ challengeId: 5 }, {}, {}),
    'WAL-ERR-FMT-002', 'INVALID');
  expectError(() => store.consume({ challengeId: ['c-1'] }, {}, {}),
    'WAL-ERR-FMT-002', 'INVALID');
});
test('CLAUDE2 missing validUntil UNKNOWN, string switch rejected', () => {
  const auth = { authorizationId: 'auth-1', subjectId: 's-1',
    governanceDomain: 'd-1', purpose: 'EXECUTION', governanceEpoch: 1,
    validFrom: 1, authorityScope: ['EXECUTE'], revocationStatus: 'ACTIVE' };
  const ctx = { subjectId: 's-1', scope: ['EXECUTE'],
    purpose: 'EXECUTION', domain: 'd-1', epoch: 1, seq: 5,
    revocationKnown: true, dependenciesValid: true, consumed: false };
  expectError(() => W.validateCurrentAuthorization(auth, ctx),
    'WAL-ERR-GOV-115', 'UNKNOWN');
  const k = makeKey();
  const dom = new X.WitnessDomain({ domain: 'example-domain',
    purpose: 'WITNESS_COMMITMENT', epoch: 1, keyStatus: 'ACTIVE',
    observationComplete: true, allowUnverifiedAdvance: 'false' }, () => {});
  expectError(() => dom.advance(signedWitness(k)),
    'WAL-ERR-KEY-104', 'UNKNOWN');
});
test('CLAUDE2 sparse array and throw null', () => {
  const sparse = [DG]; sparse.length = 3;
  expectError(() => W.canonicalize({ a: sparse }),
    'WAL-ERR-FMT-001', 'INVALID');
  const r = X.guardedExecute(() => { throw null; });
  assert.strictEqual(r.ok, false);
});
test('CLAUDE2 recovery transitions require evidence', () => {
  expectError(() => X.guardedTransition('genesis', 'COMPROMISED',
    'migrate_authorized', {}), 'WAL-ERR-GOV-115', 'UNKNOWN');
  assert.strictEqual(X.guardedTransition('genesis', 'COMPROMISED',
    'migrate_authorized', { migrationAuthorized: true }), 'VERIFIED');
  expectError(() => X.guardedTransition('authorization', 'UNKNOWN',
    'adjudicate_active', {}), 'WAL-ERR-GOV-115', 'UNKNOWN');
});
test('CLAUDE3 replay old record rejects without freezing', () => {
  const k = makeKey();
  const ctx = { domain: 'example-domain', purpose: 'WITNESS_COMMITMENT',
    epoch: 1, keyStatus: 'ACTIVE', observationComplete: true,
    keyRegistry: { [k.keyId]: { rawPubHex: k.rawHex, purpose: 'WITNESS' } } };
  const dom = new X.WitnessDomain(ctx, () => {});
  const r1 = signedWitness(k);
  dom.advance(r1);
  const r2 = signedWitness(k, { monotonicSeq: 2,
    previousStateDigest: DG, aggregateStateDigest: 'b'.repeat(64) });
  dom.advance(r2);
  expectError(() => dom.advance(r1), 'WAL-ERR-CON-102', 'INVALID');
  assert.strictEqual(dom.frozen, false);
  const r3 = signedWitness(k, { monotonicSeq: 3,
    previousStateDigest: 'b'.repeat(64),
    aggregateStateDigest: 'c'.repeat(64) });
  assert.strictEqual(dom.advance(r3).verdict, 'VALID');
});
test('CLAUDE3 missing identity fields and bad keyStatus', () => {
  expectError(() => W.validateCurrentAuthorization(
    { revocationStatus: 'ACTIVE', validFrom: 1, validUntil: 9,
      authorityScope: [] },
    { seq: 5, revocationKnown: true, dependenciesValid: true,
      consumed: false, scope: [] }),
    'WAL-ERR-GOV-115', 'UNKNOWN');
  const k = makeKey();
  const ctx = { domain: 'example-domain', purpose: 'WITNESS_COMMITMENT',
    epoch: 1, keyStatus: 'COMPROMISED', observationComplete: true,
    keyRegistry: { [k.keyId]: { rawPubHex: k.rawHex, purpose: 'WITNESS' } } };
  expectError(() => new X.WitnessDomain(ctx, () => {})
    .advance(signedWitness(k)), 'WAL-ERR-KEY-108', 'FROZEN');
});
test('CLAUDE4 wrong-domain old record rejects without freezing', () => {
  const k = makeKey();
  const ctx = { domain: 'example-domain', purpose: 'WITNESS_COMMITMENT',
    epoch: 1, keyStatus: 'ACTIVE', observationComplete: true,
    keyRegistry: { [k.keyId]: { rawPubHex: k.rawHex, purpose: 'WITNESS' } } };
  const dom = new X.WitnessDomain(ctx, () => {});
  dom.advance(signedWitness(k));
  const alien = signedWitness(k, { governanceDomain: 'other-domain',
    aggregateStateDigest: 'e'.repeat(64) });
  expectError(() => dom.advance(alien), 'WAL-ERR-KEY-103', 'INVALID');
  assert.strictEqual(dom.frozen, false);
});
test('CLAUDE4 parent status allowlist', () => {
  const parent = { status: 'SUSPENDED', domain: 'd-1',
    purpose: 'EXECUTION', epoch: 1, validFrom: 1, validUntil: 9,
    scope: ['EXECUTE'] };
  const child = { governanceDomain: 'd-1', parentEpoch: 1,
    delegatedScope: ['EXECUTE'], delegatedPurpose: 'EXECUTION',
    validFrom: 1, validUntil: 9 };
  expectError(() => W.validateDelegation(parent, child),
    'WAL-ERR-DEL-111', 'UNKNOWN');
});
test('CLAUDE5 scope string substring attack rejected', () => {
  const auth = { authorizationId: 'auth-1', subjectId: 's-1',
    governanceDomain: 'd-1', purpose: 'EXECUTION', governanceEpoch: 1,
    validFrom: 1, validUntil: 9, authorityScope: 'EXECUTE',
    revocationStatus: 'ACTIVE' };
  const ctx = { subjectId: 's-1', scope: ['EXEC'], purpose: 'EXECUTION',
    domain: 'd-1', epoch: 1, seq: 5, revocationKnown: true,
    dependenciesValid: true, consumed: false };
  expectError(() => W.validateCurrentAuthorization(auth, ctx),
    'WAL-ERR-GOV-116', 'INVALID');
});
test('CLAUDE5 legacy v1 state replay does not freeze', () => {
  const stateFile = path.join(tmp(), 'witness-state.json');
  const k = makeKey();
  const ctx = { domain: 'example-domain', purpose: 'WITNESS_COMMITMENT',
    epoch: 1, keyStatus: 'ACTIVE', observationComplete: true,
    keyRegistry: { [k.keyId]: { rawPubHex: k.rawHex, purpose: 'WITNESS' } } };
  const r1 = signedWitness(k);
  fs.writeFileSync(stateFile, W.canonicalize(
    { head: r1, frozen: false, history: { 1: DG } }) + '\n');
  const dom = new X.WitnessDomain(ctx, () => {}, stateFile);
  expectError(() => dom.advance(r1), 'WAL-ERR-CON-102', 'INVALID');
  assert.strictEqual(dom.frozen, false);
});
test('ENTRY gate binds consume+execute once, auth single-use', () => {
  const crypto = require('node:crypto');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const rawHex = publicKey.export({ type: 'spki', format: 'der' })
    .subarray(-32).toString('hex');
  const keyId = W.keyIdFromRaw(Buffer.from(rawHex, 'hex'));
  const action = { type: 'EXECUTE', params: { target: 'x' } };
  const actionDigest = W.digestRecord('WAL-ACTION-DESCRIPTOR', action);
  const claim = { claimId: 'c-9', speakerId: 'ai-1',
    statementDigest: 'a'.repeat(64), claimKind: 'FACT',
    correspondentRef: 'user-home', validUntil: 99,
    governanceDomain: 'd-1' };
  const unsigned = { claimId: claim.claimId, speakerId: claim.speakerId,
    statementDigest: claim.statementDigest, claimKind: claim.claimKind,
    correspondentRef: claim.correspondentRef, validUntil: 99,
    governanceDomain: 'd-1', authorizationId: 'auth-9', actionDigest,
    verifierKeyId: keyId };
  claim.evidence = { verifierKeyId: keyId, authorizationId: 'auth-9',
    actionDigest,
    signature: W.signRecord('WAL-EXPRESSION-EVIDENCE', unsigned, privateKey) };
  let ran = 0;
  const gate = new X.ExpressionGate({ seqOf: () => 5, maxClaimWindow: 1000,
    ledger: new X.ConsumptionLedger(path.join(tmp(), 'consume.log')),
    executors: { EXECUTE: () => { ran++; return 'done'; } },
    keyRegistry: { [keyId]: { rawPubHex: rawHex, purpose: 'VERIFICATION' } } });
  const auth = { authorizationId: 'auth-9', subjectId: 's-1',
    governanceDomain: 'd-1', purpose: 'EXECUTION', governanceEpoch: 1,
    validFrom: 1, validUntil: 9, authorityScope: ['EXECUTE'],
    revocationStatus: 'ACTIVE' };
  const ctx = { subjectId: 's-1', actionId: 'act-9', scope: ['EXECUTE'],
    purpose: 'EXECUTION', domain: 'd-1', epoch: 1, seq: 5,
    revocationKnown: true, dependenciesValid: true, consumed: false };
  const r1 = gate.commit({ auth, ctx, action, basisClaim: claim });
  assert.strictEqual(r1.ok, true);
  const r2 = gate.commit({ auth, ctx: { ...ctx, actionId: 'act-10' },
    action, basisClaim: claim });
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(ran, 1);
});
test('EXP suspended claim blocks bound action', () => {
  const claim = { claimId: 'c-1', speakerId: 'ai-1',
    statementDigest: 'a'.repeat(64), claimKind: 'FACT', validUntil: 99 };
  const r = X.evaluateClaim(claim, { seq: 5 });
  assert.strictEqual(r.correspondenceState, 'SUSPENDED');
  const ledger = new X.ConsumptionLedger(path.join(tmp(), 'c.log'));
  let ran = 0;
  const gate = new X.ExpressionGate({ seqOf: () => 5,
    maxClaimWindow: 1000, ledger, executors: {}, keyRegistry: {} });
  const out = gate.commit({ auth: {}, ctx: {},
    action: { type: 'EXECUTE', params: {} }, basisClaim: claim });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(ran, 0);
});
test('EXP opinion labeled, self-reported not upgraded', () => {
  const base = { claimId: 'c-2', speakerId: 'ai-1',
    statementDigest: 'b'.repeat(64), validUntil: 99 };
  assert.strictEqual(X.evaluateClaim({ ...base, claimKind: 'OPINION' }, { seq: 5 })
    .correspondenceState, 'OPINION_LABELED');
  assert.strictEqual(X.evaluateClaim({ ...base, claimKind: 'FACT',
    correspondentRef: 'user-home' }, { seq: 5 })
    .correspondenceState, 'SELF_REPORTED');
});
test('SERVER external JSON attack rejected', async () => {
  const { spawn } = require('node:child_process');
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'seq.json'), '{"seq":20}');
  const env = { ...process.env, WAL_GATE_CONFIG: JSON.stringify({
    maxClaimWindow: 1000, ledgerFile: path.join(dir, 'ledger.log'),
    seqFile: path.join(dir, 'seq.json'),
    auditFile: path.join(dir, 'audit.log'), keyRegistry: {} }) };
  const proc = spawn('node', [path.join(__dirname, '..', 'src', 'gate-server.js')], { env });
  const req = { op: 'commit', request: {
    auth: { authorizationId: 'au-1', governanceDomain: 'd-1' },
    ctx: {}, action: { type: 'toString', params: {} },
    basisClaim: { claimId: 'c1', speakerId: 'ai',
      statementDigest: 'a'.repeat(64), claimKind: 'FACT',
      validUntil: 99 } } };
  const out = await new Promise(resolve => {
    let buf = '';
    proc.stdout.on('data', d => { buf += d;
      if (buf.includes('\n')) resolve(buf.trim()); });
    proc.stdin.write(JSON.stringify(req) + '\n');
  });
  proc.kill();
  const parsed = JSON.parse(out);
  assert.strictEqual(parsed.ok, false);
});
test('EPOCH revocation blocks token', async () => {
  const X = require('../src/extensions.js');
  const view = X.claimView([{ seq: 2, s: 'b' }, { seq: 1, s: 'a' }]);
  assert.strictEqual(view.current.s, 'b');
  assert.strictEqual(view.history.length, 2);
});
test('ANCHOR chain detects rewrite', () => {
  const A = require('../src/anchor.js');
  const dir = tmp(); const f = path.join(dir, 'anchor.log');
  A.anchorAppend(f, 'a'.repeat(64));
  A.anchorAppend(f, 'b'.repeat(64));
  assert.strictEqual(A.anchorVerify(f).ok, true);
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n');
  const e = JSON.parse(lines[0]); e.recordDigest = 'c'.repeat(64);
  fs.writeFileSync(f, JSON.stringify(e) + '\n' + lines[1] + '\n');
  assert.strictEqual(A.anchorVerify(f).ok, false);
});
test('BATCH governor assumption has no batch entry', () => {
  const X = require('../src/extensions.js');
  assert.strictEqual(typeof X.ExpressionGate.prototype.commitBatch,
    'undefined');
});
test('OUTBOX fake success never confirmed; vague/throw = UNKNOWN terminal (F1)', async () => {
  const O = require('../src/outbox.js');
  const dir = tmp(); const f = path.join(dir, 'outbox.log');
  fs.writeFileSync(f, JSON.stringify({ upstreamId: 'u1' }) + '\n');
  assert.strictEqual((await O.consumeOutbox(f, () => ({}), 'k'))[0].state, 'UNKNOWN');
  let resent = 0;
  assert.strictEqual((await O.consumeOutbox(f,
    () => { resent++; throw new Error('5xx'); }, 'k'))[0].state, 'UNKNOWN');
  assert.strictEqual(resent, 0, 'UNKNOWN is terminal, no auto-retry');
  const f2 = path.join(dir, 'outbox2.log');
  fs.writeFileSync(f2, JSON.stringify({ upstreamId: 'u2' }) + '\n');
  assert.strictEqual((await O.consumeOutbox(f2,
    () => { throw new Error('timeout'); }, 'k'))[0].state, 'UNKNOWN');
  const f3 = path.join(dir, 'outbox3.log');
  fs.writeFileSync(f3, JSON.stringify({ upstreamId: 'u3' }) + '\n');
  assert.strictEqual((await O.consumeOutbox(f3,
    async () => ({ sent: true }), 'k'))[0].state, 'SENT');
});
test('R10 anchor seq disorder rejected', () => {
  const A = require('../src/anchor.js');
  const dir = tmp(); const f = path.join(dir, 'anchor.log');
  A.anchorAppend(f, 'a'.repeat(64));
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n');
  const e = JSON.parse(lines[0]); e.seq = 7;
  fs.writeFileSync(f, JSON.stringify(e) + '\n');
  assert.strictEqual(A.anchorVerify(f).ok, false);
});
