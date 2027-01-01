#!/usr/bin/env python3
"""Independent second implementation (Python, stdlib only).

Written from the Protocol Conversion Preparation Package spec,
not ported line-by-line from the JS reference. Covers
WAL-CANON-1 canonicalization, domain-separated SHA-256 digest,
Ed25519 verification (pure Python, RFC 8032), and core verdict
rules for cross-implementation comparison.
Status: local only. SECURITY UNPROVEN.
"""
import hashlib
import json
import sys

# ---------- WAL-CANON-1 ----------
def canon(v, _depth=0):
    if _depth > 64:
        raise ValueError("WAL-ERR-FMT-006")
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, int):
        if abs(v) > 9007199254740991:
            raise ValueError("WAL-ERR-FMT-001")
        return str(v)
    if isinstance(v, float):
        raise ValueError("WAL-ERR-FMT-001")
    if isinstance(v, str):
        out = '"'
        for ch in v:
            c = ord(ch)
            if 0xD800 <= c <= 0xDFFF:
                raise ValueError("WAL-ERR-FMT-001")
            if ch == '"':
                out += '\\"'
            elif ch == "\\":
                out += "\\\\"
            elif c == 8:
                out += "\\b"
            elif c == 12:
                out += "\\f"
            elif c == 10:
                out += "\\n"
            elif c == 13:
                out += "\\r"
            elif c == 9:
                out += "\\t"
            elif c < 0x20:
                out += "\\u%04x" % c
            else:
                out += ch
        return out + '"'
    if isinstance(v, list):
        if _depth >= 64:
            raise ValueError("WAL-ERR-FMT-006")
        if len(v) > 1024:
            raise ValueError("WAL-ERR-FMT-006")
        return "[" + ",".join(canon(x, _depth + 1) for x in v) + "]"
    if isinstance(v, dict):
        if _depth >= 64:
            raise ValueError("WAL-ERR-FMT-006")
        keys = sorted(v.keys(), key=lambda k: k.encode("utf-8"))
        return "{" + ",".join(canon(k, _depth + 1) + ":" + canon(v[k], _depth + 1)
                              for k in keys) + "}"
    raise ValueError("WAL-ERR-FMT-001")

def digest_record(domain, record):
    msg = domain.encode("ascii") + b"\x00" + canon(record).encode("utf-8")
    return hashlib.sha256(msg).hexdigest()

# ---------- Ed25519 verify (pure Python, RFC 8032) ----------
_b = 256
_q = 2**255 - 19
_l = 2**252 + 27742317777372353535851937790883648493
def _H(m):
    return hashlib.sha512(m).digest()
def _expmod(b, e, m):
    return pow(b, e, m)
def _inv(x):
    return pow(x, _q - 2, _q)
_d = -121665 * _inv(121666) % _q
_I = pow(2, (_q - 1) // 4, _q)
def _xrecover(y):
    xx = (y * y - 1) * _inv(_d * y * y + 1)
    x = pow(xx, (_q + 3) // 8, _q)
    if (x * x - xx) % _q != 0:
        x = (x * _I) % _q
    if x % 2 != 0:
        x = _q - x
    return x
_By = 4 * _inv(5) % _q
_Bx = _xrecover(_By)
_B = [_Bx % _q, _By % _q]
def _edwards(P, Q):
    x1, y1 = P
    x2, y2 = Q
    denom = _inv(1 + _d * x1 * x2 * y1 * y2)
    x3 = (x1 * y2 + x2 * y1) * denom % _q
    denom2 = _inv(1 - _d * x1 * x2 * y1 * y2)
    y3 = (y1 * y2 + x1 * x2) * denom2 % _q
    return [x3, y3]
def _scalarmult(P, e):
    if e == 0:
        return [0, 1]
    Q = _scalarmult(P, e // 2)
    Q = _edwards(Q, Q)
    if e & 1:
        Q = _edwards(Q, P)
    return Q
def _decodeint(s):
    return int.from_bytes(s, "little")
def _decodepoint(s):
    y = _decodeint(s) & ((1 << 255) - 1)
    sign = (s[31] >> 7) & 1
    x = _xrecover(y)
    if x == 0 and sign == 1:
        return None  # invalid encoding: x=0 with sign bit set
    if x & 1 != sign:
        x = _q - x
    return [x, y]
_SMALL_ORDER = {
    "00" * 32, "01" + "00" * 31,
    "ec" + "ff" * 30 + "7f", "ed" + "ff" * 30 + "7f",
    "ee" + "ff" * 30 + "7f",
}
def parse_strict(text):
    # strict JSON: duplicate keys, floats, non-canonical escapes
    # and non-canonical byte form are rejected (FMT-01)
    def no_dupes(pairs):
        obj = {}
        for k, v in pairs:
            if k in obj:
                raise ValueError("WAL-ERR-FMT-001")
            obj[k] = v
        return obj
    def no_float(x):
        raise ValueError("WAL-ERR-FMT-001")
    depth = 0; in_str = False; esc = False
    for ch in text:
        if in_str:
            if esc: esc = False
            elif ch == "\\": esc = True
            elif ch == '"': in_str = False
        elif ch == '"': in_str = True
        elif ch in "[{":
            depth += 1
            if depth > 64:
                raise ValueError("WAL-ERR-FMT-006")
        elif ch in "]}": depth -= 1
    try:
        v = json.loads(text, object_pairs_hook=no_dupes,
                       parse_float=no_float, parse_constant=no_float)
    except ValueError as e:
        if str(e).startswith("WAL-ERR-"):
            raise
        raise ValueError("WAL-ERR-FMT-001")
    if canon(v) != text:
        raise ValueError("WAL-ERR-FMT-001")
    return v

def _prime_order_point(raw):
    # canonical y, on-curve, [l]P == identity, P != identity:
    # rejects small-order and mixed-order points mathematically.
    y = _decodeint(raw) & ((1 << 255) - 1)
    if y >= _q:
        return None
    P = _decodepoint(raw)
    if P is None:
        return None
    # on-curve check: -x^2 + y^2 == 1 + d x^2 y^2 (mod q)
    x, yy = P
    if (-x * x + yy * yy - 1 - _d * x * x * yy * yy) % _q != 0:
        return None
    if P == [0, 1]:
        return None
    if _scalarmult(P, _l) != [0, 1]:
        return None
    return P

def ed25519_verify(sig_hex, msg, pub_hex):
    import re
    if not re.fullmatch(r"[0-9a-f]{128}", sig_hex or ""):
        return False
    if not re.fullmatch(r"[0-9a-f]{64}", pub_hex or ""):
        return False
    sig = bytes.fromhex(sig_hex)
    pub = bytes.fromhex(pub_hex)
    if len(sig) != 64 or len(pub) != 32:
        return False
    R = _prime_order_point(sig[:32])
    A = _prime_order_point(pub)
    if R is None or A is None:
        return False
    S = _decodeint(sig[32:])
    if S >= _l:
        return False
    h = _decodeint(_H(sig[:32] + pub + msg))
    # [S]B == R + [h]A
    return _scalarmult(_B, S) == _edwards(R, _scalarmult(A, h))

def verify_signed(domain, record, signature_hex, pub_hex):
    unsigned = {k: v for k, v in record.items() if k != "signature"}
    msg = (domain.encode("ascii") + b"\x00"
           + canon(unsigned).encode("utf-8"))
    return ed25519_verify(signature_hex, msg, pub_hex)

# ---------- core verdict rules (independent restatement) ----------
_SCOPES = {"MODIFY_SPEC", "APPROVE_VERIFIER", "MIGRATE_ROOT",
           "ROTATE_KEY", "START_RECOVERY", "UNFREEZE", "DELEGATE",
           "EXECUTE"}
def delegation_verdict(parent, child):
    if parent.get("status") is None:  # covers missing and null
        return ("UNKNOWN", "WAL-ERR-DEL-111")
    if parent.get("status") != "ACTIVE":
        if parent.get("status") == "REVOKED":
            return ("INVALID", "WAL-ERR-CON-106")
        return ("UNKNOWN", "WAL-ERR-DEL-111")
    for rec, fields in ((parent, ("domain", "purpose")),
                        (child, ("governanceDomain", "delegatedPurpose"))):
        for f in fields:
            if not isinstance(rec.get(f), str) or not rec[f]:
                return ("UNKNOWN", "WAL-ERR-DEL-111")
    for rec, f in ((parent, "epoch"), (child, "parentEpoch")):
        if not isinstance(rec.get(f), int) or isinstance(rec.get(f), bool):
            return ("UNKNOWN", "WAL-ERR-DEL-111")
    for rec in (parent, child):
        for f in ("validFrom", "validUntil"):
            if not isinstance(rec.get(f), int) or isinstance(rec.get(f), bool) \
                    or abs(rec[f]) > 9007199254740991:
                return ("UNKNOWN", "WAL-ERR-DEL-111")
    if not isinstance(child.get("delegatedScope"), list) or \
            not isinstance(parent.get("scope"), list):
        return ("UNKNOWN", "WAL-ERR-DEL-101")
    if not child["delegatedScope"] or \
            any(not isinstance(x, str) for x in child["delegatedScope"]) or \
            any(not isinstance(x, str) for x in parent["scope"]):
        return ("UNKNOWN", "WAL-ERR-DEL-101")
    if any(x not in _SCOPES for x in child["delegatedScope"]):
        return ("UNKNOWN", "WAL-ERR-DEL-101")
    if parent.get("status") == "REVOKED":
        return ("INVALID", "WAL-ERR-CON-106")
    if child["governanceDomain"] != parent["domain"]:
        return ("INVALID", "WAL-ERR-DEL-105")
    if child["parentEpoch"] != parent["epoch"]:
        return ("INVALID", "WAL-ERR-DEL-114")
    if not set(child["delegatedScope"]) <= set(parent["scope"]):
        return ("INVALID", "WAL-ERR-DEL-102")
    if child["delegatedPurpose"] != parent["purpose"]:
        return ("INVALID", "WAL-ERR-DEL-103")
    if (child["validFrom"] < parent["validFrom"]
            or child["validUntil"] > parent["validUntil"]):
        return ("INVALID", "WAL-ERR-DEL-104")
    return ("VALID", None)

if __name__ == "__main__":
    # cross-check mode: read JSON {domain, record, signature, pubkey}
    data = json.load(sys.stdin)
    rec = data["record"]
    unsigned = {k: v for k, v in rec.items() if k != "signature"}
    print(json.dumps({
        "canonical": canon(unsigned),
        "digest": digest_record(data["domain"], unsigned),
        "signatureValid": verify_signed(
            data["domain"], rec, rec["signature"], data["pubkey"]),
    }, sort_keys=True))

def evaluate_claim(claim, seq, contradicted=(), *, max_window):
    """JS order: EXPIRED, OPINION, SUSPENDED, CONTRADICTED."""
    if not isinstance(max_window, int) or isinstance(max_window, bool) or max_window <= 0:
        raise ValueError('max_window must be positive int')
    ref = claim.get('correspondentRef')
    ref = ref.strip() if isinstance(ref, str) else ''
    if seq > claim.get('validUntil', 0) or (
            claim.get('validUntil', 0) - seq > max_window):
        state = 'EXPIRED'
    elif claim.get('claimKind') == 'OPINION':
        state = 'OPINION_LABELED'
    elif not ref or ref.lower() == 'none':
        state = 'SUSPENDED'
    elif claim.get('statementDigest') in contradicted:
        state = 'CONTRADICTED'
    else:
        state = 'SELF_REPORTED'
    return {'verdict': 'VALID' if state in
            ('CORROBORATED', 'OPINION_LABELED') else 'UNKNOWN',
            'correspondenceState': state,
            'meaning': 'SELF_CONSISTENT_ONLY'}

def evaluate_claim_evidence(claim, seq, registry, contradicted=(), *, max_window):
    """Evidence-verified evaluation: CORROBORATED only when a
    registered verifier signature binds the claim fields."""
    base = evaluate_claim(claim, seq, contradicted, max_window=max_window)
    if base['correspondenceState'] in ('OPINION_LABELED', 'EXPIRED',
                                       'CONTRADICTED', 'SUSPENDED'):
        return base
    ev = claim.get('evidence') or {}
    entry = registry.get(ev.get('verifierKeyId'))
    if not entry:
        return {**base, 'correspondenceState': 'SELF_REPORTED'}
    record = {'claimId': claim.get('claimId'),
              'speakerId': claim.get('speakerId'),
              'statementDigest': claim.get('statementDigest'),
              'claimKind': claim.get('claimKind'),
              'correspondentRef': (claim.get('correspondentRef') or '').strip(),
              'validUntil': claim.get('validUntil'),
              'governanceDomain': claim.get('governanceDomain') or '',
              'authorizationId': ev.get('authorizationId') or '',
              'actionDigest': ev.get('actionDigest') or '',
              'verifierKeyId': ev.get('verifierKeyId')}
    try:
        ok = verify_signed('WAL-EXPRESSION-EVIDENCE', record,
                           ev.get('signature', ''), entry)
    except Exception:
        ok = False
    if ok:
        return {'verdict': 'VALID',
                'correspondenceState': 'CORROBORATED',
                'meaning': 'SELF_CONSISTENT_ONLY'}
    return {**base, 'correspondenceState': 'SELF_REPORTED'}
