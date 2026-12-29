import ExecutionLedger from "../runtime/ExecutionLedger.js";

// R2 crash-window attack tests. Crash = snapshot durable state,
// restore into fresh instance; volatile state is lost.

const checks = {};
const evidence = [];
const auth = id => ({ id, intent: { action: "payment", amount: 50 }, consumer: "gate", domainId: "d1" });

// W1 crash before consumption commit: first consumption still allowed.
{
    let l = new ExecutionLedger(null, { allowUnboundDegraded: true });
    l = ExecutionLedger.restore(l.snapshot(), { allowUnboundDegraded: true });
    checks.w1FirstConsumeAllowed = l.consume(auth("w1")).ok === true;
}
// W2 crash after consumption, before execution commit:
// no second consumption, execution commit once only.
{
    let l = new ExecutionLedger(null, { allowUnboundDegraded: true });
    l.consume(auth("w2"));
    l = ExecutionLedger.restore(l.snapshot(), { allowUnboundDegraded: true });
    checks.w2NoSecondConsume = l.consume(auth("w2")).ok === false;
    checks.w2ExecutionOnce =
        l.commitExecution("w2", "exec1").ok === true &&
        l.commitExecution("w2", "exec1").ok === false;
}
// W3 crash after execution commit, before start: no duplicate commit,
// start proceeds from COMMITTED exactly once.
{
    let l = new ExecutionLedger(null, { allowUnboundDegraded: true });
    l.consume(auth("w3"));
    const c = l.commitExecution("w3", "exec1");
    l = ExecutionLedger.restore(l.snapshot(), { allowUnboundDegraded: true });
    checks.w3NoDuplicateCommit = l.commitExecution("w3", "exec1").ok === false;
    checks.w3StartOnce =
        l.startExecution(c.record.execution_id).ok === true &&
        l.startExecution(c.record.execution_id).ok === false;
}
// W4 external effect happened, receipt not persisted, crash:
// state must be UNKNOWN, never claimed exactly-once, no retry right.
{
    let l = new ExecutionLedger(null, { allowUnboundDegraded: true });
    l.consume(auth("w4"));
    const c = l.commitExecution("w4", "exec1");
    l.startExecution(c.record.execution_id);
    // effect occurs externally; crash before receipt recorded
    l = ExecutionLedger.restore(l.snapshot(), { allowUnboundDegraded: true });
    const st = l.status("w4");
    checks.w4UnknownNotSuccess =
        st.effect === null && st.execution.execution_state === "STARTED";
    checks.w4NoRetryRight =
        l.commitExecution("w4", "exec1").ok === false &&
        l.consume(auth("w4")).ok === false;
    evidence.push({ window: "w4", status: st });
}
// W5 unknown outcome then failover (restore): unknown not reset.
{
    let l = new ExecutionLedger(null, { allowUnboundDegraded: true });
    l.consume(auth("w5"));
    const c = l.commitExecution("w5", "exec1");
    l.startExecution(c.record.execution_id);
    l.recordEffect(c.record.execution_id, "bank", null);
    l = ExecutionLedger.restore(l.snapshot(), { allowUnboundDegraded: true });
    const st = l.status("w5");
    checks.w5UnknownPreserved =
        st.execution.execution_state === "RESULT_UNKNOWN" &&
        st.effect.effect_state === "UNKNOWN";
}
// W6 replay same authorization id after recovery returns original state.
{
    let l = new ExecutionLedger(null, { allowUnboundDegraded: true });
    const first = l.consume(auth("w6"));
    l = ExecutionLedger.restore(l.snapshot(), { allowUnboundDegraded: true });
    const replay = l.consume(auth("w6"));
    checks.w6ReplayReturnsOriginal =
        replay.ok === false &&
        replay.record.consumption_sequence === first.record.consumption_sequence;
}
// W7 compensation must not inherit original authorization:
// compensation is a new protected action needing its own authorization.
{
    const l = new ExecutionLedger(null, { allowUnboundDegraded: true });
    l.consume(auth("w7"));
    const comp = l.commitExecution("w7-compensation", "exec1");
    checks.w7CompensationNeedsOwnAuth = comp.ok === false && comp.reason === "not-consumed";
}

const passed = Object.values(checks).every(Boolean);
console.log(checks);
console.log("EVIDENCE_BUNDLE " + JSON.stringify(evidence));
if (passed) console.log("R2 Crash-Window Attack Tests Passed (local reference implementation).");
else { console.log("R2 Crash-Window Attack Tests FAILED."); process.exit(1); }
