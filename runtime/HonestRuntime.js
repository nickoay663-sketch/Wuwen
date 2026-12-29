import LanguageDetector from "./LanguageDetector.js";
import RecognitionEngine from "./RecognitionEngine.js";
import DefinitionEngine from "./DefinitionEngine.js";
import SearchEngine from "./SearchEngine.js";
import EvidenceEngine from "./EvidenceEngine.js";
import CorrespondenceEngine from "./CorrespondenceEngine.js";
import ReasoningEngine from "./ReasoningEngine.js";
import ResponsibilityEngine from "./ResponsibilityEngine.js";
import ReconstructionEngine from "./ReconstructionEngine.js";
import GeneratorEngine from "./GeneratorEngine.js";
import SelfCheckEngine from "./SelfCheckEngine.js";
import MoWenIdentity from "./MoWenIdentity.js";
import EvidenceLedger from "./EvidenceLedger.js";
import CommitmentEngine from "./CommitmentEngine.js";


class HonestRuntime {


    constructor(expression, commitments) {

        this.expression = expression || "";

        this.commitments = commitments || [];

    }



    run() {

        const trace = [];

        const pipeline = [

            "Recognition",

            "Definition",

            "Search",

            "Evidence",

            "Correspondence",

            "Reasoning",

            "Responsibility",

            "Reconstruction",

            "Generator",

            "SelfCheck"

        ];



        const identity =

            new MoWenIdentity().run();



        const language =

            new LanguageDetector(this.expression).run();

        const recognition =

            new RecognitionEngine(this.expression).run();

                    trace.push({

            engine: "RecognitionEngine",

            status: recognition.status,

            version: recognition.version

        });



        const semanticObject = {


            originalContent:

                this.expression,


            language:

                language.language,


            expressionType:

                recognition.expressionType || null,


            objects:

                recognition.result?.objects ??

                recognition.objects ??

                [],


            concepts:

                recognition.result?.concepts ??

                recognition.concepts ??

                []

        };



        const definition =

            new DefinitionEngine(semanticObject).run();

                    trace.push({

            engine: "DefinitionEngine",

            status: definition.status,

            version: definition.version

        });



        const search =

            new SearchEngine(semanticObject).run();

                    trace.push({

            engine: "SearchEngine",

            status: search.status,

            version: search.version

        });



        const evidence =

            new EvidenceEngine({

                ...semanticObject,

                search

            }).run();

        const correspondence =

            new CorrespondenceEngine({

                ...semanticObject,


                definitions:

                    definition.result?.definitions ??

                    definition.definitions ??

                    [],


                evidences:

                    evidence.result?.evidences ??

                    evidence.evidences ??

                    [],


                search

            }).run();

                    trace.push({

            engine: "EvidenceEngine",

            status: evidence.status,

            version: evidence.version

        });



        const reasoning =

            new ReasoningEngine({

                ...semanticObject,


                correspondences:

                    correspondence.result?.correspondences ??

                    correspondence.correspondences ??

                    []

            }).run();

                    trace.push({

            engine: "CorrespondenceEngine",

            status: correspondence.status,

            version: correspondence.version

        });

        trace.push({

            engine: "ReasoningEngine",

            status: reasoning.status,

            version: reasoning.version

        });

        const responsibility =

            new ResponsibilityEngine({

                ...semanticObject,


                reasonings:

                    reasoning.result?.reasonings ??

                    reasoning.reasonings ??

                    []

            }).run();

                    trace.push({

            engine: "ResponsibilityEngine",

            status: responsibility.status,

            version: responsibility.version

        });


        const reconstruction =

            new ReconstructionEngine({

                semanticObject,

                definition,

                evidence,

                correspondence,

                reasoning,

                responsibility

            }).run();

                    trace.push({

            engine: "ReconstructionEngine",

            status: reconstruction.status,

            version: reconstruction.version

        });



        const generator =

            new GeneratorEngine({

                semanticObject,

                reconstruction,

                responsibility

            }).run();

                    trace.push({

            engine: "GeneratorEngine",

            status: generator.status,

            version: generator.version

        });



        const selfCheck =

            new SelfCheckEngine({

                pipeline,

                semanticObject,

                recognition,

                definition,

                search,

                evidence,

                correspondence,

                reasoning,

                responsibility,

                reconstruction,

                generator

            }).run();

                    trace.push({

            engine: "SelfCheckEngine",

            status: selfCheck.status,

            version: selfCheck.version

        });



        const commitment =
            new CommitmentEngine(this.commitments).run();

        const ledger = new EvidenceLedger();
        for (const entry of trace) {
            ledger.append(entry);
        }
        for (const verdict of commitment.verdicts) {
            ledger.append({ engine: "CommitmentEngine", verdict });
        }
        const evidenceLedger = ledger.export();


        return {


            runtimeVersion:

                "3.9",


            pipeline,


            identity,


            language,


            semanticObject,


            recognition,


            definition,


            search,


            evidence,


            correspondence,


            reasoning,


            responsibility,


            reconstruction,


            generator,


                        selfCheck,

            runtimeTrace: trace,

            commitment,

            evidenceLedger,

            ledgerVerification:
                EvidenceLedger.verify(evidenceLedger)


        };


    }


}


export default HonestRuntime;