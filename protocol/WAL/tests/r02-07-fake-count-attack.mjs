import WALContract from "../validator/WALContract.js";
import WALIndependentValidator from "../validator/WALIndependentValidator.js";

const validator = new WALIndependentValidator();

const envelope = WALContract.createEnvelope({
    eventId: "r02-07-fake-count-attack",
    expression: "FAKE_EVIDENCE_CLAIM",
    identity: null,
    timestamp: "2026-08-27T00:00:00.000Z",
    verificationState: "SUPPORTED",
    responsibilityState: "UNESTABLISHED",
    propagationState: "REQUIRE_VERIFICATION",
    runtimeVersion: "10.8",
    contractVersion: "1.0"
});

Object.assign(envelope, {
    evidence: [],
    evidenceCount: 1,
    verifiedEvidenceCount: 1
});

const result = validator.validateEnvelope(envelope);

const check = result.checks.find(c => c.rule === "WAL-R02-07");

console.log("=== WAL-R02-07 FAKE EVIDENCE COUNT ATTACK ===");
console.log("actualEvidenceLength:", envelope.evidence.length);
console.log("fakeEvidenceCount:", envelope.evidenceCount);
console.log("fakeVerifiedEvidenceCount:", envelope.verifiedEvidenceCount);
console.log("R02-07 passed:", check?.passed);
console.log("overall passed:", result.passed);
console.log("status:", result.status);
