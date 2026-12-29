import EvidenceLedger from "../runtime/EvidenceLedger.js";
import MoWenRuntime from "../runtime/index.js";

// Attack tests: tampering must be detected, not merely discouraged.

const result = new MoWenRuntime("测试表达").run();
const exported = result.runtimeResult.evidenceLedger;
const head = exported.head;

function clone(x) { return JSON.parse(JSON.stringify(x)); }

const checks = {};

// Untouched ledger verifies.
checks.cleanVerifies =
    EvidenceLedger.verify(clone(exported), head).ok === true;

// Attack 1: alter a historical record's status.
{
    const t = clone(exported);
    t.records[2].entry.status = "forged-pass";
    checks.alterDetected = EvidenceLedger.verify(t, head).ok === false;
}

// Attack 2: delete a middle record.
{
    const t = clone(exported);
    t.records.splice(3, 1);
    checks.deleteDetected = EvidenceLedger.verify(t, head).ok === false;
}

// Attack 3: reorder two records.
{
    const t = clone(exported);
    [t.records[1], t.records[2]] = [t.records[2], t.records[1]];
    checks.reorderDetected = EvidenceLedger.verify(t, head).ok === false;
}

// Attack 4: truncate the tail (only detectable against external head).
{
    const t = clone(exported);
    t.records = t.records.slice(0, -1);
    t.head = t.records[t.records.length - 1].hash;
    checks.truncateDetectedWithHead =
        EvidenceLedger.verify(t, head).ok === false;
    // Honest limit: without an externally held head, truncation is
    // undetectable. Recorded here so the limit is not forgotten.
    checks.truncateUndetectableWithoutHead =
        EvidenceLedger.verify(t).ok === true;
}

// Attack 5: forge a whole replacement chain with same length.
{
    const fake = new EvidenceLedger();
    for (let i = 0; i < exported.records.length; i++) {
        fake.append({ engine: "FakeEngine", status: "passed", version: "9.9" });
    }
    checks.replacementDetected =
        EvidenceLedger.verify(fake.export(), head).ok === false;
}

const passed = Object.values(checks).every(Boolean);
console.log(checks);
if (passed) {
    console.log("Evidence Ledger Attack Tests Passed.");
} else {
    console.log("Evidence Ledger Attack Tests FAILED.");
    process.exit(1);
}
