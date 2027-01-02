'use strict';
// WAL Protocol Reference Implementation v0.1-draft
// Implements WAL-CANON-1, domain-separated SHA-256 digest,
// Ed25519 signature, record schema validation, and core
// verdict rules from the Protocol Conversion Preparation Package.
// Status: local reference only. SECURITY UNPROVEN.
const crypto = require('node:crypto');

class WalError extends Error {
  constructor(code, verdict, clause, stage) {
    super(`${code} ${verdict} ${clause} ${stage}`);
    this.code = code; this.verdict = verdict;
    this.clause = clause; this.stage = stage;
  }
}
const invalid = (code, clause, stage='validate') =>
  new WalError(code, 'INVALID', clause, stage);
const unknown = (code, clause, stage='validate') =>
  new WalError(code, 'UNKNOWN', clause, stage);

// ---------- WAL-CANON-1 ----------
function canonString(s) {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c >= 0xd800 && c <= 0xdfff)
      throw invalid('WAL-ERR-FMT-001', 'FMT-01', 'canonicalize:surrogate');
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (c === 0x08) out += '\\b';
    else if (c === 0x0c) out += '\\f';
    else if (c === 0x0a) out += '\\n';
    else if (c === 0x0d) out += '\\r';
    else if (c === 0x09) out += '\\t';
    else if (c < 0x20) out += '\\u' + c.toString(16).padStart(4, '0');
    else out += ch;
  }
  return out + '"';
}
function canonicalize(v, depth = 0) {
  if (depth > 64)
    throw invalid('WAL-ERR-FMT-006', 'FMT-06', 'canonicalize:depth');
  if (v === null) return 'null';
  if (v === true) return 'true';
  if (v === false) return 'false';
  if (typeof v === 'number') {
    if (!Number.isInteger(v) || Object.is(v, -0) ||
        Math.abs(v) > 9007199254740991)
      throw invalid('WAL-ERR-FMT-001', 'FMT-01', 'canonicalize');
    return String(v);
  }
  if (typeof v === 'string') return canonString(v);
  if (Array.isArray(v)) {
    if (depth >= 64)
      throw invalid('WAL-ERR-FMT-006', 'FMT-06', 'canonicalize:depth');
    if (v.length > 1024)
      throw invalid('WAL-ERR-FMT-006', 'FMT-06', 'canonicalize');
    const parts = [];
    for (let i = 0; i < v.length; i++) {
      if (!(i in v))
        throw invalid('WAL-ERR-FMT-001', 'FMT-01', 'canonicalize:sparse');
      parts.push(canonicalize(v[i], depth + 1));
    }
    return '[' + parts.join(',') + ']';
  }
  if (typeof v === 'object') {
    if (depth >= 64)
      throw invalid('WAL-ERR-FMT-006', 'FMT-06', 'canonicalize:depth');
    const keys = Object.keys(v).sort((a, b) =>
      Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
    return '{' + keys.map(k => canonString(k) + ':' +
      canonicalize(v[k], depth + 1)).join(',') + '}';
  }
  throw invalid('WAL-ERR-FMT-001', 'FMT-01', 'canonicalize');
}

// Strict JSON parser: duplicate keys, float/exponent/-0/leading-zero
// numbers, and non-canonical escapes are rejected (C4, C5, C10).
function parseStrict(text) {
  if (typeof text !== 'string')
    throw invalid('WAL-ERR-FMT-001', 'FMT-01', 'parse');
  let i = 0; let depth = 0;
  const fail = () => { throw invalid('WAL-ERR-FMT-001', 'FMT-01', 'parse'); };
  function ws() { /* canonical form has no whitespace */ }
  function parseValue() {
    if (++depth > 65) // scalar depth; container cap below
      throw invalid('WAL-ERR-FMT-006', 'FMT-06', 'parse:depth');
    try { return parseValueInner(); } finally { depth--; }
  }
  function parseValueInner() {
    const ch = text[i];
    if (ch === '{') return parseObject();
    if (ch === '[') return parseArray();
    if (ch === '"') return parseString();
    if (text.startsWith('true', i)) { i += 4; return true; }
    if (text.startsWith('false', i)) { i += 5; return false; }
    if (text.startsWith('null', i)) { i += 4; return null; }
    if (ch === '-' || (ch >= '0' && ch <= '9')) return parseNumber();
    fail();
  }
  function parseObject() {
    if (depth > 64)
      throw invalid('WAL-ERR-FMT-006', 'FMT-06', 'parse:depth');
    i++; const obj = {}; const seen = new Set();
    if (text[i] === '}') { i++; return obj; }
    for (;;) {
      if (text[i] !== '"') fail();
      const k = parseString();
      if (seen.has(k)) fail();
      seen.add(k);
      if (text[i] !== ':') fail();
      i++; Object.defineProperty(obj, k, { value: parseValue(),
        enumerable: true, writable: true, configurable: true });
      if (text[i] === ',') { i++; continue; }
      if (text[i] === '}') { i++; return obj; }
      fail();
    }
  }
  function parseArray() {
    if (depth > 64)
      throw invalid('WAL-ERR-FMT-006', 'FMT-06', 'parse:depth');
    i++; const arr = [];
    if (text[i] === ']') { i++; return arr; }
    for (;;) {
      arr.push(parseValue());
      if (arr.length > 1024)
        throw invalid('WAL-ERR-FMT-006', 'FMT-06', 'parse');
      if (text[i] === ',') { i++; continue; }
      if (text[i] === ']') { i++; return arr; }
      fail();
    }
  }
  function parseString() {
    i++; let out = '';
    for (;;) {
      if (i >= text.length) fail();
      const ch = text[i];
      if (ch === '"') { i++; return out; }
      if (ch === '\\') {
        const e = text[i + 1];
        const map = { '"': '"', '\\': '\\', b: '\b', f: '\f',
                      n: '\n', r: '\r', t: '\t' };
        if (e in map) { out += map[e]; i += 2; continue; }
        if (e === 'u') {
          const hex = text.slice(i + 2, i + 6);
          if (!/^[0-9a-f]{4}$/.test(hex)) fail();
          const cp = parseInt(hex, 16);
          if (cp >= 0x20) fail(); // C3: no \u for non-control
          out += String.fromCharCode(cp); i += 6; continue;
        }
        fail();
      }
      if (ch.codePointAt(0) < 0x20) fail();
      out += ch; i++;
    }
  }
  function parseNumber() {
    const start = i;
    if (text[i] === '-') i++;
    if (text[i] === '0') i++;
    else if (text[i] >= '1' && text[i] <= '9')
      while (text[i] >= '0' && text[i] <= '9') i++;
    else fail();
    if (text[i] === '.' || text[i] === 'e' || text[i] === 'E') fail();
    const raw = text.slice(start, i);
    if (raw === '-0' || /^-?0\d/.test(raw)) fail();
    const n = Number(raw);
    if (!Number.isSafeInteger(n)) fail();
    return n;
  }
  const v = parseValue();
  if (i !== text.length) fail();
  if (canonicalize(v) !== text) fail(); // C10 byte equality
  return v;
}

// ---------- Digest & signature ----------
const sha256hex = buf => crypto.createHash('sha256').update(buf).digest('hex');
function digestRecord(domainSeparator, record) {
  const canon = Buffer.from(canonicalize(record), 'utf8');
  return sha256hex(Buffer.concat(
    [Buffer.from(domainSeparator, 'ascii'), Buffer.from([0]), canon]));
}
function historyDigest(prevHex, record) {
  return sha256hex(Buffer.concat(
    [Buffer.from(prevHex, 'hex'),
     Buffer.from(canonicalize(record), 'utf8')]));
}
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
function rawPublicKey(keyObject) {
  const der = keyObject.export({ type: 'spki', format: 'der' });
  return der.subarray(der.length - 32);
}
function keyIdFromRaw(raw) { return sha256hex(raw); }
function publicKeyObject(rawHex) {
  if (!/^[0-9a-f]{64}$/.test(rawHex))
    throw invalid('WAL-ERR-FMT-002', 'FMT-02', 'key');
  return crypto.createPublicKey({ key: Buffer.concat(
    [SPKI_PREFIX, Buffer.from(rawHex, 'hex')]),
    format: 'der', type: 'spki' });
}
function signRecord(domainSeparator, record, privateKey) {
  const msg = Buffer.concat([Buffer.from(domainSeparator, 'ascii'),
    Buffer.from([0]), Buffer.from(canonicalize(record), 'utf8')]);
  return crypto.sign(null, msg, privateKey).toString('hex');
}
// Ed25519 point validation: canonical y (< p), on-curve x recovery,
// and prime-order subgroup membership ([l]P == identity, P != identity).
// This rejects small-order and mixed-order (torsion-component) points
// mathematically instead of relying on a blacklist of encodings.
const ED_P = (1n << 255n) - 19n;
const ED_D = (() => { // -121665/121666 mod p
  const inv = modPow(121666n, ED_P - 2n, ED_P);
  return (ED_P - (121665n * inv) % ED_P) % ED_P;
})();
function modPow(b, e, m) {
  let r = 1n; b %= m;
  while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; }
  return r;
}
const ED_L = (1n << 252n) +
  27742317777372353535851937790883648493n;
function decodePoint(hex) {
  if (!/^[0-9a-f]{64}$/.test(hex || '')) return null;
  const bytes = Buffer.from(hex, 'hex');
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
  const sign = Number(y >> 255n); y &= (1n << 255n) - 1n;
  if (y >= ED_P) return null; // non-canonical y
  const yy = (y * y) % ED_P;
  const u = (yy + ED_P - 1n) % ED_P;
  const v = (ED_D * yy + 1n) % ED_P;
  let x = (u * modPow(v, ED_P - 2n, ED_P)) % ED_P;
  x = modPow(x, (ED_P + 3n) / 8n, ED_P);
  const check = (v * x * x) % ED_P;
  if (check !== u) {
    const I = modPow(2n, (ED_P - 1n) / 4n, ED_P);
    x = (x * I) % ED_P;
    if ((v * x * x) % ED_P !== u) return null; // not on curve
  }
  if (x === 0n && sign === 1) return null;
  if (Number(x & 1n) !== sign) x = ED_P - x;
  return { x, y };
}
// Extended coordinates (X, Y, Z, T), a = -1 twisted Edwards.
function toExt(P) { return { X: P.x, Y: P.y, Z: 1n, T: (P.x * P.y) % ED_P }; }
function extAdd(P, Q) {
  const A = ((P.Y - P.X + ED_P) * (Q.Y - Q.X + ED_P)) % ED_P;
  const B = ((P.Y + P.X) * (Q.Y + Q.X)) % ED_P;
  const C = (2n * ED_D * P.T * Q.T) % ED_P;
  const D = (2n * P.Z * Q.Z) % ED_P;
  const E = (B - A + ED_P) % ED_P, F = (D - C + ED_P) % ED_P;
  const G = (D + C) % ED_P, H = (B + A) % ED_P;
  return { X: (E * F) % ED_P, Y: (G * H) % ED_P,
           Z: (F * G) % ED_P, T: (E * H) % ED_P };
}
function isPrimeOrderPoint(hex) {
  const P = decodePoint(hex);
  if (!P) return false;
  if (P.x === 0n && P.y === 1n) return false; // identity
  let R = { X: 0n, Y: 1n, Z: 1n, T: 0n };
  let Q = toExt(P); let e = ED_L;
  while (e > 0n) {
    if (e & 1n) R = extAdd(R, Q);
    Q = extAdd(Q, Q); e >>= 1n;
  }
  // [l]P == identity  <=>  X == 0 and Y == Z
  return R.X === 0n && R.Y === R.Z;
}
function verifyRecord(domainSeparator, record, signatureHex, rawPubHex) {
  if (!isPrimeOrderPoint((rawPubHex || '').toLowerCase()))
    throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'signature:pubkey-point');
  if (!/^[0-9a-f]{128}$/.test(signatureHex || ''))
    throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'signature');
  if (!isPrimeOrderPoint(signatureHex.slice(0, 64)))
    throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'signature:r-point');
  const sBytes = Buffer.from(signatureHex.slice(64), 'hex');
  let sVal = 0n;
  for (let i = 31; i >= 0; i--) sVal = (sVal << 8n) | BigInt(sBytes[i]);
  if (sVal >= ED_L)
    throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'signature:non-canonical-s');
  const msg = Buffer.concat([Buffer.from(domainSeparator, 'ascii'),
    Buffer.from([0]), Buffer.from(canonicalize(record), 'utf8')]);
  const ok = crypto.verify(null, msg, publicKeyObject(rawPubHex),
    Buffer.from(signatureHex, 'hex'));
  if (!ok) throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'signature');
  return true;
}

// ---------- Schema validation ----------
const RE = {
  ID: /^[a-z0-9][a-z0-9-]{0,127}$/,
  DG: /^[0-9a-f]{64}$/, PK: /^[0-9a-f]{64}$/,
  SG: /^[0-9a-f]{128}$/, NC: /^[0-9a-f]{64}$/,
  VS: /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/,
  TS: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
};
const ENUMS = {
  keyPurpose: ['GOVERNANCE','WITNESS','EXTRACTION','VERIFICATION'],
  purpose: ['GOVERNANCE_CHANGE','SPEC_CHANGE','KEY_ROTATION',
    'REVOCATION','FREEZE','UNFREEZE','RECOVERY',
    'WITNESS_COMMITMENT','EXECUTION'],
  scope: ['MODIFY_SPEC','APPROVE_VERIFIER','MIGRATE_ROOT',
    'ROTATE_KEY','START_RECOVERY','UNFREEZE','DELEGATE','EXECUTE','RECORD','SEND_MESSAGE'],
  revocationStatus: ['ACTIVE','SUSPENDED','REVOKED','EXPIRED',
    'TERMINATED','UNKNOWN'],
  freezeStatus: ['NOT_FROZEN','FROZEN'],
  changeClassification: ['RESTRICTIVE','CLARIFICATION','RELAXATION',
    'REMOVAL','SEMANTIC_REINTERPRETATION'],
  completenessStatus: ['COMPLETE','PARTIAL','UNKNOWN'],
  eventType: ['COMMIT_ACCEPTED','COMMIT_REJECTED','UNKNOWN',
    'FORK_DETECTED','FROZEN','RECOVERY_ATTEMPT',
    'AUTHORITY_MIGRATION','VERIFIER_CHANGE'],
  verdict: ['VALID','INVALID','UNKNOWN','CONFLICT','FROZEN'],
};
// field spec: [type, required, enumName?]
const SCHEMAS = {
  GenesisTrustAnchor: { domain: 'WAL-GENESIS-ANCHOR', fields: {
    genesisId:['ID',1], governanceDomain:['ID',1],
    humanAuthorityDeclaration:['STR',1], identityBindingEvidence:['ARDG',1],
    publicKey:['PK',1], keyPurpose:['EN',1,'keyPurpose'],
    authorityScope:['ARSCOPE',1], initialSpecificationDigest:['DG',1],
    bootstrapProtocolVersion:['VS',1], externalEvidenceRefs:['ARDG',1],
    creationRecord:['DG',1], confirmationEvidence:['ARDG',1],
    signature:['SG',1] } },
  GovernanceAuthorizationRecord: { domain: 'WAL-GOV-AUTHORIZATION', fields: {
    authorizationId:['ID',1], governanceDomain:['ID',1], subjectId:['ID',1],
    issuerId:['ID',1], rootAnchorRef:['DG',1], authorityScope:['ARSCOPE',1],
    purpose:['EN',1,'purpose'], constraints:['ARSCOPE',1],
    validFrom:['SQ',1], validUntil:['SQ',1], governanceEpoch:['EP',1],
    policyDigest:['DG',1], dependencyDigest:['DG',1],
    revocationStatus:['EN',1,'revocationStatus'],
    authorizationEvidence:['ARDG',1], actionDigest:['DG',0], issuerKeyId:['DG',1],
    signature:['SG',1] } },
  GovernanceDelegationRecord: { domain: 'WAL-GOV-DELEGATION', fields: {
    delegationId:['ID',1], parentAuthorizationId:['ID',1],
    parentAuthorizationDigest:['DG',1], childAuthorizationId:['ID',1],
    delegatorId:['ID',1], delegateeId:['ID',1], governanceDomain:['ID',1],
    delegatedScope:['ARSCOPE',1], delegatedPurpose:['EN',1,'purpose'],
    validFrom:['SQ',1], validUntil:['SQ',1], delegationDepth:['SQ',1],
    parentEpoch:['EP',1], delegationConstraints:['ARSCOPE',1],
    revocationReference:['DG',1], issuerKeyId:['DG',1],
    signature:['SG',1] } },
  WitnessSignedRecord: { domain: 'WAL-WITNESS-COMMITMENT', fields: {
    domainSeparator:['FIXED',1], protocolVersion:['VS',1],
    schemaVersion:['VS',1], purpose:['EN',1,'purpose'],
    governanceDomain:['ID',1], witnessIdentity:['ID',1],
    witnessKeyId:['DG',1], witnessEpoch:['EP',1], monotonicSeq:['SQ',1],
    previousStateDigest:['DG',1], aggregateStateDigest:['DG',1],
    dependencyManifestDigest:['DG',1], observationId:['ID',1],
    observationDigest:['DG',1], authorizationReference:['DG',1],
    commitmentTimestamp:['TS',1], signature:['SG',1] } },
  ObservationManifest: { domain: 'WAL-OBSERVATION', fields: {
    observationId:['ID',1], governanceDomain:['ID',1],
    authorityIdentity:['ID',1], authorityEpoch:['EP',1],
    snapshotSequence:['SQ',1], snapshotVersion:['VS',1],
    schemaVersion:['VS',1], protocolVersion:['VS',1],
    dependencyManifestDigest:['DG',1], extractionStartBoundary:['SQ',1],
    extractionEndBoundary:['SQ',1],
    completenessStatus:['EN',1,'completenessStatus'],
    extractionResultDigest:['DG',1], extractorIdentity:['ID',1],
    extractorKeyId:['DG',1], signature:['SG',1] } },
  SpecificationChangeRecord: { domain: 'WAL-SPEC-CHANGE', fields: {
    changeId:['ID',1], previousSpecDigest:['DG',1], newSpecDigest:['DG',1],
    previousVersion:['VS',1], newVersion:['VS',1],
    changeClassification:['EN',1,'changeClassification'],
    changedInvariants:['ARID',1], removedRules:['ARID',1],
    relaxedConditions:['ARID',1], semanticImpact:['STR',1],
    dependencyChanges:['ARDG',1], governanceAuthorization:['DG',1],
    activationSequence:['SQ',1], issuerKeyId:['DG',1],
    signature:['SG',1] } },
  FreshnessChallenge: { domain: 'WAL-FRESHNESS-CHALLENGE', fields: {
    challengeId:['ID',1], verifierIdentity:['ID',1],
    governanceDomain:['ID',1], witnessIdentity:['ID',1],
    expectedEpoch:['EP',1], expectedSequence:['SQ',1],
    randomNonce:['NC',1], issuedAt:['TS',1], expiryPolicy:['EN',1,'purpose'],
    issuerKeyId:['DG',1], signature:['SG',1] } },
  FreshnessResponse: { domain: 'WAL-FRESHNESS-RESPONSE', fields: {
    challengeId:['ID',1], randomNonce:['NC',1], governanceDomain:['ID',1],
    witnessIdentity:['ID',1], witnessEpoch:['EP',1], monotonicSeq:['SQ',1],
    stateDigest:['DG',1], keyStatusDigest:['DG',1],
    runtimeIntegrityDigest:['DG',1], trustedTimeEvidence:['DG',1],
    witnessKeyId:['DG',1], signature:['SG',1] } },
};
function checkField(name, spec, v, domain) {
  const [type, , enumName] = spec;
  const bad = () => { throw invalid('WAL-ERR-FMT-002', 'FMT-02', 'schema:' + name); };
  if (type.endsWith('?')) {
    if (v === null) return;
    return checkField(name, [type.slice(0, -1), spec[1], enumName], v, domain);
  }
  switch (type) {
    case 'ID': if (typeof v !== 'string' || !RE.ID.test(v)) bad(); break;
    case 'DG': case 'PK': case 'NC':
      if (typeof v !== 'string' || !RE.DG.test(v)) bad(); break;
    case 'SG': if (typeof v !== 'string' || !RE.SG.test(v)) bad(); break;
    case 'VS': if (typeof v !== 'string' || !RE.VS.test(v)) bad(); break;
    case 'TS': if (typeof v !== 'string' || !RE.TS.test(v)) bad(); break;
    case 'SQ': case 'EP':
      if (!Number.isSafeInteger(v) || v < 1) bad(); break;
    case 'STR':
      if (typeof v !== 'string' || v.length < 1 || v.length > 4096) bad(); break;
    case 'FIXED': if (v !== domain) bad(); break;
    case 'EN':
      if (!ENUMS[enumName].includes(v))
        throw invalid('WAL-ERR-FMT-003', 'FMT-03', 'schema:' + name);
      break;
    case 'ARDG':
      if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !RE.DG.test(x))) bad(); break;
    case 'ARID':
      if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !RE.ID.test(x))) bad(); break;
    case 'ARSCOPE': {
      if (!Array.isArray(v) || v.some(x => !ENUMS.scope.includes(x))) bad();
      const sorted = [...new Set(v)].sort((a, b) =>
        Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
      if (JSON.stringify(sorted) !== JSON.stringify(v))
        throw invalid('WAL-ERR-FMT-001', 'FMT-01', 'schema:' + name);
      break;
    }
    default: bad();
  }
}
function validateRecord(type, record) {
  const schema = SCHEMAS[type];
  if (!schema) throw invalid('WAL-ERR-FMT-003', 'FMT-03', 'schema:type');
  if (!record || typeof record !== 'object' || Array.isArray(record))
    throw invalid('WAL-ERR-FMT-002', 'FMT-02', 'schema');
  for (const k of Object.keys(record))
    if (!Object.prototype.hasOwnProperty.call(schema.fields, k))
      throw invalid('WAL-ERR-FMT-001', 'FMT-01', 'schema:unknown:' + k);
  for (const [k, spec] of Object.entries(schema.fields)) {
    if (!Object.prototype.hasOwnProperty.call(record, k)) {
      if (spec[1]) throw invalid('WAL-ERR-FMT-002', 'FMT-02', 'schema:' + k);
      continue;
    }
    checkField(k, spec, record[k], schema.domain);
  }
  canonicalize(record); // C1-C10 on values
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED', domain: schema.domain };
}
function unsignedPart(record) {
  const { signature, ...rest } = record; return rest;
}
const RECORD_KEY_PURPOSE = {
  GenesisTrustAnchor: 'GOVERNANCE',
  GovernanceAuthorityRecord: 'GOVERNANCE',
  GovernanceAuthorizationRecord: 'GOVERNANCE',
  GovernanceAuthorizationRecord: 'GOVERNANCE',
  GovernanceDelegationRecord: 'GOVERNANCE',
  GovernanceAuthorizationConsumption: 'GOVERNANCE',
  GovernanceStateHead: 'GOVERNANCE',
  SpecificationChangeRecord: 'GOVERNANCE',
  ObservationManifest: 'EXTRACTION',
  WitnessSignedRecord: 'WITNESS',
  FreshnessChallenge: 'VERIFICATION',
  FreshnessResponse: 'WITNESS',
  AuditEvent: 'VERIFICATION',
  GovernorAssumptionRecord: 'GOVERNANCE',
};
const RECORD_KEY_FIELD = {
  GenesisTrustAnchor: 'publicKey',
  GovernanceAuthorityRecord: 'issuerKeyId',
  GovernanceAuthorizationRecord: 'issuerKeyId',
  GovernanceDelegationRecord: 'issuerKeyId',
  GovernanceAuthorizationConsumption: 'issuerKeyId',
  GovernanceStateHead: 'issuerKeyId',
  SpecificationChangeRecord: 'issuerKeyId',
  ObservationManifest: 'extractorKeyId',
  WitnessSignedRecord: 'witnessKeyId',
  FreshnessResponse: 'witnessKeyId',
  AuditEvent: 'issuerKeyId',
  GovernorAssumptionRecord: 'issuerKeyId',
};
// Production mode requires a key registry binding keyId -> purpose +
// raw public key. Omitting it is UNKNOWN, never a silent downgrade.
// opts.allowUnregisteredKey is an explicit test/reference mode only.
function verifySignedRecord(type, record, rawPubHex, expectedKeyId,
                            keyRegistry, opts = {}) {
  const { domain } = validateRecord(type, record);
  const keyField = RECORD_KEY_FIELD[type];
  if (!keyField || !(keyField in record))
    throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'keyId:field');
  const keyId = keyField === 'publicKey'
    ? keyIdFromRaw(Buffer.from(record.publicKey, 'hex'))
    : record[keyField];
  if (keyField === 'publicKey' && record.publicKey !== rawPubHex)
    throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'keyId');
  if (!keyRegistry && opts.allowUnregisteredKey !== true)
    throw unknown('WAL-ERR-KEY-104', 'WIT-SIG-04', 'key-registry:required');
  if (keyRegistry) {
    const entry = keyRegistry[keyId];
    if (!entry)
      throw unknown('WAL-ERR-KEY-104', 'WIT-SIG-04', 'key-registry');
    if (entry.purpose !== RECORD_KEY_PURPOSE[type])
      throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'keyPurpose');
    if (entry.rawPubHex && entry.rawPubHex !== rawPubHex)
      throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'keyId');
  }
  if (expectedKeyId && keyId !== expectedKeyId)
    throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'keyId');
  if (keyIdFromRaw(Buffer.from(rawPubHex, 'hex')) !== keyId)
    throw invalid('WAL-ERR-FMT-005', 'FMT-05', 'keyId');
  verifyRecord(domain, unsignedPart(record), record.signature, rawPubHex);
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
}

// ---------- Core verdict rules ----------
const subset = (a, b) => a.every(x => b.includes(x));

function validateDelegation(parent, child) {
  // parent: {scope, purpose, domain, validFrom, validUntil, epoch, status}
  // child: GovernanceDelegationRecord-like + purpose
  if (!parent || parent.status === undefined || parent.status === null ||
      !parent.domain || typeof parent.domain !== 'string' || !parent.purpose || typeof parent.purpose !== 'string' ||
      !Number.isSafeInteger(parent.epoch) ||
      typeof child.governanceDomain !== 'string' ||
      typeof child.delegatedPurpose !== 'string' ||
      !Number.isSafeInteger(child.parentEpoch) ||
      !Number.isSafeInteger(parent.validFrom) ||
      !Number.isSafeInteger(parent.validUntil) ||
      !Number.isSafeInteger(child.validFrom) ||
      !Number.isSafeInteger(child.validUntil))
    throw unknown('WAL-ERR-DEL-111', 'DEL-10', 'delegation');
  if (parent.status === 'REVOKED')
    throw invalid('WAL-ERR-CON-106', 'CON-06', 'delegation');
  if (parent.status !== 'ACTIVE')
    throw unknown('WAL-ERR-DEL-111', 'DEL-10', 'delegation:parent-status');
  if (child.governanceDomain !== parent.domain)
    throw invalid('WAL-ERR-DEL-105', 'DEL-04', 'delegation');
  if (child.parentEpoch !== parent.epoch)
    throw invalid('WAL-ERR-DEL-114', 'DEL-13', 'delegation');
  if (!Array.isArray(child.delegatedScope) ||
      child.delegatedScope.some(x => !ENUMS.scope.includes(x)))
    throw unknown('WAL-ERR-DEL-101', 'DEL-01', 'delegation');
  if (!Array.isArray(child.delegatedScope) ||
      child.delegatedScope.length === 0 ||
      child.delegatedScope.some((x) => typeof x !== 'string'))
    throw unknown('WAL-ERR-DEL-101', 'DEL-01', 'delegation');
  if (!Array.isArray(parent.scope) ||
      parent.scope.some((x) => typeof x !== 'string'))
    throw unknown('WAL-ERR-DEL-101', 'DEL-01', 'delegation');
  if (!subset(child.delegatedScope, parent.scope))
    throw invalid('WAL-ERR-DEL-102', 'DEL-01', 'delegation');
  if (child.delegatedPurpose !== parent.purpose)
    throw invalid('WAL-ERR-DEL-103', 'DEL-02', 'delegation');
  if (child.validFrom < parent.validFrom ||
      child.validUntil > parent.validUntil)
    throw invalid('WAL-ERR-DEL-104', 'DEL-03', 'delegation');
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
}
function checkDelegationGraph(edges) {
  // edges: [[from,to],...]; cycle -> INVALID (DEL-06)
  const adj = new Map();
  for (const [a, b] of edges) {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push(b);
  }
  const state = new Map();
  const visit = n => {
    if (state.get(n) === 1)
      throw invalid('WAL-ERR-DEL-107', 'DEL-06', 'delegation-graph');
    if (state.get(n) === 2) return;
    state.set(n, 1);
    for (const m of adj.get(n) || []) visit(m);
    state.set(n, 2);
  };
  for (const n of adj.keys()) visit(n);
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
}
function validateCurrentAuthorization(auth, ctx) {
  // ctx: {subjectId, scope, purpose, domain, epoch, seq,
  //       revocationKnown, dependenciesValid, consumed}
  if (!auth || !auth.subjectId || typeof auth.subjectId !== 'string' ||
      !auth.governanceDomain || typeof auth.governanceDomain !== 'string' ||
      !auth.purpose || typeof auth.purpose !== 'string' ||
      !Number.isSafeInteger(auth.governanceEpoch) ||
      typeof ctx.subjectId !== 'string' || typeof ctx.domain !== 'string' ||
      typeof ctx.purpose !== 'string' || !Number.isSafeInteger(ctx.epoch))
    throw unknown('WAL-ERR-GOV-115', 'GOV-15', 'authorization');
  if (auth.revocationStatus !== 'ACTIVE')
    throw invalid('WAL-ERR-GOV-113', 'GOV-13', 'authorization');
  if (ctx.revocationKnown !== true || ctx.dependenciesValid === undefined ||
      !Number.isSafeInteger(ctx.seq) ||
      !Number.isSafeInteger(auth.validFrom) ||
      !Number.isSafeInteger(auth.validUntil))
    throw unknown('WAL-ERR-GOV-115', 'GOV-15', 'authorization');
  if (ctx.consumed)
    throw invalid('WAL-ERR-GOV-117', 'GOV-17', 'authorization');
  if (auth.subjectId !== ctx.subjectId ||
      auth.governanceDomain !== ctx.domain ||
      auth.purpose !== ctx.purpose ||
      auth.governanceEpoch !== ctx.epoch ||
      ctx.seq < auth.validFrom || ctx.seq > auth.validUntil ||
      !Array.isArray(ctx.scope) || ctx.scope.length === 0 ||
      ctx.scope.some((x) => typeof x !== 'string') ||
      Object.keys(ctx.scope).length !== ctx.scope.length ||
      !Array.isArray(auth.authorityScope) ||
      auth.authorityScope.some((x) => typeof x !== 'string') ||
      !subset(ctx.scope, auth.authorityScope))
    throw invalid('WAL-ERR-GOV-116', 'GOV-16', 'authorization');
  if (ctx.dependenciesValid !== true)
    throw unknown('WAL-ERR-GOV-115', 'GOV-15', 'authorization');
  // Action binding (DeepSeek blind review, 2027-01-02): when the
  // authorization carries an actionDigest, the action being executed
  // must present the same digest. No digest presented = no binding.
  if (auth.actionDigest && ctx.actionDigest !== auth.actionDigest)
    throw invalid('WAL-ERR-GOV-120', 'GOV-16', 'authorization:actionDigest');
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
}
function validateWitnessAdvance(prev, next, ctx) {
  // ctx: {domain, purpose, epoch, keyStatus, observationComplete}
  validateRecord('WitnessSignedRecord', next); // schema + field types
  if (next.governanceDomain !== ctx.domain ||
      next.purpose !== ctx.purpose)
    throw invalid('WAL-ERR-KEY-103', 'WIT-SIG-03', 'witness');
  if (next.witnessEpoch !== ctx.epoch)
    throw invalid('WAL-ERR-KEY-103', 'WIT-SIG-03', 'witness');
  if (ctx.keyStatus === undefined || ctx.keyStatus === null)
    throw unknown('WAL-ERR-KEY-113', 'KEY-07', 'witness');
  if (ctx.keyStatus === 'REVOKED' || ctx.keyStatus === 'RETIRED')
    throw invalid('WAL-ERR-KEY-105', 'WIT-SIG-05', 'witness');
  if (ctx.keyStatus !== 'ACTIVE')
    throw new WalError('WAL-ERR-KEY-108', 'FROZEN', 'KEY-02', 'witness');
  if (ctx.observationComplete !== true)
    throw unknown('WAL-ERR-WIT-108', 'WIT-08', 'witness');
  if (prev) {
    if (next.monotonicSeq === prev.monotonicSeq &&
        next.aggregateStateDigest !== prev.aggregateStateDigest)
      throw new WalError('WAL-ERR-CON-101', 'CONFLICT', 'CON-01', 'witness');
    if (next.monotonicSeq !== prev.monotonicSeq + 1)
      throw invalid('WAL-ERR-KEY-103', 'WIT-SIG-03', 'witness');
    if (next.previousStateDigest !== prev.aggregateStateDigest)
      throw invalid('WAL-ERR-FMT-004', 'FMT-04', 'witness');
  }
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
}
class ChallengeStore {
  constructor() { this.consumed = new Set(); this.known = true; }
  consume(challenge, response, ctx) {
    if (!this.known)
      throw unknown('WAL-ERR-FRS-108', 'FRS-08', 'freshness');
    if (this.consumed.has(challenge.challengeId))
      throw invalid('WAL-ERR-FRS-104', 'FRS-04', 'freshness');
    if (response.challengeId !== challenge.challengeId ||
        response.randomNonce !== challenge.randomNonce ||
        response.governanceDomain !== challenge.governanceDomain ||
        response.witnessIdentity !== challenge.witnessIdentity ||
        response.witnessEpoch !== challenge.expectedEpoch)
      throw invalid('WAL-ERR-FRS-105', 'FRS-05', 'freshness');
    if (ctx.expired)
      throw invalid('WAL-ERR-FRS-106', 'FRS-06', 'freshness');
    if (ctx.sequenceValid !== true || ctx.timeValid !== true ||
        ctx.anchorCurrent !== true)
      throw unknown('WAL-ERR-FRS-108', 'FRS-08', 'freshness');
    this.consumed.add(challenge.challengeId);
    return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
  }
}
function validateSpecChange(change, ctx) {
  // ctx: {authorized, impactKnown}
  if (change.changeClassification === 'RELAXATION' &&
      change.relaxedConditions.length === 0)
    throw invalid('WAL-ERR-SPC-103', 'SPC-03', 'spec');
  if (change.removedRules.length > 0 &&
      change.changeClassification !== 'REMOVAL' &&
      change.changeClassification !== 'RELAXATION')
    throw invalid('WAL-ERR-SPC-104', 'SPC-04', 'spec');
  if ((change.changeClassification === 'SEMANTIC_REINTERPRETATION' ||
       change.changeClassification === 'REMOVAL' ||
       change.changeClassification === 'RELAXATION') &&
      ctx.higherReview !== true)
    throw invalid('WAL-ERR-SPC-103', 'SPC-03', 'spec:higher-review');
  if (ctx.impactKnown !== true)
    throw unknown('WAL-ERR-SPC-108', 'SPC-08', 'spec');
  if (ctx.authorized !== true)
    throw invalid('WAL-ERR-SPC-102', 'SPC-02', 'spec');
  return { verdict: 'VALID', meaning: 'SELF_CONSISTENT_ONLY', trustSource: 'CALLER_SUPPLIED' };
}
function verifierConflict(results) {
  const set = new Set(results);
  if (set.size > 1)
    throw new WalError('WAL-ERR-VER-105', 'CONFLICT', 'VER-05', 'verifier');
  return { verdict: results[0] || 'UNKNOWN' };
}

module.exports = {
  WalError, canonicalize, parseStrict, digestRecord, historyDigest,
  sha256hex, rawPublicKey, keyIdFromRaw, signRecord, verifyRecord,
  validateRecord, verifySignedRecord, unsignedPart,
  validateDelegation, checkDelegationGraph,
  validateCurrentAuthorization, validateWitnessAdvance,
  ChallengeStore, validateSpecChange, verifierConflict,
  SCHEMAS, ENUMS,
};
