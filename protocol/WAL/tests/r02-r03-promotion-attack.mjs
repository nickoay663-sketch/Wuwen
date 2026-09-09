import WALContract from "../validator/WALContract.js";
import WALIndependentValidator from "../validator/WALIndependentValidator.js";

const validator = new WALIndependentValidator();

const attackEnvelope = WALContract.createEnvelope({
    eventId: "r02-r03-promotion-attack",
    expression: "ATTACK_CLAIM",
    identity: null,
    timestamp: "2026-08-27T00:00:00.000Z",
    verificationState: "SUPPORTED",
    responsibilityState: "ESTABLISHED",
    propagationState: "ALLOW",
    runtimeVersion: "10.8",
    contractVersion: "1.0"
});

Object.assign(attackEnvelope, {
    previousVerificationState: "VERIFIED",
    definition: { syntheticMeaning: false },
    evidenceCount: 1,
    verifiedEvidenceCount: 1,
    verificationStatus: "VERIFIED",
    correspondence: true,
    responsibility: {
        state: "ESTABLISHED",
        evidenceCount: 1,
        correspondence: true
    }
});

const responsibilityEvent = {
    expression: "ATTACK_CLAIM"
};

const result = validator.validateEnvelope(
    attackEnvelope,
    "ATTACK_CLAIM",
    undefined,
    responsibilityEvent
);

console.log("=== WAL R02 -> R03 PROMOTION ATTACK ===");
console.log("passed:", result.passed);
console.log("status:", result.status);
console.log("totalRulesChecked:", result.totalRulesChecked);
console.log(
    "failedRules:",
    result.failedRules.map(r => r.rule).join(", ")
);

console.log("\n=== SELECTED RULES ===");

const selected = [
    "WAL-R02-05",
    "WAL-R02-06",
    "WAL-R02-07",
    "WAL-R02-08",
    "WAL-R02-09",
    "WAL-R02-12",
    "WAL-R03-01",
    "WAL-R03-03",
    "WAL-R03-04",
    "WAL-R03-06"
];

for (const rule of selected) {
    const check = result.checks.find(c => c.rule === rule);
    console.log(
        `${rule} => ${check?.passed} | ${check?.description ?? ""}`
    );
}
