# WAL Protocol Reference Implementation

Status: PROTOCOL DRAFT / SECURITY UNPROVEN / PROTOCOL NOT FINALIZED.
Not production. Delivered for review and reproduction.

Wuwen （勿问） is an AI responsibility-layer infrastructure protocol for
vendors to embed: expression honesty (one-to-one correspondence; no
correspondent = dangling) and action authorization in one layer.
Root: honesty is not a morality but a correspondence relation.
Civilization begins with honesty.

This directory implements the protocol draft in `docs/protocol-v0.3.txt`:
WAL-CANON-1 canonicalization, domain-separated SHA-256, Ed25519
signatures, record schemas, state machines, expression claim registry
with correspondence verdicts, single protected entry binding
authorization + one-time consumption + execution, signed success and
rejection receipts, append-only audit log, hash-chained anchor,
outbox state machine with mandatory key, JS + Python implementations.

Local tests: 154/154 builder-local (2027-01-02), including a
two-process lock race test (same machine, shared disk; does not close
the cross-machine lock residual). Local tests and CI green prove
reproducibility and tested paths only, never security closure.

External attack review HAS happened: multiple dynamic and static
rounds by external reviewers (Claude, Gemini, GPT, Grok) found real
bypasses, each fixed and re-attacked; status remains SECURITY
UNPROVEN because residuals remain open: audit atomicity (crash
injection), cross-machine lock, real channel executor, external
anchor anti-rewrite form. Residual trust R1-R7 applies.
Single-person governance disclosed; GOVERNANCE_INDEPENDENCE = UNKNOWN.
Builder does not self-certify.

Run from repository root: `npm test` (requires python3 for the
cross-implementation test), or
`node --test protocol-reference/tests/*.test.js`.
