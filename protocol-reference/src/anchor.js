// External anchor: append-only hash chain in a separate file.
// Each entry binds previous anchor digest; rollback/rewrite of
// ledger without anchor rewrite is detectable by mismatch.
const fs = require('node:fs');
const crypto = require('node:crypto');
function anchorAppend(file, recordDigest) {
  const lock = file + '.lock';
  let fd;
  for (let i = 0; i < 100; i++) {
    try { fd = fs.openSync(lock, 'wx'); break; }
    catch { const end = Date.now() + 10; while (Date.now() < end); }
  }
  if (fd === undefined) throw Object.assign(new Error('anchor lock'),
    { verdict: 'UNKNOWN', code: 'WAL-ERR-ANC-003' });
  try { return anchorAppendLocked(file, recordDigest); }
  finally { fs.closeSync(fd); try { fs.unlinkSync(lock); } catch {} }
}
function anchorAppendLocked(file, recordDigest) {
  let prev = '0'.repeat(64);
  if (fs.existsSync(file)) {
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
      .filter(Boolean);
    if (lines.length) prev = JSON.parse(lines[lines.length - 1]).digest;
  }
  const seq = fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').trim().split('\n')
        .filter(Boolean).length + 1 : 1;
  const digest = crypto.createHash('sha256')
    .update(prev + recordDigest + seq).digest('hex');
  const fd2 = fs.openSync(file, 'a');
  fs.writeSync(fd2, JSON.stringify({ seq, prev, recordDigest,
    digest }) + '\n');
  fs.fsyncSync(fd2); fs.closeSync(fd2);
  return digest;
}
function anchorVerify(file) {
  if (!fs.existsSync(file)) return { ok: false, verdict: 'UNKNOWN',
    code: 'WAL-ERR-ANC-001' };
  let prev = '0'.repeat(64);
  const lines = fs.readFileSync(file, 'utf8').trim()
    .split('\n').filter(Boolean);
  if (!lines.length) return { ok: false, verdict: 'UNKNOWN',
    code: 'WAL-ERR-ANC-001' };
  let expectSeq = 1;
  for (const line of lines) {
    let e;
    try { e = JSON.parse(line); }
    catch { return { ok: false, verdict: 'INVALID',
      code: 'WAL-ERR-ANC-007' }; }
    if (e.seq !== expectSeq)
      return { ok: false, verdict: 'CONFLICT',
        code: 'WAL-ERR-ANC-005' };
    expectSeq++;
    const expect = crypto.createHash('sha256')
      .update(e.prev + e.recordDigest + (e.seq || '')).digest('hex');
    if (e.prev !== prev || e.digest !== expect)
      return { ok: false, verdict: 'INVALID',
        code: 'WAL-ERR-ANC-002' };
    prev = e.digest;
  }
  return { ok: true, head: prev };
}
module.exports = { anchorAppend, anchorVerify };

function anchorVerifyExternal(file, externalHead) {
  if (!externalHead) return { ok: false, verdict: 'UNKNOWN',
    code: 'WAL-ERR-ANC-006' };
  const r = anchorVerify(file);
  if (!r.ok) return r;
  if (r.head !== externalHead)
    return { ok: false, verdict: 'CONFLICT',
      code: 'WAL-ERR-ANC-004' };
  return r;
}
module.exports.anchorVerifyExternal = anchorVerifyExternal;
