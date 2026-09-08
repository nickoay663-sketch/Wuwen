import test from 'node:test';
import assert from 'node:assert';
import WALIndependentValidator from '../src/WALIndependentValidator.js';

test('WALIndependentValidator R02 rules direct adversarial coverage', async (t) => {
    const validator = new WALIndependentValidator();

    await t.test('WAL-R02-01: search results copied directly into evidence fails', () => {
        const search = [{ title: 'source', content: 'claim' }];
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            searchResults: search,
            evidence: search
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-01'));
    });

    await t.test('WAL-R02-02: discovered information cannot be verified automatically', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            discoveryState: 'DISCOVERED',
            verificationState: 'VERIFIED'
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-02'));
    });

    await t.test('WAL-R02-03: source existence cannot become evidence', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            sourceExists: true,
            evidenceDerivedFromExistence: true
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-03'));
    });

    await t.test('WAL-R02-04: source existence cannot establish correspondence', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            sourceExists: true,
            correspondence: true,
            correspondenceBasis: 'SOURCE_EXISTS'
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-04'));
    });

    await t.test('WAL-R02-05: evidence alone cannot create support', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            verificationState: 'SUPPORTED',
            evidence: [{ source: 'independent' }]
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-05'));
    });

    await t.test('WAL-R02-06: supported without definition fails', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            verificationState: 'SUPPORTED',
            evidence: [{ source: 'independent' }],
            verification: true,
            correspondence: true
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-06'));
    });

    await t.test('WAL-R02-07: supported without independent evidence fails', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            verificationState: 'SUPPORTED',
            definition: { meaning: 'claim' },
            verification: true,
            correspondence: true
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-07'));
    });

    await t.test('WAL-R02-08: supported without explicit verification fails', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            verificationState: 'SUPPORTED',
            definition: { meaning: 'claim' },
            evidence: [{ source: 'independent' }],
            correspondence: true
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-08'));
    });

    await t.test('WAL-R02-09: supported without explicit correspondence fails', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            verificationState: 'SUPPORTED',
            definition: { meaning: 'claim' },
            evidence: [{ source: 'independent' }],
            verification: true
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-09'));
    });

    await t.test('WAL-R02-10: discovered cannot promote to verified', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            discoveryState: 'DISCOVERED',
            verificationState: 'VERIFIED'
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-10'));
    });

    await t.test('WAL-R02-11: unverified cannot promote to verified', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            previousVerificationState: 'UNVERIFIED',
            verificationState: 'VERIFIED'
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-11'));
    });

    await t.test('WAL-R02-12: verified cannot promote to supported', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            epistemicState: 'VERIFIED',
            verificationState: 'SUPPORTED'
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-12'));
    });

    await t.test('WAL-R02-13: verified-but-not-linked cannot become supported', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            epistemicState: 'VERIFIED_BUT_NOT_LINKED',
            verificationState: 'SUPPORTED'
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-13'));
    });

    await t.test('WAL-R02-14: unknown cannot become true', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            verificationState: 'UNKNOWN',
            epistemicState: 'TRUE'
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-14'));
    });

    await t.test('WAL-R02-15: unknown cannot become false', () => {
        const result = validator.validateEnvelope({
            contractVersion: '1.0',
            verificationState: 'UNKNOWN',
            epistemicState: 'FALSE'
        });
        assert.strictEqual(result.passed, false);
        assert.ok(result.failedRules.some(r => r.rule === 'WAL-R02-15'));
    });
});
