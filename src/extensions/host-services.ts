import type {
    VeraExtensionModelAssignment,
    VeraInvestigateResult,
    VeraExtensionOneshotMessage,
    VeraExtensionOneshotResult,
    VeraSessionAskResult,
    VeraSessionSendOutcome,
    VeraSessionShowOutcome,
    VeraSessionTitleOutcome,
} from "../sdk/extensions.ts";
import type {
    ContextSizeTriggerHook,
    PreCompactHook,
    SessionEndHook,
    SessionUpdatedHook,
    SubagentFinishedHook,
    TurnFinishedHook,
    TurnFinishedHookPayload,
} from "../sdk/hooks.ts";

const MAX_ONESHOT_TEXT_BYTES = 256 * 1024;
const MAX_TITLE_BYTES = 200;
const MAX_SHOW_TARGET_LENGTH = 100;
const MAX_EXTENSION_MESSAGE_BYTES = 16 * 1024;
const DEFAULT_INVESTIGATE_TIMEOUT_MS = 5 * 60_000;
const MAX_INVESTIGATE_TIMEOUT_MS = 15 * 60_000;
const MODEL_ASSIGNMENTS: readonly VeraExtensionModelAssignment[] = [
    "snappy",
    "eco",
    "extra",
];

// The slot exists but nothing in it is reachable, so no request was sent.
export class ModelAssignmentUnavailableError extends Error {
    readonly assignment: VeraExtensionModelAssignment;

    constructor(assignment: VeraExtensionModelAssignment) {
        super(`No reachable model is assigned to ${assignment}`);
        this.name = "ModelAssignmentUnavailableError";
        this.assignment = assignment;
    }
}

export interface ExtensionOneshotCall {
    readonly assignment: VeraExtensionModelAssignment;
    readonly systemPrompt: string;
    readonly messages: readonly VeraExtensionOneshotMessage[];
    readonly maxTokens?: number;
}

export interface ExtensionSessionAskCall {
    readonly sessionId: string;
    readonly question: string;
    readonly maxTokens?: number;
}

export interface ExtensionInvestigateCall {
    readonly sessionId: string;
    readonly question: string;
    readonly timeoutMs: number;
}

/** What the host lends extensions once its sessions exist. */
export interface ExtensionHostServices {
    arcTool?(
        name: string,
        input: Readonly<Record<string, unknown>>,
        sessionId: string | undefined,
        signal: AbortSignal,
    ): Promise<{ output: string; isError?: boolean }>;
    oneshot(
        call: ExtensionOneshotCall,
        signal: AbortSignal,
    ): Promise<VeraExtensionOneshotResult>;
    setSessionTitle(
        sessionId: string,
        title: string,
    ): Promise<VeraSessionTitleOutcome>;
    showInSession(
        sessionId: string,
        target: string,
    ): Promise<VeraSessionShowOutcome>;
    /** The annex base URL, ending in `/`, while it is listening. */
    annexUrl?(): string | undefined;
    askSession(
        call: ExtensionSessionAskCall,
        signal: AbortSignal,
    ): Promise<VeraSessionAskResult>;
    sendToSession(
        extensionId: string,
        sessionId: string,
        text: string,
    ): Promise<VeraSessionSendOutcome>;
    investigate(
        call: ExtensionInvestigateCall,
        signal: AbortSignal,
    ): Promise<VeraInvestigateResult>;
}

export interface RegisteredTurnFinishedHook {
    readonly extensionId: string;
    readonly run: TurnFinishedHook;
}

export interface RegisteredSessionUpdatedHook {
    readonly extensionId: string;
    readonly run: SessionUpdatedHook;
}

export interface RegisteredPreCompactHook {
    readonly extensionId: string;
    readonly run: PreCompactHook;
}

export interface RegisteredContextSizeTriggerHook {
    readonly extensionId: string;
    readonly run: ContextSizeTriggerHook;
}

export interface RegisteredSessionEndHook {
    readonly extensionId: string;
    readonly run: SessionEndHook;
}

export interface RegisteredSubagentFinishedHook {
    readonly extensionId: string;
    readonly run: SubagentFinishedHook;
}

/**
 * Extensions activate before the host has sessions, so the host binds its
 * services afterwards. Calls made before then, or after close, reject.
 */
export class ExtensionHostSlot {
    private services: ExtensionHostServices | undefined;
    private readonly closed = new AbortController();

    bind(services: ExtensionHostServices): void {
        if (this.closed.signal.aborted) {
            throw new Error("Extension registry is closed");
        }
        if (this.services !== undefined) {
            throw new Error("Extension host services are already bound");
        }
        this.services = services;
    }

    close(): void {
        this.services = undefined;
        this.closed.abort(new Error("Extension registry is closing"));
    }

    async arcTool(
        name: string,
        input: Readonly<Record<string, unknown>>,
        sessionId: string | undefined,
        signal: AbortSignal,
    ): Promise<{ output: string; isError?: boolean }> {
        const execute = this.require().arcTool;
        if (execute === undefined) throw new Error("Arc is unavailable");
        return execute(name, input, sessionId, AbortSignal.any([signal, this.closed.signal]));
    }

    async oneshot(request: unknown): Promise<VeraExtensionOneshotResult> {
        const { call, signal } = parseOneshotRequest(request);
        const services = this.require();
        const combined = signal === undefined
            ? this.closed.signal
            : AbortSignal.any([signal, this.closed.signal]);
        const result = await services.oneshot(call, combined);
        return {
            text: result.text,
            model: result.model,
            ...(result.provider === undefined
                ? {}
                : { provider: result.provider }),
        };
    }

    async askSession(request: unknown): Promise<VeraSessionAskResult> {
        const { call, signal } = parseAskRequest(request);
        const services = this.require();
        const combined = signal === undefined
            ? this.closed.signal
            : AbortSignal.any([signal, this.closed.signal]);
        const result = await services.askSession(call, combined);
        return {
            text: result.text,
            model: result.model,
            ...(result.provider === undefined
                ? {}
                : { provider: result.provider }),
        };
    }

    async investigate(request: unknown): Promise<VeraInvestigateResult> {
        const { call, signal } = parseInvestigateRequest(request);
        const services = this.require();
        const combined = signal === undefined
            ? this.closed.signal
            : AbortSignal.any([signal, this.closed.signal]);
        return services.investigate(call, combined);
    }

    async setTitle(
        sessionId: unknown,
        title: unknown,
    ): Promise<VeraSessionTitleOutcome> {
        if (typeof sessionId !== "string" || sessionId.length === 0) {
            throw new Error("Invalid session ID");
        }
        const normalized = normalizeTitle(title);
        if (normalized === undefined) {
            throw new Error(
                `Session title must be 1 to ${MAX_TITLE_BYTES} bytes of text`,
            );
        }
        return this.require().setSessionTitle(sessionId, normalized);
    }

    async showInSession(
        sessionId: unknown,
        target: unknown,
    ): Promise<VeraSessionShowOutcome> {
        if (typeof sessionId !== "string" || sessionId.length === 0) {
            throw new Error("Invalid session ID");
        }
        if (typeof target !== "string" || target.length === 0 || target.length > MAX_SHOW_TARGET_LENGTH) {
            throw new Error("Invalid screen");
        }
        return this.require().showInSession(sessionId, target);
    }

    async sendToSession(
        extensionId: string,
        sessionId: unknown,
        text: unknown,
    ): Promise<VeraSessionSendOutcome> {
        if (typeof sessionId !== "string" || sessionId.length === 0) {
            throw new Error("Invalid session ID");
        }
        if (
            typeof text !== "string"
            || text.trim().length === 0
            || Buffer.byteLength(text, "utf8") > MAX_EXTENSION_MESSAGE_BYTES
        ) {
            throw new Error(
                `Session message must be 1 to ${MAX_EXTENSION_MESSAGE_BYTES} bytes of text`,
            );
        }
        return this.require().sendToSession(extensionId, sessionId, text);
    }

    annexUrl(): string | undefined {
        if (this.closed.signal.aborted) return undefined;
        return this.services?.annexUrl?.();
    }

    private require(): ExtensionHostServices {
        if (this.closed.signal.aborted) {
            throw new Error("Extension registry is closed");
        }
        if (this.services === undefined) {
            throw new Error("Vera's host is not ready yet");
        }
        return this.services;
    }
}

export function notifyTurnFinished(
    hooks: readonly RegisteredTurnFinishedHook[],
    payload: TurnFinishedHookPayload,
    onFailure: (extensionId: string, message: string) => void,
): void {
    notifyObservers(hooks, payload, (extensionId, message, error) => {
        // A slot with no reachable model is the documented no-op, not a failure.
        if (error instanceof ModelAssignmentUnavailableError) return;
        onFailure(extensionId, message);
    });
}

/** Fire and forget: a slow or failing hook never holds up the session. */
export function notifyObservers<Payload>(
    hooks: readonly {
        readonly extensionId: string;
        readonly run: (payload: Payload) => void | Promise<void>;
    }[],
    payload: Payload,
    onFailure: (extensionId: string, message: string, error: unknown) => void,
): void {
    for (const hook of hooks) {
        void Promise.resolve()
            .then(() => hook.run(structuredClone(payload)))
            .catch((error: unknown) => {
                try {
                    onFailure(
                        hook.extensionId,
                        error instanceof Error ? error.message : String(error),
                        error,
                    );
                } catch {
                    // A broken logger must not surface as an unhandled rejection.
                }
            });
    }
}

// Line breaks collapse so a model-written title still reads as one line.
function normalizeTitle(title: unknown): string | undefined {
    if (typeof title !== "string") {
        return undefined;
    }
    const collapsed = title.replaceAll(/\s+/g, " ").trim();
    return collapsed.length === 0
            || collapsed.includes("\0")
            || Buffer.byteLength(collapsed, "utf8") > MAX_TITLE_BYTES
        ? undefined
        : collapsed;
}

function parseOneshotRequest(request: unknown): {
    readonly call: ExtensionOneshotCall;
    readonly signal?: AbortSignal;
} {
    if (typeof request !== "object" || request === null) {
        throw new Error("Invalid oneshot request");
    }
    const value = request as Record<string, unknown>;
    const assignment = value.assignment;
    if (
        typeof assignment !== "string"
        || !MODEL_ASSIGNMENTS.includes(assignment as VeraExtensionModelAssignment)
    ) {
        throw new Error(
            `Oneshot assignment must be one of ${MODEL_ASSIGNMENTS.join(", ")}`,
        );
    }
    const systemPrompt = value.systemPrompt ?? "";
    if (typeof systemPrompt !== "string") {
        throw new Error("Oneshot systemPrompt must be text");
    }
    const messages = parseMessages(value.messages);
    let bytes = Buffer.byteLength(systemPrompt, "utf8");
    for (const message of messages) {
        bytes += Buffer.byteLength(message.text, "utf8");
    }
    if (bytes > MAX_ONESHOT_TEXT_BYTES) {
        throw new Error(
            `Oneshot request text exceeds ${MAX_ONESHOT_TEXT_BYTES} bytes`,
        );
    }
    const maxTokens = value.maxTokens;
    if (
        maxTokens !== undefined
        && (typeof maxTokens !== "number"
            || !Number.isSafeInteger(maxTokens)
            || maxTokens <= 0)
    ) {
        throw new Error("Oneshot maxTokens must be a positive whole number");
    }
    const signal = value.signal;
    if (signal !== undefined && !(signal instanceof AbortSignal)) {
        throw new Error("Oneshot signal must be an AbortSignal");
    }
    return {
        call: {
            assignment: assignment as VeraExtensionModelAssignment,
            systemPrompt,
            messages,
            ...(maxTokens === undefined ? {} : { maxTokens }),
        },
        ...(signal === undefined ? {} : { signal }),
    };
}

function parseAskRequest(request: unknown): {
    readonly call: ExtensionSessionAskCall;
    readonly signal?: AbortSignal;
} {
    if (typeof request !== "object" || request === null) {
        throw new Error("Invalid session ask request");
    }
    const value = request as Record<string, unknown>;
    const sessionId = value.sessionId;
    if (typeof sessionId !== "string" || sessionId.length === 0) {
        throw new Error("Invalid session ID");
    }
    const question = value.question;
    if (typeof question !== "string" || question.trim().length === 0) {
        throw new Error("Session ask needs a question");
    }
    if (Buffer.byteLength(question, "utf8") > MAX_ONESHOT_TEXT_BYTES) {
        throw new Error(
            `Session ask question exceeds ${MAX_ONESHOT_TEXT_BYTES} bytes`,
        );
    }
    const maxTokens = value.maxTokens;
    if (
        maxTokens !== undefined
        && (typeof maxTokens !== "number"
            || !Number.isSafeInteger(maxTokens)
            || maxTokens <= 0)
    ) {
        throw new Error("Session ask maxTokens must be a positive whole number");
    }
    const signal = value.signal;
    if (signal !== undefined && !(signal instanceof AbortSignal)) {
        throw new Error("Session ask signal must be an AbortSignal");
    }
    return {
        call: {
            sessionId,
            question,
            ...(maxTokens === undefined ? {} : { maxTokens }),
        },
        ...(signal === undefined ? {} : { signal }),
    };
}

function parseInvestigateRequest(request: unknown): {
    readonly call: ExtensionInvestigateCall;
    readonly signal?: AbortSignal;
} {
    if (typeof request !== "object" || request === null) {
        throw new Error("Invalid investigate request");
    }
    const value = request as Record<string, unknown>;
    const sessionId = value.sessionId;
    if (typeof sessionId !== "string" || sessionId.length === 0) {
        throw new Error("Invalid session ID");
    }
    const question = value.question;
    if (typeof question !== "string" || question.trim().length === 0) {
        throw new Error("Investigate needs a question");
    }
    if (Buffer.byteLength(question, "utf8") > MAX_ONESHOT_TEXT_BYTES) {
        throw new Error(
            `Investigate question exceeds ${MAX_ONESHOT_TEXT_BYTES} bytes`,
        );
    }
    const timeoutMs = value.timeoutMs ?? DEFAULT_INVESTIGATE_TIMEOUT_MS;
    if (
        typeof timeoutMs !== "number"
        || !Number.isSafeInteger(timeoutMs)
        || timeoutMs <= 0
        || timeoutMs > MAX_INVESTIGATE_TIMEOUT_MS
    ) {
        throw new Error(
            `Investigate timeoutMs must be a whole number from 1 to ${MAX_INVESTIGATE_TIMEOUT_MS}`,
        );
    }
    const signal = value.signal;
    if (signal !== undefined && !(signal instanceof AbortSignal)) {
        throw new Error("Investigate signal must be an AbortSignal");
    }
    return {
        call: { sessionId, question, timeoutMs },
        ...(signal === undefined ? {} : { signal }),
    };
}

function parseMessages(value: unknown): readonly VeraExtensionOneshotMessage[] {
    if (!Array.isArray(value) || value.length === 0) {
        throw new Error("Oneshot needs at least one message");
    }
    return value.map((entry: unknown): VeraExtensionOneshotMessage => {
        if (typeof entry !== "object" || entry === null) {
            throw new Error("Invalid oneshot message");
        }
        const message = entry as Record<string, unknown>;
        if (
            (message.role !== "user" && message.role !== "assistant")
            || typeof message.text !== "string"
        ) {
            throw new Error("Oneshot messages need a user or assistant role and text");
        }
        return { role: message.role, text: message.text };
    });
}
