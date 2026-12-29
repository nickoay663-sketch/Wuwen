import { digest } from "./AuthorizationSequencer.js";

// ExecutionLedger: three facts kept separate.
// Authorization Consumption != Execution Commitment != External Effect.
// They cannot be atomically committed with the external world by one
// local transaction. Unknown stays unknown; it never becomes a retry.
// If the external system has no idempotency key or queryable receipt,
// exactly-once cannot be claimed: effect state stays UNKNOWN.

class ExecutionLedger {
    #viaVoucher = false;
    #sequencer = null;
    #allowUnboundDegraded = false;
    #authorizations; #executions; #effects; #effectEvents;
    get authorizations() { return new Map(JSON.parse(JSON.stringify([...this.#authorizations]))); }
    get executions() { return new Map(JSON.parse(JSON.stringify([...this.#executions]))); }
    get effects() { return new Map(JSON.parse(JSON.stringify([...this.#effects]))); }
    get effectEvents() { return JSON.parse(JSON.stringify(this.#effectEvents)); }
    constructor(state, options) {
        this.#allowUnboundDegraded = !!(options && options.allowUnboundDegraded);
        const deep = v => JSON.parse(JSON.stringify(v || []));
        this.#authorizations = new Map(deep(state?.authorizations));
        this.#executions = new Map(deep(state?.executions));
        this.#effects = new Map(deep(state?.effects));
        this.#effectEvents = deep(state?.effectEvents);
        this.seq = state?.seq || 0;
    }

    // Crash simulation: serialize durable state, restore into a
    // fresh instance. Anything not in here is lost, as in a crash.
    snapshot() {
        return JSON.parse(JSON.stringify({
            mode: this.#sequencer ? "FULL" : (this.#allowUnboundDegraded ? "DEGRADED" : "UNBOUND"),
            schemaVersion: 1,
            authorizations: [...this.#authorizations],
            executions: [...this.#executions],
            effects: [...this.#effects],
            effectEvents: this.#effectEvents,
            seq: this.seq
        }));
    }

    static restore(snapshot, options) {
        const degraded = !!(options && options.allowUnboundDegraded);
        if (!snapshot || typeof snapshot !== "object") throw new Error("snapshot-invalid");
        if (snapshot.mode === "FULL" && degraded) throw new Error("full-history-cannot-restore-as-degraded");
        if (!["FULL", "DEGRADED", "UNBOUND"].includes(snapshot.mode)) {
            throw new Error("snapshot-mode-unknown");
        }
        if (snapshot && snapshot.mode === "DEGRADED" && !degraded) {
            throw new Error("degraded-snapshot-cannot-restore-as-full");
        }
        const ledger = new ExecutionLedger(snapshot, options);
        const v = ledger.validateHistoryClosure();
        if (!v.ok) throw new Error("history-closure-invalid:" + v.reason);
        return ledger;
    }

    validateHistoryClosure() {
        for (const [k, a] of this.#authorizations) {
            if (a.authorization_id !== k) return { ok: false, reason: "auth-id-mismatch" };
        }
        for (const [k, e] of this.#executions) {
            if (e.execution_id !== k) return { ok: false, reason: "exec-id-mismatch" };
            if (!this.#authorizations.has(e.authorization_id)) return { ok: false, reason: "exec-dangling-auth" };
        }
        for (const [k, ef] of this.#effects) {
            if (!this.#executions.has(ef.execution_id)) return { ok: false, reason: "effect-dangling-exec" };
        }
        const seenAuth = new Set();
        for (const e of this.#executions.values()) {
            if (seenAuth.has(e.authorization_id)) return { ok: false, reason: "conflict-duplicate-execution" };
            seenAuth.add(e.authorization_id);
        }
        const seenSeq = new Set();
        for (const ev of this.#effectEvents) {
            if (!this.#executions.has(ev.execution_id)) return { ok: false, reason: "event-dangling-exec" };
            if (ev.seq !== undefined) {
                if (seenSeq.has(ev.seq)) return { ok: false, reason: "conflict-duplicate-event-seq" };
                seenSeq.add(ev.seq);
            }
        }
        return { ok: true };
    }

    bindSequencer(sequencer) {
        if (!sequencer || typeof sequencer.verifyVoucher !== "function") {
            return { ok: false, reason: "invalid-sequencer" };
        }
        if (this.#sequencer) return { ok: false, reason: "already-bound-irreversible" };
        for (const [k, a] of this.#authorizations) {
            if (a.degraded_unbound || a.authorization_id !== k) return { ok: false, reason: "degraded-history-not-inheritable" };
        }
        for (const [k, e] of this.#executions) {
            if (e.degraded_unbound || e.execution_id !== k ||
                !this.#authorizations.has(e.authorization_id)) {
                return { ok: false, reason: "degraded-history-not-inheritable" };
            }
        }
        for (const ef of this.#effects.values()) {
            if (ef.degraded_unbound) return { ok: false, reason: "degraded-history-not-inheritable" };
        }
        for (const ev of this.#effectEvents) {
            if (ev.degraded_unbound) return { ok: false, reason: "degraded-history-not-inheritable" };
        }
        this.#sequencer = sequencer;
        return { ok: true };
    }

    // Sole execution entrance when bound: voucher verified against
    // current sequencer authority and caller identity, then committed.
    commitWithVoucher(voucher, callerIdentity) {
        if (!this.#sequencer) return { ok: false, reason: "sequencer-not-bound" };
        const v = this.#sequencer.verifyVoucher(voucher, { ...voucher }, callerIdentity);
        if (!v.ok) return v;
        this.#viaVoucher = true;
        const c = this.consume({ id: voucher.authorizationId,
            intent: { intentDigest: voucher.intentDigest },
            domainId: voucher.domainId, target: voucher.target || null, consumer: callerIdentity });
        if (!c.ok && c.reason === "already-consumed") {
            const rec = c.record;
            if (!rec || rec.degraded_unbound ||
                rec.domain_id !== (voucher.domainId || null) ||
                rec.target !== (voucher.target || null) ||
                rec.authorization_id !== voucher.authorizationId ||
                rec.consumer_identity !== callerIdentity ||
                rec.authorization_digest !== digest({ intentDigest: voucher.intentDigest })) {
                this.#viaVoucher = false;
                return { ok: false, reason: "consumed-record-binding-mismatch" };
            }
        } else if (!c.ok) { this.#viaVoucher = false; return c; }
        try { return this.commitExecution(voucher.authorizationId, callerIdentity); }
        finally { this.#viaVoucher = false; }
    }

    consume(authorization) {
        if (!this.#sequencer && !this.#allowUnboundDegraded) return { ok: false, reason: "unbound-degraded-not-authorized" };
        if (this.#sequencer && !this.#viaVoucher) return { ok: false, reason: "direct-consume-bypasses-sequencer" };
        const id = authorization.id;
        if (this.#authorizations.has(id)) {
            return { ok: false, reason: "already-consumed", record: this.#authorizations.get(id) };
        }
        const record = {
            authorization_id: id,
            authorization_digest: digest(authorization.intent || {}),
            consumption_sequence: ++this.seq,
            consumer_identity: authorization.consumer || null,
            domain_id: authorization.domainId || null,
            target: authorization.target || null,
            degraded_unbound: !this.#sequencer
        };
        this.#authorizations.set(id, record);
        return { ok: true, record: JSON.parse(JSON.stringify(record)) };
    }

    commitExecution(authorizationId, executorIdentity) {
        if (!this.#sequencer && !this.#allowUnboundDegraded) {
            return { ok: false, reason: "unbound-degraded-not-authorized" };
        }
        if (this.#sequencer && !this.#viaVoucher) {
            return { ok: false, reason: "direct-commit-bypasses-sequencer" };
        }
        if (!this.#authorizations.has(authorizationId)) {
            return { ok: false, reason: "not-consumed" };
        }
        for (const e of this.#executions.values()) {
            if (e.authorization_id === authorizationId) {
                return { ok: false, reason: "execution-already-committed", record: JSON.parse(JSON.stringify(e)) };
            }
        }
        const record = {
            execution_id: "exec-" + authorizationId,
            authorization_id: authorizationId,
            executor_identity: executorIdentity,
            execution_commit_sequence: ++this.seq,
            execution_state: "COMMITTED"
        };
        this.#executions.set(record.execution_id, record);
        return { ok: true, record: JSON.parse(JSON.stringify(record)) };
    }

    startExecution(executionId, voucher, callerIdentity) {
        const e = this.#executions.get(executionId);
        if (!e) return { ok: false, reason: "unknown-execution" };
        const auth = this.#authorizations.get(e.authorization_id);
        if (this.#sequencer && auth && auth.degraded_unbound) {
            return { ok: false, reason: "degraded-record-not-inheritable" };
        }
        if (e.execution_state === "RESULT_UNKNOWN") {
            return { ok: false, reason: "unknown-no-retry-permission", state: e.execution_state };
        }
        if (this.#sequencer) {
            if (!voucher) return { ok: false, reason: "start-requires-voucher" };
            if (voucher.authorizationId !== e.authorization_id) {
                return { ok: false, reason: "start-voucher-mismatch" };
            }
            // Recovery first: an already-committed start is a historical
            // fact; freeze/failover after it must not erase it.
            const prior = this.#sequencer.queryStartRecord(voucher.authorizationId);
            if (prior) {
                if (prior.voucherDigest === voucher.voucherDigest &&
                    prior.executorId === callerIdentity &&
                    prior.executionId === executionId) {
                    e.start_record = prior;
                } else {
                    return { ok: false, reason: "start-recovery-binding-mismatch" };
                }
            } else {
                const v = this.#sequencer.commitExecutionStart(voucher, callerIdentity, executionId);
                if (!v.ok) return { ok: false, reason: "start-authority-invalid:" + v.reason };
                e.start_record = v.startRecord;
            }
        }
        if (e.execution_state === "RESULT_UNKNOWN") {
            return { ok: false, reason: "unknown-no-retry-permission", state: e.execution_state };
        }
        if (e.execution_state !== "COMMITTED") {
            return { ok: false, reason: "not-committable-state", state: e.execution_state };
        }
        e.execution_state = "STARTED";
        return { ok: true, record: JSON.parse(JSON.stringify(e)) };
    }

    recordEffect(executionId, target, receipt) {
        const e = this.#executions.get(executionId);
        if (!e) return { ok: false, reason: "unknown-execution" };
        const auth = this.#authorizations.get(e.authorization_id);
        if (this.#sequencer && auth && auth.degraded_unbound) {
            return { ok: false, reason: "degraded-record-not-inheritable" };
        }
        const priorEvent = [...this.#effectEvents].reverse()
            .find(x => x.execution_id === executionId);
        if (priorEvent && priorEvent.target !== target) {
            return { ok: false, reason: "effect-target-changed" };
        }
        const authRec = this.#authorizations.get(e.authorization_id);
        if (authRec && authRec.target && target !== authRec.target) {
            return { ok: false, reason: "effect-target-mismatch" };
        }
        if (receipt && (typeof receipt !== "object" ||
            receipt.execution_id !== executionId || receipt.target !== target ||
            typeof receipt.source !== "string" || !receipt.source)) {
            return { ok: false, reason: "receipt-not-bound" };
        }
        if (e.execution_state !== "STARTED" && e.execution_state !== "RESULT_UNKNOWN") {
            return { ok: false, reason: "effect-before-start", state: e.execution_state };
        }
        // Append-only: new evidence is a new event; history is never
        // overwritten. Current state is derived, originals retained.
        const event = {
            event_id: "effect-event-" + (++this.seq), seq: this.seq,
            execution_id: executionId,
            target,
            effect_digest: digest({ target, receipt: receipt || null }),
            effect_state: receipt ? "CONFIRMED" : "UNKNOWN",
            external_receipt: receipt ? JSON.parse(JSON.stringify(receipt)) : null
        };
        this.#effectEvents.push(event);
        // Current-state projection derives deterministically from the
        // latest event; history events themselves are never rewritten.
        this.#effects.set("effect-" + executionId, {
            effect_id: "effect-" + executionId, execution_id: executionId,
            target, effect_digest: event.effect_digest,
            effect_state: event.effect_state, external_receipt: event.external_receipt
        });
        // Derived state: CONFIRMED only upgrades UNKNOWN via new event,
        // never rewrites the original UNKNOWN event.
        if (e.execution_state !== "SUCCEEDED") {
            e.execution_state = receipt ? "SUCCEEDED" : "RESULT_UNKNOWN";
        }
        return JSON.parse(JSON.stringify({ ok: true, event, history: this.#effectEvents.filter(x => x.execution_id === executionId) }));
    }

    // Repeat request: return original state, create no new right.
    status(authorizationId) {
        const a = this.#authorizations.get(authorizationId) || null;
        const e = [...this.#executions.values()]
            .find(x => x.authorization_id === authorizationId) || null;
        const f = e ? this.#effects.get("effect-" + e.execution_id) || null : null;
        return JSON.parse(JSON.stringify({ authorization: a, execution: e, effect: f }));
    }
}

export default ExecutionLedger;
