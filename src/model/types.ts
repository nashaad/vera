import type { ProviderFailureKind } from "./provider-failure.ts";

export interface ModelSource {
    readonly provider: string;
    readonly api: string;
    readonly model: string;
    readonly responseModel?: string;
}

export interface TextContent {
    readonly type: "text";
    readonly text: string;
}

export type ModelImageMediaType =
    | "image/png"
    | "image/jpeg"
    | "image/gif"
    | "image/webp";

export interface ImageContent {
    readonly type: "image";
    readonly mediaType: ModelImageMediaType;
    readonly data: Uint8Array;
}

export interface ImageAttachmentContent {
    readonly type: "image_attachment";
    readonly attachmentId: string;
}

export type UserContent = TextContent | ImageAttachmentContent;

export interface ThinkingContent {
    readonly type: "thinking";
    readonly text: string;
    readonly signature?: string;
}

export interface ToolCallContent {
    readonly type: "tool_call";
    readonly id: string;
    readonly name: string;
    readonly input: Readonly<Record<string, unknown>>;
    readonly signature?: string;
}

export type AssistantContent = TextContent | ThinkingContent | ToolCallContent;

export interface UserMessage {
    readonly role: "user";
    readonly content: readonly UserContent[];
    readonly internal?: boolean;
    /**
     * The user's own words the approval classifier reads for this message.
     * On a message another agent wrote, these are the words the user gave that agent, or empty when there are none.
     */
    readonly approvalUserText?: string;
    readonly contextSource?: "session_start" | HookContextPhase;
    /** The extension whose hook added this context, when one is known. */
    readonly hookSource?: string;
    /** The hook's own one-line row text; the context itself is never shown. */
    readonly hookDisplay?: string;
    /** Compaction may summarize history before this message, never across it. */
    readonly compactionBarrier?: boolean;
    /** Stored raw; the model request wraps it as a message sent while the turn was running. */
    readonly arrivedDuringTurn?: boolean;
    /** Set when another person's words were forwarded into this session. Clients own the label. */
    readonly forwardedFrom?: string;
    /** The session that sent this as a prompt rather than the person typing it. */
    readonly sourceAgentId?: string;
    /** Marks the opening message of a project thread, written by its coordinator. Stored for clients; the model never reads it. */
    readonly brief?: ThreadBrief;
}

export interface ThreadBrief {
    readonly descriptionPath: string;
}

export interface ModelInputUserMessage {
    readonly role: "user";
    readonly content: readonly (UserContent | ImageContent)[];
    readonly internal?: boolean;
    readonly compactionBarrier?: boolean;
}

/**
 * A request that ran on something other than what was asked for, either a
 * coarser reasoning effort or a different model.
 */
export interface ModelSubstitution {
    /** The model the request was aimed at when the substitution happened. */
    readonly model: string;
    /** What was asked for: an effort level, or a model reference. */
    readonly requested: string;
    /**
     * What the retry actually ran on. Absent on an effort substitution means
     * no reasoning level was sent at all, so the provider default applied.
     */
    readonly using?: string;
    /** The provider's own wording for the refusal, or the failure that forced it. */
    readonly reason: string;
    readonly scope: "effort" | "model";
}

export type ClassifierFailureKind =
    | ProviderFailureKind
    | "no_route"
    | "unreadable"
    | "undescribed";

/** Why the model request that ended a turn failed. */
export interface ModelFailure {
    /** provider/model */
    readonly model: string;
    readonly kind: ProviderFailureKind;
    readonly statusCode?: number;
    /** The provider's own wording, when it gave one. */
    readonly providerMessage?: string;
    readonly resetsAt?: number;
}

/** Why the approval classifier gave no decision. */
export interface ClassifierFailure {
    readonly tool: string;
    /** Absent when no classifier model was configured. */
    readonly classifier?: string;
    readonly kind: ClassifierFailureKind;
    /** The provider's own wording, when it gave one. */
    readonly detail?: string;
    readonly resetsAt?: number;
    readonly timeoutMs?: number;
}

export type ClassifierRiskLevel = "low" | "medium" | "high" | "critical";

export const CLASSIFIER_RISK_LEVELS: readonly ClassifierRiskLevel[] = [
    "low",
    "medium",
    "high",
    "critical",
];

export interface ClassifierDenial {
    readonly kind: "denied";
    readonly riskLevel: ClassifierRiskLevel;
    readonly reason: string;
}

export interface ClassifierCancelled {
    readonly kind: "cancelled";
}

// The turn's ClassifierFailure says what went wrong.
export interface ClassifierFailed {
    readonly kind: "failed";
}

/** Why the approval classifier kept a tool call from running. */
export type ClassifierOutcome = ClassifierDenial | ClassifierCancelled | ClassifierFailed;

export function isClassifierOutcome(value: unknown): value is ClassifierOutcome {
    if (typeof value !== "object" || value === null) return false;
    const outcome = value as Record<string, unknown>;
    if (outcome.kind === "cancelled" || outcome.kind === "failed") return true;
    return outcome.kind === "denied"
        && CLASSIFIER_RISK_LEVELS.some((level) => level === outcome.riskLevel)
        && typeof outcome.reason === "string"
        && outcome.reason.trim().length > 0;
}

/**
 * One wording for every surface. The same sentence is what a client shows
 * live, what an exported transcript keeps, and what a subagent notice carries,
 * so a substitution reads the same way wherever it is found again.
 *
 * Each sentence names three things and nothing else: what was asked for, what
 * ran instead, and why. `using` absent means nothing ran in its place, so the
 * sentence says that rather than naming a level or model that never existed.
 */
export function formatModelSubstitution(
    substitution: ModelSubstitution,
): string {
    const { model, requested, using, reason } = substitution;
    if (substitution.scope === "model") {
        return using === undefined
            ? `Requested model ${requested}, and nothing ran in its place,`
                + ` because ${reason}.`
            : `Requested model ${requested}, ran ${using} instead,`
                + ` because ${reason}.`;
    }
    const on = model.length === 0 ? "" : ` on ${model}`;
    return using === undefined
        ? `Requested reasoning effort "${requested}"${on}, ran with no`
            + ` reasoning level at all, because ${reason}.`
        : `Requested reasoning effort "${requested}"${on}, ran at`
            + ` "${using}" instead, because ${reason}.`;
}

/** Hook phases whose added context is stored as its own message. */
export type HookContextPhase = "pre_turn" | "turn_ending";

export const MAX_HOOK_DISPLAY_CHARS = 200;

// One line of plain text: no line breaks, control or bidi characters. Counts code points.
export function isHookDisplay(value: unknown): value is string {
    return typeof value === "string"
        && value.length > 0
        && Array.from(value).length <= MAX_HOOK_DISPLAY_CHARS
        && !/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value);
}

export function formatHookContext(
    phase: HookContextPhase,
    source: string | undefined,
    display?: string,
): string {
    if (display !== undefined) {
        return source === undefined ? display : `${display} · ${source}`;
    }
    const who = source ?? "A hook";
    return phase === "turn_ending" ? `${who} continued the turn` : `${who} added context`;
}

export interface TurnTiming {
    readonly durationMs: number;
    readonly finishedAt: number;
}

export function isTurnTiming(value: unknown): value is TurnTiming {
    if (typeof value !== "object" || value === null) return false;
    const timing = value as Record<string, unknown>;
    return typeof timing.durationMs === "number"
        && Number.isFinite(timing.durationMs)
        && timing.durationMs >= 0
        && typeof timing.finishedAt === "number"
        && Number.isFinite(timing.finishedAt)
        && Math.abs(timing.finishedAt) <= 8.64e15;
}

export type StopCause = "host_stopped" | "host_stopped_unexpectedly";

export function isStopCause(value: unknown): value is StopCause {
    return value === "host_stopped" || value === "host_stopped_unexpectedly";
}

export interface AssistantMessage {
    readonly role: "assistant";
    /** Model-visible context that clients must not render as local transcript. */
    readonly internal?: boolean;
    readonly content: readonly AssistantContent[];
    readonly source: ModelSource;
    readonly usage: ModelUsage;
    /** Wall time spent obtaining this response, including its recovery path. */
    readonly durationMs?: number;
    // Present only on the final response of a whole turn.
    readonly turnTiming?: TurnTiming;
    readonly stopReason: ModelStopReason;
    readonly stopCause?: StopCause;
    readonly errorMessage?: string;
    // An aborted turn that a queue release stopped to run the released prompts.
    readonly steered?: true;
    /**
     * Carried on the message so a substitution survives replay: the transcript
     * is projected from stored messages, not from the update stream.
     */
    readonly substitutions?: readonly ModelSubstitution[];
    /** Carried on the message for the same reason as substitutions. */
    readonly classifierFailure?: ClassifierFailure;
    readonly modelFailure?: ModelFailure;
}

export interface ToolResultMessage {
    readonly role: "tool_result";
    /** Model-visible context that clients must not render as local transcript. */
    readonly internal?: boolean;
    readonly toolCallId: string;
    readonly toolName: string;
    readonly content: readonly TextContent[];
    readonly isError: boolean;
    readonly exitCode?: number;
    /** Host-runtime process identity; omitted from provider request projection. */
    readonly processId?: string;
    readonly presentation?: ToolPresentation;
    /**
     * Durable pointer to the original output. The engine uses it only when
     * assembling an aged model context; providers never receive it.
     */
    readonly toolResultSource?: ToolResultSource;
    /** Carried on the message so the reason survives replay; providers never receive it. */
    readonly classifierOutcome?: ClassifierOutcome;
    /** The tool never ran; the content says why. */
    readonly withheld?: true;
}

export interface ToolResultSource {
    /** Byte length of the complete output before any per-result ceiling. */
    readonly originalBytes: number;
    /** The owner-only spill file containing the complete output. */
    readonly spillPath?: string;
}

/** Results at or below this size remain verbatim for the life of a session. */
export const TOOL_RESULT_VERBATIM_FLOOR_BYTES = 2 * 1024;

export interface UnifiedDiffPresentation {
    readonly kind: "unified_diff";
    readonly path: string;
    readonly patch: string;
    // The file sits in the session's scratch directory: working notes, not user files.
    readonly scratch?: true;
}

export interface ToolNoticeLink {
    readonly title: string;
    // An extension sends one of its own page ids; the host rewrites it to `/x/<extension>/<page>`.
    readonly page: string;
    readonly query?: Readonly<Record<string, string>>;
}

export const MAX_NOTICE_LINK_TITLE_LENGTH = 120;
export const MAX_NOTICE_LINK_QUERY_ENTRIES = 8;
export const MAX_NOTICE_LINK_QUERY_VALUE_LENGTH = 200;

export interface ToolNoticePresentation {
    readonly kind: "tool_notice";
    readonly text: string;
    readonly link?: ToolNoticeLink;
    readonly action?: "open_browser";
}

export function isToolNoticeLink(value: unknown): value is ToolNoticeLink {
    if (typeof value !== "object" || value === null) return false;
    const link = value as Record<string, unknown>;
    if (
        typeof link.title !== "string"
        || link.title.trim().length === 0
        || link.title.length > MAX_NOTICE_LINK_TITLE_LENGTH
        || typeof link.page !== "string"
        || !/^\/?[A-Za-z0-9._/-]{1,200}$/.test(link.page)
    ) {
        return false;
    }
    if (link.query === undefined) return true;
    if (typeof link.query !== "object" || link.query === null || Array.isArray(link.query)) return false;
    const entries = Object.entries(link.query);
    return entries.length <= MAX_NOTICE_LINK_QUERY_ENTRIES
        && entries.every(([name, text]) => /^[A-Za-z0-9._-]{1,40}$/.test(name)
            && typeof text === "string"
            && text.length <= MAX_NOTICE_LINK_QUERY_VALUE_LENGTH);
}

export interface ChecklistItem {
    readonly text: string;
    readonly done: boolean;
    // Done after this write and open (or absent) before it.
    readonly justDone?: true;
}

export interface ChecklistPresentation {
    readonly kind: "checklist";
    readonly path: string;
    readonly title?: string;
    readonly items: readonly ChecklistItem[];
}

export type ToolPresentation =
    | UnifiedDiffPresentation
    | ToolNoticePresentation
    | ChecklistPresentation;

export function isToolPresentation(value: unknown): value is ToolPresentation {
    if (typeof value !== "object" || value === null) return false;
    const presentation = value as Record<string, unknown>;
    if (presentation.kind === "unified_diff") {
        return typeof presentation.path === "string"
            && presentation.path.length > 0
            && typeof presentation.patch === "string"
            && presentation.patch.length > 0
            && (presentation.scratch === undefined
                || presentation.scratch === true);
    }
    if (presentation.kind === "checklist") {
        return typeof presentation.path === "string"
            && presentation.path.length > 0
            && (presentation.title === undefined
                || typeof presentation.title === "string")
            && Array.isArray(presentation.items)
            && presentation.items.length > 0
            && presentation.items.every(isChecklistItem);
    }
    return presentation.kind === "tool_notice"
        && typeof presentation.text === "string"
        && presentation.text.trim().length > 0
        && (presentation.link === undefined || isToolNoticeLink(presentation.link))
        && (presentation.action === undefined || presentation.action === "open_browser");
}

function isChecklistItem(value: unknown): value is ChecklistItem {
    if (typeof value !== "object" || value === null) return false;
    const item = value as Record<string, unknown>;
    return typeof item.text === "string"
        && typeof item.done === "boolean"
        && (item.justDone === undefined || item.justDone === true);
}

export type ModelMessage = UserMessage | AssistantMessage | ToolResultMessage;

export type ModelInputToolResultMessage =
    Omit<ToolResultMessage, "presentation" | "processId" | "toolResultSource" | "exitCode">;

export type ModelInputMessage =
    | ModelInputUserMessage
    | Omit<AssistantMessage, "stopCause">
    | ModelInputToolResultMessage;

export interface ModelUsage {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens: number;
    // Part of inputTokens, like cachedInputTokens. Absent when the provider does not report writes.
    readonly cacheWriteInputTokens?: number;
    readonly reasoningTokens: number;
    readonly totalTokens: number;
    readonly cost?: number;
}

export type ModelStopReason =
    | "stop"
    | "length"
    | "tool_use"
    | "content_filter"
    | "aborted"
    | "error";

export interface ModelTool {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Readonly<Record<string, unknown>>;
}

/**
 * A reasoning level, as the provider names it (e.g. "off", "low", "xhigh",
 * "ultra"). Vera does not police this against a fixed word list: what a
 * level is called, and how many a model offers, is a fact about that model,
 * not a property of this type. Whether a given string is valid for a
 * specific (provider, model) is decided against that model's own level
 * list, not here.
 */
export type ModelReasoningEffort = string;

/** What a request is for: a main session's turn, a spawned session's turn, or a side call. */
export type ModelRequestRole = "lead" | "worker" | "chore";

export interface ModelRequest {
    readonly requestRole?: ModelRequestRole;
    readonly provider?: string;
    readonly model: string;
    readonly maxTokens?: number;
    readonly reasoningEffort?: ModelReasoningEffort;
    readonly systemPrompt?: string;
    readonly messages: readonly ModelInputMessage[];
    readonly tools?: readonly ModelTool[];
    // Stable per conversation; providers that route or cache by key use it so repeat prefixes hit.
    readonly cacheKey?: string;
    // The session a side call belongs to. Unlike cacheKey it has no effect on caching.
    readonly sessionId?: string;
    // The same for every request in one turn, and new for the next turn.
    readonly turnId?: string;
    // Absent means "short". "none" also withholds the key.
    readonly cacheRetention?: import("./prompt-cache.ts").CacheRetention;
    /** Namespaced provider-body fields contributed outside the engine. */
    readonly bodyExtensions?: Readonly<Record<string, import("../sdk/json.ts").JsonValue>>;
    readonly signal?: AbortSignal;
}

export interface StreamStartEvent {
    readonly type: "start";
}

export interface TextStartEvent {
    readonly type: "text_start";
    readonly contentIndex: number;
}

export interface TextDeltaEvent {
    readonly type: "text_delta";
    readonly contentIndex: number;
    readonly text: string;
}

export interface TextEndEvent {
    readonly type: "text_end";
    readonly contentIndex: number;
}

export interface ThinkingStartEvent {
    readonly type: "thinking_start";
    readonly contentIndex: number;
}

export interface ThinkingDeltaEvent {
    readonly type: "thinking_delta";
    readonly contentIndex: number;
    readonly text: string;
}

export interface ThinkingEndEvent {
    readonly type: "thinking_end";
    readonly contentIndex: number;
}

export interface ToolCallStartEvent {
    readonly type: "tool_call_start";
    readonly contentIndex: number;
}

export interface ToolCallDeltaEvent {
    readonly type: "tool_call_delta";
    readonly contentIndex: number;
    readonly argumentsDelta: string;
}

export interface ToolCallEndEvent {
    readonly type: "tool_call_end";
    readonly contentIndex: number;
    readonly toolCall: ToolCallContent;
}

/**
 * The request went out asking for a reasoning level other than the one the
 * caller named, because the model's own level list does not contain it.
 *
 * Emitted rather than folded silently: a level the user chose and a level the
 * adapter settled on are different facts, and the second one is the one that
 * cost them money. Carries no model name; recovery names the model, which is
 * the only layer that knows which one the request finally went to.
 */
export interface EffortSubstitutedEvent {
    readonly type: "effort_substituted";
    readonly requested: string;
    /** Absent means no level was sent at all. */
    readonly using?: string;
    readonly reason: string;
}

export interface StreamDoneEvent {
    readonly type: "done";
    readonly message: AssistantMessage;
}

export interface StreamErrorEvent {
    /** Terminal event. Any content blocks without an end event are incomplete. */
    readonly type: "error";
    readonly error: Error;
    readonly message: AssistantMessage;
}

export type ModelStreamEvent =
    | StreamStartEvent
    | TextStartEvent
    | TextDeltaEvent
    | TextEndEvent
    | ThinkingStartEvent
    | ThinkingDeltaEvent
    | ThinkingEndEvent
    | ToolCallStartEvent
    | ToolCallDeltaEvent
    | ToolCallEndEvent
    | EffortSubstitutedEvent
    | StreamDoneEvent
    | StreamErrorEvent;

export interface ModelStream extends AsyncIterable<ModelStreamEvent> {
    result(): Promise<AssistantMessage>;
}

export interface ModelAdapter {
    /** The provider's blanket answer, used only when the model has none. */
    readonly supportsImageInput?: boolean;
    /**
     * Per-model, because image support is a fact about a model and not about
     * the endpoint it is reached through: one OpenRouter key serves models
     * that take images and models that do not. Undefined means unstated, and
     * the caller should let the request through rather than refuse it.
     */
    imageInputSupport?(model: string): boolean | undefined;
    supportsImageInputFor?(provider: string, model: string): boolean;
    /**
     * Return a stream immediately. Provider failures belong in its terminal
     * error event so the engine can apply recovery without provider knowledge.
     */
    stream(request: ModelRequest): ModelStream;
}

export function emptyUsage(): ModelUsage {
    return {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
    };
}
