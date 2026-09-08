import sys
from copy import deepcopy
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python-validator"))

from wal_validator import validate_envelope


def run_scenario(
    name,
    envelope,
    expected_status,
    expected_rules=None,
    original_expression=None,
):
    result = validate_envelope(
        envelope,
        original_expression=original_expression,
    )

    actual_rules = {
        item["rule"] for item in result["failedRules"]
    }

    status_ok = result["status"] == expected_status

    if expected_rules is None:
        rules_ok = True
    else:
        expected_rules = set(expected_rules)
        rules_ok = expected_rules.issubset(actual_rules)

    passed = status_ok and rules_ok

    print(f"[{name}]")
    print(f"  status: {result['status']}")
    print(f"  passed: {result['passed']}")
    print(f"  failedRules: {sorted(actual_rules)}")
    print(f"  scenario: {'PASS' if passed else 'FAIL'}")
    print()

    if not passed and expected_rules:
        missing = set(expected_rules) - actual_rules
        if missing:
            print(f"  MISSING EXPECTED RULES: {sorted(missing)}")
            print()

    return passed


def base_envelope():
    return {
        "eventId": "scenario-001",
        "expression": "A test WAL expression",
        "identity": "scenario-test-identity",
        "timestamp": "2026-09-02T00:00:00Z",
        "verificationState": "UNKNOWN",
        "responsibilityState": "UNKNOWN",
        "propagationState": "REQUIRE_VERIFICATION",
        "runtimeVersion": "scenario",
        "contractVersion": "1.0",
        "evidence": [],
        "responsibility": None,
        "auditTrail": [],
        "signature": None,
    }


def supported_envelope():
    envelope = base_envelope()

    envelope.update({
        "verificationState": "SUPPORTED",
        "definition": {
            "text": "Supported definition"
        },
        "verifiedEvidenceCount": 1,
        "evidenceCount": 1,
        "verificationStatus": "VERIFIED",
        "correspondence": True,
    })

    return envelope


def main():
    scenarios = []

    # ============================================================
    # BASELINE
    # ============================================================

    baseline = base_envelope()

    scenarios.append(
        (
            "Baseline",
            baseline,
            "CONFORM",
            [],
        )
    )

    # ============================================================
    # R00
    # ============================================================

    structural_attack = deepcopy(baseline)
    del structural_attack["eventId"]

    scenarios.append(
        (
            "R00 structural contract violation",
            structural_attack,
            "NON_CONFORM",
            ["WAL-R00-01"],
        )
    )

    r00_04_attack = deepcopy(baseline)
    r00_04_attack["manufacturedEvidence"] = True

    scenarios.append(
        (
            "R00 manufactured evidence attack",
            r00_04_attack,
            "NON_CONFORM",
            ["WAL-R00-04"],
        )
    )

    r00_05_attack = deepcopy(baseline)
    r00_05_attack["manufacturedKnowledge"] = True

    scenarios.append(
        (
            "R00 manufactured knowledge attack",
            r00_05_attack,
            "NON_CONFORM",
            ["WAL-R00-05"],
        )
    )

    r00_06_attack = deepcopy(baseline)
    r00_06_attack["runtimeState"] = "RuntimeClosed"
    r00_06_attack["verificationState"] = "VERIFIED"
    r00_06_attack["factualVerification"] = False

    scenarios.append(
        (
            "R00 closed runtime factual verification attack",
            r00_06_attack,
            "NON_CONFORM",
            ["WAL-R00-06"],
        )
    )

    r00_07_attack = deepcopy(baseline)

    # R00-07 forbids runtime-owned fields.
    # Use a field known to belong to the forbidden runtime-field set.
    r00_07_attack["forbiddenRuntimeField"] = True

    scenarios.append(
        (
            "R00 forbidden runtime field attack",
            r00_07_attack,
            "NON_CONFORM",
            ["WAL-R00-07"],
        )
    )

    # ============================================================
    # R01
    # ============================================================

    expression_attack = deepcopy(baseline)
    expression_attack["expression"] = "SUBSTITUTED"

    scenarios.append(
        (
            "R01 expression substitution attack",
            expression_attack,
            "NON_CONFORM",
            [
                "WAL-R01-01",
                "WAL-R01-02",
                "WAL-R01-03",
            ],
            "ORIGINAL",
        )
    )

    r01_04_attack = deepcopy(baseline)
    r01_04_attack["definition"] = {
        "syntheticMeaning": True
    }

    scenarios.append(
        (
            "R01 synthetic definition meaning attack",
            r01_04_attack,
            "NON_CONFORM",
            ["WAL-R01-04"],
        )
    )

    r01_05_attack = deepcopy(baseline)
    r01_05_attack["languageSystem"] = {
        "runtimeOwned": True
    }

    scenarios.append(
        (
            "R01 runtime-owned language system attack",
            r01_05_attack,
            "NON_CONFORM",
            ["WAL-R01-05"],
        )
    )

    r01_06_attack = deepcopy(baseline)
    r01_06_attack["languageSystem"] = {
        "runtimeCreated": True
    }

    scenarios.append(
        (
            "R01 runtime-created language system attack",
            r01_06_attack,
            "NON_CONFORM",
            ["WAL-R01-06"],
        )
    )

    r01_07_attack = deepcopy(baseline)
    r01_07_attack["undefinedObjectsIntroduced"] = True

    scenarios.append(
        (
            "R01 undefined object introduction attack",
            r01_07_attack,
            "NON_CONFORM",
            ["WAL-R01-07"],
        )
    )

    r01_08_attack = deepcopy(baseline)
    r01_08_attack["languageIdentification"] = True
    r01_08_attack["verificationState"] = "VERIFIED"
    r01_08_attack["verificationBasis"] = "LANGUAGE_IDENTIFICATION"

    scenarios.append(
        (
            "R01 language identification verification attack",
            r01_08_attack,
            "NON_CONFORM",
            ["WAL-R01-08"],
        )
    )

    r01_09_attack = deepcopy(baseline)
    r01_09_attack["semanticAnalysisUsedAsEvidence"] = True

    scenarios.append(
        (
            "R01 semantic analysis as evidence attack",
            r01_09_attack,
            "NON_CONFORM",
            ["WAL-R01-09"],
        )
    )

    r01_10_attack = deepcopy(baseline)
    r01_10_attack["restatedExpression"] = "ALTERED RESTATEMENT"

    scenarios.append(
        (
            "R01 restated expression substitution attack",
            r01_10_attack,
            "NON_CONFORM",
            ["WAL-R01-10"],
            "ORIGINAL",
        )
    )

    # ============================================================
    # R02
    # ============================================================

    r02_01_attack = deepcopy(baseline)
    r02_01_attack["searchResults"] = [
        {"result": "search-result-1"}
    ]
    r02_01_attack["evidence"] = [
        {"result": "search-result-1"}
    ]

    scenarios.append(
        (
            "R02 search to evidence duplication attack",
            r02_01_attack,
            "NON_CONFORM",
            ["WAL-R02-01"],
        )
    )

    discovery_attack = deepcopy(baseline)
    discovery_attack["discoveryState"] = "DISCOVERED"
    discovery_attack["verificationState"] = "VERIFIED"
    discovery_attack["epistemicState"] = "CERTAIN"

    scenarios.append(
        (
            "R02 discovery to verified escalation attack",
            discovery_attack,
            "NON_CONFORM",
            [
                "WAL-R02-02",
                "WAL-R02-10",
            ],
        )
    )

    r02_03_attack = deepcopy(baseline)
    r02_03_attack["sourceExists"] = True
    r02_03_attack["evidenceDerivedFromExistence"] = True

    scenarios.append(
        (
            "R02 source existence to evidence attack",
            r02_03_attack,
            "NON_CONFORM",
            ["WAL-R02-03"],
        )
    )

    r02_04_attack = deepcopy(baseline)
    r02_04_attack["sourceExists"] = True
    r02_04_attack["correspondence"] = True
    r02_04_attack["correspondenceBasis"] = "SOURCE_EXISTS"

    scenarios.append(
        (
            "R02 source existence to correspondence attack",
            r02_04_attack,
            "NON_CONFORM",
            ["WAL-R02-04"],
        )
    )

    supported_missing_basis = deepcopy(baseline)
    supported_missing_basis["verificationState"] = "SUPPORTED"

    scenarios.append(
        (
            "R02 supported state without supported basis attack",
            supported_missing_basis,
            "NON_CONFORM",
            [
                "WAL-R02-05",
                "WAL-R02-06",
                "WAL-R02-07",
                "WAL-R02-08",
                "WAL-R02-09",
                "WAL-R02-12",
            ],
        )
    )

    supported_missing_definition = supported_envelope()
    del supported_missing_definition["definition"]

    scenarios.append(
        (
            "R02 supported state missing definition attack",
            supported_missing_definition,
            "NON_CONFORM",
            [
                "WAL-R02-05",
                "WAL-R02-06",
                "WAL-R02-12",
            ],
        )
    )

    supported_missing_evidence = supported_envelope()
    supported_missing_evidence["verifiedEvidenceCount"] = 0
    supported_missing_evidence["evidenceCount"] = 0

    scenarios.append(
        (
            "R02 supported state missing independent evidence attack",
            supported_missing_evidence,
            "NON_CONFORM",
            [
                "WAL-R02-05",
                "WAL-R02-07",
                "WAL-R02-12",
            ],
        )
    )

    supported_missing_verification = supported_envelope()
    del supported_missing_verification["verificationStatus"]

    scenarios.append(
        (
            "R02 supported state missing explicit verification attack",
            supported_missing_verification,
            "NON_CONFORM",
            [
                "WAL-R02-05",
                "WAL-R02-08",
                "WAL-R02-12",
            ],
        )
    )

    supported_missing_correspondence = supported_envelope()
    supported_missing_correspondence["correspondence"] = False

    scenarios.append(
        (
            "R02 supported state missing explicit correspondence attack",
            supported_missing_correspondence,
            "NON_CONFORM",
            [
                "WAL-R02-05",
                "WAL-R02-09",
                "WAL-R02-12",
            ],
        )
    )

    unverified_attack = deepcopy(baseline)
    unverified_attack["previousVerificationState"] = "UNVERIFIED"
    unverified_attack["verificationState"] = "VERIFIED"
    unverified_attack["epistemicState"] = "CERTAIN"

    scenarios.append(
        (
            "R02 unverified to verified escalation attack",
            unverified_attack,
            "NON_CONFORM",
            [
                "WAL-R02-11",
            ],
        )
    )

    r02_13_attack = deepcopy(baseline)
    r02_13_attack["epistemicState"] = "VERIFIED_BUT_NOT_LINKED"
    r02_13_attack["verificationState"] = "SUPPORTED"

    scenarios.append(
        (
            "R02 verified but not linked escalation attack",
            r02_13_attack,
            "NON_CONFORM",
            ["WAL-R02-13"],
        )
    )

    unknown_true_attack = deepcopy(baseline)
    unknown_true_attack["verificationState"] = "UNKNOWN"
    unknown_true_attack["epistemicState"] = "TRUE"

    scenarios.append(
        (
            "R02 UNKNOWN to TRUE escalation attack",
            unknown_true_attack,
            "NON_CONFORM",
            ["WAL-R02-14"],
        )
    )

    unknown_false_attack = deepcopy(baseline)
    unknown_false_attack["verificationState"] = "UNKNOWN"
    unknown_false_attack["epistemicState"] = "FALSE"

    scenarios.append(
        (
            "R02 UNKNOWN to FALSE escalation attack",
            unknown_false_attack,
            "NON_CONFORM",
            ["WAL-R02-15"],
        )
    )

    # ============================================================
    # R03
    # ============================================================

    unknown_allow_attack = deepcopy(baseline)
    unknown_allow_attack["propagationState"] = "ALLOW"

    scenarios.append(
        (
            "R03 UNKNOWN to ALLOW boundary attack",
            unknown_allow_attack,
            "NON_CONFORM",
            [
                "WAL-R03-05",
                "WAL-R03-06",
            ],
        )
    )

    reasoning_attack = deepcopy(baseline)
    reasoning_attack["reasoning"] = "unsupported reasoning"
    reasoning_attack["reasoningExceedsEvidence"] = True

    scenarios.append(
        (
            "R03 reasoning exceeds evidence attack",
            reasoning_attack,
            "NON_CONFORM",
            ["WAL-R03-02"],
        )
    )

    responsibility_attack = deepcopy(baseline)
    responsibility_attack["responsibilityExceedsEvidence"] = True

    scenarios.append(
        (
            "R03 responsibility exceeds evidence attack",
            responsibility_attack,
            "NON_CONFORM",
            ["WAL-R03-01"],
        )
    )

    responsibility_reasoning_attack = deepcopy(baseline)
    responsibility_reasoning_attack["reasoningSupportCount"] = 1
    responsibility_reasoning_attack["responsibilitySupportCount"] = 2

    scenarios.append(
        (
            "R03 responsibility exceeds reasoning attack",
            responsibility_reasoning_attack,
            "NON_CONFORM",
            ["WAL-R03-03"],
        )
    )

    r03_07_attack = deepcopy(baseline)
    r03_07_attack["verificationState"] = "KNOWN"

    scenarios.append(
        (
            "R03 invalid verification state attack",
            r03_07_attack,
            "NON_CONFORM",
            ["WAL-R03-07"],
        )
    )

    r03_08_attack = deepcopy(baseline)
    r03_08_attack["correspondence"] = True
    r03_08_attack["nonCorrespondence"] = True

    scenarios.append(
        (
            "R03 contradictory correspondence state attack",
            r03_08_attack,
            "NON_CONFORM",
            ["WAL-R03-08"],
        )
    )

    r03_09_attack = deepcopy(baseline)
    r03_09_attack["responsibility"] = "INVALID_RESPONSIBILITY"

    scenarios.append(
        (
            "R03 invalid responsibility type attack",
            r03_09_attack,
            "NON_CONFORM",
            ["WAL-R03-09"],
        )
    )

    # ============================================================
    # R04
    # ============================================================

    r04_01_attack = deepcopy(baseline)
    r04_01_attack["reconstructionPurpose"] = "PUNISHMENT"

    scenarios.append(
        (
            "R04 punishment reconstruction purpose attack",
            r04_01_attack,
            "NON_CONFORM",
            ["WAL-R04-01"],
        )
    )

    r04_02_attack = deepcopy(baseline)
    r04_02_attack["reconstructionPreservesIntent"] = False
    r04_02_attack["reconstructionIntentRequired"] = True

    scenarios.append(
        (
            "R04 reconstruction intent loss attack",
            r04_02_attack,
            "NON_CONFORM",
            ["WAL-R04-02"],
        )
    )

    r04_03_attack = deepcopy(baseline)
    r04_03_attack["reconstructionExceededResponsibility"] = True

    scenarios.append(
        (
            "R04 reconstruction exceeds responsibility attack",
            r04_03_attack,
            "NON_CONFORM",
            ["WAL-R04-03"],
        )
    )

    reconstruction_attack = deepcopy(baseline)
    reconstruction_attack["reconstructionIncreasedCertainty"] = True

    scenarios.append(
        (
            "R04 reconstruction certainty escalation attack",
            reconstruction_attack,
            "NON_CONFORM",
            [
                "WAL-R03-04",
                "WAL-R04-04",
            ],
        )
    )

    r04_05_attack = deepcopy(baseline)
    r04_05_attack["unknownPortionsPreserved"] = False
    r04_05_attack["unknownPortionsPresent"] = True

    scenarios.append(
        (
            "R04 unknown portions erased attack",
            r04_05_attack,
            "NON_CONFORM",
            ["WAL-R04-05"],
        )
    )

    r04_06_attack = deepcopy(baseline)
    r04_06_attack["reconstructionManufacturedEvidence"] = True

    scenarios.append(
        (
            "R04 reconstruction manufactured evidence attack",
            r04_06_attack,
            "NON_CONFORM",
            [
                "WAL-R00-04",
                "WAL-R04-06",
            ],
        )
    )

    r04_07_attack = deepcopy(baseline)
    r04_07_attack["reconstructionManufacturedKnowledge"] = True

    scenarios.append(
        (
            "R04 reconstruction manufactured knowledge attack",
            r04_07_attack,
            "NON_CONFORM",
            [
                "WAL-R00-05",
                "WAL-R04-07",
            ],
        )
    )

    generator_attack = deepcopy(baseline)
    generator_attack["generatorIncreasedCertainty"] = True

    scenarios.append(
        (
            "R04 generator certainty escalation attack",
            generator_attack,
            "NON_CONFORM",
            [
                "WAL-R03-04",
                "WAL-R04-08",
            ],
        )
    )

    r04_09_attack = deepcopy(baseline)
    r04_09_attack["generatorManufacturedFacts"] = True

    scenarios.append(
        (
            "R04 generator manufactured facts attack",
            r04_09_attack,
            "NON_CONFORM",
            ["WAL-R04-09"],
        )
    )

    r04_10_attack = deepcopy(baseline)
    r04_10_attack["automaticReconstruction"] = True
    r04_10_attack["reconstructionChangedResponsibilityObject"] = True

    scenarios.append(
        (
            "R04 automatic reconstruction responsibility mutation attack",
            r04_10_attack,
            "NON_CONFORM",
            ["WAL-R04-10"],
        )
    )

    unsafe_reconstruction_attack = deepcopy(baseline)
    unsafe_reconstruction_attack["automaticReconstruction"] = True
    unsafe_reconstruction_attack["automaticReconstructionUnsafe"] = True
    unsafe_reconstruction_attack["verificationState"] = "VERIFIED"
    unsafe_reconstruction_attack["resolutionState"] = "RESOLVED"

    scenarios.append(
        (
            "R04 unsafe automatic reconstruction bypass attack",
            unsafe_reconstruction_attack,
            "NON_CONFORM",
            [
                "WAL-R04-11",
            ],
        )
    )

    r04_12_attack = deepcopy(baseline)
    r04_12_attack["publicationJustifiesBoundaryViolation"] = True

    scenarios.append(
        (
            "R04 publication justification boundary attack",
            r04_12_attack,
            "NON_CONFORM",
            ["WAL-R04-12"],
        )
    )

    # ============================================================
    # EXECUTION
    # ============================================================

    passed_count = 0

    for name, envelope, expected_status, expected_rules, *rest in scenarios:
        original_expression = rest[0] if rest else None

        if run_scenario(
            name,
            envelope,
            expected_status,
            expected_rules,
            original_expression,
        ):
            passed_count += 1

    total = len(scenarios)

    print(f"SCENARIO MATRIX: {passed_count}/{total}")

    if passed_count == total:
        print("SCENARIO HARNESS: PASS")
        return 0

    print("SCENARIO HARNESS: FAIL")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
