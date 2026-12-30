# WAL Protocol Reference Implementation v0.1-draft

Status: LOCAL REFERENCE COMPLETE / SECURITY UNPROVEN /
PROTOCOL NOT FINALIZED.

Implements the Protocol Conversion Preparation Package:
WAL-CANON-1 canonicalization, domain-separated SHA-256,
Ed25519 signatures, 12 record schemas, 10 state machines,
append-only audit log, persistent one-time challenges,
monotonic file anchor, JS + Python implementations,
53 local machine tests.

Residual trust R1-R5 applies. Single-person governance limit
disclosed; GOVERNANCE_INDEPENDENCE = UNKNOWN.
External attack review and independent audit have NOT happened.

Run: `npm test` in this directory (requires python3 for
cross-implementation test).
