// WAL gate independent process. Config from operator environment:
// keyRegistry, contradictedDigests, maxClaimWindow, ledgerFile
// (required), seqFile (persistent sequence, required).
// Requests: one JSON per line. Op: commit only.
// Commit consumes authorization and records the action inside this
// process; it returns a verdict, never executes caller code.
const fs = require('node:fs');
const readline = require('node:readline');
const X = require('./extensions.js');
const Anchor = require('./anchor.js');
const Lock = require('./lock-service.js');
const LedgerSvc = require('./ledger-service.js');
const crypto = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const config = JSON.parse(process.env.WAL_GATE_CONFIG || '{}');
if (!config.ledgerFile || !config.seqFile ||
    !Number.isSafeInteger(config.maxClaimWindow)) {
  process.stderr.write('gate config incomplete\n'); process.exit(2);
}
let lastSeq = null;
function seqOf() {
  const seq = JSON.parse(fs.readFileSync(config.seqFile, 'utf8')).seq;
  if (!Number.isSafeInteger(seq) || seq <= 0 ||
      (lastSeq !== null && seq < lastSeq))
    throw Object.assign(new Error('seq'), { verdict: 'UNKNOWN',
      code: 'WAL-ERR-EXP-108' });
  lastSeq = seq;
  return seq;
}
const auditFile = config.auditFile;
let auditSeq = 0, auditFailures = 0;
function audit(ev) {
  auditSeq += 1;
  try { auditInner(ev); } catch (e) { auditFailures += 1; throw e; }
}
function auditInner(ev) {
  if (auditFile) { const fd4 = fs.openSync(auditFile, 'a');
    fs.writeSync(fd4,
      JSON.stringify({ ...ev, atSeq: lastSeq, auditSeq }) + '\n');
    fs.fsyncSync(fd4); fs.closeSync(fd4); }
  if (config.anchorFile) {
    const digest = crypto.createHash('sha256')
      .update(JSON.stringify(ev)).digest('hex');
    Anchor.anchorAppend(config.anchorFile, digest);
  }
}
const gate = new X.ExpressionGate({
  keyRegistry: config.keyRegistry || {},
  contradictedDigests: new Set(config.contradictedDigests || []),
  seqOf, maxClaimWindow: config.maxClaimWindow,
  ledger: new X.ConsumptionLedger(config.ledgerFile),
  executors: {
    RECORD: params => ({ recorded: params }),
    SEND_MESSAGE: (params, token) => {
      if (!config.outboxFile) throw new Error('no outbox');
      const upstreamId = 'out-' + token.authorizationId + '-' +
        token.epoch;
      const ofd = fs.openSync(config.outboxFile, 'a');
      try { fs.writeSync(ofd, JSON.stringify({
        to: params.to, bodyDigest: params.bodyDigest,
        epoch: token.epoch, upstreamId,
        authorizationId: token.authorizationId }) + '\n');
        fs.fsyncSync(ofd); } finally { fs.closeSync(ofd); }
      return { sent: false, queued: true, to: params.to,
        upstreamId };
    },
  },
  requireAuthSignature: true,
  governorKeyId: config.governorKeyId,
  revocationKeyId: config.revocationKeyId,
  revokedAuthorizations: config.revokedAuthorizations || [],
  signReceipt: config.gatePrivateKeyFile ? (receipt => {
    const crypto = require('node:crypto');
    const key = crypto.createPrivateKey(
      fs.readFileSync(config.gatePrivateKeyFile, 'utf8'));
    return crypto.sign(null,
      Buffer.from(JSON.stringify(receipt)), key).toString('hex');
  }) : null,
});
let queue = Promise.resolve();
let lockNonce = 0;
function lockSigned(req) {
  req.nonce = 'gate-' + process.pid + '-' + (++lockNonce);
  req.ts = Date.now();
  req.auth = Lock.signRequest(config.lock.secret, req);
  return req;
}
// Optional cross-node lock (config.lock {port, clientId, secret}):
// acquire per-authorization before commit, release after. Lock
// unavailable or held elsewhere => UNKNOWN, fail closed, no commit.
// Boundary: lock service may still be same-machine; wiring does not
// close the cross-machine residual.
async function commitWithLedger(request) {
  // Shared consumption authority (F6): when configured, the
  // authorization is consumed in the one shared ledger service
  // before local commit. Already consumed there => reject, even if
  // this gate's local ledger never saw it. Unreachable => UNKNOWN.
  if (config.ledgerService) {
    const name = (request && request.auth &&
      request.auth.authorizationId) || '';
    const req = { op: 'consume', name,
      clientId: config.ledgerService.clientId,
      nonce: 'gate-' + process.pid + '-' + (++lockNonce),
      ts: Date.now() };
    req.auth = LedgerSvc.signRequest(config.ledgerService.secret, req);
    let r;
    try { r = await LedgerSvc.rpc(config.ledgerService.port, req); }
    catch { return gate.rejectUnprocessed('WAL-ERR-LOCK-002', audit); }
    if (!r.ok) return gate.rejectUnprocessed(
      r.code || 'WAL-ERR-GOV-117', audit);
  }
  return gate.commit({ ...request, onAudit: audit });
}
async function commitWithLock(request) {
  if (!config.lock) return commitWithLedger(request);
  const name = 'auth:' + ((request && request.auth &&
    request.auth.authorizationId) || 'unknown');
  let grant;
  try {
    grant = await Lock.rpc(config.lock.port, lockSigned({
      op: 'acquire', name, clientId: config.lock.clientId,
      leaseMs: config.lock.leaseMs || 10000 }));
  } catch {
    return gate.rejectUnprocessed('WAL-ERR-LOCK-002', audit);
  }
  if (!grant.ok)
    return gate.rejectUnprocessed('WAL-ERR-LOCK-001', audit);
  try {
    return await commitWithLedger(request);
  } finally {
    try { await Lock.rpc(config.lock.port, lockSigned({
      op: 'release', name, clientId: config.lock.clientId,
      token: grant.token })); } catch {}
  }
}
function commitSerial(request) {
  const run = () => commitWithLock(request);
  const p = queue.then(run, run);
  queue = p.then(() => {}, () => {});
  return p;
}
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async line => {
  let out, entered = false; const failuresBefore = auditFailures;
  try {
    const req = JSON.parse(line);
    if (req.op === 'commit') {
      entered = true;
      out = await commitSerial(req.request);
      if (out.ok && !out.idempotentReplay) { try { audit({ type: 'COMMIT_ACCEPTED', code: null, claimDigest: out.basisClaimDigest || null, authorizationId: (req.request && req.request.auth && req.request.auth.authorizationId) || null, actionDigest: out.actionDigest || null }); } catch { out.auditFailed = true; out.receiptUnsigned = true; delete out.receiptSignature; } }
    }
    else out = gate.rejectUnprocessed('WAL-ERR-EXP-106', audit);
  } catch (e) {
    // after commit() was entered it has already audited its own outcome;
    // a throw here may follow an executed action, so do not call it rejected
    out = entered ? { ok: false, verdict: 'UNKNOWN',
        code: (e && e.code) || 'WAL-ERR-GEN-001', stage: 'gate:fallback' }
      : gate.rejectUnprocessed('WAL-ERR-GEN-001', audit);
  }
  if (auditFailures > failuresBefore && out && typeof out === 'object') { out.auditFailed = true; out.receiptUnsigned = true; delete out.receiptSignature; }
  process.stdout.write(JSON.stringify(out) + '\n');
});

if (config.gatePrivateKeyFile) {
  const kst0 = fs.statSync(config.gatePrivateKeyFile);
  if ((kst0.mode & 0o077) !== 0) {
    process.stderr.write('gate private key must be 0600\n');
    process.exit(2);
  }
}
if (config.socketPath) {
  const net = require('node:net');
  const path = require('node:path');
  const dir = path.dirname(config.socketPath);
  const st = fs.statSync(dir);
  if ((st.mode & 0o077) !== 0) {
    process.stderr.write('socket dir must be 0700\n');
    process.exit(2);
  }
  if (config.gatePrivateKeyFile) {
    const kst = fs.statSync(config.gatePrivateKeyFile);
    if ((kst.mode & 0o077) !== 0) {
      process.stderr.write('gate private key must be 0600\n');
      process.exit(2);
    }
  }
  try { fs.unlinkSync(config.socketPath); } catch {}
  net.createServer(sock => { sock.on('error', () => {});
    let buf = '';
    const decoder = new StringDecoder('utf8');
    sock.on('data', async d => {
      buf += decoder.write(d);
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let out, entered = false; const failuresBefore = auditFailures;
        try {
          const req = JSON.parse(line);
          if (req.op === 'commit') {
            entered = true;
            out = await commitSerial(req.request);
            if (out.ok && !out.idempotentReplay) { try { audit({ type: 'COMMIT_ACCEPTED', code: null, claimDigest: out.basisClaimDigest || null, authorizationId: (req.request && req.request.auth && req.request.auth.authorizationId) || null, actionDigest: out.actionDigest || null }); } catch { out.auditFailed = true; out.receiptUnsigned = true; delete out.receiptSignature; } }
          } else out = gate.rejectUnprocessed('WAL-ERR-EXP-106', audit);
        } catch (e) {
          out = entered ? { ok: false, verdict: 'UNKNOWN',
              code: (e && e.code) || 'WAL-ERR-GEN-001',
              stage: 'gate:fallback' }
            : gate.rejectUnprocessed('WAL-ERR-GEN-001', audit);
        }
        if (auditFailures > failuresBefore && out && typeof out === 'object') { out.auditFailed = true; out.receiptUnsigned = true; delete out.receiptSignature; }
        sock.write(JSON.stringify(out) + '\n');
      }
    });
  }).listen(config.socketPath, () => {
    try { fs.chmodSync(config.socketPath, 0o600); } catch {}
  });
}
