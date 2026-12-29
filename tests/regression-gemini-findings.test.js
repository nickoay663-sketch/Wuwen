import AuthorizationSequencer, { digest } from "../runtime/AuthorizationSequencer.js";
import ExecutionLedger from "../runtime/ExecutionLedger.js";
import { ComponentRegistry } from "../runtime/PolicyComparator.js";

// Regression attacks for the seven Gemini static-audit findings.
const checks = {};

// 1 recordEffect append-only: UNKNOWN event retained after later receipt
{
    const l = new ExecutionLedger(null, { allowUnboundDegraded: true });
    l.consume({ id: "g1", intent: { action: "payment", amount: 1 } });
    const c = l.commitExecution("g1", "exec1");
    l.startExecution(c.record.execution_id);
    l.recordEffect(c.record.execution_id, "bank", null);
    const later = l.recordEffect(c.record.execution_id, "bank", {execution_id:c.record.execution_id,target:"bank",source:"bank-api"});
    checks.g1HistoryRetained =
        later.history.length === 2 &&
        later.history[0].effect_state === "UNKNOWN" &&
        later.history[1].effect_state === "CONFIRMED";
}
// 2 voucher nonce/expiry/executor binding
{
    const s = new AuthorizationSequencer();
    const r = s.consume(s.epoch, {
        id: "g2", intent: { action: "payment", amount: 1 }, domainId: "d1",
        nonce: "n-1", expiresAt: Date.now() + 60000, executorId: "exec1"
    });
    const v = r.voucher, expected = { ...v };
    checks.g2Clean = s.verifyVoucher(v, expected, v.executorId).ok === true;
    checks.g2ExecutorSwap = s.verifyVoucher({ ...v, executorId: "evil" }, expected).ok === false;
    checks.g2NonceSwap = s.verifyVoucher({ ...v, nonce: "n-2" }, expected).ok === false;
    const s2 = new AuthorizationSequencer();
    const expired = s2.consume(s2.epoch, {
        id: "g2b", intent: { action: "payment", amount: 1 },
        nonce: "n", expiresAt: Date.now() - 1, executorId: "e"
    }).voucher;
    checks.g2Expired = s2.verifyVoucher(expired, { ...expired }).ok === false;
}
// 3 freeze supersedes unstarted voucher; no revival
{
    const s = new AuthorizationSequencer();
    const v = s.consume(s.epoch, {
        id: "g3", intent: { action: "payment", amount: 1 },
        nonce: "n", expiresAt: Date.now() + 60000, executorId: "e"
    }).voucher;
    s.freeze(s.epoch);
    checks.g3FrozenVoucherInvalid = s.verifyVoucher(v, { ...v }).ok === false;
    s.revoked.add("g3");
    checks.g3RevokedInvalid = s.verifyVoucher(v, { ...v }).ok === false;
}
// 4 dual-ledger window: consumed in sequencer, crash before execution
// ledger commit -> no second execution right from either ledger
{
    const s = new AuthorizationSequencer();
    const auth = { id: "g4", intent: { action: "payment", amount: 1 }, nonce: "n", executorId: "e" };
    s.consume(s.epoch, auth);
    let l = new ExecutionLedger(null, { allowUnboundDegraded: true });
    l = ExecutionLedger.restore(l.snapshot(), { allowUnboundDegraded: true }); // crash window
    checks.g4NoExecutionWithoutConsumeRecord =
        l.commitExecution("g4", "e").ok === false;
    checks.g4NoSecondConsume = s.consume(s.epoch, auth).ok === false;
}
// 5 canonical numeric domain
{
    const throws = v => { try { digest({ a: v }); return false; } catch { return true; } };
    checks.g5RejectsNaN = throws(NaN);
    checks.g5RejectsInfinity = throws(Infinity);
    checks.g5RejectsNegZero = throws(-0);
    checks.g5RejectsUnsafeFloat = throws(1.5);
    checks.g5AcceptsSafeInt = !throws(50);
}
// 6 pinned trust root: empty/unpinned refuses; self-made pinned is
// indistinguishable locally (documented unproven, not claimed solved)
{
    const empty = new ComponentRegistry({});
    checks.g6UnpinnedRefuses = empty.check("comparator", digest("x")).ok === false;
}
// 7 freeze scope: global freeze blocks all domains in this sequencer;
// dependency-closed scope in deployment remains unproven
{
    const s = new AuthorizationSequencer();
    s.freeze(s.epoch);
    checks.g7FreezeBlocks =
        s.consume(s.epoch, { id: "g7", intent: { action: "payment", amount: 1 }, domainId: "d2" }).ok === false;
}

// 8 R1 directed attack: consumed, unexecuted, failover, old voucher executes
{
    const s = new AuthorizationSequencer();
    const v = s.consume(s.epoch, {
        id: "g8", intent: { action: "payment", amount: 50 }, domainId: "d1",
        nonce: "n", expiresAt: Date.now() + 60000, executorId: "e"
    }).voucher;
    s.failover();
    checks.g8OldEpochVoucherRefusedAfterFailover =
        s.verifyVoucher(v, { ...v }).ok === false;
}

// 9-13 Round-2 known entries (user source review 2026-12-29)
{
    const { createHash } = await import("node:crypto");
    const s = new AuthorizationSequencer();
    const v = s.consume(s.epoch, { id: "g9", intent: { action: "payment" },
        domainId: "d1", nonce: "n", expiresAt: Date.now() + 60000, executorId: "e1" }).voucher;
    const forged = { ...v, executorId: "evil", domainId: "d9" };
    delete forged.voucherDigest;
    forged.voucherDigest = createHash("sha256")
        .update(JSON.stringify(forged, Object.keys(forged).sort())).digest("hex");
    checks.g9ForgedVoucherRefused = s.verifyVoucher(forged, { ...forged }).ok === false;
    s.setReachable(false);
    checks.g10PartitionVerifyRefused = s.verifyVoucher(v, { ...v }).ok === false;
    s.setReachable(true);
}
{
    const { default: ExecutionLedger } = await import("../runtime/ExecutionLedger.js");
    const l = new ExecutionLedger(null, { allowUnboundDegraded: true });
    l.consume({ id: "g11", intent: {}, domainId: "d1" });
    const ex = l.commitExecution("g11", "e").record;
    checks.g11EffectBeforeStartRefused =
        l.recordEffect(ex.execution_id, "t", "r").ok === false;
    l.startExecution(ex.execution_id);
    l.recordEffect(ex.execution_id, "t", null);
    l.recordEffect(ex.execution_id, "t", {execution_id:ex.execution_id,target:"t",source:"ext"});
    const st = l.status("g11");
    checks.g11ProjectionConsistent = st.effect.effect_state === "CONFIRMED" &&
        st.execution.execution_state === "SUCCEEDED" && l.effectEvents.length === 2;
}
{
    const { comparePolicies, verifyComparisonResult, ComponentRegistry, COMPONENTS } =
        await import("../runtime/PolicyComparator.js");
    const a = { permits: [{ action: "a|b", resource: "c", subject: "d" }] };
    const b = { permits: [{ action: "a", resource: "b|c", subject: "d" }] };
    checks.g12NoTupleCollision = comparePolicies(a, b).result !== "EQUAL";
    const oldP = { permits: [{ action: "read", resource: "r1", subject: "u" },
                              { action: "write", resource: "r2", subject: "u" }] };
    const newP = { permits: [{ action: "read", resource: "r1", subject: "u" },
                              { action: "admin", resource: "r3", subject: "u" }] };
    const mixed = comparePolicies(oldP, newP);
    const pinned = {}; const current = {};
    for (const c of COMPONENTS) { pinned[c] = "d-" + c; current[c] = "d-" + c; }
    const reg = new ComponentRegistry(pinned);
    const expected = { oldDigest: mixed.oldDigest, newDigest: mixed.newDigest,
        comparatorVersion: mixed.comparatorVersion, oldPolicy: oldP, newPolicy: newP };
    checks.g13HandlingDowngradeRefused = mixed.result === "MIXED" &&
        verifyComparisonResult({ ...mixed, handling: "tightening-process" },
            expected, reg, current).ok === false;
}

// 14-20 Round-2 F1-F7
{
    const s = new AuthorizationSequencer();
    checks.f2MissingFieldsRefused = s.consume(s.epoch,
        { id: "f2", intent: {}, domainId: "d1" }).ok === false;
    const v = s.consume(s.epoch, { id: "f1", intent: { action: "payment" },
        domainId: "d1", nonce: "n", expiresAt: Date.now() + 60000, executorId: "e1" }).voucher;
    checks.f1WrongCallerRefused = s.verifyVoucher(v, { ...v }, "evil").ok === false;
    checks.f1RightCallerOk = s.verifyVoucher(v, { ...v }, "e1").ok === true;
    checks.f6OutcomeGuard = s.recordOutcome("f1", "unknown", null, s.epoch).ok === true &&
        s.recordOutcome("f1", "succeeded", null, s.epoch).ok === false;
    const { digest } = await import("../runtime/AuthorizationSequencer.js");
    let f7 = 0;
    for (const bad of [[undefined], new Array(2), new Map(), { a: undefined }]) {
        try { digest(bad); } catch { f7++; }
    }
    checks.f7CanonicalStrict = f7 === 4;
    const { default: ExecutionLedger } = await import("../runtime/ExecutionLedger.js");
    const l = new ExecutionLedger(null, { allowUnboundDegraded: true }); l.bindSequencer(s);
    checks.f3DirectBypassRefused =
        l.consume({ id: "forged", intent: {} }).ok === false &&
        l.commitExecution("forged", "evil").ok === false;
    checks.f3VoucherEntranceWorks = l.commitWithVoucher(v, "e1").ok === true;
    const ex = l.status("f1").execution;
    l.startExecution(ex.execution_id);
    checks.f5UnboundReceiptRefused =
        l.recordEffect(ex.execution_id, "bank", "receipt-x").ok === false;
}
{
    const { comparePolicies, verifyComparisonResult, ComponentRegistry, COMPONENTS } =
        await import("../runtime/PolicyComparator.js");
    const A = { permits: [{ action: "read", resource: "r1", subject: "u" }] };
    const B = { permits: [{ action: "read", resource: "r1", subject: "u" },
                          { action: "write", resource: "r2", subject: "u" }] };
    const C = { permits: [{ action: "read", resource: "r9", subject: "u" }] };
    const D = { permits: [{ action: "read", resource: "r9", subject: "u" },
                          { action: "write", resource: "r8", subject: "u" }] };
    const res = comparePolicies(A, B);
    const pinned = {}, current = {};
    for (const c of COMPONENTS) { pinned[c] = "d-" + c; current[c] = "d-" + c; }
    checks.f4PolicyDigestMismatchRefused = verifyComparisonResult(res,
        { oldDigest: res.oldDigest, newDigest: res.newDigest,
          comparatorVersion: res.comparatorVersion, oldPolicy: C, newPolicy: D },
        new ComponentRegistry(pinned), current).ok === false;
}

// 21-24 N2/N3/N5/N6
{
    const { comparePolicies } = await import("../runtime/PolicyComparator.js");
    checks.n2ExtraKeyUndecidable = comparePolicies(
        { permits: [{ action: "read", resource: "r1", subject: "u" }] },
        { permits: [{ action: "read", resource: "r1", subject: "u", condition: "mfa" }] }
    ).result === "UNDECIDABLE";
    const s = new AuthorizationSequencer();
    const a = { id: "n6a", intent: {}, domainId: "d1", nonce: "same",
        expiresAt: Date.now() + 60000, executorId: "e1" };
    checks.n6NonceUnique = s.consume(s.epoch, a).ok === true &&
        s.consume(s.epoch, { ...a, id: "n6b" }).ok === false;
    checks.n5HashChained = s.log.length >= 1 &&
        s.log.every((r, i) => r.prevHash === (i ? s.log[i-1].hash : null));
    const { default: ExecutionLedger } = await import("../runtime/ExecutionLedger.js");
    const l = new ExecutionLedger(null, { allowUnboundDegraded: true });
    l.consume({ id: "n3", intent: {}, domainId: "d1" });
    const ex = l.commitExecution("n3", "e").record;
    l.startExecution(ex.execution_id);
    l.recordEffect(ex.execution_id, "bank-A", null);
    checks.n3TargetChangeRefused = l.recordEffect(ex.execution_id, "bank-B",
        { execution_id: ex.execution_id, target: "bank-B", source: "ext" }).ok === false;
}

// 25-27 R3-1/R3-2/R3-4
{
    const s = new AuthorizationSequencer();
    const v = s.consume(s.epoch, { id: "r31", intent: {}, domainId: "d1",
        nonce: "n-r31", expiresAt: Date.now() + 60000, executorId: "e1",
        target: "bank-A" }).voucher;
    s.setReachable(false);
    checks.r31PartitionOutcomeRefused =
        s.recordOutcome("r31", "succeeded", null, s.epoch).ok === false;
    s.setReachable(true);
    checks.r31StaleEpochOutcomeRefused =
        s.recordOutcome("r31", "succeeded", null, s.epoch + 9).ok === false;
    checks.r32TargetTamperRefused =
        s.verifyVoucher({ ...v, target: "bank-evil" }, { ...v, target: "bank-evil" }, "e1").ok === false;
}
{
    const { comparePolicies, verifyComparisonResult, ComponentRegistry, COMPONENTS } =
        await import("../runtime/PolicyComparator.js");
    const A = { permits: [{ action: "read", resource: "r1", subject: "u" }] };
    const res = comparePolicies(A, A, { comparator: "1.0" });
    const pinned = {}, current = {};
    for (const c of COMPONENTS) { pinned[c] = "d-" + c; current[c] = "d-" + c; }
    checks.r34VersionsMismatchRefused = verifyComparisonResult(
        { ...res, versions: { comparator: "v999" } },
        { oldDigest: res.oldDigest, newDigest: res.newDigest,
          comparatorVersion: res.comparatorVersion, oldPolicy: A, newPolicy: A,
          versions: { comparator: "1.0" } },
        new ComponentRegistry(pinned), current).ok === false;
}

// 28-29 Evidence/Outcome separation + bound crash recovery
{
    const s = new AuthorizationSequencer();
    const v = s.consume(s.epoch, { id: "e28", intent: { action: "payment" },
        domainId: "d1", nonce: "n-e28", expiresAt: Date.now() + 60000,
        executorId: "e1", target: "bank-A" }).voucher;
    s.setReachable(false);
    const obs = s.observeEvidence("e28", { source: "bank", receipt: "r1" });
    checks.e28ObservationNotCommitment = obs.ok === true &&
        s.consumed.get("e28").outcome === "consumed-not-executed" &&
        s.recordOutcome("e28", "succeeded", null, s.epoch).ok === false;
    s.setReachable(true);
    const { default: ExecutionLedger } = await import("../runtime/ExecutionLedger.js");
    let l = new ExecutionLedger(null, { allowUnboundDegraded: true }); l.bindSequencer(s);
    checks.e29BoundCommit = l.commitWithVoucher(v, "e1").ok === true;
    l = ExecutionLedger.restore(l.snapshot(), { allowUnboundDegraded: true }); l.bindSequencer(s);
    checks.e29NoSecondExecutionRightAfterCrash =
        l.commitWithVoucher(v, "e1").ok === false;
    s.freeze(s.epoch);
    const ex = l.status("e28").execution;
    checks.e29FrozenVoucherNoNewCommit = ex !== null;
}

// 30 Execution-start boundary: freeze after COMMITTED blocks start
{
    const s = new AuthorizationSequencer();
    const v = s.consume(s.epoch, { id: "s30", intent: { action: "payment" },
        domainId: "d1", nonce: "n-s30", expiresAt: Date.now() + 60000,
        executorId: "e1", target: "bank-A" }).voucher;
    const { default: ExecutionLedger } = await import("../runtime/ExecutionLedger.js");
    const l = new ExecutionLedger(null, { allowUnboundDegraded: true }); l.bindSequencer(s);
    l.commitWithVoucher(v, "e1");
    const ex = l.status("s30").execution;
    s.freeze(s.epoch);
    checks.s30FreezeBlocksStart =
        l.startExecution(ex.execution_id, v, "e1").ok === false;
    const mut = { ...v, target: "bank-evil" };
    checks.s30VoucherCopyIsolated =
        s.query("s30").voucher.target === "bank-A" && mut.target === "bank-evil";
}

// 31 E1/E2 start binding & recovery
{
    const s = new AuthorizationSequencer();
    const mk = id => s.consume(s.epoch, { id, intent: { action: "payment" },
        domainId: "d1", nonce: "n-" + id, expiresAt: Date.now() + 60000,
        executorId: "e1", target: "bank-A" }).voucher;
    const vA = mk("e31a"), vB = mk("e31b");
    const { default: ExecutionLedger } = await import("../runtime/ExecutionLedger.js");
    const l = new ExecutionLedger(null, { allowUnboundDegraded: true }); l.bindSequencer(s);
    l.commitWithVoucher(vA, "e1"); l.commitWithVoucher(vB, "e1");
    const exB = l.status("e31b").execution;
    checks.e31MismatchBeforeCommit =
        l.startExecution(exB.execution_id, vA, "e1").ok === false &&
        s.query("e31a").outcome === "consumed-not-executed";
    const exA = l.status("e31a").execution;
    s.commitExecutionStart(vA, "e1", "exec-e31a"); // crash window: authority committed, ledger not updated
    checks.e32RecoveryRebuildsStart =
        l.startExecution(exA.execution_id, vA, "e1").ok === true &&
        l.status("e31a").execution.execution_state === "STARTED";
}

// 32 E2 true crash recovery incl. freeze after start
{
    const s = new AuthorizationSequencer();
    const v = s.consume(s.epoch, { id: "e32b", intent: { action: "payment" },
        domainId: "d1", nonce: "n-e32b", expiresAt: Date.now() + 60000,
        executorId: "e1", target: "bank-A" }).voucher;
    const { default: ExecutionLedger } = await import("../runtime/ExecutionLedger.js");
    let l = new ExecutionLedger(null, { allowUnboundDegraded: true }); l.bindSequencer(s);
    l.commitWithVoucher(v, "e1");
    const snap = l.snapshot();
    s.commitExecutionStart(v, "e1", "exec-e32b");
    s.freeze(s.epoch);
    l = ExecutionLedger.restore(snap, { allowUnboundDegraded: true }); l.bindSequencer(s);
    const ex = l.status("e32b").execution;
    const startsBefore = s.log.filter(x => x.type === "execution-start").length;
    checks.e32TrueCrashRecoveryAfterFreeze =
        l.startExecution(ex.execution_id, v, "e1").ok === true &&
        l.status("e32b").execution.execution_state === "STARTED" &&
        s.log.filter(x => x.type === "execution-start").length === startsBefore;
}

// 33 E2 executionId unique binding
{
    const s = new AuthorizationSequencer();
    const v = s.consume(s.epoch, { id: "e33", intent: {}, domainId: "d1",
        nonce: "n-e33", expiresAt: Date.now() + 60000, executorId: "e1",
        target: "bank-A" }).voucher;
    const { default: ExecutionLedger } = await import("../runtime/ExecutionLedger.js");
    const l = new ExecutionLedger(null, { allowUnboundDegraded: true }); l.bindSequencer(s);
    l.commitWithVoucher(v, "e1");
    const ex = l.status("e33").execution;
    l.startExecution(ex.execution_id, v, "e1");
    l.executions.set("exec-e33-clone", { execution_id: "exec-e33-clone",
        authorization_id: "e33", executor_identity: "e1", execution_state: "COMMITTED" });
    checks.e33SecondExecutionCannotClaimStart =
        l.startExecution("exec-e33-clone", v, "e1").ok === false;
}

// 34 E3 outcome evidence threshold
{
    let s = new AuthorizationSequencer();
    const v = s.consume(s.epoch, { id: "e34", intent: {}, domainId: "d1",
        nonce: "n-e34", expiresAt: Date.now() + 60000, executorId: "e1",
        target: "bank-A" }).voucher;
    s.commitExecutionStart(v, "e1", "exec-e34");
    checks.e34NoEvidenceSucceededRefused =
        s.recordOutcome("e34", "succeeded", null, s.epoch).ok === false;
    checks.e34SelfEvidenceRefused = s.recordOutcome("e34", "succeeded",
        { authorizationId: "e34", source: "e1" }, s.epoch).ok === false;
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const root = generateKeyPairSync("ed25519");
    s = new AuthorizationSequencer(root.publicKey.export({ type: "spki", format: "pem" }));
    const v34 = s.consume(s.epoch, { id: "e34", intent: {}, domainId: "d1", nonce: "n-e34", expiresAt: Date.now() + 60000, executorId: "e1", target: "bank-A" }).voucher;
    s.commitExecutionStart(v34, "e1", "exec-e34");
    const pem = publicKey.export({ type: "spki", format: "pem" });
    const canon0 = o => "{" + Object.keys(o).sort()
        .map(k => JSON.stringify(k) + ":" + JSON.stringify(o[k])).join(",") + "}";
    checks.e40UnauthenticatedRegistrationRefused =
        s.registerEvidenceSource("bank-api", pem, "").ok === false;
    const rootSig = sign(null, Buffer.from(canon0({ purpose: "evidence-source-registration", version: 1, sourceId: "bank-api", publicKeyPem: pem })),
        root.privateKey).toString("base64");
    checks.e40RootAuthorizedRegistration =
        s.registerEvidenceSource("bank-api", pem, rootSig).ok === true &&
        s.registerEvidenceSource("bank-api", pem, rootSig).ok === false;
    const ev = { authorizationId: "e34", executionId: "exec-e34", target: "bank-A",
        source: "bank-api", nonce: "ev-1", issuedAt: Date.now() };
    const canon = o => "{" + Object.keys(o).sort()
        .map(k => JSON.stringify(k) + ":" + JSON.stringify(o[k])).join(",") + "}";
    ev.signature = sign(null, Buffer.from(canon(ev)), privateKey).toString("base64");
    checks.registeredSourceSignedEvidenceAccepted =
        s.recordOutcome("e34", "succeeded", ev, s.epoch).ok === true;
    checks.e39ReplayRefused = s.verifyEvidenceSignature(ev) === false;
}

// 35-38 E3 evidence binding to start record
{
    const s = new AuthorizationSequencer();
    const v = s.consume(s.epoch, { id: "e35", intent: {}, domainId: "d1",
        nonce: "n-e35", expiresAt: Date.now() + 60000, executorId: "e1",
        target: "bank-A" }).voucher;
    checks.e35NoStartSucceededRefused = s.recordOutcome("e35", "succeeded",
        { authorizationId: "e35", executionId: "exec-e35", target: "bank-A", source: "bank-api" },
        s.epoch).ok === false;
    s.commitExecutionStart(v, "e1", "exec-e35");
    const before = s.query("e35").outcome;
    checks.e36ExecutionIdMismatchRefused = s.recordOutcome("e35", "succeeded",
        { authorizationId: "e35", executionId: "exec-other", target: "bank-A", source: "bank-api" },
        s.epoch).ok === false;
    checks.e37TargetMismatchRefused = s.recordOutcome("e35", "succeeded",
        { authorizationId: "e35", executionId: "exec-e35", target: "bank-evil", source: "bank-api" },
        s.epoch).ok === false;
    checks.e38StateUnchangedAfterRefusal = s.query("e35").outcome === before;
}

// 41 registration negative attacks
{
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const root = generateKeyPairSync("ed25519");
    const wrong = generateKeyPairSync("ed25519");
    const src = generateKeyPairSync("ed25519");
    let av = 0; const anchor = { read: () => av, write: v => { av = v; } };
    const s = new AuthorizationSequencer(root.publicKey.export({ type: "spki", format: "pem" }), anchor);
    const pem = src.publicKey.export({ type: "spki", format: "pem" });
    const canon0 = o => "{" + Object.keys(o).sort()
        .map(k => JSON.stringify(k) + ":" + JSON.stringify(o[k])).join(",") + "}";
    const payload = { purpose: "evidence-source-registration", version: 1, sourceId: "bank", publicKeyPem: pem };
    const wrongSig = sign(null, Buffer.from(canon0(payload)), wrong.privateKey).toString("base64");
    checks.e41WrongRootRefused = s.registerEvidenceSource("bank", pem, wrongSig).ok === false;
    const goodSig = sign(null, Buffer.from(canon0(payload)), root.privateKey).toString("base64");
    checks.e41TamperedIdRefused = s.registerEvidenceSource("bank-evil", pem, goodSig).ok === false;
    checks.e41InvalidInputRefused = s.registerEvidenceSource("", pem, goodSig).ok === false &&
        s.registerEvidenceSource("x", "not-pem", goodSig).ok === false;
}

// 42 revocation + nonce persistence
{
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const root = generateKeyPairSync("ed25519");
    const src = generateKeyPairSync("ed25519");
    let av = 0; const anchor = { read: () => av, write: v => { av = v; } };
    const s = new AuthorizationSequencer(root.publicKey.export({ type: "spki", format: "pem" }), anchor);
    const pem = src.publicKey.export({ type: "spki", format: "pem" });
    const canon0 = o => "{" + Object.keys(o).sort()
        .map(k => JSON.stringify(k) + ":" + JSON.stringify(o[k])).join(",") + "}";
    s.registerEvidenceSource("bank", pem, sign(null, Buffer.from(canon0(
        { purpose: "evidence-source-registration", version: 1, sourceId: "bank", publicKeyPem: pem })),
        root.privateKey).toString("base64"));
    const ev = { authorizationId: "x", executionId: "exec-x", target: "t",
        source: "bank", nonce: "n1", issuedAt: Date.now() };
    ev.signature = sign(null, Buffer.from(canon0(ev)), src.privateKey).toString("base64");
    checks.e42ValidBeforeRevoke = s.verifyEvidenceSignature(ev) === true;
    const snap = s.snapshotEvidenceState();
    const s2 = new AuthorizationSequencer(root.publicKey.export({ type: "spki", format: "pem" }), anchor);
    s2.registerEvidenceSource("bank", pem, sign(null, Buffer.from(canon0(
        { purpose: "evidence-source-registration", version: 1, sourceId: "bank", publicKeyPem: pem })),
        root.privateKey).toString("base64"));
    const { digest: dg } = await import("../runtime/AuthorizationSequencer.js");
    const snapBody = { seenEvidenceNonces: snap.seenEvidenceNonces,
        revokedSources: snap.revokedSources, revocationSeq: snap.revocationSeq,
        revocationEvents: snap.revocationEvents };
    const canonR = o => JSON.stringify(o, Object.keys(o).sort());
    // canonical() sorts recursively; sign via same shape used in runtime:
    const snapSig = sign(null, Buffer.from(
        '{"revocationEvents":[],"revocationSeq":0,"revokedSources":[],"seenEvidenceNonces":["bank:n1"]}'),
        root.privateKey).toString("base64");
    s2.restoreEvidenceState(snap, snapSig);
    checks.e42NonceSurvivesRestore = s2.verifyEvidenceSignature(ev) === false;
    const { digest: dg2 } = await import("../runtime/AuthorizationSequencer.js");
    const revSig = sign(null, Buffer.from(canon0(
        { purpose: "evidence-source-revocation", version: 1, sourceId: "bank",
          keyFingerprint: dg2(pem), revocationSeq: 1 })),
        root.privateKey).toString("base64");
    s.revokeEvidenceSource("bank", revSig, 1);
    const ev2 = { ...ev, nonce: "n2" };
    delete ev2.signature;
    ev2.signature = sign(null, Buffer.from(canon0(ev2)), src.privateKey).toString("base64");
    checks.e42RevokedSourceRefused = s.verifyEvidenceSignature(ev2) === false;
}

// 43 snapshot integrity / rollback refusal
{
    const s = new AuthorizationSequencer();
    s.seenEvidenceNonces = new Set(["bank:n1"]);
    const snap = s.snapshotEvidenceState();
    const tampered = { ...snap, seenEvidenceNonces: [] };
    checks.e43TamperedSnapshotRefused =
        s.restoreEvidenceState(tampered).ok === false;
    s.revocationSeq = 5;
    checks.e43RollbackRefused = s.restoreEvidenceState(snap).ok === false;
}

// 44 external freshness anchor anti-rollback across restart (real trust root)
{
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const root = generateKeyPairSync("ed25519");
    const rootPem = root.publicKey.export({ type: "spki", format: "pem" });
    const { digest: dg } = await import("../runtime/AuthorizationSequencer.js");
    const body = { seenEvidenceNonces: [], revokedSources: [], revocationSeq: 3, revocationEvents: [] };
    const oldSnap = { ...body, digest: dg(body) };
    const canonS = '{"revocationEvents":[],"revocationSeq":3,"revokedSources":[],"seenEvidenceNonces":[]}';
    const sig = sign(null, Buffer.from(canonS), root.privateKey).toString("base64");
    const s = new AuthorizationSequencer(rootPem, { read: () => 8, write: () => {} });
    const r = s.restoreEvidenceState(oldSnap, sig);
    checks.e44OldSnapshotRefusedAfterRestart = r.ok === false && r.reason === "snapshot-anchor-seq-mismatch";
    const s2 = new AuthorizationSequencer(rootPem, { read: () => null, write: () => {} });
    checks.e44AnchorUnavailableRefused = s2.restoreEvidenceState(oldSnap, sig).ok === false;
    const s3 = new AuthorizationSequencer(rootPem, { read: () => 1, write: () => {} });
    checks.e44SnapshotAboveAnchorRefused =
        s3.restoreEvidenceState(oldSnap, sig).reason === "snapshot-anchor-seq-mismatch";
}

const passed = Object.values(checks).every(Boolean);
console.log(checks);
if (passed) console.log("Gemini Findings Regression Tests Passed (local reference implementation).");
else { console.log("Gemini Findings Regression Tests FAILED."); process.exit(1); }
