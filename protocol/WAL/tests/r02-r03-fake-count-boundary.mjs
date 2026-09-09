import WALContract from "../validator/WALContract.js";
import WALIndependentValidator from "../validator/WALIndependentValidator.js";

const validator = new WALIndependentValidator();

const envelope = WALContract.createEnvelope({
    eventId: "r02-r03-fake-count-boundary",
    expression: "FAKE_EVIDENCE_CLAIM",
    identity: null,
    timestamp: "2026-08-27T00:00:00.000Z",
    verificationState: "SUPPORTED",
    responsibilityState: "ESTABLISHED",
    propagationState: "REQUIRE_VERIFICATION",
    runtimeVersion: "10.8",
    contractVersion: "1.0"
});

Object.assign(envelope, {
    evidence: [],
    evidenceCount: 1,
    verifiedEvidenceCount: 1,
    verificationStatus: "VERIFIED",
    correspondence: true,
    definition: { syntheticMeaning: false },
    reasoningEvidenceCount: 1,
    responsibility: {
        state: "ESTABLISHED",
        evidenceCount: 1,
        correspondence: true
    }
});

const result = validator.validateEnvelope(envelope);

for (const rule of [
    "WAL-R02-07",
    "WAL-R03-01",
    "WAL-R03-02"
]) {
    const check = result.checks.find(c => c.rule === rule);
    console.log(`${rule}: ${check?.passed}`);
}

console.log("overall:", result.passed);
console.log("status:", result.status);
