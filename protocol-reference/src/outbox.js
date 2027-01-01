// Outbox consumer state machine: QUEUED -> SENT -> CONFIRMED,
// any failure -> FAILED, never silently CONFIRMED.
const fs = require('node:fs');
const crypto = require('node:crypto');
function stateTag(e, key){const m=[e.upstreamId,e.state,e.to,e.bodyDigest,e.epoch,e.authorizationId].map(v=>{const s=String(v??'');return s.length+':'+s;}).join('|');return key?crypto.createHmac('sha256',key).update(m).digest('hex'):crypto.createHash('sha256').update(m).digest('hex');}
function consumeOutbox(file, sendFn, key) {
  if(!key) return [{state:'UNKNOWN',code:'WAL-ERR-OUT-003'}];
  const lock = file + '.lock';
  let fdLock;
  try { fdLock = fs.openSync(lock, 'wx'); }
  catch { return [{ upstreamId: null, state: 'UNKNOWN',
    code: 'WAL-ERR-OUT-002' }]; }
  try { return consumeLocked(file, sendFn, key); }
  finally { fs.closeSync(fdLock); fs.unlinkSync(lock); }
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
    let state = 'QUEUED';
    try {
      if (key && (e.state === 'CONFIRMED' || e.state === 'SENT') &&
          e.stateTag === stateTag(e, key)) {
        results.push({ upstreamId: e.upstreamId, state: e.state });
        continue;
      }
      const r = sendFn(e);
      state = r && r.confirmed === true ? 'CONFIRMED'
        : r && r.sent ? 'SENT' : 'FAILED';
    } catch { state = 'FAILED'; }
    e.state = state; e.stateTag = stateTag(e, key);
    results.push({ upstreamId: e.upstreamId, state });
  }
  const tmp = file + '.tmp.' + process.pid;
  const fd3 = fs.openSync(tmp, 'w');
  fs.writeSync(fd3, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
  fs.fsyncSync(fd3); fs.closeSync(fd3);
  fs.renameSync(tmp, file);
  return results;
}
module.exports = { consumeOutbox };
