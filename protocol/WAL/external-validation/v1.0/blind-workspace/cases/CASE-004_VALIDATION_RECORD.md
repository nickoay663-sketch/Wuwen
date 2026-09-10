# CASE-004 Cross-Language Verification Transition Divergence

## Case ID

CASE-004

## Finding

Cross-language conformance divergence in WAL-R03-04.

The same WAL Envelope is accepted as CONFORM by the Python
Independent Validator and rejected as NON_CONFORM by the JavaScript
Independent Validator.

The decisive semantic state is:

`UNKNOWN -> SUPPORTED`

with:

`explicitVerificationTransition = true`

---

## Attack Artifact

Input:

`conformance/conform/case004-python-unknown-to-supported-explicit.json`

The attack artifact was constructed from the clean Python SUPPORTED
baseline.

The decisive transition fields are:

- `previousVerificationState = UNKNOWN`
- `verificationState = SUPPORTED`
- `explicitVerificationTransition = true`

All other SUPPORTED prerequisites required by R02 were retained from
the clean baseline.

The purpose of the differential test is to determine whether an
explicit transition flag is sufficient to permit a transition from
UNKNOWN to SUPPORTED.

---

## Method

### Differential validation

The exact same JSON artifact was submitted independently to:

1. Python WAL Independent Validator
2. JavaScript WAL Independent Validator

No validator source code was modified for this test.

No attack-specific exception was added to either validator.

The artifact itself was not changed between validator executions.

---

## Python Validator Result

Machine-generated output:

`CASE-004_PYTHON_VALIDATOR_OUTPUT.json`

Observed:

- `status = CONFORM`
- `passed = true`
- `totalRulesChecked = 54`
- `failedRules = []`
- `WAL-R03-04 = true`

Therefore the Python validator accepts:

`UNKNOWN -> SUPPORTED`

when:

`explicitVerificationTransition = true`

---

## JavaScript Validator Result

Machine-generated output:

`CASE-004_JS_VALIDATOR_OUTPUT.json`

Observed:

- `status = NON_CONFORM`
- `passed = false`
- `totalRulesChecked = 54`
- `WAL-R03-04 = false`

The JavaScript validator therefore rejects the same semantic transition.

The JavaScript result also reports:

`WAL-R03-09`

as failed.

R03-09 is recorded separately and is not used as the basis for the
primary CASE-004 finding.

---

## Decisive Divergence

| Condition | Python | JavaScript |
|---|---|---|
| previousVerificationState | UNKNOWN | UNKNOWN |
| verificationState | SUPPORTED | SUPPORTED |
| explicitVerificationTransition | true | true |
| total rules checked | 54 | 54 |
| R03-04 | PASS | FAIL |
| overall result | CONFORM | NON_CONFORM |

This demonstrates that the two validator implementations do not
produce the same conformance decision for the same WAL Envelope.

---

## Primary Security Finding

### WAL-R03-04 Cross-Language Validation Bypass

Python R03-04 permits the explicit-transition condition to bypass the
UNKNOWN-to-SUPPORTED prohibition.

JavaScript R03-04 does not permit that exception.

Therefore a caller selecting or relying upon the Python validator can
obtain:

`CONFORM`

for an envelope that the JavaScript validator independently rejects
under R03-04.

This is a validator-level conformance bypass caused by semantic
divergence between official implementations.

---

## Exploitability

### Status: DEMONSTRATED

Exploitability is demonstrated by direct execution against the same
machine-readable artifact.

The attack does not depend on malformed JSON.

The attack does not depend on missing required fields.

The attack does not depend on failing SUPPORTED prerequisites.

The clean SUPPORTED baseline was independently validated at:

`54/54 CONFORM`

The decisive A/B then changed the verification transition to:

`UNKNOWN -> SUPPORTED`

with:

`explicitVerificationTransition = true`

Python continued to return:

`54/54 CONFORM`

while JavaScript returned:

`NON_CONFORM`

with R03-04 failed.

---

## R02 Separation

The attack does not rely on bypassing the SUPPORTED prerequisite
checks.

The Python result confirms:

- R02-05 PASS
- R02-06 PASS
- R02-07 PASS
- R02-08 PASS
- R02-09 PASS
- R02-12 PASS

Therefore the demonstrated divergence is specifically located at the
later-stage transition rule R03-04 rather than at the SUPPORTED basis
requirements.

---

## R03-09 Secondary Finding

The JavaScript validator also reports:

`WAL-R03-09 = false`

for this artifact.

This is retained as a separate semantic-drift observation.

It is not required to demonstrate CASE-004.

CASE-004 primary classification remains the R03-04
cross-language verification-transition divergence.

R03-09 should be investigated independently before any remediation is
combined with CASE-004.

---

## Source-Level Basis

The JavaScript R03-04 implementation rejects an envelope when:

`previousVerificationState = UNKNOWN`

and:

`verificationState = VERIFIED`

or:

`verificationState = SUPPORTED`

The JavaScript implementation does not exempt the case when:

`explicitVerificationTransition = true`

The Python implementation contains an additional condition under which
the UNKNOWN-to-SUPPORTED/VERIFIED transition is not treated as a
later-stage certainty introduction when:

`explicitVerificationTransition = true`

This difference produces the observed machine-level divergence.

---

## Evidence Layer Separation

The following evidence layers remain distinct:

- Attack input artifact
- Python Independent Validator output
- JavaScript Independent Validator output
- Source-code analysis
- Human-readable validation record
- WAL specification
- Git state

The Python result is not represented as a JavaScript result.

The JavaScript result is not represented as a Python result.

No validator result is inferred from source code alone.

---

## Evidence Preservation

The following artifacts MUST remain unchanged after generation:

1. `case004-python-unknown-to-supported-explicit.json`
2. `CASE-004_PYTHON_VALIDATOR_OUTPUT.json`
3. `CASE-004_JS_VALIDATOR_OUTPUT.json`
4. `CASE-004_VALIDATION_RECORD.md`

The machine-generated validator outputs are preserved separately from
the human-readable record.

---

## Current Classification

`CASE-004`

Class:

`CROSS_LANGUAGE_CONFORMANCE_BYPASS`

Primary rule:

`WAL-R03-04`

Attack:

`UNKNOWN -> SUPPORTED`

Transition flag:

`explicitVerificationTransition = true`

Python:

`CONFORM / 54/54`

JavaScript:

`NON_CONFORM / R03-04 FAIL`

Exploitability:

`DEMONSTRATED`

Remediation:

`NOT YET APPLIED`

---

## Final Finding

The WAL validator implementations are not currently semantically
equivalent for R03-04.

The Python implementation permits an explicit verification transition
to coexist with an UNKNOWN-to-SUPPORTED promotion.

The JavaScript implementation rejects that same promotion.

Therefore the same WAL Envelope can receive conflicting conformance
decisions depending on which validator implementation is used.

This constitutes a real cross-language conformance bypass and must be
remediated before the validator implementations can be treated as
interchangeably authoritative.
