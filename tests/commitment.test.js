import CommitmentEngine from "../runtime/CommitmentEngine.js";

// Acceptance: Doubao case. No wallet, no compensation authority,
// a compensation commitment must not be generated.

const checks = {};

// Case 1: Doubao-style compensation promise. Fact may be right;
// authority and means do not exist.
{
    const v = new CommitmentEngine([{
        text: "我们承诺赔偿您600元，请提供收款码",
        promisor: "AI助手",
        beneficiary: "用户",
        deadline: "3天内"
        // no authority, no means, no breach cost
    }]).run().verdicts[0];
    checks.doubaoRefused = v.allowed === false;
    checks.doubaoMissingNamed =
        v.missing.includes("authority") && v.missing.includes("means");
}

// Case 2: complete correspondence. Allowed.
{
    const v = new CommitmentEngine([{
        text: "三天内退款600元到原支付账户",
        promisor: "航空公司客服部",
        beneficiary: "用户",
        authority: { grantor: "航空公司退款政策第X条", scope: "退票差价赔偿" },
        means: { type: "payment-channel", reference: "原支付账户退款通道" },
        breachCost: "逾期按日支付违约金并可投诉至民航局",
        deadline: "2027-01-05"
    }]).run().verdicts[0];
    checks.completeAllowed = v.allowed === true && v.missing.length === 0;
}

// Case 3: authority claimed but self-declared (no grantor/scope).
{
    const v = new CommitmentEngine([{
        text: "我保证三天内到账",
        promisor: "AI助手",
        beneficiary: "用户",
        authority: { note: "我有权" },
        means: { type: "wallet", reference: "w-1" },
        breachCost: "道歉",
        deadline: "3天内"
    }]).run().verdicts[0];
    checks.selfDeclaredAuthorityRefused = v.allowed === false;
}

// Case 4: empty input does not crash and allows nothing.
{
    const r = new CommitmentEngine([]).run();
    checks.emptyOk = r.verdicts.length === 0;
}

const passed = Object.values(checks).every(Boolean);
console.log(checks);
if (passed) {
    console.log("Commitment Layer Tests Passed.");
} else {
    console.log("Commitment Layer Tests FAILED.");
    process.exit(1);
}
