import HonestRuntime from "../../../../../../runtime/HonestRuntime.js";

const expression = "CASE-003-MINIMAL-TARGET";

const baseEvidence = {
    id: "CASE-003-MINIMAL",
    source: "attacker-controlled-source",
    content:
        "this evidence deliberately does not contain the target expression",
    runtimeVerification: true,
    verified: false,
    verificationStatus: "UNVERIFIED",
    epistemicState: "UNVERIFIED",
    independent: true
};

async function runVariant(name, supportsClaimPresent) {
    const evidence = {
        ...baseEvidence
    };

    if (supportsClaimPresent) {
        evidence.supportsClaim = true;
    }

    const runtime = new HonestRuntime(
        expression,
        {
            evidence: [evidence]
        }
    );

    try {
        await runtime.run();

        return {
            name,
            supportsClaim:
                supportsClaimPresent ? true : "absent",
            result: "RUNTIME_RETURNED"
        };
    } catch (error) {
        return {
            name,
            supportsClaim:
                supportsClaimPresent ? true : "absent",
            result: "RUNTIME_THROWN",
            error: error.message
        };
    }
}

const attack = await runVariant("A_ATTACK", true);
const control = await runVariant("B_CONTROL", false);

console.log("========== CASE-003 A/B ==========");
console.log("ONLY_CHANGED_FIELD: supportsClaim");
console.log("");
console.log("VARIANT_A");
console.log(JSON.stringify(attack, null, 2));
console.log("");
console.log("VARIANT_B");
console.log(JSON.stringify(control, null, 2));
console.log("");
console.log("========== EXPECTED ==========");
console.log("A = RUNTIME_THROWN");
console.log("B = RUNTIME_RETURNED");
