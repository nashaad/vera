import { assessmentInstructions } from "../../packages/arc/src/health/prompt.ts";
import type { HealthAnswer, HealthAssessor } from "../../packages/arc/src/health/report-types.ts";
import { sanitizeDiagnosticText } from "../model/diagnostic-text.ts";

export const ASSESSMENT_TIMEOUT_MS = 10 * 60 * 1_000;
const REASON_MAX_LENGTH = 300;

export type AssessmentErrorCode = "conflict" | "unavailable";

export class AssessmentError extends Error {
    constructor(readonly code: AssessmentErrorCode, message: string) {
        super(message);
        this.name = "AssessmentError";
    }
}

export interface AssessorModel {
    readonly provider: string;
    readonly model: string;
    readonly reasoningEffort: string | undefined;
    readonly contextWindow: number | null;
}

export interface AssessmentCall {
    readonly provider: string;
    readonly model: string;
    readonly reasoningEffort: string | undefined;
    readonly systemPrompt: string;
    readonly evidence: string;
}

export interface ArcAssessorPorts {
    defaultModel(): AssessorModel | null;
    call(request: AssessmentCall, signal: AbortSignal): Promise<{ text: string }>;
    timeoutMs?: number;
}

export interface ArcAssessor {
    current(): HealthAssessor | null;
    ask(evidence: string, signal: AbortSignal): Promise<HealthAnswer>;
}

export function createArcAssessor(ports: ArcAssessorPorts): ArcAssessor {
    let running = false;
    return {
        current: () => assessorOf(ports.defaultModel()),
        async ask(evidence, signal) {
            if (running) throw new AssessmentError("conflict", "An assessment is already running.");
            const model = ports.defaultModel();
            if (model === null) {
                throw new AssessmentError("unavailable", "No default model is set. Choose one in Settings, then assess again.");
            }
            running = true;
            try {
                return await answer(ports, model, evidence, signal);
            } finally {
                running = false;
            }
        },
    };
}

function assessorOf(model: AssessorModel | null): HealthAssessor | null {
    return model === null ? null : { provider: model.provider, model: model.model, contextWindow: model.contextWindow };
}

async function answer(ports: ArcAssessorPorts, model: AssessorModel, evidence: string, signal: AbortSignal): Promise<HealthAnswer> {
    const name = `${model.provider}/${model.model}`;
    const stop = stopAfter(signal, ports.timeoutMs ?? ASSESSMENT_TIMEOUT_MS);
    try {
        const call = Promise.resolve().then(() => ports.call({
            provider: model.provider,
            model: model.model,
            reasoningEffort: model.reasoningEffort,
            systemPrompt: assessmentInstructions,
            evidence,
        }, stop.signal));
        const { text } = await untilStopped(call, stop, name);
        const answerText = text.trim();
        if (answerText.length === 0) throw new AssessmentError("unavailable", `${name} sent an empty answer.`);
        return { answer: answerText, provider: model.provider, model: model.model };
    } catch (error) {
        throw toAssessmentError(error, name, stop);
    } finally {
        stop.dispose();
    }
}

interface Stop {
    readonly signal: AbortSignal;
    readonly timedOut: () => boolean;
    dispose(): void;
}

function stopAfter(parent: AbortSignal, timeoutMs: number): Stop {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, timeoutMs);
    const onParentAbort = (): void => controller.abort();
    if (parent.aborted) controller.abort();
    else parent.addEventListener("abort", onParentAbort, { once: true });
    return {
        signal: controller.signal,
        timedOut: () => timedOut,
        dispose() {
            clearTimeout(timer);
            parent.removeEventListener("abort", onParentAbort);
        },
    };
}

function untilStopped<T>(work: Promise<T>, stop: Stop, name: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const onStop = (): void => reject(stop.timedOut()
            ? new AssessmentError("unavailable", `${name} did not answer within 10 minutes.`)
            : new AssessmentError("unavailable", "The assessment was cancelled."));
        if (stop.signal.aborted) onStop();
        stop.signal.addEventListener("abort", onStop, { once: true });
        work.then(resolve, reject);
    });
}

function toAssessmentError(error: unknown, name: string, stop: Stop): AssessmentError {
    if (error instanceof AssessmentError) return error;
    if (stop.timedOut()) return new AssessmentError("unavailable", `${name} did not answer within 10 minutes.`);
    const raw = error instanceof Error ? error.message : String(error);
    const reason = sanitizeDiagnosticText(raw).slice(0, REASON_MAX_LENGTH);
    return new AssessmentError("unavailable", `${name} could not answer: ${reason}`);
}
