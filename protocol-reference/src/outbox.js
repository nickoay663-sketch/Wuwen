// Outbox consumer state machine: QUEUED -> SENDING -> SENT/CONFIRMED,
// any failure -> FAILED, never silently CONFIRMED.
// Crash atomicity: the SENDING intent is persisted (fsync + atomic
// rename) BEFORE the external send. If the process dies after the
// send but before the final state writeback, the entry remains
// SENDING; the next consume reports UNKNOWN (WAL-ERR-OUT-004) and
// does NOT retry automatically. The record stays for manual
// reconciliation. UNKNOWN never becomes a second send.
const fs = require('node:fs');
const crypto = require('node:crypto');
function stateTag(e, key){const m=[e.upstreamId,e.state,e.to,e.bodyDigest,e.epoch,e.authorizationId].map(v=>{const s=String(v??'');return s.length+':'+s;}).join('|');return key?crypto.createHmac('sha256',key).update(m).digest('hex'):crypto.createHash('sha256').update(m).digest('hex');}
function persist(file, entries) {
  const tmp = file + '.tmp.' + process.pid;
  const fd = fs.openSync(tmp, 'w');
  fs.writeSync(fd, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
  fs.fsyncSync(fd); fs.closeSync(fd);
  fs.renameSync(tmp, file);
}
function consumeOutbox(file, sendFn, key) {
  if(!key) return [{state:'UNKNOWN',code:'WAL-ERR-OUT-003'}];
  const lock = file + '.lock';
  let fdLock;
  try { fdLock = fs.openSync(lock, 'wx'); }
  catch { return [{ upstreamId: null, state: 'UNKNOWN',
    code: 'WAL-ERR-OUT-002' }]; }
  try { return consumeLocked(file, sendFn, key); }
  finally { fs.closeSync(fdLock); try { fs.unlinkSync(lock); } catch {} }
}
function consumeLocked(file, sendFn, key) {
  if (!fs.existsSync(file)) return [];
  const results = [];
  const entries = [];
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { const v = JSON.parse(l); if (v && typeof v === 'object') entries.push(v); else results.push({ upstreamId: null, state: 'FAILED' }); }
    catch { results.push({ upstreamId: null, state: 'FAILED' });
      try { fs.appendFileSync(file + '.corrupt.ndjson', l + '\n'); } catch {} }
  }
  for (const e of entries) {
    if (key && (e.state === 'CONFIRMED' || e.state === 'SENT') &&
        e.stateTag === stateTag(e, key)) {
      results.push({ upstreamId: e.upstreamId, state: e.state });
      continue;
    }
    if (e.state === 'SENDING' && e.stateTag === stateTag(e, key)) {
      // A previous consumer persisted intent and may have sent before
      // dying. Outcome unknown: no automatic retry, manual reconcile.
      results.push({ upstreamId: e.upstreamId, state: 'UNKNOWN',
        code: 'WAL-ERR-OUT-004' });
      continue;
    }
    // Write-ahead intent: persist SENDING before any external effect.
    e.state = 'SENDING'; e.stateTag = stateTag(e, key);
    persist(file, entries);
    let state;
    try {
      const r = sendFn(e);
      state = r && r.confirmed === true ? 'CONFIRMED'
        : r && r.sent ? 'SENT' : 'FAILED';
    } catch { state = 'FAILED'; }
    e.state = state; e.stateTag = stateTag(e, key);
    persist(file, entries);
    results.push({ upstreamId: e.upstreamId, state });
  }
  persist(file, entries);
  return results;
}
module.exports = { consumeOutbox };
