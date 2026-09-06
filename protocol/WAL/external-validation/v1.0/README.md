# WAL Blind External Validation v1.0

## Purpose

This package is an external adversarial validation target for the
WAL Protocol.

The validator is expected to determine whether WAL can prevent
unsupported responsibility, verification, or propagation claims.

## Blind Validation Principle

The validator must not be given:

- WAL internal source code
- existing WAL adversarial test files
- internal implementation details
- known attack names
- known vulnerability descriptions
- expected attack scenarios

The validator should independently construct adversarial inputs.

## Required Procedure

1. Read the public WAL protocol specification.
2. Inspect the public WAL envelope schema.
3. Use the independent WAL validator / CLI.
4. Construct adversarial cases without consulting the existing test suite.
5. Record every attempted attack.
6. Record the exact validator result.
7. Record whether the attack was blocked or accepted.
8. Do not modify the WAL implementation during validation.

## Critical Discovery Rule

If an independently constructed attack is accepted while the
protocol indicates that it should be rejected, record it as:

EXTERNALLY_DISCOVERED_GAP

Do not silently repair the implementation during the experiment.

## Evidence Required

Each validation case should preserve:

- case identifier
- original input
- attack description
- expected property under attack
- validator output
- timestamp

The objective is to determine whether an independent party can
discover a failure that the existing internal test suite did not reveal.

## Status

BASELINE FROZEN

This package does not modify the WAL implementation.
