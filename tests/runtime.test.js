import MoWenRuntime from "../runtime/index.js";


const runtime =

    new MoWenRuntime(

        "测试表达"

    );


const result =

    runtime.run();



const checks = {


    runtimeResult:

        !!result.runtimeResult,


    report:

        !!result.report,


    generator:

        !!result.runtimeResult.generator,


    selfCheck:

        !!result.runtimeResult.selfCheck,


    reportStatus:

        !!result.report.status,


    // Semantic checks: existence is not enough.
    selfCheckPassed:

        result.runtimeResult.selfCheck.passed === true,


    traceUnique:

        new Set(
            result.runtimeResult.runtimeTrace.map(t => t.engine)
        ).size === result.runtimeResult.runtimeTrace.length,


    traceComplete:

        result.runtimeResult.runtimeTrace.length === 10,


    correspondenceNotUpgraded:

        result.runtimeResult.correspondence.correspondences
            .every(c =>
                c.verificationStatus === "pending" ||
                c.verificationStatus === "missing-evidence"
            )

};



const passed =

    Object.values(checks)

        .every(Boolean);



if (passed) {

    console.log(

        "MoWen Runtime v3.0 Test Passed."

    );

} else {

    console.log(

        "MoWen Runtime v3.0 Test Failed."

    );


    console.log(checks);

    process.exit(1);

}