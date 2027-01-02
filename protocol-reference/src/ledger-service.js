'use strict';
// Shared consumption-ledger authority (blind re-attack F6, 2027-01-02).
// A mutex is not enough: two gates with separate local ledgers can
// each execute the same authorization once. The consumption record
// must live in ONE shared authority. This service is that authority
// for the reference implementation: consume(authorizationId) is
// atomic, persisted (fsync) before answering, and a second consume
// of the same authorization is rejected across all gates.
// Channel authentication reuses the lock-service HMAC scheme.
// Boundary: same-machine localhost reference; a production authority
// needs its own deployment, backup and anchor. SECURITY UNPROVEN.
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { signRequest, rpc } = require('./lock-service.js');

function persistAtomic(file, text) {
  const tmp = file + '.tmp-' + process.pid;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
  const dfd = fs.openSync(path.dirname(file), 'r');
  try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
}

class LedgerService {
  constructor(stateFile, clientSecrets) {
    this.stateFile = stateFile;
    this.clientSecrets = clientSecrets || {};
    this.consumed = new Set();
    this.seenNonces = new Map();
    try {
      const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      this.consumed = new Set(st.consumed || []);
      const now = Date.now();
      for (const [k, ts] of Object.entries(st.nonces || {}))
        if (Math.abs(now - ts) <= 30000) this.seenNonces.set(k, ts);
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    this.server = net.createServer(sock => this.onConn(sock));
  }
  listen() {
    return new Promise(res => this.server.listen(0, '127.0.0.1',
      () => res(this.server.address().port)));
  }
  close() { return new Promise(res => this.server.close(res)); }
  persist() {
    persistAtomic(this.stateFile, JSON.stringify({
      consumed: [...this.consumed],
      nonces: Object.fromEntries(this.seenNonces) }));
  }
  onConn(sock) {
    let buf = '';
    sock.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let req; try { req = JSON.parse(line); } catch { continue; }
        sock.write(JSON.stringify(this.handle(req)) + '\n');
      }
    });
    sock.on('error', () => {});
  }
  handle(req) {
    const now = Date.now();
    const secret = this.clientSecrets[req.clientId];
    const crypto = require('node:crypto');
    if (!secret || typeof req.nonce !== 'string' || !req.nonce ||
        !Number.isSafeInteger(req.ts) || Math.abs(now - req.ts) > 30000 ||
        this.seenNonces.has(req.clientId + ':' + req.nonce))
      return { ok: false, code: 'UNAUTHENTICATED', verdict: 'UNKNOWN' };
    const expected = signRequest(secret, req);
    const given = typeof req.auth === 'string' ? req.auth : '';
    if (given.length !== expected.length ||
        !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected)))
      return { ok: false, code: 'UNAUTHENTICATED', verdict: 'UNKNOWN' };
    this.seenNonces.set(req.clientId + ':' + req.nonce, req.ts);
    if (req.op !== 'consume' || typeof req.name !== 'string' ||
        !req.name) { this.persist();
      return { ok: false, code: 'BAD_OP' }; }
    if (this.consumed.has(req.name)) { this.persist();
      return { ok: false, code: 'WAL-ERR-GOV-117',
        verdict: 'INVALID' }; }
    this.consumed.add(req.name);
    this.persist(); // durable before success is answered
    return { ok: true };
  }
}
module.exports = { LedgerService, rpc, signRequest };
