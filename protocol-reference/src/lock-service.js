'use strict';
// WAL cross-machine lock prototype (2027-01-02, priority item 4).
// Local reference only. SECURITY UNPROVEN. This does NOT close the
// cross-machine lock residual: it runs on one machine over localhost
// TCP, simulating two nodes that share no disk for lock state.
//
// Design points being tested:
// 1. Lock state lives in one lock service, not on a shared filesystem.
//    Clients on different machines ask the service; they never touch
//    each other's disks.
// 2. Every grant carries a monotonic fencing token. The token counter
//    is persisted (fsync) before the grant is answered, so a service
//    restart can never reissue an old token.
// 3. Grants are leases with expiry. A holder that stalls past expiry
//    loses the lock; the next grant gets a strictly larger token.
// 4. The guarded resource remembers the largest token it has seen and
//    rejects any write carrying a smaller one. This is what stops a
//    stale holder (paused, partitioned, then waking up) from writing
//    after it has already lost the lock.
// 5. Fail closed: if the lock service is unreachable, the client gets
//    UNKNOWN and must not proceed. No service, no action.
const net = require('node:net');
const crypto = require('node:crypto');
const fs = require('node:fs');

const path = require('node:path');
function persistAtomic(file, text) {
  const tmp = file + '.tmp-' + process.pid;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
  const dfd = fs.openSync(path.dirname(file), 'r');
  try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
}
function persistCounter(file, value) { persistAtomic(file, String(value)); }
function loadCounter(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return 0; throw e; }
  const n = Number(raw.trim());
  // Fail closed: a corrupt/empty counter must never silently reset to 0,
  // or old fencing tokens get reissued (builder self-attack, 2027-01-02).
  if (!Number.isSafeInteger(n) || n < 0 || raw.trim() === '')
    throw Object.assign(new Error('lock token counter corrupt: refusing to start'),
      { code: 'WAL-ERR-LOCK-COUNTER-CORRUPT', verdict: 'UNKNOWN' });
  return n;
}

// Channel authentication (2027-01-02): every request must carry an
// HMAC-SHA256 signature under the client's registered secret, over
// the request fields plus a fresh nonce and timestamp. Unsigned,
// wrongly signed, stale, or replayed-nonce requests are rejected.
// Without this, anyone who can connect could impersonate a holder
// and release its lock (builder self-attack A4). Secrets are
// operator-injected; a service with no registered clients refuses
// every request (fail closed).
function signRequest(secret, req) {
  const body = [req.op, req.name || '', req.clientId || '',
    req.token ?? '', req.leaseMs ?? '', req.nonce, req.ts].join('|');
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}
class LockService {
  constructor(counterFile, clientSecrets) {
    this.clientSecrets = clientSecrets || {};
    this.counterFile = counterFile;
    // Counter deleted while state remains => refuse to start rather
    // than reissue fencing tokens from 0 (POTENTIAL GAP, 2027-01-02).
    // Both files deleted by the same administrator is residual R4.
    if (!fs.existsSync(counterFile) &&
        fs.existsSync(counterFile + '.state.json'))
      throw Object.assign(new Error(
        'lock counter missing but state present: refusing to start'),
        { code: 'WAL-ERR-LOCK-COUNTER-MISSING', verdict: 'UNKNOWN' });
    this.counter = loadCounter(counterFile); // last issued token
    // Holder and seen nonces persist across restart (blind re-attack
    // F4/F5, 2027-01-02): restart must not forget an unexpired lease
    // or accept a replayed request inside the timestamp window.
    this.stateFile = counterFile + '.state.json';
    this.seenNonces = new Map(); // key -> ts
    this.holder = null;
    try {
      const st = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      const now = Date.now();
      for (const [k, ts] of Object.entries(st.nonces || {}))
        if (Math.abs(now - ts) <= 30000) this.seenNonces.set(k, ts);
      if (st.holder && st.holder.expiresAt > now) this.holder = st.holder;
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    this.server = net.createServer(sock => this.onConn(sock));
  }
  listen() {
    return new Promise(res =>
      this.server.listen(0, '127.0.0.1', () => res(this.server.address().port)));
  }
  close() { return new Promise(res => this.server.close(res)); }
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
  persistState() {
    persistAtomic(this.stateFile, JSON.stringify({
      holder: this.holder,
      nonces: Object.fromEntries(this.seenNonces) }));
  }
  handle(req) {
    const now = Date.now();
    const secret = this.clientSecrets[req.clientId];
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
    this.persistState();
    if (this.holder && this.holder.expiresAt <= now) this.holder = null;
    if (req.op === 'acquire') {
      if (this.holder)
        return { ok: false, code: 'LOCK_HELD', holder: this.holder.clientId };
      const token = this.counter + 1;
      persistCounter(this.counterFile, token); // durable BEFORE grant
      this.counter = token;
      this.holder = { name: req.name, clientId: req.clientId, token,
        expiresAt: now + req.leaseMs };
      this.persistState();
      return { ok: true, token, expiresAt: this.holder.expiresAt };
    }
    if (req.op === 'release') {
      if (this.holder && this.holder.token === req.token &&
          this.holder.clientId === req.clientId) {
        this.holder = null; this.persistState(); return { ok: true };
      }
      return { ok: false, code: 'NOT_HOLDER' };
    }
    return { ok: false, code: 'BAD_OP' };
  }
}

function rpc(port, req, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    let buf = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(Object.assign(new Error('lock service unreachable'),
        { code: 'WAL-ERR-LOCK-UNKNOWN', verdict: 'UNKNOWN' }));
    }, timeoutMs);
    sock.on('connect', () => sock.write(JSON.stringify(req) + '\n'));
    sock.on('data', d => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i >= 0) {
        clearTimeout(timer); sock.end();
        resolve(JSON.parse(buf.slice(0, i)));
      }
    });
    sock.on('error', () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('lock service unreachable'),
        { code: 'WAL-ERR-LOCK-UNKNOWN', verdict: 'UNKNOWN' }));
    });
  });
}

// The resource being protected (e.g. consumption ledger / outbox on a
// machine). It accepts a write only if the fencing token is at least
// the largest token it has ever accepted.
class GuardedStore {
  // maxToken and seen writeIds are persisted (atomic + fsync) BEFORE a
  // write is accepted, so a store restart cannot forget the largest
  // token and let a stale holder write (builder self-attack, 2027-01-02).
  constructor(stateFile) {
    if (!stateFile)
      throw new Error('GuardedStore requires a stateFile: in-memory fencing forgets on restart');
    this.stateFile = stateFile;
    this.maxToken = 0; this.writes = []; this.seenWriteIds = new Set();
    {
      try {
        const st = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        this.maxToken = st.maxToken; this.seenWriteIds = new Set(st.writeIds);
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
  }
  write(token, value, writeId) {
    if (!Number.isSafeInteger(token) || token < this.maxToken)
      return { ok: false, code: 'STALE_FENCING_TOKEN',
        maxToken: this.maxToken };
    if (writeId !== undefined && this.seenWriteIds.has(writeId))
      return { ok: false, code: 'DUPLICATE_WRITE' };
    const newMax = Math.max(this.maxToken, token);
    const newSeen = new Set(this.seenWriteIds);
    if (writeId !== undefined) newSeen.add(writeId);
    persistAtomic(this.stateFile,
        JSON.stringify({ maxToken: newMax, writeIds: [...newSeen] }));
    this.maxToken = newMax; this.seenWriteIds = newSeen;
    this.writes.push({ token, value });
    return { ok: true };
  }
}

module.exports = { LockService, GuardedStore, rpc, signRequest };
