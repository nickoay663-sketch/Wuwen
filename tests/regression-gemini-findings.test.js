import AuthorizationSequencer, { digest } from "../runtime/AuthorizationSequencer.js";
import ExecutionLedger from "../runtime/ExecutionLedger.js";
import { ComponentRegistry } from "../runtime/PolicyComparator.js";

// Regression attacks for the seven Gemini static-audit findings.
const checks = {};

// 1 recordEffect append-only: UNKNOWN event retained after later receipt
{
    const l = new ExecutionLedger();
    l.consume({ id: "g1", intent: { action: "payment", amount: 1 } });
    const c = l.commitExecution("g1", "exec1");
    l.startExecution(c.record.execution_id);
    l.recordEffect(c.record.execution_id, "bank", null);
    const later = l.recordEffect(c.record.execution_id, "bank", "receipt-123");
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
    checks.g2Clean = s.verifyVoucher(v, expected).ok === true;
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
    let l = new ExecutionLedger();
    l = ExecutionLedger.restore(l.snapshot()); // crash window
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
    const l = new ExecutionLedger();
    l.consume({ id: "g11", intent: {}, domainId: "d1" });
    const ex = l.commitExecution("g11", "e").record;
    checks.g11EffectBeforeStartRefused =
        l.recordEffect(ex.execution_id, "t", "r").ok === false;
    l.startExecution(ex.execution_id);
    l.recordEffect(ex.execution_id, "t", null);
    l.recordEffect(ex.execution_id, "t", "receipt-1");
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

const passed = Object.values(checks).every(Boolean);
console.log(checks);
if (passed) console.log("Gemini Findings Regression Tests Passed (local reference implementation).");
else { console.log("Gemini Findings Regression Tests FAILED."); process.exit(1); }
