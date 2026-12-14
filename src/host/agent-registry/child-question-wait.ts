import { randomUUID } from "node:crypto";

export const CHILD_QUESTION_TIMEOUT_MS = 5 * 60 * 1000;

export type ChildQuestionOutcome =
    | { kind: "answer"; answer: string }
    | { kind: "timeout" }
    | { kind: "terminated" };

export interface ChildQuestion {
    readonly childId: string;
    readonly requestId: string;
    readonly question: string;
}

export interface ChildQuestionWait {
    readonly request: ChildQuestion;
    readonly outcome: Promise<ChildQuestionOutcome>;
}

interface ActiveWait {
    readonly request: ChildQuestion;
    readonly settle: (outcome: ChildQuestionOutcome) => void;
}

export class ChildQuestionWaits {
    private readonly active = new Map<string, ActiveWait>();

    start(childId: string, question: string, signal?: AbortSignal, onSettled?: (request: ChildQuestion, outcome: ChildQuestionOutcome) => void, timeoutMs = CHILD_QUESTION_TIMEOUT_MS): ChildQuestionWait {
        if (this.active.has(childId)) throw new Error("Child already has an active question");
        const request: ChildQuestion = { childId, requestId: randomUUID(), question };
        let resolve!: (outcome: ChildQuestionOutcome) => void;
        const outcome = new Promise<ChildQuestionOutcome>((done) => { resolve = done; });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onAbort = () => settle({ kind: "terminated" });
        const settle = (result: ChildQuestionOutcome) => {
            if (this.active.get(childId) !== entry) return;
            this.active.delete(childId);
            if (timer !== undefined) clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            onSettled?.(request, result);
            resolve(result);
        };
        const entry: ActiveWait = { request, settle };
        this.active.set(childId, entry);
        if (signal?.aborted) {
            onAbort();
        } else {
            signal?.addEventListener("abort", onAbort, { once: true });
            timer = setTimeout(() => settle({ kind: "timeout" }), timeoutMs);
        }
        return { request, outcome };
    }

    get(childId: string): ChildQuestion | undefined {
        return this.active.get(childId)?.request;
    }

    answer(childId: string, requestId: string, answer: string): boolean {
        const entry = this.active.get(childId);
        if (entry === undefined || entry.request.requestId !== requestId) return false;
        entry.settle({ kind: "answer", answer });
        return true;
    }
}
