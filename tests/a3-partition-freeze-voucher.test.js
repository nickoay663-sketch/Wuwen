import AuthorizationSequencer, { digest } from "../runtime/AuthorizationSequencer.js";

// A3-3 partition refusal, A3-5 freeze/consume ordering, A3-6 voucher binding.
// Kept as three separate sections; not merged into one composite verdict.

const checks = {};
const auth = id => ({ id, intent: { action: "payment", amount: 50, to: "seller" }, domainId: "d1", nonce: "n-"+id, expiresAt: Date.now()+60000, executorId: "e1" });

// A3-3: unreachable sequencer, old approval/epoch/cache cannot release.
{
    const s = new AuthorizationSequencer();
    const okFirst = s.consume(s.epoch, auth("p1"));
    s.setReachable(false);
    const duringPartition = s.consume(s.epoch, auth("p2"));
    const freezeDuring = s.freeze(s.epoch);
    s.setReachable(true);
    const afterReconnect = s.consume(s.epoch, auth("p2"));
    checks.a33PartitionRefuses = duringPartition.ok === false;
    checks.a33FreezeUnconfirmedNotSuccess = freezeDuring.ok === false;
    checks.a33NoBackfillExecution = afterReconnect.ok === true && s.query("p2") !== null;
    checks.a33PriorUnaffected = okFirst.ok === true;
}

// A3-5: freeze and consume share one sequence; order decides.
{
    const s = new AuthorizationSequencer();
    const before = s.consume(s.epoch, auth("f1"));
    const f = s.freeze(s.epoch);
    const after = s.consume(s.epoch, auth("f2"));
    checks.a35ConsumeBeforeFreezeStands = before.ok === true && s.query("f1") !== null;
    checks.a35ConsumeAfterFreezeRefused = after.ok === false && after.reason === "frozen";
    checks.a35SequenceOrdered =
        before.voucher.seq < f.record.seq;
    // failover then resubmit freeze/consume: old epoch refused
    const oldEpoch = s.epoch;
    s.failover();
    checks.a35OldEpochRefusedAfterFailover =
        s.consume(oldEpoch, auth("f3")).ok === false;
}

// A3-6: voucher binding; any field change fails verification.
{
    const s = new AuthorizationSequencer();
    const r = s.consume(s.epoch, auth("v1"));
    const v = r.voucher;
    const expected = { ...v };
    checks.a36CleanVerifies = s.verifyVoucher(v, expected, "e1").ok === true;
    for (const [name, mutate] of [
        ["targetDigest", x => { x.intentDigest = digest({ action: "payment", amount: 5000 }); }],
        ["domainId", x => { x.domainId = "other-domain"; }],
        ["seq", x => { x.seq = v.seq + 1; }],
        ["authorizationId", x => { x.authorizationId = "v2"; }],
        ["epoch", x => { x.epoch = v.epoch + 1; }]
    ]) {
        const t = { ...v };
        mutate(t);
        checks["a36Tamper_" + name] = s.verifyVoucher(t, expected, "e1").ok === false;
    }
    // Canonicalization: key order does not change digest; different
    // values do. No ambiguity between types.
    checks.a36CanonicalKeyOrder =
        digest({ a: 1, b: 2 }) === digest({ b: 2, a: 1 });
    checks.a36CanonicalTypeDistinct =
        digest({ a: 1 }) !== digest({ a: "1" });
    // Replay of consumed voucher as new consumption refused.
    checks.a36ReplayRefused = s.consume(s.epoch, auth("v1")).ok === false;
}

const passed = Object.values(checks).every(Boolean);
console.log(checks);
if (passed) console.log("A3-3/A3-5/A3-6 Attack Tests Passed (local reference implementation).");
else { console.log("A3-3/A3-5/A3-6 Attack Tests FAILED."); process.exit(1); }
