export class WuwenPipeline {
    constructor(payload) {
        this._envelope = {
            payload: payload,
            state: "UNKNOWN",
            evidence: new Map(),
            verified: false
        };
    }

    static create(payload) {
        return new WuwenPipeline(payload);
    }

    attach(key, data) {
        this._envelope.evidence.set(key, {
            data,
            timestamp: Date.now()
        });
        return this;
    }

    verify(validatorFn) {
        const isValid = validatorFn(this._envelope.evidence);
        if (!isValid) {
            this._envelope.state = "REJECTED";
            this._envelope.verified = false;
            throw new Error("Fail-Closed: Verification failed, state remains restricted.");
        }
        this._envelope.verified = true;
        this._envelope.state = "VERIFIED";
        return this;
    }

    publish() {
        if (!this._envelope.verified || this._envelope.state !== "VERIFIED") {
            throw new Error("Fail-Closed Violation: Attempting to publish unverified state.");
        }
        return this._envelope.payload;
    }
}
