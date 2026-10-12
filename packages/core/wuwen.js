import HonestRuntime from "../../runtime/HonestRuntime.js";
import WALResponsibilityInterface from "../../runtime/WALResponsibilityInterface.js";
import WALContract from "../../runtime/WALContract.js";

export class WuwenPipeline {

    constructor(payload) {
        this._payload = payload;
        this._evidence = [];
        this._verified = false;
        this._runtimeResult = null;
        this._walResult = null;
        this._state = "UNKNOWN";
        this._verifyGeneration = 0;
    }

    static create(payload) {
        return new WuwenPipeline(payload);
    }

    attach(key, data) {

        const evidence =
            data &&
            typeof data === "object"
                ? { ...data }
                : {
                    content: String(data ?? "")
                };

        /*
         * The caller may provide evidence.
         * The caller may NOT provide authority.
         *
         * Runtime Verification is requested by this facade,
         * not asserted by the caller.
         */
        delete evidence.supportsClaim;
        delete evidence.runtimeVerificationRecord;
        delete evidence.verificationStatus;
        delete evidence.verificationBasis;
        delete evidence.externalVerificationClaim;

        evidence.runtimeVerification = true;

        if (key !== undefined && key !== null) {
            evidence.key = key;
        }

        this._evidence.push(evidence);

        // Invalidate every verification started against an earlier evidence set.
        this._verifyGeneration += 1;
        this._verified = false;
        this._runtimeResult = null;
        this._walResult = null;
        this._state = "UNKNOWN";

        return this;
    }

    async verify() {
        // A newer verification attempt supersedes every older attempt.
        const generation = ++this._verifyGeneration;

        // Revoke previous authorization immediately.
        this._verified = false;
        this._state = "UNKNOWN";
        this._runtimeResult = null;
        this._walResult = null;

        try {
            const runtime = new HonestRuntime(
                this._payload,
                { evidence: this._evidence }
            );

            const runtimeResult = await runtime.run();

            // Do not let stale work continue into authorization.
            if (generation !== this._verifyGeneration) {
                throw new Error(
                    "Fail-Closed: Verification superseded by a newer operation."
                );
            }

            const responsibilityEvent = runtimeResult?.responsibilityEvent;

            if (!responsibilityEvent) {
                throw new Error(
                    "Fail-Closed: Runtime produced no ResponsibilityEvent."
                );
            }

            const walResult =
                WALResponsibilityInterface.buildValidatedEnvelope(
                    responsibilityEvent
                );

            // The evidence set may have changed while WAL validation ran.
            if (generation !== this._verifyGeneration) {
                throw new Error(
                    "Fail-Closed: Verification superseded by a newer operation."
                );
            }

            if (walResult?.valid !== true) {
                throw new Error(
                    "Fail-Closed: WAL envelope validation failed."
                );
            }

            const envelope = walResult.envelope;
            const publishable =
                envelope?.propagationState ===
                WALContract.PROPAGATION_STATES.ALLOW;

            if (!publishable) {
                throw new Error(
                    "Fail-Closed: WAL verification did not authorize publication."
                );
            }

            // Final guard: only the current generation may commit its result.
            if (generation !== this._verifyGeneration) {
                throw new Error(
                    "Fail-Closed: Verification superseded by a newer operation."
                );
            }

            this._runtimeResult = runtimeResult;
            this._walResult = walResult;
            this._verified = true;
            this._state = "VERIFIED";

            return this;
        } catch (error) {
            // A stale attempt must never clear or overwrite a newer attempt.
            if (generation === this._verifyGeneration) {
                this._verified = false;
                this._state = "REJECTED";
                this._runtimeResult = null;
                this._walResult = null;
            }

            throw error;
        }
    }
    publish() {
        if (
            this._verified !== true ||
            this._state !== "VERIFIED"
        ) {
            throw new Error(
                "Fail-Closed Violation: Attempting to publish unverified state."
            );
        }

        const envelope = this._walResult?.envelope;

        if (
            !envelope ||
            envelope.propagationState !==
                WALContract.PROPAGATION_STATES.ALLOW
        ) {
            throw new Error(
                "Fail-Closed Violation: WAL publication authorization missing."
            );
        }

        return this._payload;
    }

    get state() {
        return this._state;
    }

    get runtimeResult() {
        return this._runtimeResult;
    }

    get walResult() {
        return this._walResult;
    }
}

export default WuwenPipeline;