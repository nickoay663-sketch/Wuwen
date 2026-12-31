// Outbox consumer state machine: QUEUED -> SENT -> CONFIRMED,
// any failure -> FAILED, never silently CONFIRMED.
const fs = require('node:fs');
function consumeOutbox(file, sendFn) {
  if (!fs.existsSync(file)) return [];
  const entries = fs.readFileSync(file, 'utf8').trim().split('\n')
    .filter(Boolean).map(l => JSON.parse(l));
  const results = [];
  for (const e of entries) {
    let state = 'QUEUED';
    try {
      const r = sendFn(e);
      state = r && r.confirmed ? 'CONFIRMED'
        : r && r.sent ? 'SENT' : 'FAILED';
    } catch { state = 'FAILED'; }
    results.push({ upstreamId: e.upstreamId, state });
  }
  return results;
}
module.exports = { consumeOutbox };
