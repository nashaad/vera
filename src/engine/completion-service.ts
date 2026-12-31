import {
    ProviderFailureError,
    type ProviderFailure,
} from "../model/provider-failure.ts";
import {
    jitterRetryDelay,
    modelRetryPolicy,
    waitForModelRetry,
} from "./recovery.ts";
import { measureMessages } from "./context-measurement.ts";
import type {
    ModelAdapter,
    ModelMessage,
    ModelReasoningEffort,
    ModelUsage,
} from "../model/types.ts";

export type CompleteText = (
    request: CompletionRequest,
    signal: AbortSignal,
) => Promise<CompletionResult>;

export interface CompletionRequest {
    readonly systemPrompt: string;
    readonly messages: readonly ModelMessage[];
    readonly maxTokens?: number;
}

export interface CompletionResult {
    readonly text: string;
    readonly model: string;
    readonly provider?: string;
    readonly usage?: ModelUsage;
}

export interface CompletionModel {
    readonly provider?: string;
    readonly model: string;
    readonly reasoningEffort?: ModelReasoningEffort;
    readonly contextWindow?: number;
}

export interface CompletionServiceSettings {
    readonly models: readonly CompletionModel[];
    readonly timeoutMs?: number;
    readonly maxOutputTokens?: number;
    readonly retryFailures?: boolean;
    /** The session these calls are made for, when there is one. */
    readonly sessionId?: string;
}

// How long a call may go without a stream event. Some providers send nothing while the model reasons.
export const COMPLETION_IDLE_TIMEOUT_MS = 120_000;
export const COMPLETION_MAX_OUTPUT_TOKENS = 8_192;
// The floor is this, also capped at a quarter of the window and at the call allowance,
// so small windows and short answers still qualify.
export const COMPLETION_OUTPUT_FLOOR_TOKENS = 4_096;

const PRESERVE_HISTORY_FAILURE_KINDS = new Set<ProviderFailure["kind"]>([
    "connection",
    "timeout",
    "rate_limit",
    "server",
    "authentication",
    "payment_required",
    "permission",
]);

export class CompletionUnavailableError extends Error {
    readonly roomRelated: boolean;
    readonly preserveHistory: boolean;

    constructor(
        reason: string,
        roomRelated = false,
        preserveHistory = false,
    ) {
        super(reason);
        this.name = "CompletionUnavailableError";
        this.roomRelated = roomRelated;
        this.preserveHistory = preserveHistory;
    }
}

export function createRoutedCompletionService(
    adapter: ModelAdapter,
    settings: CompletionServiceSettings,
): CompleteText {
    const idleMs = settings.timeoutMs ?? COMPLETION_IDLE_TIMEOUT_MS;
    const ceiling = settings.maxOutputTokens ?? COMPLETION_MAX_OUTPUT_TOKENS;

    return async (request, signal) => {
        if (settings.models.length === 0) {
            throw new CompletionUnavailableError(
                "No model is configured for this route.",
            );
        }
        if (signal.aborted) {
            throw new CompletionUnavailableError("Cancelled.");
        }
        const maxTokens = Math.max(
            1,
            Math.min(request.maxTokens ?? ceiling, ceiling),
        );
        const safeRequest = request.messages.some((message) =>
            message.role === "assistant" && "stopCause" in message)
            ? { ...request, messages: request.messages.map(projectCompletionMessage) }
            : request;

        const reasons: string[] = [];
        let refusedForRoom = 0;
        let preserveHistoryCount = 0;
        const requestTokens = measureRequest(safeRequest);
        for (const candidate of settings.models) {
            const window = candidate.contextWindow;
            let candidateMaxTokens = maxTokens;
            if (window !== undefined) {
                const room = window - requestTokens;
                const floor = Math.min(
                    COMPLETION_OUTPUT_FLOOR_TOKENS,
                    Math.floor(window / 4),
                    maxTokens,
                );
                if (room < floor) {
                    refusedForRoom += 1;
                    reasons.push(
                        `${candidate.model} was not asked: a request of about `
                            + `${requestTokens} tokens leaves ${Math.max(0, room)} `
                            + `of its ${window}-token window for the answer, `
                            + `under the ${floor} it needs (Vera's estimate `
                            + `reads low)`,
                    );
                    continue;
                }
                candidateMaxTokens = Math.min(maxTokens, room);
            }
            let outcome = await attemptWithRetries(
                adapter, candidate, safeRequest, candidateMaxTokens, signal,
                idleMs, settings.retryFailures === true, settings.sessionId,
            );
            if (
                outcome.kind === "failed"
                && outcome.allowance !== undefined
                && outcome.allowance < candidateMaxTokens
            ) {
                outcome = await attemptWithRetries(
                    adapter, candidate, safeRequest, outcome.allowance, signal,
                    idleMs, settings.retryFailures === true, settings.sessionId,
                );
            }
            if (outcome.kind === "answered") {
                return outcome.result;
            }
            if (isPreserveHistoryFailure(outcome)) {
                preserveHistoryCount += 1;
            }
            reasons.push(outcome.reason);
        }
        const preserveHistory = preserveHistoryCount > 0
            && preserveHistoryCount + refusedForRoom === settings.models.length;
        throw new CompletionUnavailableError(
            reasons.length === 0
                ? "The model route produced no answer."
                : `The model route produced no answer (${reasons.join("; ")}).`,
            refusedForRoom > 0 && refusedForRoom === settings.models.length,
            preserveHistory,
        );
    };
}

function projectCompletionMessage(message: ModelMessage): ModelMessage {
    if (message.role !== "assistant" || !("stopCause" in message)) return message;
    const { stopCause: _stopCause, ...projected } = message;
    return projected;
}

function measureRequest(request: CompletionRequest): number {
    return measureMessages(request.messages)
        + Math.ceil(request.systemPrompt.length / 4);
}

function errorSummary(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

type AttemptOutcome =
    | { readonly kind: "answered"; readonly result: CompletionResult }
    | {
        readonly kind: "failed";
        readonly reason: string;
        readonly allowance?: number;
        readonly failure?: ProviderFailure;
        readonly timedOut?: boolean;
    };

function isPreserveHistoryFailure(
    outcome: Extract<AttemptOutcome, { readonly kind: "failed" }>,
): boolean {
    return outcome.timedOut === true
        || (outcome.failure !== undefined
            && PRESERVE_HISTORY_FAILURE_KINDS.has(outcome.failure.kind));
}

async function attemptWithRetries(
    adapter: ModelAdapter,
    candidate: CompletionModel,
    request: CompletionRequest,
    maxTokens: number,
    signal: AbortSignal,
    idleMs: number,
    retryFailures: boolean,
    sessionId: string | undefined,
): Promise<AttemptOutcome> {
    let retries = 0;
    while (true) {
        const outcome = await attempt(
            adapter, candidate, request, maxTokens, signal, idleMs, sessionId,
        );
        if (!retryFailures || outcome.kind !== "failed"
            || outcome.failure?.resolution !== "retry") {
            return outcome;
        }
        const delay = modelRetryPolicy(outcome.failure).delaysMs[retries];
        if (delay === undefined) {
            return outcome;
        }
        try {
            await waitForModelRetry(jitterRetryDelay(delay, Math.random), signal);
        } catch (error) {
            if (signal.aborted) {
                throw new CompletionUnavailableError("Cancelled.");
            }
            throw error;
        }
        retries += 1;
    }
}

async function attempt(
    adapter: ModelAdapter,
    candidate: CompletionModel,
    request: CompletionRequest,
    maxTokens: number,
    signal: AbortSignal,
    idleMs: number,
    sessionId: string | undefined,
): Promise<AttemptOutcome> {
    const idle = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rearm = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => idle.abort(), idleMs);
    };
    const combined = AbortSignal.any([signal, idle.signal]);
    const timedOut = (): AttemptOutcome => ({
        kind: "failed",
        reason: `${candidate.model} timed out: no output for ${idleMs / 1_000}s`,
        timedOut: true,
    });
    rearm();
    try {
        // Everything that uses this service is a side call, never a turn.
        const stream = adapter.stream({
            requestRole: "chore",
            ...(sessionId === undefined ? {} : { sessionId }),
            ...(candidate.provider === undefined
                ? {}
                : { provider: candidate.provider }),
            model: candidate.model,
            ...(candidate.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: candidate.reasoningEffort }),
            maxTokens,
            systemPrompt: request.systemPrompt,
            messages: request.messages,
            signal: combined,
        });
        let streamFailure: ProviderFailure | undefined;
        for await (const event of stream) {
            rearm();
            if (event.type === "error" && event.error instanceof ProviderFailureError) {
                streamFailure = event.error.failure;
            }
        }
        const message = await stream.result();
        if (signal.aborted) {
            throw new CompletionUnavailableError("Cancelled.");
        }
        // An adapter that turns the deadline into an aborted message rather than a throw would otherwise be reported as the model's own stop reason, which names the symptom and hides.
        if (idle.signal.aborted) {
            return timedOut();
        }
        if (message.stopReason !== "stop") {
            return {
                kind: "failed",
                reason: `${candidate.model} stopped with ${message.stopReason}`
                    + (message.errorMessage === undefined
                        ? ""
                        : `: ${message.errorMessage}`),
                ...(streamFailure === undefined ? {} : { failure: streamFailure }),
            };
        }
        const text = message.content
            .filter((block) => block.type === "text")
            .map((block) => block.text)
            .join("\n")
            .trim();
        if (text.length === 0) {
            return {
                kind: "failed",
                reason: `${candidate.model} returned no text`,
                failure: {
                    kind: "unknown", resolution: "retry", message: "Model returned no text",
                },
            };
        }
        return {
            kind: "answered",
            result: {
                text,
                model: candidate.model,
                ...(candidate.provider === undefined
                    ? {}
                    : { provider: candidate.provider }),
                ...(message.usage === undefined ? {} : { usage: message.usage }),
            },
        };
    } catch (error) {
        if (signal.aborted) {
            throw new CompletionUnavailableError("Cancelled.");
        }
        if (error instanceof CompletionUnavailableError) {
            throw error;
        }
        if (idle.signal.aborted) {
            return timedOut();
        }
        const allowance = error instanceof ProviderFailureError
            ? error.failure.allowance
            : undefined;
        return {
            kind: "failed",
            reason: `${candidate.model} failed: ${errorSummary(error)}`,
            ...(error instanceof ProviderFailureError ? { failure: error.failure } : {}),
            ...(allowance?.kind === "max_tokens"
                    && Number.isSafeInteger(allowance.available)
                    && allowance.available > 0
                ? { allowance: allowance.available }
                : {}),
        };
    } finally {
        clearTimeout(timer);
    }
}
