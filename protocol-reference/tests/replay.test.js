const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, 'reject-exit.test.js'), 'utf8')
  .split('const CASES')[0];
const { build, gate, checkSigned } = new Function('require', '__dirname',
  src.replace(/require\('\.\.\/src\//g,
    `require('${path.join(__dirname, '..', 'src')}/`) +
  'return { build, gate, checkSigned };')(require, __dirname);

test('idempotent replay succeeds, verifies, audits once', async () => {
  const g = gate(), req = { ...build(), idempotencyKey: 'k' };
  assert.strictEqual((await g.commit(req)).ok, true);
  const log = [];
  const out = await g.commit({ ...req, onAudit: e => log.push(e) });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.idempotentReplay, true);
  checkSigned(out);
  assert.deepStrictEqual(log.map(e => e.type), ['COMMIT_REPLAYED']);
});
