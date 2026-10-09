"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const assert = require("assert");

const root = path.resolve(__dirname, "../../..");
const validatorPath = path.join(
    root, "protocol", "WAL", "validator", "WALIndependentValidator.js"
);
const pythonValidator = path.join(
    root, "protocol", "WAL", "python-validator", "wal_validator.py"
);
const baselinePath = path.join(
    root, "conformance", "conform", "valid-envelope.json"
);

const WALIndependentValidator = require(validatorPath).default;
const validator = new WALIndependentValidator();
const baselineData = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
const baseline =
    baselineData &&
    typeof baselineData === "object" &&
    !Array.isArray(baselineData) &&
    baselineData.payload &&
    typeof baselineData.payload === "object" &&
    "name" in baselineData &&
    "expect" in baselineData
        ? baselineData.payload
        : baselineData;

const cases = [
    {
        name: "duplicate source strings deduplicate",
        evidence: [{ source: "db-a" }, { source: "db-a" }],
        sourceCount: 1,
        gate: false
    },
    {
        name: "valid source takes precedence over URL",
        evidence: [{ source: "db-a", url: "https://example.test/b" }],
        sourceCount: 1,
        gate: false
    },
    {
        name: "invalid source falls back to valid URL",
        evidence: [{ source: "   ", url: "https://example.test/a" }],
        sourceCount: 1,
        gate: false
    },
    {
        name: "whitespace-only identity is ignored",
        evidence: [{ source: "   ", url: "" }],
        sourceCount: 0,
        gate: false
    },
    {
        name: "array and object identities are ignored",
        evidence: [
            { source: ["db-a"] },
            { source: { id: "db-b" } },
            { source: 7 },
            { source: true }
        ],
        sourceCount: 0,
        gate: false
    },
    {
        name: "inflated count is rejected after deduplication",
        evidence: [{ source: "db-a" }, { source: "db-a" }],
        sourceCount: 2,
        gate: true
    },
    {
        name: "invalid source falls back and then deduplicates",
        evidence: [
            { source: [], url: "https://example.test/a" },
            { source: {}, url: "https://example.test/a" }
        ],
        sourceCount: 1,
        gate: false
    }
];

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wal-eb-parity-"));
let failures = 0;

try {
    for (const testCase of cases) {
        const envelope = JSON.parse(JSON.stringify(baseline));
        envelope.evidence = testCase.evidence;

        delete envelope.evidenceCount;
        delete envelope.verifiedEvidenceCount;
        delete envelope.sourceCount;
        delete envelope.verifiedSourceCount;

        envelope.evidenceCount = testCase.evidence.length;
        envelope.sourceCount = testCase.sourceCount;

        const fixturePath = path.join(
            tempDir,
            `case-${cases.indexOf(testCase) + 1}.json`
        );
        fs.writeFileSync(fixturePath, JSON.stringify(envelope), "utf8");

        try {
            const jsResult = validator.validateEnvelope(envelope);
            const pyRun = spawnSync(
                "python",
                [pythonValidator, fixturePath],
                { encoding: "utf8" }
            );

            assert.strictEqual(
                pyRun.status,
                0,
                `Python validator failed: ${pyRun.stderr || pyRun.error || "unknown error"}`
            );

            const pyResult = JSON.parse(pyRun.stdout);
            const jsGate = jsResult.failedRules.some(
                item => item.rule === "WAL-EVIDENCE-BOUNDARY"
            );
            const pyGate = pyResult.failedRules.some(
                item => item.rule === "WAL-EVIDENCE-BOUNDARY"
            );

            assert.strictEqual(jsGate, testCase.gate, "JS gate expectation");
            assert.strictEqual(pyGate, testCase.gate, "Python gate expectation");
            assert.strictEqual(jsGate, pyGate, "JS/Python gate parity");
            assert.strictEqual(jsResult.totalRulesChecked, 54, "JS rule count");
            assert.strictEqual(pyResult.totalRulesChecked, 54, "Python rule count");
            assert.strictEqual(jsResult.checks.length, 54, "JS checks length");
            assert.strictEqual(pyResult.checks.length, 54, "Python checks length");
            assert(
                !jsResult.checks.some(
                    item => item.rule === "WAL-EVIDENCE-BOUNDARY"
                ),
                "JS gate must remain outside checks"
            );
            assert(
                !pyResult.checks.some(
                    item => item.rule === "WAL-EVIDENCE-BOUNDARY"
                ),
                "Python gate must remain outside checks"
            );

            console.log(
                `PASS ${testCase.name} | gate=${jsGate} | JS/Python parity | 54/54`
            );
        } catch (error) {
            failures++;
            console.error(`FAIL ${testCase.name} | ${error.message}`);
        }
    }
} finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log(
    `\nEB SOURCE IDENTITY: ${failures === 0 ? "PASS" : "FAIL"} | cases=${cases.length} | failures=${failures}`
);

if (failures > 0) {
    process.exitCode = 1;
}