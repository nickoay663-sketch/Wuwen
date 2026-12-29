import AuthorizationSequencer from "../runtime/AuthorizationSequencer.js";

// R1 attack tests: dual master, partition, failover.
// Evidence bundle printed for third-party replay.

const checks = {};
const evidence = [];

// Dual master: old epoch cannot commit after failover.
{
    const s = new AuthorizationSequencer();
    const oldEpoch = s.epoch;
    const auth = { id: "a1", intent: { action: "payment", amount: 50 }, domainId: "d1", nonce: "n-a1", expiresAt: Date.now()+60000, executorId: "e1" };
    const first = s.consume(oldEpoch, auth);
    const newEpoch = s.failover();
    const oldMasterRetry = s.consume(oldEpoch, { id: "a2", intent: { action: "payment", amount: 999 }, domainId: "d1", nonce: "n-a2", expiresAt: Date.now()+60000, executorId: "e1" });
    const oldMasterFreeze = s.freeze(oldEpoch);
    checks.firstConsumeOk = first.ok === true;
    checks.oldMasterFenced = oldMasterRetry.ok === false && oldMasterRetry.reason === "stale-epoch-fenced";
    checks.oldMasterCannotFreeze = oldMasterFreeze.ok === false;
    evidence.push({ scenario: "dual-master", oldEpoch, newEpoch, first, oldMasterRetry });
}

// Same authorization consumed once across failover (R2 overlap).
{
    const s = new AuthorizationSequencer();
    const auth = { id: "b1", intent: { action: "disclose-address", to: "buyer" }, domainId: "d1", nonce: "n-b1", expiresAt: Date.now()+60000, executorId: "e1" };
    const first = s.consume(s.epoch, auth);
    s.failover();
    const replay = s.consume(s.epoch, auth);
    checks.noSecondExecutionRight = first.ok === true && replay.ok === false;
    checks.priorQueryable = s.query("b1") !== null;
    evidence.push({ scenario: "failover-replay", first, replay });
}

// Partition: unreachable sequencer refuses, no cache fallback.
{
    const s = new AuthorizationSequencer();
    s.setReachable(false);
    const r = s.consume(s.epoch, { id: "c1", intent: { action: "payment", amount: 1 }, domainId: "d1", nonce: "n-c1", expiresAt: Date.now()+60000, executorId: "e1" });
    checks.partitionRefuses = r.ok === false && r.reason === "sequencer-unreachable";
    evidence.push({ scenario: "partition", r });
}

// Freeze in sequence blocks later consumption; prior consumption
// is reported as consumed, not retroactively undone.
{
    const s = new AuthorizationSequencer();
    const before = s.consume(s.epoch, { id: "d1a", intent: { action: "send-message" }, domainId: "d1", nonce: "n-d1a", expiresAt: Date.now()+60000, executorId: "e1" });
    const f = s.freeze(s.epoch);
    const after = s.consume(s.epoch, { id: "d1b", intent: { action: "send-message" }, domainId: "d1", nonce: "n-d1b", expiresAt: Date.now()+60000, executorId: "e1" });
    checks.freezeBlocksLater = f.ok === true && after.ok === false && after.reason === "frozen";
    checks.priorNotUndone = before.ok === true && s.query("d1a").outcome === "consumed-not-executed";
    evidence.push({ scenario: "freeze-order", before, f, after });
}

// Revoke before consume blocks; unknown outcome grants no retry.
{
    const s = new AuthorizationSequencer();
    s.revoke(s.epoch, "e1");
    const r = s.consume(s.epoch, { id: "e1", intent: { action: "payment" }, domainId: "d1", nonce: "n-e1", expiresAt: Date.now()+60000, executorId: "e1" });
    checks.revokedRefused = r.ok === false && r.reason === "revoked";
    const ok = s.consume(s.epoch, { id: "e2", intent: { action: "payment" }, domainId: "d1", nonce: "n-e2", expiresAt: Date.now()+60000, executorId: "e1" });
    s.recordOutcome("e2", "unknown");
    const retry = s.consume(s.epoch, { id: "e2", intent: { action: "payment" }, domainId: "d1", nonce: "n-e2", expiresAt: Date.now()+60000, executorId: "e1" });
    checks.unknownNoRetry = ok.ok === true && retry.ok === false;
    evidence.push({ scenario: "revoke-and-unknown", r, retry });
}

const passed = Object.values(checks).every(Boolean);
console.log(checks);
console.log("EVIDENCE_BUNDLE " + JSON.stringify(evidence));
if (passed) console.log("R1 Sequencer Attack Tests Passed (local reference implementation).");
else { console.log("R1 Sequencer Attack Tests FAILED."); process.exit(1); }
