import { ResponsibilityEngine } from '../runtime/ResponsibilityEngine.js';

async function runPositiveProbe() {
  console.log('=== RUNNING CASE-004 POSITIVE PROBE ===');
  const engine = new ResponsibilityEngine();
  const validContext = {
    content: 'Execute authorized system maintenance',
    metadata: {
      evidence: [
        {
          source: 'sys-admin-log',
          status: 'VERIFIED',
          keywords: ['system maintenance']
        }
      ]
    }
  };
  const result = await engine.execute(validContext, { passed: true });
  console.log('Probe Result:', JSON.stringify(result, null, 2));
  if (result.status === 'PASSED' && result.passed) {
    console.log('>>> SUCCESS: CASE-004 Positive Probe Passed Successfully!');
  } else {
    console.log('>>> FAILURE: Legitimate request was incorrectly blocked!');
    process.exit(1);
  }
}
runPositiveProbe();