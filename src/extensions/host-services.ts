import type { SessionCaller } from "./session-supervisor.ts";
import type {
    VeraInvestigateResult,
    VeraSessionAskResult,
    VeraSessionSendOutcome,
    VeraSessionStopOutcome,
    VeraSessionShowOutcome,
    VeraSessionTitleOutcome,
} from "../sdk/extensions.ts";
import {
    MAX_SESSION_TITLE_BYTES,
    normalizeSessionTitle,
} from "../store/session-title.ts";
import type {
    ContextSizeTriggerHook,
    PreCompactHook,
    SessionEndHook,
    SessionUpdatedHook,
    SubagentFinishedHook,
    TurnFinishedHook,
    TurnFinishedHookPayload,
} from "../sdk/hooks.ts";

const MAX_QUESTION_BYTES = 256 * 1024;
const MAX_SHOW_TARGET_LENGTH = 100;
const MAX_EXTENSION_MESSAGE_BYTES = 16 * 1024;
const DEFAULT_INVESTIGATE_TIMEOUT_MS = 5 * 60_000;
const MAX_INVESTIGATE_TIMEOUT_MS = 15 * 60_000;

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
    setSessionTitle(
        sessionId: string,
        title: string,
    ): Promise<VeraSessionTitleOutcome>;
    showInSession(
        sessionId: string,
        target: string,
    ): Promise<VeraSessionShowOutcome>;
    /** The page server base URL, ending in `/`, while it is listening. */
    pageServerUrl?(): string | undefined;
    askSession(
        call: ExtensionSessionAskCall,
        signal: AbortSignal,
    ): Promise<VeraSessionAskResult>;
    sendToSession(
        extensionId: string,
        sessionId: string,
        text: string,
        delivery: ExtensionMessageDelivery,
    ): Promise<VeraSessionSendOutcome>;
    stopSession(
        caller: SessionCaller,
        sessionId: string,
        reason: string,
    ): Promise<VeraSessionStopOutcome>;
    investigate(
        call: ExtensionInvestigateCall,
        signal: AbortSignal,
    ): Promise<VeraInvestigateResult>;
}

export interface ExtensionMessageDelivery {
    /** The sending extension's directory, which the supervisor check reads. */
    readonly directory?: string;
    /** The running turn is to read the message. */
    readonly atNextStep: boolean;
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
        const normalized = normalizeSessionTitle(title);
        if (normalized === undefined) {
            throw new Error(
                `Session title must be 1 to ${MAX_SESSION_TITLE_BYTES} bytes of text`,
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
        caller: SessionCaller,
        sessionId: unknown,
        text: unknown,
        options?: unknown,
    ): Promise<VeraSessionSendOutcome> {
        requireSessionId(sessionId);
        requireMessageText(text, "Session message");
        const delivery = {
            atNextStep: asksForNextStep(options),
            ...(caller.directory === undefined ? {} : { directory: caller.directory }),
        };
        return this.require().sendToSession(caller.extensionId, sessionId, text, delivery);
    }

    async stopSession(
        caller: SessionCaller,
        sessionId: unknown,
        reason: unknown,
    ): Promise<VeraSessionStopOutcome> {
        requireSessionId(sessionId);
        requireMessageText(reason, "Stop reason");
        return this.require().stopSession(caller, sessionId, reason);
    }

    pageServerUrl(): string | undefined {
        if (this.closed.signal.aborted) return undefined;
        return this.services?.pageServerUrl?.();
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
    notifyObservers(hooks, payload, (extensionId, message) => {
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
    if (Buffer.byteLength(question, "utf8") > MAX_QUESTION_BYTES) {
        throw new Error(
            `Session ask question exceeds ${MAX_QUESTION_BYTES} bytes`,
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
    if (Buffer.byteLength(question, "utf8") > MAX_QUESTION_BYTES) {
        throw new Error(
            `Investigate question exceeds ${MAX_QUESTION_BYTES} bytes`,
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

function requireSessionId(sessionId: unknown): asserts sessionId is string {
    if (typeof sessionId !== "string" || sessionId.length === 0) {
        throw new Error("Invalid session ID");
    }
}

function requireMessageText(text: unknown, name: string): asserts text is string {
    if (
        typeof text !== "string"
        || text.trim().length === 0
        || Buffer.byteLength(text, "utf8") > MAX_EXTENSION_MESSAGE_BYTES
    ) {
        throw new Error(`${name} must be 1 to ${MAX_EXTENSION_MESSAGE_BYTES} bytes of text`);
    }
}

function asksForNextStep(options: unknown): boolean {
    if (options === undefined) return false;
    if (typeof options !== "object" || options === null) throw new Error("Invalid session message options");
    const deliver = (options as { readonly deliver?: unknown }).deliver;
    if (deliver !== undefined && deliver !== "next_step") {
        throw new Error('Session message delivery must be "next_step"');
    }
    return deliver === "next_step";
}
