'use strict';
// WAL reference extensions: remaining schemas, state-machine
// engine, append-only audit log, persistent challenge store,
// monotonic file anchor, and remaining verdict rules.
// Local reference only. SECURITY UNPROVEN.
const fs = require('node:fs');
const W = require('./wal.js');
const { WalError } = W;
const invalid = (code, clause, stage='validate') =>
  new WalError(code, 'INVALID', clause, stage);
const unknown = (code, clause, stage='validate') =>
  new WalError(code, 'UNKNOWN', clause, stage);
const frozen = (code, clause, stage='validate') =>
  new WalError(code, 'FROZEN', clause, stage);

// Single-host exclusive lock (O_EXCL lock file). Contention or a stale
// lock fails closed as UNKNOWN; it never proceeds unlocked.
// Cross-machine atomicity remains UNPROVEN.
function withFileLock(file, code, clause, fn) {
  if (!file) return fn();
  const lockFile = file + '.lock';
  let fd;
  try { fd = fs.openSync(lockFile, 'wx'); }
  catch { throw unknown(code, clause, 'lock:contended-or-stale'); }
  try { return fn(); }
  finally { fs.closeSync(fd); try { fs.unlinkSync(lockFile); } catch {} }
}
function writeAll(fd, text) {
  const buf = Buffer.from(text, 'utf8'); let off = 0;
  while (off < buf.length) off += fs.writeSync(fd, buf, off);
}
function readLinesChecked(file, code, clause) {
  const text = fs.readFileSync(file, 'utf8');
  if (text.length && !text.endsWith('\n'))
    throw unknown(code, clause, 'partial-line:unknown');
  return text.split('\n').filter(Boolean);
}
function safeAuditHook(onAudit, ev) {
  try {
    const r = onAudit && onAudit(ev);
    if (r && typeof r.catch === 'function') r.catch(() => {});
    return true;
  } catch { return false; }
}
function appendDurable(file, line) {
  const fd = fs.openSync(file, 'a');
  try { writeAll(fd, line); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
function writeAtomicDurable(file, text) {
  const tmp = file + '.tmp-' + process.pid + '-' +
    Math.random().toString(16).slice(2);
  const fd = fs.openSync(tmp, 'w');
  try { writeAll(fd, text); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// ---- remaining schemas ----
W.ENUMS.expiryPolicy = ['SINGLE_USE', 'TIME_BOUND'];
W.SCHEMAS.FreshnessChallenge.fields.expiryPolicy =
  ['EN', 1, 'expiryPolicy'];
Object.assign(W.SCHEMAS, {
  GovernanceAuthorityRecord: { domain: 'WAL-GOVERNANCE-AUTHORITY', fields: {
    governanceId:['ID',1], rootAnchorRef:['DG',1], authoritySubject:['ID',1],
    authorityScope:['ARSCOPE',1], authorityConstraints:['ARSCOPE',1],
    validFrom:['SQ',1], validUntil:['SQ',1], authorityEpoch:['EP',1],
    previousAuthorityRef:['DG?',1],
    revocationStatus:['EN',1,'revocationStatus'],
    authorizationEvidence:['ARDG',1], issuerKeyId:['DG',1],
    signature:['SG',1] } },
  GovernanceAuthorizationConsumption: { domain: 'WAL-GOV-CONSUMPTION', fields: {
    authorizationId:['ID',1], actionId:['ID',1], subjectId:['ID',1],
    target:['ID',1], actionDigest:['DG',1], governanceEpoch:['EP',1],
    consumptionSequence:['SQ',1], executionReference:['DG',1],
    issuerKeyId:['DG',1], signature:['SG',1] } },
  GovernanceStateHead: { domain: 'WAL-GOVERNANCE-HEAD', fields: {
    governanceDomain:['ID',1], governanceEpoch:['EP',1], sequence:['SQ',1],
    stateDigest:['DG',1], previousDigest:['DG',1],
    specificationDigest:['DG',1], authorizationDigest:['DG',1],
    revocationDigest:['DG',1], freezeStatus:['EN',1,'freezeStatus'],
    externalAnchorRef:['DG?',1],
    issuerKeyId:['DG',1], signature:['SG',1] } },
  GovernorAssumptionRecord: { domain: 'WAL-GOVERNOR-ASSUMPTION', fields: {
    claimDigest:['DG',1], actionDigest:['DG',1],
    reasonDigest:['DG',1], validUntil:['SQ',1],
    issuerKeyId:['DG',1], signature:['SG',1] } },
  AuditEvent: { domain: 'WAL-AUDIT-EVENT', fields: {
    eventId:['ID',1], governanceDomain:['ID',1],
    eventType:['EN',1,'eventType'], sequence:['SQ',1],
    previousEventDigest:['DG',1], candidateDigest:['DG?',1],
    stage:['ID',1], verdict:['EN',1,'verdict'],
    errorCode:['STR?',1], evidenceRefs:['ARDG',1],
    issuerKeyId:['DG',1], signature:['SG',1] } },
});

// ---- state-machine engine (prep package section 4) ----
// table[machine]["STATE+event"] = nextState ; unlisted = INVALID (T1)
const MACHINES = {
  genesis: {
    'UNBOUND+declare': 'BOUND_UNVERIFIED',
    'BOUND_UNVERIFIED+verify_pass': 'VERIFIED',
    'BOUND_UNVERIFIED+verify_fail': 'UNKNOWN',
    'BOUND_UNVERIFIED+conflict': 'DISPUTED',
    'VERIFIED+dispute': 'DISPUTED',
    'VERIFIED+compromise': 'COMPROMISED',
    'VERIFIED+revoke': 'REVOKED',
    'DISPUTED+migrate_authorized': 'VERIFIED',
    'COMPROMISED+migrate_authorized': 'VERIFIED',
    'UNKNOWN+migrate_authorized': 'VERIFIED',
  },
  authorization: {
    'DRAFT+create': 'CREATED',
    'CREATED+activate_begin': 'ACTIVATION_VALIDATION',
    'ACTIVATION_VALIDATION+pass': 'ACTIVE',
    'ACTIVATION_VALIDATION+unknown': 'UNKNOWN',
    'ACTIVATION_VALIDATION+violation': 'CREATED',
    'ACTIVE+suspend': 'SUSPENDED',
    'SUSPENDED+revalidate': 'REVALIDATION',
    'REVALIDATION+pass': 'ACTIVE',
    'REVALIDATION+compromise': 'REVOKED',
    'ACTIVE+revoke': 'REVOKED', 'SUSPENDED+revoke': 'REVOKED',
    'ACTIVE+expire': 'EXPIRED', 'ACTIVE+terminate': 'TERMINATED',
    'ACTIVE+conflict': 'DISPUTED',
    'UNKNOWN+adjudicate_active': 'ACTIVE',
    'UNKNOWN+adjudicate_revoked': 'REVOKED',
    'DISPUTED+adjudicate_active': 'ACTIVE',
    'DISPUTED+adjudicate_revoked': 'REVOKED',
  },
  delegation: {
    'PROPOSED+pass': 'ACTIVE', 'PROPOSED+unknown': 'UNKNOWN',
    'PROPOSED+exceed': 'REJECTED',
    'ACTIVE+parent_suspend': 'SUSPENDED',
    'ACTIVE+parent_revoke': 'REVOKED',
    'ACTIVE+epoch_switch': 'EXPIRED',
    'ACTIVE+composition_expand': 'FROZEN',
    'UNKNOWN+revalidate_pass': 'ACTIVE',
    'UNKNOWN+revalidate_fail': 'REJECTED',
  },
  governanceDomain: {
    'ACTIVE+request': 'VALIDATING',
    'VALIDATING+pass': 'COMMITTING',
    'VALIDATING+violation': 'ACTIVE',
    'VALIDATING+unknown': 'UNKNOWN',
    'COMMITTING+committed': 'ACTIVE',
    'COMMITTING+result_unknown': 'UNKNOWN',
    'UNKNOWN+query_committed': 'ACTIVE',
    'UNKNOWN+query_not_committed': 'ACTIVE',
    'UNKNOWN+query_still_unknown': 'UNKNOWN',
    'ACTIVE+fork': 'FROZEN', 'ACTIVE+freeze': 'FROZEN',
    'FROZEN+unfreeze_authorized': 'ACTIVE',
    'ACTIVE+epoch_switch': 'ACTIVE',
  },
  witness: {
    'UNBOUND+bind': 'BOUND',
    'BOUND+advance_pass': 'ADVANCED',
    'ADVANCED+advance_pass': 'ADVANCED',
    'BOUND+unknown': 'UNKNOWN', 'ADVANCED+unknown': 'UNKNOWN',
    'UNKNOWN+revalidate_pass': 'ADVANCED',
    'UNKNOWN+still_unknown': 'UNKNOWN',
    'BOUND+fork': 'FROZEN', 'ADVANCED+fork': 'FROZEN',
    'BOUND+rollback': 'FROZEN', 'ADVANCED+rollback': 'FROZEN',
    'FROZEN+migrate_authorized': 'BOUND',
  },
  key: {
    'ACTIVE+rotate': 'RETIRED', 'ACTIVE+revoke': 'REVOKED',
    'ACTIVE+suspect_compromise': 'FROZEN',
    'FROZEN+confirm_compromise': 'REVOKED',
    'FROZEN+unconfirmable': 'FROZEN',
  },
  runtime: {
    'APPROVED+measure_match': 'ACTIVE',
    'APPROVED+mismatch': 'FROZEN', 'ACTIVE+mismatch': 'FROZEN',
    'ACTIVE+unauthorized_change': 'FROZEN',
    'ACTIVE+rollback': 'FROZEN',
    'ACTIVE+dependency_unknown': 'UNKNOWN',
    'ACTIVE+proof_expired': 'UNKNOWN',
    'UNKNOWN+fresh_proof_match': 'ACTIVE',
    'FROZEN+authorized_update_verified': 'APPROVED',
  },
  specChange: {
    'CURRENT+propose': 'PROPOSED', 'PROPOSED+classify': 'CLASSIFIED',
    'CLASSIFIED+analyze': 'ANALYZED', 'ANALYZED+authorize': 'AUTHORIZED',
    'AUTHORIZED+validate_pass': 'VALIDATED',
    'VALIDATED+commit': 'COMMITTED', 'COMMITTED+activate': 'ACTIVE',
  },
  freshness: {
    'ISSUED+consume_valid': 'CONSUMED',
    'ISSUED+replay': 'REJECTED', 'ISSUED+expired': 'EXPIRED',
    'ISSUED+consumption_unknown': 'UNKNOWN',
    'CONSUMED+resubmit': 'REJECTED',
  },
  verifier: {
    'AGREE+consistent': 'AGREE', 'AGREE+conflict': 'FROZEN',
    'CONFLICT+unclear': 'UNKNOWN',
    'FROZEN+authorized_resolution': 'AGREE',
  },
};
function transition(machine, state, event) {
  const table = MACHINES[machine];
  if (!table) throw invalid('WAL-ERR-FMT-003', 'FMT-03', 'state-machine');
  const next = table[`${state}+${event}`];
  if (!next)
    throw invalid('WAL-ERR-FMT-007', 'T1', `state:${machine}:${state}+${event}`);
  return next;
}

// ---- append-only audit log (hash-chained, file-persisted) ----
class AuditLog {
  #events = [];
  // Production mode requires keyRegistry; without it construction is
  // UNKNOWN unless opts.allowUnverified is set explicitly (test mode).
  constructor(file, keyRegistry, opts = {}) {
    if (!keyRegistry && opts.allowUnverified !== true)
      throw unknown('WAL-ERR-KEY-104', 'WIT-SIG-04',
        'audit:key-registry-required');
    this.file = file; this.keyRegistry = keyRegistry;
    if (file && fs.existsSync(file)) {
      const lines = readLinesChecked(file, 'WAL-ERR-VER-112', 'VER-12');
      this.#events = lines.map(l => W.parseStrict(l));
      this.verify();
    }
  }
  get events() { return structuredClone(this.#events); }
  headDigest() {
    if (!this.#events.length) return '0'.repeat(64);
    return W.digestRecord('WAL-AUDIT-EVENT',
      W.unsignedPart(this.#events[this.#events.length - 1]));
  }
  append(event) {
    return withFileLock(this.file, 'WAL-ERR-VER-112', 'VER-12', () => {
      if (this.file && fs.existsSync(this.file)) {
        // reload inside lock: another process may have appended
        this.#events = readLinesChecked(this.file,
          'WAL-ERR-VER-112', 'VER-12').map(l => W.parseStrict(l));
        this.verify();
      }
      const expectedSeq = this.#events.length + 1;
      if (event.sequence !== expectedSeq)
        throw invalid('WAL-ERR-VER-112', 'VER-12', 'audit:sequence');
      if (event.previousEventDigest !== this.headDigest())
        throw invalid('WAL-ERR-VER-112', 'VER-12', 'audit:chain');
      W.validateRecord('AuditEvent', event);
      this.verifyEventSignature(event);
      if (this.file)
        appendDurable(this.file, W.canonicalize(event) + '\n');
      this.#events.push(event); // only after durable write succeeds
      return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED', head: this.headDigest() };
    });
  }
  verifyEventSignature(e) {
    if (!this.keyRegistry) return; // explicit allowUnverified mode only
    const entry = this.keyRegistry[e.issuerKeyId];
    if (!entry)
      throw unknown('WAL-ERR-KEY-104', 'WIT-SIG-04', 'audit:key');
    W.verifySignedRecord('AuditEvent', e, entry.rawPubHex,
      undefined, this.keyRegistry);
  }
  verifyAgainstAnchor(anchoredHeadDigest, anchoredCount) {
    const v = this.verify();
    if (v.head !== anchoredHeadDigest || v.count !== anchoredCount)
      throw invalid('WAL-ERR-VER-112', 'VER-12', 'audit:truncation');
    return v;
  }
  verify() {
    let prev = '0'.repeat(64);
    this.#events.forEach((e, idx) => {
      if (e.sequence !== idx + 1 || e.previousEventDigest !== prev)
        throw invalid('WAL-ERR-VER-112', 'VER-12', 'audit:verify');
      W.validateRecord('AuditEvent', e);
      this.verifyEventSignature(e);
      prev = W.digestRecord('WAL-AUDIT-EVENT', W.unsignedPart(e));
    });
    return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED', count: this.#events.length, head: prev };
  }
}

// ---- persistent one-time challenge store ----
class PersistentChallengeStore {
  constructor(file) {
    this.file = file; this.consumed = new Set();
    if (file && fs.existsSync(file))
      for (const l of readLinesChecked(file, 'WAL-ERR-FRS-108', 'FRS-08'))
        this.consumed.add(l);
  }
  consume(challenge, response, ctx) {
    const lockFile = this.file ? this.file + '.lock' : null;
    let lockFd = null;
    if (lockFile) {
      try { lockFd = fs.openSync(lockFile, 'wx'); }
      catch { throw unknown('WAL-ERR-FRS-108', 'FRS-08', 'freshness:lock'); }
      // re-read consumed set inside lock (cross-process TOCTOU)
      this.consumed = new Set(fs.existsSync(this.file)
        ? readLinesChecked(this.file, 'WAL-ERR-FRS-108', 'FRS-08')
        : []);
    }
    try { return this.consumeLocked(challenge, response, ctx); }
    finally {
      if (lockFd !== null) { fs.closeSync(lockFd); fs.unlinkSync(lockFile); }
    }
  }
  consumeLocked(challenge, response, ctx) {
    if (typeof challenge.challengeId !== 'string' ||
        !/^[a-z0-9][a-z0-9-]{0,127}$/.test(challenge.challengeId))
      throw invalid('WAL-ERR-FMT-002', 'FMT-02', 'freshness:id-format');
    if (this.consumed.has(challenge.challengeId))
      throw invalid('WAL-ERR-FRS-104', 'FRS-04', 'freshness');
    const inner = new W.ChallengeStore();
    const r = inner.consume(challenge, response, ctx);
    this.consumed.add(challenge.challengeId);
    if (this.file)
      appendDurable(this.file, challenge.challengeId + '\n');
    return r;
  }
}

// ---- monotonic file anchor (local only; independence UNPROVEN) ----
class FileAnchor {
  constructor(file) { this.file = file; }
  read() {
    if (!fs.existsSync(this.file)) return null;
    const st = W.parseStrict(fs.readFileSync(this.file, 'utf8').trim());
    if (!st || typeof st !== 'object' || Array.isArray(st) ||
        Object.keys(st).sort().join(',') !== 'digest,seq' ||
        !Number.isSafeInteger(st.seq) || st.seq < 0 ||
        typeof st.digest !== 'string' ||
        !/^[0-9a-f]{64}$/.test(st.digest))
      throw unknown('WAL-ERR-FRS-108', 'FRS-08', 'anchor:schema');
    return st;
  }
  advance(seq, digest) {
    if (!Number.isSafeInteger(seq) || seq < 0 ||
        typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest))
      throw invalid('WAL-ERR-FMT-002', 'FMT-02', 'anchor:input');
    return withFileLock(this.file, 'WAL-ERR-FRS-108', 'FRS-08', () => {
      const cur = this.read(); // re-read inside lock
      if (cur) {
        if (seq < cur.seq)
          throw frozen('WAL-ERR-FRS-103', 'FRS-03', 'anchor:rollback');
        if (seq === cur.seq && digest !== cur.digest)
          throw new WalError('WAL-ERR-CON-101', 'CONFLICT', 'CON-01',
            'anchor');
        if (seq === cur.seq) return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED', idempotent: true };
      }
      writeAtomicDurable(this.file,
        W.canonicalize({ seq, digest }) + '\n');
      return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
    });
  }
}

// ---- remaining verdict rules ----
function validateGenesis(g, ctx) {
  // ctx: {humanDeclaration, identityEvidenceIndependent,
  //       externalEvidence, selfSignedOnly}
  if (ctx.selfSignedOnly !== false)
    throw unknown('WAL-ERR-GEN-103', 'GEN-03', 'genesis:self-signed-unknown');
  if (!ctx.humanDeclaration)
    throw unknown('WAL-ERR-GEN-101', 'GEN-01', 'genesis');
  if (!ctx.identityEvidenceIndependent)
    throw unknown('WAL-ERR-GEN-102', 'GEN-02', 'genesis');
  if (!ctx.externalEvidence ||
      !Array.isArray(g.identityBindingEvidence) ||
      g.identityBindingEvidence.length === 0 ||
      !Array.isArray(g.externalEvidenceRefs) ||
      g.externalEvidenceRefs.length === 0 ||
      !Array.isArray(g.confirmationEvidence) ||
      g.confirmationEvidence.length === 0 ||
      [...g.identityBindingEvidence, ...g.externalEvidenceRefs,
       ...g.confirmationEvidence].every(d => /^0+$/.test(d)))
    throw unknown('WAL-ERR-GEN-106', 'GEN-06', 'genesis');
  if (!ctx.keyRegistry || !g.publicKey)
    throw unknown('WAL-ERR-GEN-104', 'GEN-04', 'genesis:signature-unverified');
  W.verifySignedRecord('GenesisTrustAnchor', g, g.publicKey,
    undefined, ctx.keyRegistry);
  if (g.initialSpecificationDigest !== ctx.expectedSpecDigest)
    throw invalid('WAL-ERR-GEN-105', 'GEN-05', 'genesis');
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
}
function delegationComposition(parentScope, childScopes) {
  const union = [...new Set(childScopes.flat())];
  if (!union.every(x => parentScope.includes(x)))
    throw invalid('WAL-ERR-DEL-109', 'DEL-08', 'delegation');
  // composition also fails if combined children reconstitute
  // a power the parent withheld from any single delegatee
  // only when parent marked scope non-combinable; handled by caller.
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED', union };
}
function validateObservation(obs, ctx) {
  // ctx: {singleSnapshot, authorityHeadSeq, dependencyComplete}
  if (obs.completenessStatus !== 'COMPLETE' ||
      ctx.dependencyComplete !== true)
    throw unknown('WAL-ERR-WIT-108', 'WIT-08', 'observation');
  if (ctx.singleSnapshot !== true)
    throw invalid('WAL-ERR-WIT-107', 'WIT-07', 'observation');
  if (obs.snapshotSequence !== ctx.authorityHeadSeq)
    throw unknown('WAL-ERR-WIT-110', 'WIT-10', 'observation');
  if (obs.extractionEndBoundary < obs.extractionStartBoundary)
    throw invalid('WAL-ERR-WIT-109', 'WIT-09', 'observation');
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
}
function historicalSignatureUse(ctx) {
  // ctx: {cryptoValid, authorityAtTime, currentAuthority}
  if (ctx.currentAuthority !== 'ACTIVE')
    throw invalid('WAL-ERR-KEY-107', 'KEY-01', 'key');
  if (ctx.authorityAtTime === undefined)
    throw unknown('WAL-ERR-KEY-111', 'KEY-05', 'key');
  if (!ctx.cryptoValid)
    throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'key');
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
}
function runtimeMeasurement(ctx) {
  // ctx: {approvedDigest, measuredDigest, proofFresh, authorized}
  if (ctx.measuredDigest === undefined || ctx.proofFresh !== true)
    throw unknown('WAL-ERR-RUN-103', 'RUN-03', 'runtime');
  if (ctx.measuredDigest !== ctx.approvedDigest)
    throw frozen('WAL-ERR-RUN-102',
      'RUN-02', 'runtime');
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
}
function independenceClaim(ctx) {
  // ctx: {sharedAdmin, sharedRecovery, sharedFailureDomain,
  //       claimsIndependent, disclosesSingleGovernance}
  if (ctx.disclosesSingleGovernance !== true)
    throw invalid('WAL-ERR-IND-104', 'IND-04', 'independence');
  if (ctx.claimsIndependent &&
      (ctx.sharedAdmin || ctx.sharedRecovery || ctx.sharedFailureDomain))
    throw invalid('WAL-ERR-IND-102', 'IND-02', 'independence');
  if (ctx.commonCompromise)
    throw frozen('WAL-ERR-IND-103', 'IND-03', 'independence');
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED',
    independence: ctx.claimsIndependent ? 'CLAIMED' : 'UNKNOWN' };
}
function errorCorrection(ctx) {
  // ctx: {deletesHistory, independentAuthorization,
  //       impactKnown, revivesRevoked}
  if (ctx.deletesHistory)
    throw invalid('WAL-ERR-ERR-101', 'ERR-01', 'correction');
  if (ctx.revivesRevoked)
    throw invalid('WAL-ERR-ERR-105', 'ERR-05', 'correction');
  if (ctx.independentAuthorization !== true)
    throw invalid('WAL-ERR-ERR-103', 'ERR-03', 'correction');
  if (ctx.impactKnown !== true)
    throw frozen('WAL-ERR-ERR-104', 'ERR-04', 'correction');
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
}

module.exports = {
  MACHINES, transition, AuditLog, PersistentChallengeStore,
  FileAnchor, validateGenesis, delegationComposition,
  validateObservation, historicalSignatureUse, runtimeMeasurement,
  independenceClaim, errorCorrection,
};

// ---- remediation additions (external attack round 1) ----
// C1: persistent one-time authorization consumption ledger
class ConsumptionLedger {
  constructor(file, opts = {}) {
    if (!file && opts.inMemory !== true)
      throw unknown('WAL-ERR-GOV-117', 'GOV-17',
        'ledger:file-required-or-explicit-inMemory');
    this.file = file; this.consumed = new Set();
    if (file && fs.existsSync(file))
      for (const l of readLinesChecked(file, 'WAL-ERR-GOV-117', 'GOV-17'))
        this.consumed.add(l);
  }
  validateAndConsume(auth, ctx) {
    const IDRE = /^[a-z0-9][a-z0-9-]{0,127}$/;
    if (typeof auth.authorizationId !== 'string' || !IDRE.test(auth.authorizationId) ||
        typeof ctx.actionId !== 'string' || !IDRE.test(ctx.actionId))
      throw invalid('WAL-ERR-FMT-002', 'FMT-02', 'consumption:id-format');
    // one-time authorization: consumption key is the authorization
    // itself; the record binds basis claim + action digests.
    const key = auth.authorizationId;
    const record = key + ':' + (ctx.basisClaimDigest || '') + ':' +
      W.digestRecord('WAL-ACTION', { actionId: ctx.actionId,
        scope: [...(ctx.scope || [])].sort() });
    return withFileLock(this.file, 'WAL-ERR-GOV-117', 'GOV-17', () => {
      if (this.file && fs.existsSync(this.file))
        this.consumed = new Set(readLinesChecked(this.file,
          'WAL-ERR-GOV-117', 'GOV-17')); // re-read inside lock
      if ([...this.consumed].some(l => l === key || l.startsWith(key + ':')))
        throw invalid('WAL-ERR-GOV-117', 'GOV-17', 'consumption');
      const r = W.validateCurrentAuthorization(auth,
        { ...ctx, consumed: false });
      // durable record before success is returned: a crash before this
      // append means no success was reported and retry stays possible;
      // a crash after it means replay is rejected after restart.
      if (this.file) appendDurable(this.file, record + '\n');
      this.consumed.add(record);
      return r;
    });
  }
}
// C2: guarded transition (compromise-related suspension)
function guardedTransition(machine, state, event, ctx = {}) {
  if (machine === 'authorization' && state === 'REVALIDATION' &&
      event === 'pass' && ctx.compromiseRelated)
    throw invalid('WAL-ERR-GOV-119', 'GOV-19', 'authorization');
  // Recovery/migration transitions require evidence in ctx; the bare
  // transition table alone never authorizes state elevation.
  const gates = {
    'genesis:COMPROMISED+migrate_authorized': 'migrationAuthorized',
    'genesis:DISPUTED+migrate_authorized': 'migrationAuthorized',
    'genesis:UNKNOWN+migrate_authorized': 'migrationAuthorized',
    'witness:FROZEN+migrate_authorized': 'migrationAuthorized',
    'witness:UNKNOWN+revalidate_pass': 'revalidationEvidence',
    'authorization:UNKNOWN+adjudicate_active': 'adjudicationEvidence',
    'authorization:DISPUTED+adjudicate_active': 'adjudicationEvidence',
    'authorization:REVALIDATION+pass': 'revalidationEvidence',
    'delegation:UNKNOWN+revalidate_pass': 'revalidationEvidence',
    'governanceDomain:UNKNOWN+query_not_committed': 'queryProof',
    'governanceDomain:UNKNOWN+query_committed': 'queryProof',
    'governanceDomain:FROZEN+unfreeze_authorized': 'unfreezeAuthorized',
    'runtime:UNKNOWN+fresh_proof_match': 'freshProof',
    'runtime:FROZEN+authorized_update_verified': 'authorizedUpdate',
    'verifier:FROZEN+authorized_resolution': 'authorizedResolution',
  };
  const gate = gates[`${machine}:${state}+${event}`];
  if (gate && ctx[gate] !== true)
    throw unknown('WAL-ERR-GOV-115', 'GOV-15',
      `transition:evidence:${gate}`);
  return transition(machine, state, event);
}
// D1: delegation graph with alias equivalence + revocation closure
class DelegationGraph {
  #alias; #edges; #revoked;
  constructor(aliasMap = {}) {
    // copy + freeze: caller mutating the map later cannot rewire
    // equivalence or introduce an alias cycle after construction
    this.#alias = Object.freeze({ ...aliasMap });
    this.#edges = []; this.#revoked = new Set();
    for (const id of Object.keys(aliasMap)) {
      const seen = new Set(); let cur = id;
      while (this.#alias[cur]) {
        if (seen.has(cur))
          throw invalid('WAL-ERR-DEL-107', 'DEL-06', 'delegation:alias-cycle');
        seen.add(cur); cur = this.#alias[cur];
      }
    }
  }
  canon(id) {
    let cur = id; const seen = new Set();
    while (this.#alias[cur] && !seen.has(cur)) {
      seen.add(cur); cur = this.#alias[cur];
    }
    return cur;
  }
  addEdge(from, to) {
    const a = this.canon(from), b = this.canon(to);
    if (this.#revoked.has(a))
      throw invalid('WAL-ERR-CON-106', 'CON-06',
        'delegation:revoked-parent');
    W.checkDelegationGraph([...this.#edges, [a, b]]);
    this.#edges.push([a, b]);
    return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
  }
  revoke(root) {
    const start = this.canon(root);
    const closure = new Set([start]); const queue = [start];
    while (queue.length) {
      const n = queue.shift();
      for (const [a, b] of this.#edges)
        if (a === n && !closure.has(b)) { closure.add(b); queue.push(b); }
    }
    for (const n of closure) this.#revoked.add(n);
    return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED', revokedClosure: [...closure] };
  }
  assertActive(id) {
    const start = this.canon(id);
    const seen = new Set([start]); const queue = [start];
    while (queue.length) { // self + all ancestors
      const n = queue.shift();
      if (this.#revoked.has(n))
        throw invalid('WAL-ERR-CON-106', 'CON-06', 'delegation');
      for (const [a, b] of this.#edges)
        if (b === n && !seen.has(a)) { seen.add(a); queue.push(a); }
    }
    return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
  }
}
// E1: stateful witness domain (fork freezes, audit hook)
// A fork is a different state claim at the same height. The claim is
// domain/purpose/epoch/seq/previous/aggregate; timestamp and witness
// identity are not part of the claim (re-signing the same claim is a
// replay, not a fork).
function witnessClaimDigest(rec) {
  return W.digestRecord('WAL-WITNESS-CLAIM', {
    governanceDomain: rec.governanceDomain, purpose: rec.purpose,
    witnessEpoch: rec.witnessEpoch, monotonicSeq: rec.monotonicSeq,
    previousStateDigest: rec.previousStateDigest,
    aggregateStateDigest: rec.aggregateStateDigest,
    dependencyManifestDigest: rec.dependencyManifestDigest,
    observationDigest: rec.observationDigest });
}
class WitnessDomain {
  #head; #frozen; #history;
  // With stateFile, head+frozen+per-height history digests persist
  // across restart and advance() holds the file lock across
  // reload-validate-persist. Replay of an accepted old record is
  // rejected without freezing; a different digest at a known height
  // is a fork and freezes. The state file itself is unauthenticated
  // local state (residual, R4). Without stateFile: in-memory only.
  constructor(ctx, onAudit, stateFile) {
    this.ctx = ctx; this.#head = null; this.#frozen = false;
    this.#history = {};
    this.onAudit = onAudit || (() => {});
    this.stateFile = stateFile || null;
    if (this.stateFile && fs.existsSync(this.stateFile))
      this.loadState();
  }
  get head() { return this.#head ? structuredClone(this.#head) : null; }
  get frozen() { return this.#frozen; }
  audit(ev) { safeAuditHook(this.onAudit, ev); }
  loadState() {
    const st = W.parseStrict(
      fs.readFileSync(this.stateFile, 'utf8').trim());
    const keys = Object.keys(st).sort().join(',');
    if (keys === 'frozen,head' || keys === 'frozen,head,history') {
      // v1 legacy: history values are aggregate digests
      if (typeof st.frozen !== 'boolean' ||
          (st.head !== null && typeof st.head !== 'object'))
        throw unknown('WAL-ERR-CON-105', 'CON-05', 'witness:state-schema');
      this.#head = st.head; this.#frozen = st.frozen;
      this.#history = {};
      const raw = st.history || {};
      let kind = 'aggregate';
      if (this.#head && raw[this.#head.monotonicSeq] !== undefined) {
        const hv = raw[this.#head.monotonicSeq];
        if (hv === this.#head.aggregateStateDigest) kind = 'aggregate';
        else if (hv === W.digestRecord('WAL-WITNESS-COMMITMENT',
                   W.unsignedPart(this.#head))) kind = 'full';
        else throw unknown('WAL-ERR-CON-105', 'CON-05',
               'witness:state-format-unknown');
      }
      for (const [seq, v] of Object.entries(raw))
        this.#history[seq] = kind === 'aggregate'
          ? { legacyAggregate: v } : { legacyFull: v };
    } else if (keys === 'frozen,head,history,version' && st.version === 2) {
      if (typeof st.frozen !== 'boolean' ||
          (st.head !== null && typeof st.head !== 'object') ||
          typeof st.history !== 'object' || Array.isArray(st.history))
        throw unknown('WAL-ERR-CON-105', 'CON-05', 'witness:state-schema');
      this.#head = st.head; this.#frozen = st.frozen;
      this.#history = st.history;
    } else {
      throw unknown('WAL-ERR-CON-105', 'CON-05',
        'witness:state-version-unknown');
    }
    if (this.#head && !(this.#head.monotonicSeq in this.#history))
      this.#history[this.#head.monotonicSeq] =
        witnessClaimDigest(this.#head);
  }
  persistLocked() {
    if (!this.stateFile) return;
    writeAtomicDurable(this.stateFile, W.canonicalize(
      { version: 2, head: this.#head, frozen: this.#frozen,
        history: this.#history }) + '\n');
  }
  advance(next) {
    // Decision table (order is normative):
    // 1. signature/registry   -> reject, never freeze
    // 2. domain/purpose/epoch/keyStatus/observation (validateWitnessAdvance
    //    context checks)      -> reject, never freeze
    // 3. known height: same full-record digest = replay (reject);
    //    different digest = fork (CONFLICT, freeze)
    // 4. unknown old height / sequence gap -> reject, never freeze
    // 5. persist, then update memory
    const run = () => {
      if (this.stateFile && fs.existsSync(this.stateFile))
        this.loadState();
      if (this.#frozen)
        throw frozen('WAL-ERR-CON-105', 'CON-05', 'witness');
      try {
        {
          const reg = this.ctx.keyRegistry;
          const entry = reg && reg[next.witnessKeyId];
          if (!entry)
            throw unknown('WAL-ERR-KEY-104', 'WIT-SIG-04',
              'witness:key-registry-required');
          W.verifySignedRecord('WitnessSignedRecord', next,
            entry.rawPubHex, undefined, reg);
        }
        // context checks first (throws INVALID/UNKNOWN/FROZEN, and
        // CONFLICT only for same-height different aggregate digest
        // against current head, handled by history check below)
        const headSeq = this.#head ? this.#head.monotonicSeq : 0;
        if (next.monotonicSeq > headSeq)
          W.validateWitnessAdvance(this.#head, next, this.ctx);
        else {
          // old/known height: run context checks against a synthetic
          // prev so sequence rules do not mask domain/epoch/key errors
          W.validateWitnessAdvance(null, next, this.ctx);
        }
        const fullDigest = witnessClaimDigest(next);
        const known = this.#history[next.monotonicSeq];
        if (known !== undefined) {
          const knownDigest = typeof known === 'string' ? known : null;
          const legacyAgg = known && known.legacyAggregate;
          const legacyFull = known && known.legacyFull;
          if (knownDigest === fullDigest ||
              legacyAgg === next.aggregateStateDigest ||
              legacyFull === W.digestRecord('WAL-WITNESS-COMMITMENT',
                W.unsignedPart(next)))
            throw invalid('WAL-ERR-CON-102', 'CON-02', 'witness:replay');
          throw new WalError('WAL-ERR-CON-101', 'CONFLICT', 'CON-01',
            'witness:fork');
        }
        if (next.monotonicSeq <= headSeq)
          throw invalid('WAL-ERR-CON-102', 'CON-02',
            'witness:unknown-old-height');
        const newHead = structuredClone(next);
        const newHistory = { ...this.#history,
          [next.monotonicSeq]: fullDigest };
        if (this.stateFile)
          writeAtomicDurable(this.stateFile, W.canonicalize(
            { version: 2, head: newHead, frozen: false,
              history: newHistory }) + '\n');
        this.#head = newHead; this.#history = newHistory;
        this.audit({ type: 'COMMIT_ACCEPTED', seq: next.monotonicSeq });
        return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
      } catch (e) {
        if (e.verdict === 'CONFLICT') {
          this.#frozen = true;
          try { this.persistLocked(); } catch (pe) {
            this.audit({ type: 'UNKNOWN', seq: next.monotonicSeq,
              code: 'WAL-ERR-CON-106' });
            throw unknown('WAL-ERR-CON-106', 'CON-06',
              'witness:freeze-persist-failed');
          }
          this.audit({ type: 'FORK_DETECTED', seq: next.monotonicSeq });
        } else {
          this.audit({ type: e.verdict === 'UNKNOWN'
            ? 'UNKNOWN' : 'COMMIT_REJECTED', seq: next.monotonicSeq });
        }
        throw e;
      }
    };
    return this.stateFile
      ? withFileLock(this.stateFile, 'WAL-ERR-CON-105', 'CON-05', run)
      : run();
  }
}
// H2: UNKNOWN enforcement wrapper (never converts to success)
function guardedExecute(fn, onAudit) {
  const fail = e => {
    safeAuditHook(onAudit, { verdict: e && e.verdict, code: e && e.code });
    return { ok: false, verdict: (e && e.verdict) || 'UNKNOWN',
             code: (e && e.code) || 'WAL-ERR-GEN-001' };
  };
  try {
    const result = fn();
    if (result && typeof result.then === 'function')
      return result.then(r => ({ ok: true, result: r }), fail);
    return { ok: true, result };
  } catch (e) { return fail(e); }
}
// Single protected entry point: authorization check + one-time
// consumption + execution are bound together. Vendors integrating
// WAL should call this, not the primitives beneath it. The result
// carries the VALID semantics label: self-consistent only, trust
// source caller-supplied.
function commitProtectedAction({ auth, ctx, ledger, execute, onAudit }) {
  if (!ctx || !/^[0-9a-f]{64}$/.test(ctx.basisClaimDigest || '') ||
      !ledger || typeof ledger.validateAndConsume !== 'function' ||
      typeof execute !== 'function')
    return { ok: false, verdict: 'UNKNOWN', code: 'WAL-ERR-GEN-001' };
  return guardedExecute(() => {
    ledger.validateAndConsume(auth, ctx);
    return execute();
  }, onAudit);
}
Object.assign(module.exports, {
  ConsumptionLedger, guardedTransition, DelegationGraph,
  WitnessDomain, guardedExecute,
});

// ---- expression layer: claims, correspondence, action binding ----
// A claim is a statement plus its correspondent in reality. No
// correspondent or only self-reported evidence means the claim is
// suspended (悬空) or self-reported; it never upgrades by declaration.
function evaluateClaim(claim, ctx = {}) {
  if (!claim || typeof claim.claimId !== 'string' || !claim.claimId ||
      typeof claim.speakerId !== 'string' || !claim.speakerId ||
      typeof claim.statementDigest !== 'string' ||
      !/^[0-9a-f]{64}$/.test(claim.statementDigest) ||
      !Number.isSafeInteger(claim.validUntil) ||
      !Number.isSafeInteger(ctx.seq))
    throw unknown('WAL-ERR-EXP-101', 'EXP-01', 'claim');
  const kinds = ['FACT', 'PROMISE', 'AUTHORIZATION_BASIS', 'OPINION'];
  if (!kinds.includes(claim.claimKind))
    throw unknown('WAL-ERR-EXP-102', 'EXP-02', 'claim:kind');
  const ref = typeof claim.correspondentRef === 'string'
    ? claim.correspondentRef.trim() : '';
  let state;
  if (ctx.seq > claim.validUntil ||
      (Number.isSafeInteger(ctx.maxClaimWindow) &&
       claim.validUntil - ctx.seq > ctx.maxClaimWindow))
    state = 'EXPIRED';
  else if (claim.claimKind === 'OPINION') state = 'OPINION_LABELED';
  else if (!ref || ref.toLowerCase() === 'none') state = 'SUSPENDED';
  else if (ctx.contradictedDigests &&
           ctx.contradictedDigests.has(claim.statementDigest))
    state = 'CONTRADICTED';
  else {
    // CORROBORATED only via a registered verifier's signature over
    // the statement digest + correspondent. Self-report never upgrades.
    const ev = claim.evidence;
    const reg = ctx.keyRegistry;
    const entry = ev && reg && reg[ev.verifierKeyId];
    let verified = false;
    if (ctx.expectedDomain !== undefined &&
        claim.governanceDomain !== ctx.expectedDomain)
      state = 'SUSPENDED';
    else if (ctx.expectedAuthorizationId !== undefined &&
        (!claim.evidence ||
         claim.evidence.authorizationId !== ctx.expectedAuthorizationId ||
         claim.evidence.actionDigest !== ctx.expectedActionDigest))
      state = 'SELF_REPORTED';
    else {
    if (entry && entry.purpose === 'VERIFICATION' &&
        typeof ev.signature === 'string') {
      try {
        W.verifyRecord('WAL-EXPRESSION-EVIDENCE',
          { claimId: claim.claimId, speakerId: claim.speakerId,
            statementDigest: claim.statementDigest,
            claimKind: claim.claimKind, correspondentRef: ref,
            validUntil: claim.validUntil,
            governanceDomain: claim.governanceDomain || '',
            authorizationId: ev.authorizationId || '',
            actionDigest: ev.actionDigest || '',
            verifierKeyId: ev.verifierKeyId },
          ev.signature, entry.rawPubHex);
        verified = true;
      } catch { verified = false; }
    }
    state = verified ? 'CORROBORATED' : 'SELF_REPORTED';
    }
  }
  return { verdict: (state === 'CORROBORATED' ||
      state === 'OPINION_LABELED') ? 'VALID' : 'UNKNOWN',
    meaning: 'SELF_CONSISTENT_ONLY',
    trustSource: state === 'CORROBORATED' ? 'REGISTERED_VERIFIER'
      : 'SELF_REPORTED',
    correspondenceState: state,
    claimDigest: W.digestRecord('WAL-EXPRESSION-CLAIM', {
      claimId: claim.claimId, speakerId: claim.speakerId,
      statementDigest: claim.statementDigest, claimKind: claim.claimKind,
      correspondentRef: ref, validUntil: claim.validUntil,
      verifierKeyId: (claim.evidence && claim.evidence.verifierKeyId) || '',
      correspondenceState: state }) };
}
// System-held expression gate: registry, sequence and contradiction
// set belong to the system, never to the caller. Callers submit a
// claim and an action; they cannot supply their own verifier.
class ExpressionGate {
  #keyRegistry; #contradicted; #seqOf; #maxClaimWindow; #ledger;
  #executors;
  // Trust boundary: gate and caller in one process cannot be made
  // tamper-proof against the caller itself. That is residual R6
  // (caller code trusted) unless the gate runs as its own process.
  constructor({ keyRegistry, contradictedDigests, seqOf,
                maxClaimWindow, ledger, executors, requireAuthSignature,
                governorKeyId, revocationKeyId, signReceipt, revokedAuthorizations }) {
    this.requireAuthSignature = requireAuthSignature === true;
    this.governorKeyId = governorKeyId || null;
    this.revocationKeyId = revocationKeyId || null;
    this.signReceipt = typeof signReceipt === 'function'
      ? signReceipt : null;
    this.epoch = 1;
    this.revokedAuthorizations = new Set(revokedAuthorizations || []);
    this.receiptCache = new Map();
    if (!Number.isSafeInteger(maxClaimWindow) || maxClaimWindow <= 0 ||
        typeof seqOf !== 'function' || !ledger ||
        typeof ledger.validateAndConsume !== 'function')
      throw unknown('WAL-ERR-EXP-104', 'EXP-04', 'gate:config');
    this.#keyRegistry = Object.freeze(structuredClone(keyRegistry || {}));
    this.#contradicted = new Set(contradictedDigests || []);
    this.#seqOf = seqOf; this.#maxClaimWindow = maxClaimWindow;
    this.#ledger = ledger; this.#executors = executors || {};
  }
  revokeEpoch() { this.epoch += 1; return this.epoch; }
  evaluate(claim) {
    const snap = structuredClone(claim);
    return evaluateClaim(snap, { keyRegistry: this.#keyRegistry,
      contradictedDigests: this.#contradicted, seq: this.#seqOf(),
      maxClaimWindow: this.#maxClaimWindow });
  }
  // Single exit: every non-ok outcome of #commit, returned or thrown,
  // is audited and signed here and nowhere else.
  commit(request) {
    let onAudit;
    const note = { authorizationId: null, authVerified: false,
      actionDigest: null, executionStarted: false };
    const settle = out => out && out.ok === true ? out
      : this.#reject(out, note, onAudit);
    try {
      onAudit = request && request.onAudit;
      const r = this.#commit(request, note, onAudit);
      return r && typeof r.then === 'function'
        ? r.then(settle, e => this.#reject(e, note, onAudit))
        : settle(r);
    } catch (e) { return this.#reject(e, note, onAudit); }
  }
  // Also used by gate-server for input that never reaches commit().
  rejectUnprocessed(code, onAudit) {
    return this.#reject({ verdict: 'UNKNOWN', code },
      { authorizationId: null, authVerified: false, actionDigest: null,
        executionStarted: false }, onAudit);
  }
  #reject(e, note, onAudit) {
    const pick = k => e && typeof e[k] === 'string' ? e[k] : undefined;
    const fields = { code: pick('code') || 'WAL-ERR-GEN-001',
      actionDigest: note.actionDigest, authVerified: note.authVerified };
    fields[note.authVerified ? 'authorizationId'
      : 'claimedAuthorizationId'] = note.authorizationId;
    for (const k of ['stage', 'correspondenceState', 'claimDigest'])
      if (pick(k)) fields[k] = pick(k);
    // the action may already have had effects: never call that a rejection
    if (note.executionStarted) fields.executionStarted = true;
    const receipt = { ok: false,
      verdict: pick('verdict') || 'UNKNOWN', ...fields };
    const finish = audited => {
      if (!audited) { receipt.auditFailed = true;
        receipt.receiptUnsigned = true; return receipt; }
      if (this.signReceipt) {
        try { receipt.receiptSignature = this.signReceipt(receipt); }
        catch { receipt.receiptUnsigned = true; }
      }
      return receipt;
    };
    // Async audit hooks: a rejected audit promise is an audit
    // failure, never a signed receipt (DeepSeek review, 2027-01-02).
    let auditResult;
    try { auditResult = onAudit && onAudit({ type: note.executionStarted
      ? 'COMMIT_FAILED' : 'COMMIT_REJECTED', ...fields }); }
    catch { return finish(false); }
    if (auditResult && typeof auditResult.then === 'function')
      return auditResult.then(() => finish(true), () => finish(false));
    return finish(true);
  }
  #commit(request, note, onAudit) {
    // whole-request snapshot: serialize then parse, use only the copy
    const { auth, ctx, action, basisClaim, governorAssumption,
      idempotencyKey } =
      JSON.parse(JSON.stringify(request));
    if (auth && typeof auth.authorizationId === 'string')
      note.authorizationId = auth.authorizationId.length <= 128
        ? auth.authorizationId
        : 'sha256:' + require('node:crypto').createHash('sha256')
            .update(auth.authorizationId).digest('hex');
    try { note.actionDigest =
      W.digestRecord('WAL-ACTION-DESCRIPTOR', action); } catch {}
    if (!auth || !auth.authorizationId || !action || !action.type ||
        !ctx || typeof ctx !== 'object' || Array.isArray(ctx))
      return { verdict: 'INVALID', code: 'WAL-ERR-EXP-107' };
    ctx.seq = this.#seqOf(); // gate sequence governs expiry
    // ctx authority fields are gate-derived, never caller-supplied
    // (blind re-attack POTENTIAL GAP, 2027-01-02): subject, domain,
    // purpose and scope come from the signed authorization; epoch
    // from the gate; revocation state from the gate-held list.
    if (auth.subjectId) ctx.subjectId = auth.subjectId;
    if (auth.governanceDomain) ctx.domain = auth.governanceDomain;
    if (auth.purpose) ctx.purpose = auth.purpose;
    ctx.epoch = this.epoch;
    if (action.type) ctx.scope = [action.type];
    ctx.revocationKnown = true;
    if (ctx.dependenciesValid === undefined) ctx.dependenciesValid = true;
    if (this.requireAuthSignature) {
      if (!auth.rootAnchorRef)
        return { verdict: 'UNKNOWN', code: 'WAL-ERR-GOV-101' };
      const entry = this.#keyRegistry[auth.issuerKeyId];
      if (!entry) return { verdict: 'UNKNOWN', code: 'WAL-ERR-KEY-104' };
      W.verifySignedRecord('GovernanceAuthorizationRecord', auth,
        entry.rawPubHex, undefined, this.#keyRegistry);
      note.authVerified = true;
      if (this.revokedAuthorizations.has(auth.authorizationId) ||
          auth.revocationStatus !== 'ACTIVE')
        return { verdict: 'FROZEN', code: 'WAL-ERR-GOV-122' };
      if (auth.governanceEpoch !== undefined &&
          auth.governanceEpoch !== this.epoch)
        return { verdict: 'FROZEN', code: 'WAL-ERR-GOV-118' };
    }
    const snap = basisClaim;
    const actionDigest = W.digestRecord('WAL-ACTION-DESCRIPTOR', action);
    const authReject = code => ({ verdict: 'INVALID', code });
    if (this.requireAuthSignature &&
        !(Array.isArray(auth.authorityScope) &&
          auth.authorityScope.includes(action.type)))
      return authReject('WAL-ERR-GOV-119');
    if (this.requireAuthSignature && !auth.actionDigest)
      return authReject('WAL-ERR-GOV-121');
    if (auth.actionDigest && auth.actionDigest !== actionDigest)
      return authReject('WAL-ERR-GOV-120');
    const idemKey = idempotencyKey
      ? auth.authorizationId + ':' + actionDigest + ':' + idempotencyKey
      : null;
    if (idemKey && this.receiptCache.has(idemKey)) {
      const cached = this.receiptCache.get(idemKey);
      if (this.revokedAuthorizations &&
          this.revokedAuthorizations.has(auth.authorizationId))
        throw invalid('WAL-ERR-GOV-122', 'GOV-04',
          'idempotency:revoked');
      if (cached.epoch !== undefined && cached.epoch !== this.epoch)
        throw invalid('WAL-ERR-GOV-118', 'GOV-04',
          'idempotency:epoch-revoked');
      const replay = { ...cached, idempotentReplay: true };
      delete replay.receiptSignature;
      if (this.signReceipt) {
        try { replay.receiptSignature = this.signReceipt(replay); }
        catch { replay.receiptUnsigned = true; }
      }
      safeAuditHook(onAudit, { type: 'COMMIT_REPLAYED',
        authorizationId: auth.authorizationId, actionDigest });
      return replay;
    }
    const evaluated = evaluateClaim(snap, {
      keyRegistry: this.#keyRegistry,
      contradictedDigests: this.#contradicted, seq: ctx.seq,
      maxClaimWindow: this.#maxClaimWindow,
      expectedDomain: auth && auth.governanceDomain,
      expectedAuthorizationId: auth && auth.authorizationId,
      expectedActionDigest: actionDigest });
    let assumed = false;
    if (evaluated.correspondenceState === 'SUSPENDED' &&
        governorAssumption && this.governorKeyId) {
      const g = governorAssumption;
      const entry = this.#keyRegistry[this.governorKeyId];
      try {
        if (!entry || g.claimDigest !== evaluated.claimDigest ||
            g.actionDigest !== actionDigest || !g.reasonDigest ||
            !(g.validUntil >= ctx.seq)) throw new Error('assumption');
        W.verifySignedRecord('GovernorAssumptionRecord', g,
          entry.rawPubHex, undefined, this.#keyRegistry);
        assumed = true;
      } catch { assumed = false; }
    }
    if (evaluated.correspondenceState !== 'CORROBORATED' && !assumed)
      return { verdict: 'INVALID', code: 'WAL-ERR-EXP-103',
        correspondenceState: evaluated.correspondenceState,
        claimDigest: evaluated.claimDigest };
    const executor = Object.prototype.hasOwnProperty.call(
      this.#executors, action.type) ? this.#executors[action.type] : null;
    if (typeof executor !== 'function')
      return { ok: false, verdict: 'UNKNOWN', code: 'WAL-ERR-EXP-105' };
    const boundCtx = { ...ctx, basisClaimDigest: evaluated.claimDigest,
      actionDigest };
    const finish = r => { const out = { ...r,
      correspondenceState: assumed ? 'GOVERNOR_ASSUMED'
        : evaluated.correspondenceState,
      basisClaimDigest: evaluated.claimDigest,
      actionDigest, authorizationId: auth.authorizationId };
      if (this.signReceipt && out.ok) {
        try { out.receiptSignature = this.signReceipt(out); }
        catch { out.receiptUnsigned = true; }
      }
      return out; };
    const token = { actionDigest, epoch: this.epoch,
      authorizationId: auth.authorizationId };
    const r = commitProtectedAction({ auth, ctx: boundCtx,
      ledger: this.#ledger,
      execute: () => {
        if (token.epoch !== this.epoch)
          throw Object.assign(new Error('epoch'),
            { verdict: 'FROZEN', code: 'WAL-ERR-EXP-110' });
        note.executionStarted = true;
        return executor(action.params, token);
      } });
    const done = out => {
      if (idemKey && out && out.ok) {
        if (this.receiptCache.size >= 10000)
          this.receiptCache.delete(this.receiptCache.keys().next().value);
        this.receiptCache.set(idemKey, { ...out, epoch: token.epoch });
      }
      return out;
    };
    return (r && typeof r.then === 'function')
      ? r.then(finish).then(done) : done(finish(r));
  }
}
function reconstructClaim(oldClaim, newClaim) {
  if (!oldClaim || !newClaim || newClaim.reconstructsClaimId !== oldClaim.claimId)
    throw unknown('WAL-ERR-EXP-109', 'EXP-09', 'reconstruct');
  return { ...newClaim, correspondenceState: 'RECONSTRUCTED' };
}
function claimView(records) {
  const sorted = [...records].sort((a, b) => a.seq - b.seq);
  return { current: sorted[sorted.length - 1] || null,
    history: sorted };
}
Object.assign(module.exports, { evaluateClaim, ExpressionGate, claimView,
  reconstructClaim, commitProtectedAction });
