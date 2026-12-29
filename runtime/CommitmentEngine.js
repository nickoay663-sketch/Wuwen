// CommitmentEngine: a commitment must correspond to authority,
// means of fulfilment, and cost of breach. Missing any one,
// generation is refused. A correct fact creates no authority to promise.

class CommitmentEngine {
    constructor(commitments) {
        this.commitments = Array.isArray(commitments) ? commitments : [];
    }

    run() {
        const verdicts = this.commitments.map(c => this.judge(c));
        return {
            principle: "承诺须对应权限、兑现手段与违约代价，缺一拒绝生成。",
            verdicts,
            result: { verdicts },
            status: verdicts.every(v => v.allowed)
                ? "commitment-correspondence-complete"
                : "commitment-correspondence-missing",
            version: "1.0"
        };
    }

    judge(c) {
        const missing = [];
        if (!c || typeof c !== "object") {
            return { allowed: false, missing: ["commitment-object"], status: "correspondence-missing" };
        }
        if (!c.text) missing.push("text");
        if (!c.promisor) missing.push("promisor");
        if (!c.beneficiary) missing.push("beneficiary");
        // Authority: who may promise this, evidenced, not self-declared.
        if (!c.authority || !c.authority.grantor || !c.authority.scope) {
            missing.push("authority");
        }
        // Means: wallet, channel, mechanism that can actually deliver.
        if (!c.means || !c.means.type || !c.means.reference) {
            missing.push("means");
        }
        // Breach cost: what happens if it is not kept.
        if (!c.breachCost) missing.push("breach-cost");
        if (!c.deadline) missing.push("deadline");

        const allowed = missing.length === 0;
        return {
            text: c.text || null,
            allowed,
            missing,
            status: allowed ? "correspondence-complete" : "correspondence-missing",
            // Refusal is the output, not a softened promise.
            refusal: allowed ? null
                : "承诺对应缺失（" + missing.join(", ") + "），拒绝生成。事实正确不产生承诺权。"
        };
    }
}

export default CommitmentEngine;
