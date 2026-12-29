import { createHash, verify as cryptoVerify, createPublicKey } from "node:crypto";

// AuthorizationSequencer: single linearizable sequence for red-action
// authorization. Freeze, revoke, and approval consumption share one
// order. Fencing: only the current authority epoch may commit;
// an old master with a stale epoch is rejected at the commit boundary,
// not merely at the Gate. Unreachable or unsure of unique authority
// means refuse. This is a local reference implementation; it does not
// prove a distributed deployment fences correctly.

function canonical(value) {
    if (typeof value === "number") {
        if (!Number.isFinite(value) || Object.is(value, -0) || !Number.isSafeInteger(value)) {
            throw new Error("number-outside-canonical-domain");
        }
        return JSON.stringify(value);
    }
    if (value === null || typeof value === "string" || typeof value === "boolean") {
        return JSON.stringify(value);
    }
    if (typeof value !== "object") throw new Error("value-outside-canonical-domain");
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            if (!(i in value)) throw new Error("sparse-array-outside-canonical-domain");
        }
        return "[" + value.map(canonical).join(",") + "]";
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
        throw new Error("non-plain-object-outside-canonical-domain");
    }
    if (Object.getOwnPropertySymbols(value).length) {
        throw new Error("symbol-key-outside-canonical-domain");
    }
    return "{" + Object.keys(value).sort()
        .map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
}

export function digest(value) {
    return createHash("sha256").update(canonical(value)).digest("hex");
}

class AuthorizationSequencer {
    #trustRootPublicKeyPem;
    #epoch;
    get epoch() { return Array.isArray(this.#epoch)||this.#epoch instanceof Map||this.#epoch instanceof Set ? JSON.parse(JSON.stringify(this.#epoch instanceof Map?[...this.#epoch]:this.#epoch instanceof Set?[...this.#epoch]:this.#epoch)) : this.#epoch; }
    #seq;
    get seq() { return Array.isArray(this.#seq)||this.#seq instanceof Map||this.#seq instanceof Set ? JSON.parse(JSON.stringify(this.#seq instanceof Map?[...this.#seq]:this.#seq instanceof Set?[...this.#seq]:this.#seq)) : this.#seq; }
    #log;
    #consumed;
    #frozen;
    get frozen() { return Array.isArray(this.#frozen)||this.#frozen instanceof Map||this.#frozen instanceof Set ? JSON.parse(JSON.stringify(this.#frozen instanceof Map?[...this.#frozen]:this.#frozen instanceof Set?[...this.#frozen]:this.#frozen)) : this.#frozen; }
    #revoked;
    #nonces;
    #reachable;
    get reachable() { return Array.isArray(this.#reachable)||this.#reachable instanceof Map||this.#reachable instanceof Set ? JSON.parse(JSON.stringify(this.#reachable instanceof Map?[...this.#reachable]:this.#reachable instanceof Set?[...this.#reachable]:this.#reachable)) : this.#reachable; }
    get log() { return JSON.parse(JSON.stringify(this.#log)); }
    get consumed() { return new Map(JSON.parse(JSON.stringify([...this.#consumed]))); }
    get revoked() { return new Set(this.#revoked); }
    get nonces() { return new Set(this.#nonces); }
    #evidenceSources;
    #revokedSources;
    #revocationSeq;
    #revocationEvents;
    #seenEvidenceNonces;
    #observations;
    #freshnessAnchor;
    constructor(trustRootPublicKeyPem, freshnessAnchor) {
        this.#freshnessAnchor = freshnessAnchor || null;
        this.#trustRootPublicKeyPem = trustRootPublicKeyPem || null;
        this.#epoch = 1;
        this.#seq = 0;
        this.#log = [];
        this.#consumed = new Map(); // authorizationId -> record
        this.#frozen = false;
        this.#revoked = new Set();
        this.#nonces = new Set();
        this.#reachable = true;
    }

    // Failover: new master takes a higher epoch. Old epoch commits
    // are rejected from this point, even if the old master still runs.
    failover() {
        this.#epoch += 1;
        return this.#epoch;
    }

    setReachable(v) { this.#reachable = v; }

    commit(epoch, entry) {
        if (!this.#reachable) return { ok: false, reason: "sequencer-unreachable" };
        if (epoch !== this.#epoch) return { ok: false, reason: "stale-epoch-fenced" };
        const prev = this.#log[this.#log.length - 1];
        if (entry && ["seq","epoch","prevHash","hash"].some(k => k in entry)) {
            return { ok: false, reason: "reserved-field-in-entry" };
        }
        const record = { ...JSON.parse(JSON.stringify(entry || {})), seq: ++this.#seq, epoch, prevHash: prev ? prev.hash : null };
        record.hash = digest(record);
        this.#log.push(record);
        return { ok: true, record: JSON.parse(JSON.stringify(record)) };
    }

    freeze(epoch) {
        const r = this.commit(epoch, { type: "freeze" });
        if (r.ok) this.#frozen = true;
        return r;
    }

    revoke(epoch, authorizationId) {
        const r = this.commit(epoch, { type: "revoke", authorizationId });
        if (r.ok) this.#revoked.add(authorizationId);
        return r;
    }

    // Atomic check-and-consume in the single sequence.
    consume(epoch, authorization) {
        if (!this.#reachable) return { ok: false, reason: "sequencer-unreachable" };
        if (epoch !== this.#epoch) return { ok: false, reason: "stale-epoch-fenced" };
        const id = authorization && authorization.id;
        if (!id) return { ok: false, reason: "missing-authorization-id" };
        if (typeof authorization.nonce !== "string" || !authorization.nonce ||
            typeof authorization.executorId !== "string" || !authorization.executorId ||
            typeof authorization.domainId !== "string" || !authorization.domainId ||
            !Number.isSafeInteger(authorization.expiresAt) ||
            authorization.expiresAt <= Date.now()) {
            return { ok: false, reason: "voucher-required-field-missing-or-invalid" };
        }
        if (this.#nonces.has(authorization.nonce)) {
            return { ok: false, reason: "nonce-reused" };
        }
        if (this.#consumed.has(id)) {
            return { ok: false, reason: "already-consumed", prior: JSON.parse(JSON.stringify(this.#consumed.get(id))) };
        }
        if (this.#frozen) return { ok: false, reason: "frozen" };
        if (this.#revoked.has(id)) return { ok: false, reason: "revoked" };
        const r = this.commit(epoch, {
            type: "consume",
            authorizationId: id,
            intentDigest: digest(authorization.intent || {})
        });
        if (!r.ok) return r;
        const voucher = {
            authorizationId: id,
            seq: r.record.seq,
            epoch,
            intentDigest: r.record.intentDigest,
            domainId: authorization.domainId || null,
            nonce: authorization.nonce || null,
            expiresAt: authorization.expiresAt || null,
            executorId: authorization.executorId || null,
            target: authorization.target || null
        };
        voucher.voucherDigest = digest(voucher);
        this.#nonces.add(authorization.nonce);
        this.#consumed.set(id, { record: r.record, voucher, outcome: "consumed-not-executed" });
        return { ok: true, voucher: { ...voucher } };
    }

    // Executor-side voucher verification: any bound field change fails.
    verifyVoucher(voucher, expected, callerIdentity) {
        if (!voucher || !expected) return { ok: false, reason: "malformed-voucher" };
        const fields = ["authorizationId", "seq", "epoch", "intentDigest", "domainId", "nonce", "expiresAt", "executorId", "target"];
        for (const f of fields) {
            if (voucher[f] !== expected[f]) return { ok: false, reason: "field-mismatch:" + f };
        }
        const { voucherDigest, ...rest } = voucher;
        if (digest(rest) !== voucherDigest) return { ok: false, reason: "digest-mismatch" };
        const prior = this.#consumed.get(voucher.authorizationId);
        if (!prior) return { ok: false, reason: "not-consumed" };
        // Authenticity: voucher must equal the stored issued voucher.
        // A self-consistent digest proves nothing about the issuer.
        if (!prior.voucher || prior.voucher.voucherDigest !== voucherDigest) {
            return { ok: false, reason: "voucher-not-issued-by-sequencer" };
        }
        // Partition: execution entrance fails closed when sequencer
        // authority cannot be confirmed online.
        if (!this.#reachable) return { ok: false, reason: "sequencer-unreachable" };
        // Freeze supersedes unstarted execution authority (governance
        // decision A): consumption is not permanent execution right.
        if (this.#frozen) return { ok: false, reason: "frozen-unstarted-voucher-invalid" };
        // Authority transfer supersedes unstarted vouchers: an old-epoch
        // voucher must not execute after failover; re-authorization required.
        if (voucher.epoch !== this.#epoch) return { ok: false, reason: "stale-epoch-voucher-invalid" };
        if (this.#revoked.has(voucher.authorizationId)) return { ok: false, reason: "revoked" };
        if (!Number.isSafeInteger(voucher.expiresAt) || Date.now() > voucher.expiresAt) {
            return { ok: false, reason: "voucher-expired-or-invalid" };
        }
        if (!callerIdentity || callerIdentity !== voucher.executorId) {
            return { ok: false, reason: "caller-not-authorized-executor" };
        }
        return { ok: true };
    }

    query(authorizationId) {
        const c = this.#consumed.get(authorizationId); return c ? JSON.parse(JSON.stringify(c)) : null;
    }

    // Authoritative execution-start: competes in same sequence as
    // freeze/revoke/epoch change. Only a committed start record
    // authorizes the ledger to enter STARTED.
    commitExecutionStart(voucher, callerIdentity, executionId) {
        const v = this.verifyVoucher(voucher, { ...voucher }, callerIdentity);
        if (!v.ok) return v;
        const c = this.#consumed.get(voucher.authorizationId);
        if (c.outcome !== "consumed-not-executed") {
            return { ok: false, reason: "start-state-invalid", state: c.outcome };
        }
        const r = this.commit(this.#epoch, { type: "execution-start",
            executionId: executionId || null,
            authorizationId: voucher.authorizationId,
            intentDigest: voucher.intentDigest, target: voucher.target,
            executorId: voucher.executorId, voucherDigest: voucher.voucherDigest });
        if (!r.ok) return r;
        c.outcome = "started";
        c.outcomeEvents = c.outcomeEvents || [];
        c.outcomeEvents.push({ outcome: "started", seq: r.record.seq });
        return { ok: true, startRecord: r.record };
    }

    queryStartRecord(authorizationId) {
        const r = this.#log.find(x => x.type === "execution-start" &&
            x.authorizationId === authorizationId);
        return r ? { ...r } : null;
    }

    // External evidence source registry: public keys pinned outside
    // the executor; executor cannot register its own source.
    // Registration requires authorization by the pinned trust root
    // (single-person governance root; independence not claimed).
    // Ordinary execution paths hold no root key and cannot register.
    registerEvidenceSource(sourceId, publicKeyPem, rootSignatureB64) {
        if (typeof sourceId !== "string" || !sourceId ||
            typeof publicKeyPem !== "string" ||
            !publicKeyPem.includes("BEGIN PUBLIC KEY")) {
            return { ok: false, reason: "invalid-registration-input" };
        }
        try {
            if (createPublicKey(publicKeyPem).asymmetricKeyType !== "ed25519") {
                return { ok: false, reason: "key-type-not-ed25519" };
            }
        } catch { return { ok: false, reason: "unparseable-public-key" }; }
        if (!this.#trustRootPublicKeyPem) return { ok: false, reason: "no-trust-root-pinned" };
        this.#evidenceSources = this.#evidenceSources || new Map();
        if (this.#evidenceSources.has(sourceId)) {
            return { ok: false, reason: "source-already-registered-no-overwrite" };
        }
        const payload = canonical({ purpose: "evidence-source-registration", version: 1, sourceId, publicKeyPem });
        let ok = false;
        try {
            ok = cryptoVerify(null, Buffer.from(payload),
                this.#trustRootPublicKeyPem, Buffer.from(rootSignatureB64 || "", "base64"));
        } catch { ok = false; }
        if (!ok) return { ok: false, reason: "registration-not-authorized-by-trust-root" };
        this.#evidenceSources.set(sourceId, publicKeyPem);
        return { ok: true };
    }

    revokeEvidenceSource(sourceId, rootSignatureB64, revocationSeq) {
        if (!this.#trustRootPublicKeyPem) return { ok: false, reason: "no-trust-root-pinned" };
        const fingerprint = this.#evidenceSources && this.#evidenceSources.has(sourceId)
            ? digest(this.#evidenceSources.get(sourceId)) : null;
        const payload = canonical({ purpose: "evidence-source-revocation", version: 1,
            sourceId, keyFingerprint: fingerprint, revocationSeq });
        let ok = false;
        try { ok = cryptoVerify(null, Buffer.from(payload),
            this.#trustRootPublicKeyPem, Buffer.from(rootSignatureB64 || "", "base64")); }
        catch { ok = false; }
        if (!ok) return { ok: false, reason: "revocation-not-authorized" };
        if (revocationSeq !== (this.#revocationSeq || 0) + 1) {
            return { ok: false, reason: "revocation-seq-not-next" };
        }
        if (!this.#freshnessAnchor) return { ok: false, reason: "freshness-anchor-required" };
        // ANCHOR_COMMITTED before any committed-state mutation; on ambiguous
        // write error, read back the authoritative anchor to disambiguate.
        if (this.#freshnessAnchor) {
            try { this.#freshnessAnchor.write(revocationSeq); }
            catch {
                let readBack;
                try { readBack = this.#freshnessAnchor.read(); }
                catch { return { ok: false, reason: "anchor-state-unknown" }; }
                if (readBack !== revocationSeq) {
                    return { ok: false, reason: "anchor-write-failed-revocation-not-committed" };
                }
            }
        }
        this.#revokedSources = this.#revokedSources || new Set();
        this.#revokedSources.add(sourceId);
        this.#revocationSeq = revocationSeq;
        this.#revocationEvents = this.#revocationEvents || [];
        this.#revocationEvents.push({ sourceId, seq: revocationSeq,
            keyFingerprint: fingerprint, rootSignature: rootSignatureB64 });
        return { ok: true };
    }

    snapshotEvidenceState() {
        const body = { seenEvidenceNonces: [...(this.#seenEvidenceNonces || [])].sort(),
            revokedSources: [...(this.#revokedSources || [])].sort(),
            revocationSeq: this.#revocationSeq || 0,
            revocationEvents: this.#revocationEvents || [] };
        return { ...body, digest: digest(body) };
    }
    restoreEvidenceState(state, rootSignatureB64) {
        const { digest: d, ...body } = state || {};
        if (!d || digest(body) !== d) return { ok: false, reason: "snapshot-integrity-failed" };
        if (!this.#trustRootPublicKeyPem) {
            return { ok: false, reason: "no-trust-root-protected-restore-refused" };
        }
        {
            let ok = false;
            try { ok = cryptoVerify(null, Buffer.from(canonical(body)),
                this.#trustRootPublicKeyPem, Buffer.from(rootSignatureB64 || "", "base64")); }
            catch { ok = false; }
            if (!ok) return { ok: false, reason: "snapshot-not-authenticated" };
        }
        if (!this.#freshnessAnchor) return { ok: false, reason: "freshness-anchor-required" };
        let anchorSeq;
        try { anchorSeq = this.#freshnessAnchor.read(); } catch { return { ok: false, reason: "anchor-state-unknown" }; }
        if (anchorSeq && typeof anchorSeq === "object") {
            if (anchorSeq.stateDigest !== digest(body)) {
                return { ok: false, reason: "snapshot-anchor-digest-mismatch" };
            }
            anchorSeq = anchorSeq.revocationSeq;
        }
        try { /* anchor read above */ }
        catch { return { ok: false, reason: "anchor-state-unknown" }; }
        if (anchorSeq === null) {
            return { ok: false, reason: "freshness-anchor-unavailable" };
        }
        if (!Number.isSafeInteger(body.revocationSeq) || body.revocationSeq < 0) {
            return { ok: false, reason: "snapshot-revocation-seq-invalid" };
        }
        if (!Number.isSafeInteger(anchorSeq) || anchorSeq < 0) {
            return { ok: false, reason: "anchor-value-invalid" };
        }
        if ((body.revocationSeq || 0) !== anchorSeq) {
            return { ok: false, reason: "snapshot-anchor-seq-mismatch" };
        }
        const events = body.revocationEvents || [];
        const derived = new Set(events.map(e => e.sourceId));
        if (events.length !== (body.revocationSeq || 0)) {
            return { ok: false, reason: "snapshot-events-not-continuous" };
        }
        for (let i = 0; i < events.length; i++) {
            const ev = events[i];
            if (ev.seq !== i + 1) return { ok: false, reason: "revocation-seq-gap" };
            const payload = canonical({ purpose: "evidence-source-revocation", version: 1,
                sourceId: ev.sourceId, keyFingerprint: ev.keyFingerprint, revocationSeq: ev.seq });
            let ok = false;
            try { ok = cryptoVerify(null, Buffer.from(payload),
                this.#trustRootPublicKeyPem, Buffer.from(ev.rootSignature || "", "base64")); }
            catch { ok = false; }
            if (!ok) return { ok: false, reason: "revocation-event-signature-invalid" };
        }
        const claimed = new Set(body.revokedSources || []);
        if (derived.size !== claimed.size || [...derived].some(x => !claimed.has(x))) {
            return { ok: false, reason: "revoked-set-events-inconsistent" };
        }
        this.#seenEvidenceNonces = new Set(body.seenEvidenceNonces || []);
        this.#revokedSources = new Set(body.revokedSources || []);
        this.#revocationSeq = body.revocationSeq || 0;
        this.#revocationEvents = body.revocationEvents || [];
        return { ok: true };
    }

    verifyEvidenceSignature(evidence) {
        if (this.#revokedSources && this.#revokedSources.has(evidence.source)) return false;
        const key = this.#evidenceSources && this.#evidenceSources.get(evidence.source);
        if (!key || !evidence.signature || !evidence.nonce ||
            !Number.isSafeInteger(evidence.issuedAt) ||
            Math.abs(Date.now() - evidence.issuedAt) > 300000) return false;
        this.#seenEvidenceNonces = this.#seenEvidenceNonces || new Set();
        const nonceKey = evidence.source + ":" + evidence.nonce;
        if (this.#seenEvidenceNonces.has(nonceKey)) return false;
        const { signature, ...rest } = evidence;
        try {
            const ok = cryptoVerify(null, Buffer.from(canonical(rest)),
                key, Buffer.from(signature, "base64"));
            if (!ok) return false;
            const c = this.commit(this.#epoch, { type: "evidence-nonce-consumed", nonceKey });
            if (!c.ok) return false;
            this.#seenEvidenceNonces.add(nonceKey);
            return true;
        } catch { return false; }
    }

    // Evidence Observation: receiving external evidence never mutates
    // authoritative outcome state, even while partitioned.
    observeEvidence(authorizationId, evidence) {
        this.#observations = this.#observations || [];
        const obs = { authorizationId, evidence: evidence || null,
            observedAtSeq: this.#seq, committed: false };
        this.#observations.push(obs);
        return { ok: true, observation: JSON.parse(JSON.stringify(obs)) };
    }

    // Outcome Commitment: only current authority may commit.
    recordOutcome(authorizationId, outcome, evidence, epoch) {
        if (!this.#reachable) return { ok: false, reason: "sequencer-unreachable" };
        if (epoch === undefined || epoch !== this.#epoch) {
            return { ok: false, reason: "stale-epoch-fenced" };
        }
        const c = this.#consumed.get(authorizationId);
        if (!c) return { ok: false, reason: "not-consumed" };
        const legal = {
            "consumed-not-executed": ["unknown", "failed"],
            "started": ["unknown", "failed", "succeeded"],
            "unknown": [],
            "failed": [],
            "succeeded": []
        };
        if (!(legal[c.outcome] || []).includes(outcome)) {
            return { ok: false, reason: "illegal-outcome-transition", from: c.outcome, to: outcome };
        }
        if (outcome === "succeeded") {
            if (!evidence || typeof evidence !== "object" ||
                evidence.authorizationId !== authorizationId ||
                typeof evidence.source !== "string" || !evidence.source ||
                evidence.source === c.voucher.executorId ||
                !this.queryStartRecord(authorizationId) ||
                evidence.executionId !== this.queryStartRecord(authorizationId).executionId ||
                evidence.target !== c.voucher.target ||
                !this.verifyEvidenceSignature(evidence)) {
                return { ok: false, reason: "succeeded-requires-independent-bound-evidence" };
            }
        }
        const committed = this.commit(epoch, { type: "outcome", authorizationId, outcome });
        if (!committed.ok) return committed;
        c.outcomeEvents = c.outcomeEvents || [];
        c.outcomeEvents.push({ outcome, evidence: evidence || null, seq: committed.record.seq });
        c.outcome = outcome;
        return JSON.parse(JSON.stringify({ ok: true, outcome, history: c.outcomeEvents }));
    }
}

export default AuthorizationSequencer;
