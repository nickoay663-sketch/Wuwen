import { spawn } from 'child_process';
import path from 'path';

const tests = [
  'tests/case-003-defensive.mjs',
  'tests/case-004-positive.mjs'
];

async function runTest(file) {
  return new Promise((resolve) => {
    console.log(`\n--- Running: ${file} ---`);
    const proc = spawn('node', [file], { stdio: 'inherit' });
    proc.on('close', (code) => {
      resolve(code === 0);
    });
  });
}

async function main() {
  console.log('=== WuWen Runtime Test Matrix Execution ===');
  let allPassed = true;

  for (const test of tests) {
    const success = await runTest(test);
    if (!success) {
      allPassed = false;
      console.error(`[X] Test failed: ${test}`);
    }
  }

  console.log('\n===========================================');
  if (allPassed) {
    console.log('>>> ALL TESTS PASSED: WuWen Runtime is fully verified.');
    process.exit(0);
  } else {
    console.log('>>> TEST SUITE FAILED: Review output above.');
    process.exit(1);
  }
}

main();