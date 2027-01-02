// Audit/outbox atomicity crash injection (2027-01-02).
// Acceptance: if the external send already happened but the state/audit
// write did not survive, the outcome is UNKNOWN, there is NO automatic
// retry (no double-send), and the record remains for manual
// reconciliation. A crash must never turn into a second send, and
// never into a silent CONFIRMED.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'),
  path = require('node:path'), cp = require('node:child_process');
const O = require(path.join(__dirname, '..', 'src', 'outbox.js'));

function tmpOutbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-crash-'));
  const f = path.join(dir, 'outbox.ndjson');
  fs.writeFileSync(f, JSON.stringify({ upstreamId: 'm-1', state: 'QUEUED',
    to: 'x', bodyDigest: 'b', epoch: 1, authorizationId: 'auth-1' }) + '\n');
  return { dir, f };
}

test('crash after external send, before state writeback: no double-send, UNKNOWN', async () => {
  const { dir, f } = tmpOutbox();
  const sends = path.join(dir, 'sends.log');
  // Child: send succeeds externally, then the process dies hard before
  // consumeOutbox can write the final state back.
  const child = `
    const fs=require('node:fs');
    const O=require(${JSON.stringify(path.join(__dirname, '..', 'src', 'outbox.js'))});
    O.consumeOutbox(${JSON.stringify(f)}, () => {
      fs.appendFileSync(${JSON.stringify(sends)}, 'sent\\n');
      process.kill(process.pid, 'SIGKILL');
    }, 'test-key');
  `;
  const r = cp.spawnSync('node', ['-e', child], { encoding: 'utf8' });
  assert.strictEqual(r.signal, 'SIGKILL');
  assert.strictEqual(fs.readFileSync(sends, 'utf8').trim().split('\n').length, 1);

  // Restart: the dead process left its lock behind; an operator clears
  // the stale lock after checking no consumer is running. Consuming
  // again must still NOT send a second time: the entry itself must
  // carry the unknown state, not rely on a leftover lock file.
  try { fs.unlinkSync(f + '.lock'); } catch {}
  let resent = 0;
  const out = await O.consumeOutbox(f, () => { resent++; return { sent: true, confirmed: true }; }, 'test-key');
  assert.strictEqual(resent, 0, 'automatic retry after crash = double-send');
  assert.strictEqual(out[0].state, 'UNKNOWN');
  const entry = JSON.parse(fs.readFileSync(f, 'utf8').trim());
  assert.notStrictEqual(entry.state, 'CONFIRMED',
    'crash must never be recorded as confirmed');
});

test('normal send still confirms and does not resend', async () => {
  const { f } = tmpOutbox();
  let sent = 0;
  const send = e => { sent++; return { sent: true, confirmed: true, upstreamId: e.upstreamId }; };
  assert.strictEqual((await O.consumeOutbox(f, send, 'test-key'))[0].state, 'CONFIRMED');
  assert.strictEqual((await O.consumeOutbox(f, send, 'test-key'))[0].state, 'CONFIRMED');
  assert.strictEqual(sent, 1);
});
