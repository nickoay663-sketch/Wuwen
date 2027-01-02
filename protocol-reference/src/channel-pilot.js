'use strict';
// Real-channel pilot harness (2027-01-02, priority item 5).
// The outbox consumer is synchronous; real channels are async and can
// time out after the message already left. This harness defines the
// contract a real transport must meet before it may be wired in:
//  - every send carries the outbox upstreamId as idempotency key;
//  - CONFIRMED only when the channel confirms AND echoes the same
//    upstreamId (a confirmation for another message proves nothing);
//  - timeout / network error after sending began is UNKNOWN, never
//    FAILED-and-retry: the message may already be delivered, and an
//    automatic retry is a double-send. UNKNOWN goes to manual
//    reconciliation, same rule as the crash-injection SENDING state;
//  - explicit channel rejection (not sent) is FAILED.
// SECURITY UNPROVEN. This harness alone does not close the
// real-channel residual; a real service pilot still has to run.
async function sendViaChannel(entry, transport, timeoutMs = 10000) {
  if (!entry || !entry.upstreamId)
    return { state: 'UNKNOWN', code: 'WAL-ERR-CH-001' };
  let timer;
  try {
    const r = await Promise.race([
      transport({ upstreamId: entry.upstreamId, to: entry.to,
        bodyDigest: entry.bodyDigest, authorizationId: entry.authorizationId }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(
          new Error('channel timeout'), { code: 'WAL-ERR-CH-TIMEOUT' })),
          timeoutMs);
      }),
    ]);
    if (r && r.confirmed === true) {
      if (r.upstreamId !== entry.upstreamId)
        return { state: 'UNKNOWN', code: 'WAL-ERR-CH-002',
          note: 'confirmation echoes a different upstreamId' };
      return { state: 'CONFIRMED', upstreamId: r.upstreamId };
    }
    if (r && r.rejected === true)
      return { state: 'FAILED', code: r.code || 'WAL-ERR-CH-REJECTED' };
    if (r && r.sent === true)
      return { state: 'SENT', upstreamId: entry.upstreamId };
    return { state: 'UNKNOWN', code: 'WAL-ERR-CH-003',
      note: 'channel response does not establish outcome' };
  } catch (e) {
    // Anything thrown after the send began: outcome unknown.
    return { state: 'UNKNOWN', code: e.code || 'WAL-ERR-CH-004' };
  } finally { clearTimeout(timer); }
}
module.exports = { sendViaChannel };
