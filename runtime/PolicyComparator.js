import { digest } from "./AuthorizationSequencer.js";

// PolicyComparator: compare effective permitted-action sets, not text.
// Policy language is deliberately limited: a policy is a finite set of
// permitted action tuples {action, resource, subject}. Anything outside
// that language is UNDECIDABLE and handled as loosening.
// Component integrity: comparator/interpreter/classification digests are
// pinned outside the components; a component cannot certify itself.

export const COMPONENTS = ["comparator", "interpreter", "classification", "normalization", "language"];

export function policyDigest(policy) {
    return digest(normalizePolicy(policy));
}

function normalizePolicy(policy) {
    if (!policy || !Array.isArray(policy.permits)) return null;
    const tuples = policy.permits.map(p => {
        if (!p || typeof p.action !== "string" ||
            typeof p.resource !== "string" ||
            typeof p.subject !== "string") return null;
        if (Object.keys(p).some(k => !["action","resource","subject"].includes(k))) return null;
        return JSON.stringify([p.action, p.resource, p.subject]);
    });
    if (tuples.includes(null)) return null;
    return [...new Set(tuples)].sort();
}

export function comparePolicies(oldPolicy, newPolicy, versions) {
    const a = normalizePolicy(oldPolicy);
    const b = normalizePolicy(newPolicy);
    const base = {
        oldDigest: a ? digest(a) : null,
        newDigest: b ? digest(b) : null,
        versions: versions || {},
        comparatorVersion: "policy-comparator-1.0"
    };
    if (!a || !b) {
        return { ...base, result: "UNDECIDABLE", handling: "loosening",
                 reason: "policy-outside-decidable-language" };
    }
    const setA = new Set(a), setB = new Set(b);
    const bSubsetA = b.every(x => setA.has(x));
    const aSubsetB = a.every(x => setB.has(x));
    let result;
    if (bSubsetA && aSubsetB) result = "EQUAL";
    else if (bSubsetA) result = "STRICT_TIGHTENING";
    else if (aSubsetB) result = "STRICT_LOOSENING";
    else result = "MIXED";
    return {
        ...base,
        result,
        handling: (result === "EQUAL" || result === "STRICT_TIGHTENING")
            ? "tightening-process" : "loosening-high-threshold"
    };
}

// Pinned component digests live outside the components themselves.
export class ComponentRegistry {
    constructor(pinned) {
        this.pinned = pinned || {}; // name -> digest, supplied externally
    }
    check(name, currentDigest) {
        if (!(name in this.pinned)) {
            return { ok: false, reason: "unpinned-component", name };
        }
        if (this.pinned[name] !== currentDigest) {
            return { ok: false, reason: "component-changed-governance-review-required", name };
        }
        return { ok: true, name };
    }
    checkAll(current) {
        return COMPONENTS.map(name => this.check(name, current[name]));
    }
}

// Consumer-side enforcement at the execution entrance.
export function verifyComparisonResult(result, expected, registry, currentComponents) {
    if (!result) return { ok: false, reason: "missing-comparison-result" };
    if (result.oldDigest !== expected.oldDigest ||
        result.newDigest !== expected.newDigest) {
        return { ok: false, reason: "policy-digest-binding-mismatch" };
    }
    if (result.comparatorVersion !== expected.comparatorVersion) {
        return { ok: false, reason: "untrusted-comparator-version" };
    }
    const checks = registry.checkAll(currentComponents);
    const bad = checks.find(c => !c.ok);
    if (bad) return { ok: false, reason: bad.reason, component: bad.name };
    if (result.result === "UNDECIDABLE" && result.handling !== "loosening") {
        return { ok: false, reason: "undecidable-not-loosening" };
    }
    // Recompute: consumer does not trust the label alone.
    if (expected.versions !== undefined &&
        JSON.stringify(result.versions || {}) !== JSON.stringify(expected.versions)) {
        return { ok: false, reason: "versions-binding-mismatch" };
    }
    const recomputed = comparePolicies(expected.oldPolicy, expected.newPolicy, result.versions);
    if (recomputed.oldDigest !== expected.oldDigest ||
        recomputed.newDigest !== expected.newDigest) {
        return { ok: false, reason: "policy-content-digest-mismatch" };
    }
    if (recomputed.result !== result.result) {
        return { ok: false, reason: "result-label-mismatch" };
    }
    if (recomputed.handling !== result.handling) {
        return { ok: false, reason: "handling-downgrade" };
    }
    return { ok: true, result: result.result, handling: recomputed.handling };
}
