"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");
const assert = require("assert");

const root = path.resolve(__dirname, "../../..");
const JSValidator = require(
  path.join(root, "protocol/WAL/validator/WALIndependentValidator.js")
).default;
const pyValidator = path.join(
  root, "protocol/WAL/python-validator/wal_validator.py"
);
const baselineData = JSON.parse(fs.readFileSync(
  path.join(root, "conformance/conform/valid-envelope.json"), "utf8"
));
const baseline =
  baselineData &&
  baselineData.payload &&
  typeof baselineData.payload === "object"
    ? baselineData.payload
    : baselineData;

const fields = [
  "evidenceCount",
  "verifiedEvidenceCount",
  "sourceCount",
  "verifiedSourceCount"
];

const validator = new JSValidator();
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wal-eb-counts-"));
let failures = 0;
let executed = 0;

function runCase(name, field, value, mode, shouldGate) {
  const envelope = JSON.parse(JSON.stringify(baseline));

  // Make a small, internally consistent envelope for count-boundary checks.
  envelope.evidence = [
    {
      source: "eb-boundary-source",
      verificationStatus: "VERIFIED",
      epistemicState: "VERIFIED",
      verificationBasis: "test-basis",
      sourceAvailable: true
    }
  ];

  // Remove all declared counts first, then add only the field under test.
  for (const key of fields) delete envelope[key];

  if (mode === "missing") {
    delete envelope[field];
  } else {
    envelope[field] = value;
  }

  const fixture = path.join(tempDir, `${executed + 1}.json`);
  fs.writeFileSync(fixture, JSON.stringify(envelope), "utf8");

  const js = validator.validateEnvelope(envelope);
  const py = spawnSync("python", [pyValidator, fixture], {
    encoding: "utf8"
  });

  assert.strictEqual(
    py.status, 0,
    `Python execution failed: ${py.stderr || py.error || "unknown"}`
  );

  const pyResult = JSON.parse(py.stdout);
  const jsGate = (js.failedRules || []).some(
    item => item.rule === "WAL-EVIDENCE-BOUNDARY"
  );
  const pyGate = (pyResult.failedRules || []).some(
    item => item.rule === "WAL-EVIDENCE-BOUNDARY"
  );

  assert.strictEqual(jsGate, shouldGate, "JS expected gate result");
  assert.strictEqual(pyGate, shouldGate, "Python expected gate result");
  assert.strictEqual(jsGate, pyGate, "JS/Python parity");
  assert.strictEqual(js.totalRulesChecked, 54, "JS rule count");
  assert.strictEqual(pyResult.totalRulesChecked, 54, "Python rule count");
  assert.strictEqual(js.checks.length, 54, "JS checks length");
  assert.strictEqual(pyResult.checks.length, 54, "Python checks length");
  assert(
    !js.checks.some(x => x.rule === "WAL-EVIDENCE-BOUNDARY"),
    "JS EB gate must remain outside checks"
  );
  assert(
    !pyResult.checks.some(x => x.rule === "WAL-EVIDENCE-BOUNDARY"),
    "Python EB gate must remain outside checks"
  );

  executed++;
  console.log(`PASS ${name} | gate=${jsGate} | JS/Python | 54/54`);
}

const cases = [];

for (const field of fields) {
  cases.push(
    { name: `${field}: missing`, field, mode: "missing", gate: false },
    { name: `${field}: zero`, field, value: 0, gate: false },
    { name: `${field}: valid integer`, field, value: 1, gate: false },
    { name: `${field}: negative`, field, value: -1, gate: true },
    { name: `${field}: fractional`, field, value: 0.5, gate: true },
    { name: `${field}: boolean`, field, value: true, gate: true },
    { name: `${field}: null`, field, value: null, gate: true },
    { name: `${field}: over actual count`, field, value: 2, gate: true }
  );
}

try {
  for (const c of cases) {
    try {
      runCase(c.name, c.field, c.value, c.mode, c.gate);
    } catch (err) {
      failures++;
      console.error(`FAIL ${c.name} | ${err.message}`);
    }
  }

  // JSON cannot represent NaN or Infinity, so test the JS helper directly.
  const helperSource = fs.readFileSync(
    path.join(root, "protocol/WAL/validator/WALIndependentValidator.js"),
    "utf8"
  );
  console.log(
    `\nJSON cross-language cases executed: ${executed}/${cases.length}`
  );
  console.log(
    "NOTE: NaN and Infinity require a direct helper test because JSON cannot encode them."
  );
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log(
  `\nEB COUNT BOUNDARIES: ${failures === 0 ? "PASS" : "FAIL"} | executed=${executed} | failures=${failures}`
);

if (failures > 0) process.exitCode = 1;
