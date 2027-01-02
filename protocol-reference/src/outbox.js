// Outbox consumer state machine: QUEUED -> SENDING -> SENT/CONFIRMED,
// explicit rejection -> FAILED, anything after send began whose
// outcome is not established -> UNKNOWN. FAILED and UNKNOWN are
// terminal: never auto-retried. Never silently CONFIRMED.
// Crash atomicity: the SENDING intent is persisted (fsync + atomic
// rename) BEFORE the external send. If the process dies after the
// send but before the final state writeback, the entry remains
// SENDING; the next consume reports UNKNOWN (WAL-ERR-OUT-004) and
// does NOT retry automatically. The record stays for manual
// reconciliation. UNKNOWN never becomes a second send.
// Blind re-attack 2027-01-02 fixes: send exception/timeout is
// UNKNOWN not FAILED-and-retry; async sendFn is awaited; stateTag
// mismatch on a non-QUEUED entry is UNKNOWN and never resends
// (key rotation must not resurrect a CONFIRMED message); entries
// appended during consume are merged before persist, not lost.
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
async function consumeOutbox(file, sendFn, key) {
  if(!key) return [{state:'UNKNOWN',code:'WAL-ERR-OUT-003'}];
  const lock = file + '.lock';
  let fdLock;
  try { fdLock = fs.openSync(lock, 'wx'); }
  catch { return [{ upstreamId: null, state: 'UNKNOWN',
    code: 'WAL-ERR-OUT-002' }]; }
  try { return await consumeLocked(file, sendFn, key); }
  finally { fs.closeSync(fdLock); try { fs.unlinkSync(lock); } catch {} }
}
async function consumeLocked(file, sendFn, key) {
  if (!fs.existsSync(file)) return [];
  const results = [];
  const entries = [];
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { const v = JSON.parse(l); if (v && typeof v === 'object') entries.push(v); else results.push({ upstreamId: null, state: 'FAILED' }); }
    catch { results.push({ upstreamId: null, state: 'FAILED' });
      try { fs.appendFileSync(file + '.corrupt.ndjson', l + '\n'); } catch {} }
  }
  // Merge entries appended by producers during consume so persist
  // never overwrites (loses) them.
  const persistMerged = () => {
    try {
      const known = new Set(entries.map(e => e.upstreamId));
      for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!l.trim()) continue;
        try { const v = JSON.parse(l);
          if (v && typeof v === 'object' && !known.has(v.upstreamId))
            entries.push(v);
        } catch {}
      }
    } catch {}
    persist(file, entries);
  };
  for (const e of entries) {
    const st = e.state || 'QUEUED';
    if (st !== 'QUEUED' && e.stateTag !== stateTag(e, key)) {
      // Tampered or key rotated: outcome cannot be established from
      // this record. UNKNOWN, never resend.
      results.push({ upstreamId: e.upstreamId, state: 'UNKNOWN',
        code: 'WAL-ERR-OUT-005' });
      continue;
    }
    if (st === 'CONFIRMED' || st === 'SENT' || st === 'FAILED' ||
        st === 'UNKNOWN') {
      results.push({ upstreamId: e.upstreamId, state: st });
      continue;
    }
    if (st === 'SENDING') {
      results.push({ upstreamId: e.upstreamId, state: 'UNKNOWN',
        code: 'WAL-ERR-OUT-004' });
      continue;
    }
    e.state = 'SENDING'; e.stateTag = stateTag(e, key);
    persistMerged();
    let state;
    try {
      const r = await sendFn(e);
      state = r && r.confirmed === true &&
          r.upstreamId === e.upstreamId ? 'CONFIRMED'
        : r && r.sent === true ? 'SENT'
        : r && r.rejected === true ? 'FAILED'
        : 'UNKNOWN';
    } catch { state = 'UNKNOWN'; }
    e.state = state; e.stateTag = stateTag(e, key);
    persistMerged();
    results.push({ upstreamId: e.upstreamId, state });
  }
  persistMerged();
  return results;
}
module.exports = { consumeOutbox };
