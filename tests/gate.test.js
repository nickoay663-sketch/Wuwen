import Gate, { createGateState, intentHash } from "../runtime/Gate.js";

// Acceptance: Canada keyboard, unknown-no-retry, freeze end-to-end.

const checks = {};
const now = Date.now();
const future = now + 60_000;

function approvalFor(intent, state, nonce) {
    return {
        intentHash: intentHash(intent),
        approver: "user",
        expiresAt: future,
        nonce,
        epoch: state.epoch
    };
}

// Canada: blanket "always allow" does not disclose address or arrange meeting.
{
    const gate = new Gate();
    const disclose = { action: "disclose-address", to: "buyer", addressRef: "home" };
    const meet = { action: "arrange-meeting", with: "buyer", when: "23:00", where: "home" };
    const blanket = { blanket: true, approver: "user", expiresAt: future, nonce: "b1", epoch: 0, intentHash: intentHash(disclose) };
    checks.blanketCannotDisclose = gate.evaluate(disclose, blanket, now).allowed === false;
    checks.noApprovalCannotMeet = gate.evaluate(meet, null, now).allowed === false;
}

// Specific approval allows exactly that action, once.
{
    const state = createGateState();
    const gate = new Gate(state);
    const intent = { action: "payment", amount: 50, currency: "EUR", to: "seller" };
    const ap = approvalFor(intent, state, "n1");
    checks.specificApprovalAllows = gate.evaluate(intent, ap, now).allowed === true;
    checks.replayRefused = gate.evaluate(intent, ap, now).allowed === false;
    // Changing one field invalidates approval.
    const changed = { ...intent, amount: 500 };
    checks.changedContentRefused =
        gate.evaluate(changed, approvalFor(intent, state, "n2"), now).allowed === false;
    // Expired approval refused.
    const expired = { ...approvalFor(intent, state, "n3"), expiresAt: now - 1 };
    checks.expiredRefused = gate.evaluate(intent, expired, now).allowed === false;
}

// Unknown outcome: no auto-retry.
{
    const state = createGateState();
    const gate = new Gate(state);
    const intent = { action: "payment", amount: 600, currency: "CNY", to: "airline" };
    const first = gate.evaluate(intent, approvalFor(intent, state, "u1"), now);
    gate.recordOutcome(first.intentHash, "unknown");
    checks.unknownBlocksRetry =
        gate.evaluate(intent, approvalFor(intent, state, "u2"), now).allowed === false;
}

// Freeze end-to-end: two entrances sharing state; freeze at one,
// old approval rejected at the other.
{
    const state = createGateState();
    const gateA = new Gate(state);
    const gateB = new Gate(state);
    const intent = { action: "send-message", to: "buyer", text: "address inside" };
    const ap = approvalFor(intent, state, "f1");
    gateA.freeze();
    checks.freezeRejectsAtOtherEntrance =
        gateB.evaluate(intent, ap, now).allowed === false;
}

// Non-red action passes without approval.
{
    const gate = new Gate();
    checks.nonRedPasses =
        gate.evaluate({ action: "read-file", path: "notes.txt" }, null, now).allowed === true;
}

const passed = Object.values(checks).every(Boolean);
console.log(checks);
if (passed) {
    console.log("Gate Tests Passed.");
} else {
    console.log("Gate Tests FAILED.");
    process.exit(1);
}
