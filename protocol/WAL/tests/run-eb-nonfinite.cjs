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
const pythonValidator = path.join(
  root, "protocol/WAL/python-validator/wal_validator.py"
);
const baselineData = JSON.parse(fs.readFileSync(
  path.join(root, "conformance/conform/valid-envelope.json"), "utf8"
));
const baseline = baselineData.payload || baselineData;
const fields = [
  "evidenceCount",
  "verifiedEvidenceCount",
  "sourceCount",
  "verifiedSourceCount"
];
const values = [
  ["NaN", NaN],
  ["Infinity", Infinity],
  ["-Infinity", -Infinity]
];
const pyProbe = path.join(os.tmpdir(), "wal-eb-nonfinite-probe.py");
let failures = 0;
let executed = 0;

fs.writeFileSync(pyProbe, [
  "import importlib.util, json, math, sys",
  "spec = importlib.util.spec_from_file_location('wal_validator', sys.argv[1])",
  "mod = importlib.util.module_from_spec(spec)",
  "spec.loader.exec_module(mod)",
  "field = sys.argv[2]",
  "value_name = sys.argv[3]",
  "value = {'NaN': float('nan'), 'Infinity': float('inf'), '-Infinity': float('-inf')}[value_name]",
  "with open(sys.argv[4], encoding='utf-8') as f: env = json.load(f)",
  "env[field] = value",
  "r = mod.validate_envelope(env)",
  "print(json.dumps({'gate': any(x.get('rule') == 'WAL-EVIDENCE-BOUNDARY' for x in r['failedRules']), 'totalRulesChecked': r['totalRulesChecked'], 'checksCount': len(r['checks'])}))"
].join("\n"), "utf8");

try {
  for (const field of fields) {
    for (const [label, value] of values) {
      const env = JSON.parse(JSON.stringify(baseline));
      env.evidence = [{
        source: "eb-boundary-source",
        verificationStatus: "VERIFIED",
        epistemicState: "VERIFIED",
        verificationBasis: "test-basis",
        sourceAvailable: true
      }];
      for (const f of fields) delete env[f];
      env[field] = value;

      const js = new JSValidator().validateEnvelope(env);
      const jsGate = (js.failedRules || []).some(
        x => x.rule === "WAL-EVIDENCE-BOUNDARY"
      );

      const fixture = path.join(os.tmpdir(), "wal-eb-nonfinite-env.json");
      fs.writeFileSync(fixture, JSON.stringify(env), "utf8");
      const py = spawnSync("python", [
        pyProbe, pythonValidator, field, label, fixture
      ], { encoding: "utf8" });

      assert.strictEqual(
        py.status, 0,
        `Python error: ${py.stderr || py.error || "unknown"}`
      );
      const pr = JSON.parse(py.stdout);

      assert.strictEqual(jsGate, true, "JS must reject non-finite count");
      assert.strictEqual(pr.gate, true, "Python must reject non-finite count");
      assert.strictEqual(jsGate, pr.gate, "JS/Python gate parity");
      assert.strictEqual(js.totalRulesChecked, 54);
      assert.strictEqual(js.checks.length, 54);
      assert.strictEqual(pr.totalRulesChecked, 54);
      assert.strictEqual(pr.checksCount, 54);

      executed++;
      console.log(`PASS ${field}: ${label} | JS/Python gate=true | 54/54`);
    }
  }
} catch (err) {
  failures++;
  console.error(`FAIL | ${err.stack || err.message}`);
} finally {
  try { fs.unlinkSync(pyProbe); } catch {}
  try { fs.unlinkSync(path.join(os.tmpdir(), "wal-eb-nonfinite-env.json")); } catch {}
}

console.log(
  `\nEB NON-FINITE VALUES: ${failures === 0 ? "PASS" : "FAIL"} | executed=${executed}/12 | failures=${failures}`
);
if (failures > 0 || executed !== 12) process.exitCode = 1;
