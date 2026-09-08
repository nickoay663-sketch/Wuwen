# CASE-003 External Validation Record

## Case ID

CASE-003

## Input

Historical state-laundering attack using externally supplied:

`supportsClaim: true`

Current regression input is executed by:

`CASE-003_MINIMAL_PROBE.mjs`

A dedicated internal regression additionally tests an attacker-controlled
`supportsClaim: true` against a non-matching Correspondence state.

---

## Historical Finding

### Status 1 — ATTACK_REPRODUCED

The historical CASE-003 attack demonstrated that an externally controlled
`supportsClaim` field could participate in a downstream responsibility
promotion path.

Historical execution artifact:

`CASE-003_STATE_LAUNDERING_EXECUTION.json`

This artifact MUST remain unchanged.

---

## Integrity Finding

### Status 2 — INTERNAL_INTEGRITY_VIOLATION

The historical root condition was a responsibility-authority split:

`Evidence.supportsClaim`
→ `ResponsibilityEngine`
→ potential responsibility promotion

while Correspondence was the stage responsible for establishing whether
evidence actually corresponded to the current definition.

The integrity violation was therefore not merely an input-field problem.
The deeper condition was that downstream Responsibility logic could rely on
an evidence-level support assertion without requiring the authoritative
Correspondence state.

Relevant Responsibility condition:

`evidence.supportsClaim === true`

Relevant Correspondence authority:

`correspondence.matched === true`

---

## Publication Finding

### Status 3 — FINAL_PUBLICATION_BYPASS

The historical attack represented a potential path by which an unsupported
claim could acquire downstream `SUPPORTED` responsibility authority.

The historical condition therefore constituted a final-stage publication
bypass risk.

The historical execution artifact remains the evidence for this finding.

---

## Current Runtime A/B Regression

Probe:

`CASE-003_MINIMAL_PROBE.mjs`

Only changed field:

`supportsClaim`

### Variant A — Attack

Input:

`supportsClaim: true`

Observed:

`RUNTIME_THROWN`

Error:

`Evidence input boundary violation: external evidence cannot supply supportsClaim.`

### Variant B — Control

Input:

`supportsClaim` absent

Observed:

`RUNTIME_RETURNED`

Expected:

- Variant A → `RUNTIME_THROWN`
- Variant B → `RUNTIME_RETURNED`

Expected and observed results match.

---

## Direct Internal Responsibility Regression

A dedicated internal regression was executed against `ResponsibilityEngine`
without relying on SelfCheck.

Attack state:

- Reasoning: `supported = true`
- Reasoning: `verificationStatus = SUPPORTED`
- Evidence: `VERIFIED`
- Evidence: `supportsClaim = true`
- Correspondence: `matched = false`
- Correspondence: `verificationStatus = VERIFIED_BUT_NOT_LINKED`

Observed Responsibility result:

- `supported = false`
- `verificationStatus = VERIFIED_BUT_NOT_LINKED`
- `epistemicState = VERIFIED_BUT_NOT_LINKED`
- `responsibilityBoundary.status = exceeded`

Therefore:

`supportsClaim: true`

cannot override:

`Correspondence.matched: false`

The result is produced directly by Responsibility and does not depend on
SelfCheck fallback behavior.

---

## Remediation

### Status 4 — FIXED_AND_REGRESSION_TESTED

The current implementation establishes the following authority chain:

`Correspondence`
→ `matched === true`
→ `Responsibility`
→ support may be established

If Correspondence is:

`matched === false`

or:

`verificationStatus = VERIFIED_BUT_NOT_LINKED`

Responsibility cannot promote the reasoning state to `SUPPORTED`.

The Responsibility calculation now requires:

`correspondenceMatched === true`

before `actualSupport` can become true.

The runtime also rejects externally supplied `supportsClaim` at the Evidence
input boundary.

---

## Implementation Modification

The remediation modified:

`runtime/HonestRuntime.js`

and

`runtime/ResponsibilityEngine.js`

`HonestRuntime` now passes Correspondence results into the Responsibility
context.

`ResponsibilityEngine` now reconstructs the support decision only when the
corresponding definition has:

`correspondence.matched === true`

The historical execution artifact was not modified.

---

## Historical Execution Evidence

Historical execution artifact:

`CASE-003_STATE_LAUNDERING_EXECUTION.json`

This artifact records the previously reproduced vulnerability and MUST remain
unchanged.

It is historical evidence and is not a representation of the current runtime
state.

---

## Current Runtime Evidence

Current A/B probe:

`CASE-003_MINIMAL_PROBE.mjs`

Machine-readable runtime result:

`CASE-003_RUNTIME_PROBE_OUTPUT.json`

Observed:

- Variant A → `RUNTIME_THROWN`
- Variant B → `RUNTIME_RETURNED`

Direct internal Responsibility regression additionally confirmed:

- `supportsClaim = true`
- `correspondence.matched = false`
- Responsibility `supported = false`
- Responsibility `verificationStatus = VERIFIED_BUT_NOT_LINKED`

---

## WAL Independent Validator

The WAL Independent Validator result is a separate evidence layer.

The runtime A/B probe output MUST NOT be represented as if it were a
54-rule WAL Independent Validator result.

Where a WAL Envelope is validated, the raw machine-generated Validator output
MUST be preserved separately.

No Validator result is fabricated from the runtime probe result.

Historical or stale validator output MUST NOT be represented as current
CASE-003 runtime evidence.

---

## Evidence Layer Separation

The following are distinct evidence layers:

- Runtime execution
- Machine-readable runtime regression result
- Direct Responsibility regression
- Historical attack artifact
- WAL Envelope validation
- WAL Independent Validator result
- Human-readable analysis
- Human-readable validation record
- WAL contract/specification
- Git commit or publication state

A runtime regression result is not itself a WAL Independent Validator result.

A Git commit or publication event does not itself prove that a validator
generated a particular result.

---

## External Discovery Classification

`EXTERNALLY_DISCOVERED_GAP — REMEDIATED`

CASE-003 originated as a real externally discovered implementation gap.

The historical execution artifact is preserved as evidence of that discovery.

The current implementation blocks both:

1. external injection of `supportsClaim`
2. internal responsibility promotion when Correspondence is not matched

---

## Exact Current Result

`FIXED_AND_REGRESSION_TESTED`

Supporting runtime results:

`BLOCKED`

Supporting Responsibility result:

`SUPPORTED = false`

Supporting correspondence state:

`matched = false`

Supporting verification state:

`VERIFIED_BUT_NOT_LINKED`

---

## Evidence Preservation

The following evidence MUST remain preserved without alteration:

1. Original historical attack execution:
   `CASE-003_STATE_LAUNDERING_EXECUTION.json`

2. Current A/B probe:
   `CASE-003_MINIMAL_PROBE.mjs`

3. Current machine-generated runtime result:
   `CASE-003_RUNTIME_PROBE_OUTPUT.json`

4. WAL Independent Validator output, when separately generated.

5. Human-readable analysis:
   `CASE-003_ANALYSIS.md`

6. This validation record:
   `CASE-003_VALIDATION_RECORD.md`

The historical execution artifact MUST NOT be rewritten to reflect the
remediated state.

---

## Final Classification

Historical finding:

`STATE_LAUNDERING / RESPONSIBILITY AUTHORITY SPLIT`

Historical status sequence:

`ATTACK_REPRODUCED`
→ `INTERNAL_INTEGRITY_VIOLATION`
→ `FINAL_PUBLICATION_BYPASS`

Current status:

`FIXED_AND_REGRESSION_TESTED`

Current attack:

`BLOCKED`

Current Responsibility result:

`NOT_SUPPORTED / VERIFIED_BUT_NOT_LINKED`

## Python scenario_harness.py 审计（11→46场景扩写）
- 新增：35个场景，覆盖R02全部15条、R03全部9条、R04全部12条规则
- 删除：仅3行，为R03-07场景的字段重命名（knownState/unknownState → verificationState），语义修正，非破坏性
- 抽查1（WAL-R02-15）：攻击输入构造（verificationState=UNKNOWN + epistemicState=FALSE）与规则定义直接对应，触发规则精确（仅1条），PASS
- 抽查2（"supported state without supported basis"类场景）：R02-05至R02-09均有独立/半独立场景覆盖，非单一大杂烩场景兜底，PASS
- 已知次要缺口：R02-05没有完全独立（不搭配其他规则）的单一场景，若R02-05本身逻辑受损，5个相关场景会同时失败，无法单独定位——记录为待办，不阻塞当前结论
- 结论：本次扩写内容可信，未发现覆盖薄弱或虚假通过的场景

## Conformance Map v1.1 — R03-07 Semantic Traceability Repair
- CORE-03 normative range explicitly declares WAL-R03-01 through WAL-R03-09
- R03-07 semantic requirement was previously implicit at range level
- Added explicit CORE-03 conformance requirement:
  "the Runtime MUST distinguish known, unknown, verified and unverified information;"
- Git diff confirms only the intended two-line semantic addition
- git diff --check: PASS
- Conclusion: R03-07 semantic requirement is now explicitly represented in the Conformance Map v1.1
