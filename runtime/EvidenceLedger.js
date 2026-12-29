import { createHash } from "node:crypto";

// EvidenceLedger: append-only hash chain.
// Each record binds the previous record's hash; altering, deleting,
// or reordering any historical record breaks verification.
// It proves tampering is detectable. It does not prove records are true,
// and truncation of the tail is only detectable against an externally
// held head hash.

function canonical(value) {
    if (value === null || typeof value !== "object") {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return "[" + value.map(canonical).join(",") + "]";
    }
    const keys = Object.keys(value).sort();
    return "{" + keys.map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
}

function hashRecord(prevHash, seq, entry) {
    return createHash("sha256")
        .update(prevHash + "\n" + seq + "\n" + canonical(entry))
        .digest("hex");
}

const GENESIS = "0".repeat(64);

class EvidenceLedger {
    constructor() {
        this.records = [];
    }

    append(entry) {
        const seq = this.records.length;
        const prevHash = seq === 0 ? GENESIS : this.records[seq - 1].hash;
        const record = {
            seq,
            prevHash,
            entry,
            hash: hashRecord(prevHash, seq, entry)
        };
        this.records.push(record);
        return record;
    }

    head() {
        return this.records.length === 0
            ? GENESIS
            : this.records[this.records.length - 1].hash;
    }

    export() {
        return {
            version: "1.0",
            head: this.head(),
            records: this.records
        };
    }

    static verify(exported, expectedHead = null) {
        if (!exported || !Array.isArray(exported.records)) {
            return { ok: false, reason: "malformed" };
        }
        let prevHash = GENESIS;
        for (let i = 0; i < exported.records.length; i++) {
            const r = exported.records[i];
            if (r.seq !== i) return { ok: false, reason: "seq-gap", at: i };
            if (r.prevHash !== prevHash) return { ok: false, reason: "prev-hash-mismatch", at: i };
            if (r.hash !== hashRecord(r.prevHash, r.seq, r.entry)) {
                return { ok: false, reason: "hash-mismatch", at: i };
            }
            prevHash = r.hash;
        }
        if (exported.head !== prevHash) {
            return { ok: false, reason: "head-mismatch" };
        }
        if (expectedHead !== null && expectedHead !== prevHash) {
            return { ok: false, reason: "truncated-or-replaced" };
        }
        return { ok: true, records: exported.records.length, head: prevHash };
    }
}

export default EvidenceLedger;
