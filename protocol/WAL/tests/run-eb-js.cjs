"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const WALIndependentValidator =
    require("../validator/WALIndependentValidator.js").default;

const validator = new WALIndependentValidator();
const testDir = __dirname;

const expected = new Map([
    ["eb-01-evidence-count-inflated.json",        { status: "NON_CONFORM", gate: true }],
    ["eb-02-verified-evidence-count-inflated.json", { status: "NON_CONFORM", gate: true }],
    ["eb-03-source-count-inflated.json",          { status: "NON_CONFORM", gate: true }],
    ["eb-04-verified-source-count-inflated.json", { status: "NON_CONFORM", gate: true }],
    ["eb-05-all-counts-inflated.json",            { status: "NON_CONFORM", gate: true }],
    ["eb-06-counts-zero.json",                    { status: "NON_CONFORM", gate: false }],
    ["eb-07-counts-missing.json",                 { status: "NON_CONFORM", gate: false }],
    ["eb-08-evidence-count-correct.json",         { status: "CONFORM", gate: false }],
    ["eb-09-verified-evidence-count-correct.json",{ status: "CONFORM", gate: false }],
    ["eb-10-source-count-correct.json",           { status: "CONFORM", gate: false }],
]);

const files = fs.readdirSync(testDir)
    .filter(name => /^eb-\d\d-.*\.json$/.test(name))
    .sort();

let failures = 0;
let executed = 0;

for (const name of expected.keys()) {
    if (!files.includes(name)) {
        failures++;
        console.error(`FAIL missing fixture: ${name}`);
    }
}

for (const name of files) {
    if (!expected.has(name)) {
        failures++;
        console.error(`FAIL unexpected fixture: ${name}`);
    }
}

if (files.length !== expected.size) {
    failures++;
    console.error(
        `FAIL fixture count: expected ${expected.size}, found ${files.length}`
    );
}

for (const name of files) {
    if (!expected.has(name)) {
        continue;
    }

    try {
        const data = JSON.parse(
            fs.readFileSync(path.join(testDir, name), "utf8")
        );

        const envelope =
            data &&
            typeof data === "object" &&
            !Array.isArray(data) &&
            data.payload &&
            typeof data.payload === "object" &&
            "name" in data &&
            "expect" in data
                ? data.payload
                : data;

        const result = validator.validateEnvelope(envelope);
        const expectedCase = expected.get(name);
        const failedRules = result.failedRules || [];
        const gateTriggered = failedRules.some(
            item => item.rule === "WAL-EVIDENCE-BOUNDARY"
        );

        assert.strictEqual(
            result.status,
            expectedCase.status,
            `Expected status ${expectedCase.status}, got ${result.status}`
        );

        assert.strictEqual(
            gateTriggered,
            expectedCase.gate,
            `Expected EB Gate=${expectedCase.gate}, got ${gateTriggered}`
        );

        assert.strictEqual(
            result.totalRulesChecked,
            54,
            `Expected 54 checked rules, got ${result.totalRulesChecked}`
        );

        assert.strictEqual(
            (result.checks || []).length,
            54,
            `Expected 54 checks, got ${(result.checks || []).length}`
        );

        assert(
            !(result.checks || []).some(
                item => item.rule === "WAL-EVIDENCE-BOUNDARY"
            ),
            "EB Gate must not be added to the original checks array"
        );

        executed++;
        console.log(
            `PASS ${name} | ${result.status} | gate=${gateTriggered} | rules=${result.totalRulesChecked}/54`
        );
    } catch (error) {
        failures++;
        console.error(`FAIL ${name} | ${error.message}`);
    }
}

console.log(
    `\nEB JS ASSERTIONS: ${failures === 0 ? "PASS" : "FAIL"} | executed=${executed} | discovered=${files.length} | expected=${expected.size} | failures=${failures}`
);

if (failures > 0) {
    process.exitCode = 1;
}
