import { WuwenPipeline } from '../wuwen.js';
import assert from 'assert';
import test from 'node:test';

test('WuwenPipeline: successful execution and fail-closed enforcement', () => {
    const result = WuwenPipeline.create("test-payload")
        .attach('correspondence', { matched: true })
        .verify(evidence => evidence.get('correspondence').data.matched === true)
        .publish();
    
    assert.strictEqual(result, "test-payload");

    let failed = false;
    try {
        WuwenPipeline.create("attack-payload")
            .attach('correspondence', { matched: false })
            .verify(evidence => evidence.get('correspondence').data.matched === true)
            .publish();
    } catch (e) {
        failed = true;
        assert.ok(e.message.includes('Fail-Closed'));
    }
    assert.ok(failed, 'Attack payload must be blocked');
});
