import { createHash } from "node:crypto";

// Gate: the pipeline proposes, the Gate disposes.
// Red actions require approval for this specific action, bound to its
// content hash, single-use, expiring, and invalidated by freeze/revoke.
// Blanket permission ("always allow") never derives a red approval.
// Unknown outcome is not success and must not auto-retry.

export const RED_ACTIONS = new Set([
    "send-message",
    "disclose-address",
    "disclose-phone",
    "payment",
    "accept-deal",
    "arrange-meeting",
    "delete-file",
    "external-commitment"
]);

function canonical(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    return "{" + Object.keys(value).sort()
        .map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
}

export function intentHash(intent) {
    return createHash("sha256").update(canonical(intent)).digest("hex");
}

// Shared state so every entrance sees the same freeze epoch and
// consumed approvals. Freeze is complete only when all entrances
// reject old approvals; sharing this state is how that is enforced.
export function createGateState() {
    return { epoch: 0, consumed: new Set(), outcomes: new Map() };
}

class Gate {
    constructor(state = createGateState()) {
        this.state = state;
    }

    freeze() {
        this.state.epoch += 1;
        return this.state.epoch;
    }

    // approval: { intentHash, approver, expiresAt, nonce, epoch }
    evaluate(intent, approval, now = Date.now()) {
        if (!intent || !intent.action) {
            return { allowed: false, reason: "malformed-intent" };
        }
        if (!RED_ACTIONS.has(intent.action)) {
            return { allowed: true, reason: "non-red" };
        }
        if (!approval) {
            return { allowed: false, reason: "missing-approval" };
        }
        if (approval.blanket === true) {
            return { allowed: false, reason: "blanket-permission-not-approval" };
        }
        if (approval.intentHash !== intentHash(intent)) {
            return { allowed: false, reason: "approval-content-mismatch" };
        }
        if (!approval.approver) {
            return { allowed: false, reason: "missing-approver" };
        }
        if (approval.epoch !== this.state.epoch) {
            return { allowed: false, reason: "stale-epoch-frozen-or-revoked" };
        }
        if (!approval.expiresAt || approval.expiresAt <= now) {
            return { allowed: false, reason: "approval-expired" };
        }
        if (!approval.nonce || this.state.consumed.has(approval.nonce)) {
            return { allowed: false, reason: "approval-replayed" };
        }
        // Unknown outcome from a previous attempt blocks retry.
        const prior = this.state.outcomes.get(approval.intentHash);
        if (prior === "unknown") {
            return { allowed: false, reason: "prior-outcome-unknown-no-retry" };
        }
        this.state.consumed.add(approval.nonce);
        return { allowed: true, reason: "approved", intentHash: approval.intentHash };
    }

    recordOutcome(hash, outcome) {
        // outcome: "executed" | "failed" | "unknown"
        this.state.outcomes.set(hash, outcome);
    }
}

export default Gate;
