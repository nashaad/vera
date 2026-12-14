import type { AgentRegistry } from "../agent-registry.ts";
import { isDirectAsyncChild } from "./child-ownership.ts";
import { ChildQuestionWaits, type ChildQuestion, type ChildQuestionWait } from "./child-question-wait.ts";

export type LastQuestionStatus = "already_answered" | "timed_out" | "cancelled";

export class ChildQuestionRouting {
    private readonly waits = new ChildQuestionWaits();
    private readonly last = new WeakMap<object, { requestId: string; status: LastQuestionStatus }>();

    constructor(private readonly registry: Pick<AgentRegistry, "agents">) {}

    start(childId: string, question: string, signal?: AbortSignal): ChildQuestionWait | undefined {
        const child = this.registry.agents.get(childId);
        if (child === undefined || child.agent.closed || child.agent.failed || child.parentId === undefined
            || !isDirectAsyncChild(child.parentId, child.kind, child.parentId)) return undefined;
        return this.waits.start(childId, question, signal, (request, outcome) => {
            const status = outcome.kind === "answer" ? "already_answered" : outcome.kind === "timeout" ? "timed_out" : "cancelled";
            this.last.set(child, { requestId: request.requestId, status });
        });
    }

    has(childId: string): boolean {
        return this.waits.get(childId) !== undefined;
    }

    get(parentId: string, childId: string): ChildQuestion | undefined {
        return this.owns(parentId, childId) ? this.waits.get(childId) : undefined;
    }

    answer(parentId: string, childId: string, requestId: string, answer: string): boolean {
        return this.owns(parentId, childId) && this.waits.answer(childId, requestId, answer);
    }

    lastStatus(parentId: string, childId: string, requestId: string): LastQuestionStatus | undefined {
        if (!this.owns(parentId, childId)) return undefined;
        const child = this.registry.agents.get(childId)!;
        const last = this.last.get(child);
        return last?.requestId === requestId ? last.status : undefined;
    }

    private owns(parentId: string, childId: string): boolean {
        const child = this.registry.agents.get(childId);
        return child !== undefined && !child.agent.closed && !child.agent.failed
            && isDirectAsyncChild(parentId, child.kind, child.parentId);
    }
}
