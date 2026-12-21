import { composeReport } from "./compose.ts";
import { assessFacts } from "./facts.ts";
import { gatherHealthInput } from "./gather.ts";
import { defaultEvidenceBudgetBytes, selectEvidence } from "./evidence.ts";
import { readAssessment } from "./assessment.ts";
import type { HealthAssessment, HealthAssessmentSource, HealthAssessor, HealthEvidence, HealthNote, HealthReport } from "./report-types.ts";
import type { HealthInput } from "./types.ts";

export async function runAssessment(source: HealthAssessmentSource, notes: HealthNote[], now: Date): Promise<HealthReport> {
    const saved = await source.getHealth();
    const assessor = saved.assessor;
    if (assessor === null) throw new Error("No default model is set. Choose one in Settings, then assess again.");
    const tail = await source.getEventTail();
    const input = await gatherHealthInput(source, now);
    if (input.tasks.length === 0) throw new Error("There are no open tasks to assess.");
    const facts = assessFacts(input);
    const evidence = selectEvidence(input, facts, notes, evidenceBudget(assessor));
    const answer = await source.askHealth(evidence.text);
    const assessment = readUnchangedOnFailure(answer.answer, evidence, input);
    const report = composeReport({
        input,
        facts,
        evidence,
        notes,
        assessment,
        answeredBy: { provider: answer.provider, model: answer.model },
        eventSequence: tail.sequence,
    });
    await source.saveHealthReport(report);
    return report;
}

function evidenceBudget(assessor: HealthAssessor): number {
    if (assessor.contextWindow === null) return defaultEvidenceBudgetBytes;
    return Math.min(defaultEvidenceBudgetBytes, Math.floor(assessor.contextWindow * 1.5));
}

function readUnchangedOnFailure(answer: string, evidence: HealthEvidence, input: HealthInput): HealthAssessment {
    try {
        return readAssessment(answer, evidence, input);
    } catch (cause) {
        throw new Error("The model's answer could not be read. The last report is unchanged.", { cause });
    }
}
