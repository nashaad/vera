import type { UiRequest, UiResponse } from "../engine/events.ts";
import { isAnswerTimeoutMs, type SessionUnattended } from "../store/session-unattended.ts";

/** The create_agent field. An empty object is a session with no answer wait. */
export interface CreateAgentUnattended {
    readonly answer_timeout_ms?: number;
}

export function isCreateAgentUnattended(value: unknown): value is CreateAgentUnattended {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    if (Object.keys(record).some((key) => key !== "answer_timeout_ms")) return false;
    return record.answer_timeout_ms === undefined || isAnswerTimeoutMs(record.answer_timeout_ms);
}

export function copyCreateAgentUnattended(value: CreateAgentUnattended): CreateAgentUnattended {
    return value.answer_timeout_ms === undefined ? {} : { answer_timeout_ms: value.answer_timeout_ms };
}

export function unattendedFromWire(value: CreateAgentUnattended): SessionUnattended {
    return value.answer_timeout_ms === undefined ? {} : { answerTimeoutMs: value.answer_timeout_ms };
}

/** The engine denies a tool approval after this long, so a wait for one never shows more. */
export const UNATTENDED_TOOL_APPROVAL_CAP_MS = 60_000;

export const UNATTENDED_APPROVAL_NOTES = "The session is unattended, nobody can approve.";

/**
 * Answers the host gives an unattended session's requests. Clients still receive each request;
 * with a wait of 0 the host has already answered it.
 */
export class UnattendedAnswers {
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(
        private readonly policy: SessionUnattended,
        private readonly answer: (requestId: string, response: UiResponse) => void,
    ) {}

    waitMs(request: UiRequest): number {
        const answerTimeoutMs = this.policy.answerTimeoutMs;
        if (answerTimeoutMs === undefined) return 0;
        return request.type === "tool_approval"
            ? Math.min(answerTimeoutMs, UNATTENDED_TOOL_APPROVAL_CAP_MS)
            : answerTimeoutMs;
    }

    /** Answers at once when there is no wait, otherwise answers when the wait ends. */
    open(requestId: string, request: UiRequest): void {
        const waitMs = this.waitMs(request);
        this.close(requestId);
        if (waitMs === 0) {
            this.answer(requestId, unattendedResponse(request));
            return;
        }
        this.timers.set(requestId, setTimeout(() => {
            this.timers.delete(requestId);
            this.answer(requestId, unattendedResponse(request));
        }, waitMs));
    }

    close(requestId: string): void {
        const timer = this.timers.get(requestId);
        if (timer === undefined) return;
        clearTimeout(timer);
        this.timers.delete(requestId);
    }

    clear(): void {
        for (const timer of this.timers.values()) clearTimeout(timer);
        this.timers.clear();
    }
}

export function unattendedResponse(request: UiRequest): UiResponse {
    if (request.type === "user_question") {
        return { type: "user_question", outcome: "cancelled" };
    }
    if (request.type === "configuration_required") {
        return { type: "configuration_required", outcome: "unavailable" };
    }
    // The engine drops notes on a request that refuses them, so the answer carries none.
    return request.allowNotes === false
        ? { type: "tool_approval", decision: "deny" }
        : { type: "tool_approval", decision: "deny", notes: UNATTENDED_APPROVAL_NOTES };
}
