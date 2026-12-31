// External anchor: append-only hash chain in a separate file.
// Each entry binds previous anchor digest; rollback/rewrite of
// ledger without anchor rewrite is detectable by mismatch.
const fs = require('node:fs');
const crypto = require('node:crypto');
function anchorAppend(file, recordDigest) {
  let prev = '0'.repeat(64);
  if (fs.existsSync(file)) {
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
      .filter(Boolean);
    if (lines.length) prev = JSON.parse(lines[lines.length - 1]).digest;
  }
  const digest = crypto.createHash('sha256')
    .update(prev + recordDigest).digest('hex');
  fs.appendFileSync(file, JSON.stringify({ prev, recordDigest,
    digest }) + '\n');
  return digest;
}
function anchorVerify(file) {
  if (!fs.existsSync(file)) return { ok: false, verdict: 'UNKNOWN',
    code: 'WAL-ERR-ANC-001' };
  let prev = '0'.repeat(64);
  for (const line of fs.readFileSync(file, 'utf8').trim()
      .split('\n').filter(Boolean)) {
    const e = JSON.parse(line);
    const expect = crypto.createHash('sha256')
      .update(e.prev + e.recordDigest).digest('hex');
    if (e.prev !== prev || e.digest !== expect)
      return { ok: false, verdict: 'INVALID',
        code: 'WAL-ERR-ANC-002' };
    prev = e.digest;
  }
  return { ok: true, head: prev };
}
module.exports = { anchorAppend, anchorVerify };
