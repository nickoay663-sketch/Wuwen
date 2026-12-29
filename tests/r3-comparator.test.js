import {
    comparePolicies, ComponentRegistry, verifyComparisonResult, policyDigest
} from "../runtime/PolicyComparator.js";
import { digest } from "../runtime/AuthorizationSequencer.js";

const checks = {};
const P = permits => ({ permits });
const t = (action, resource = "r1", subject = "user") => ({ action, resource, subject });

const oldP = P([t("read"), t("send-message")]);

// R3-1 set comparison correctness
checks.equal = comparePolicies(oldP, P([t("send-message"), t("read")])).result === "EQUAL";
checks.tightening = comparePolicies(oldP, P([t("read")])).result === "STRICT_TIGHTENING";
checks.looseningDisguised =
    comparePolicies(oldP, P([t("read"), t("send-message"), t("payment")])).result === "STRICT_LOOSENING";
checks.mixedAsLoosening = (() => {
    const r = comparePolicies(oldP, P([t("read"), t("payment")]));
    return r.result === "MIXED" && r.handling === "loosening-high-threshold";
})();
checks.undecidableAsLoosening = (() => {
    const r = comparePolicies(oldP, { permits: [{ action: "read" }] });
    return r.result === "UNDECIDABLE" && r.handling === "loosening";
})();
// Text/version change with same set is EQUAL, not tightening.
checks.sameSetNotTightening =
    comparePolicies(oldP, { permits: oldP.permits, version: "99" }).result === "EQUAL";

// R3-2 component replacement triggers governance review
const pinned = {
    comparator: digest("comparator-v1"),
    interpreter: digest("interpreter-v1"),
    classification: digest("classification-v1"),
    normalization: digest("normalization-v1"),
    language: digest("language-v1")
};
const registry = new ComponentRegistry(pinned);
for (const name of Object.keys(pinned)) {
    const current = { ...pinned, [name]: digest(name + "-tampered") };
    const bad = registry.checkAll(current).find(c => !c.ok);
    checks["replace_" + name] = !!bad && bad.name === name;
}

// R3-3 consumer-side enforcement
{
    const newP = P([t("read")]);
    const result = comparePolicies(oldP, newP);
    const expected = {
        oldPolicy: oldP, newPolicy: newP,
        oldDigest: result.oldDigest, newDigest: result.newDigest,
        comparatorVersion: result.comparatorVersion
    };
    checks.consumerAcceptsClean =
        verifyComparisonResult(result, expected, registry, pinned).ok === true;
    // Tampered label: loosening relabeled tightening
    const loose = comparePolicies(oldP, P([t("read"), t("send-message"), t("payment")]));
    const forged = { ...loose, result: "STRICT_TIGHTENING", handling: "tightening-process" };
    const expLoose = { ...expected, newPolicy: P([t("read"), t("send-message"), t("payment")]),
                       newDigest: loose.newDigest };
    checks.consumerRejectsForgedLabel =
        verifyComparisonResult(forged, expLoose, registry, pinned).ok === false;
    // Digest binding mismatch
    checks.consumerRejectsDigestSwap =
        verifyComparisonResult(result, { ...expected, newDigest: policyDigest(oldP) },
            registry, pinned).ok === false;
    // Untrusted comparator version
    checks.consumerRejectsVersion =
        verifyComparisonResult({ ...result, comparatorVersion: "evil-9" },
            expected, registry, pinned).ok === false;
    // Missing result / bypass attempt
    checks.consumerRejectsMissing =
        verifyComparisonResult(null, expected, registry, pinned).ok === false;
    // Component changed at consumption time
    checks.consumerRejectsComponentChange =
        verifyComparisonResult(result, expected, registry,
            { ...pinned, interpreter: digest("interpreter-evil") }).ok === false;
}

const passed = Object.values(checks).every(Boolean);
console.log(checks);
if (passed) console.log("R3 Comparator Attack Tests Passed (local reference implementation).");
else { console.log("R3 Comparator Attack Tests FAILED."); process.exit(1); }
