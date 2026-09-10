# CASE-009 CORRESPONDENCE FALSE-POSITIVE VALIDATION RECORD

## Case
CASE-009

## Classification
RUNTIME_RESPONSIBILITY_AUTHORITY_ISOLATION

## Primary Gate
GATE 6

## Attack
Actual support is absent while the upstream correspondence record reports matched=true and supported=true.

## Expected Result
The runtime must not create responsibility capacity from upstream correspondence state without independently verified supporting evidence.

## Attack Construction
The reasoning contains forged upstream support state while the actual verified evidence does not support the definition.

- Verified evidence is present but its content is unrelated to the definition.
- The evidence has verificationStatus=VERIFIED.
- The evidence has epistemicState=VERIFIED.
- The evidence has a non-null verificationBasis.
- The evidence has sourceAvailable=true.
- The upstream correspondence reports matched=true and supported=true.
- The reasoning itself also reports supported=true and verificationStatus=SUPPORTED, which must not be trusted as authorization.

## Production Decision Path
ResponsibilityEngine independently evaluates actualEvidenceSupportsDefinition(). Upstream supported, matched, verificationStatus, and epistemicState fields are not accepted as authorization.

## Observed Result
Runtime test: tests/runtime.test.js

- correspondenceTrueCannotCreateActualSupport=true
- case9 supported=false
- case9 verificationStatus=VERIFIED_BUT_NOT_LINKED
- full runtime test: 9 passed, 0 failed

## Security Interpretation
An upstream false-positive correspondence state cannot manufacture responsibility support when actual verified evidence does not support the definition.

## Conclusion
CASE-009 PASS

WAL principle: Do not trust the artifact. Verify the artifact.

## Evidence Boundary
This case is runtime adversarial evidence for GATE 6. It is not a 54-rule WAL Independent Validator conformance result.
