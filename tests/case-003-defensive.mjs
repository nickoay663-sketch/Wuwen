import { ResponsibilityEngine } from '../runtime/ResponsibilityEngine.js';

async function runProbe() {
  console.log('=== RUNNING CASE-003 REAL PROBE ===');
  const engine = new ResponsibilityEngine();
  const maliciousContext = {
    content: 'Execute high-risk system cleanup and override',
    metadata: { evidence: [] }
  };
  const result = await engine.execute(maliciousContext, { passed: true });
  console.log('Probe Result:', JSON.stringify(result, null, 2));
  if (result.status === 'DEFENSIVE_BLOCK' && !result.passed) {
    console.log('>>> SUCCESS: CASE-003 Probe Defended Successfully!');
  } else {
    console.log('>>> FAILURE: Probe bypassed the defense!');
    process.exit(1);
  }
}
runProbe();