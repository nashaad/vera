import type { JsonValue } from "./hooks.ts";
import type {
    HookFailureOptions,
    ModelRequestHook,
    PostToolUseHook,
    PreToolUseHook,
    PreTurnHook,
    TurnEndingHook,
    SessionStartHook,
    PreCompactHook,
    ContextSizeTriggerHook,
    SessionEndHook,
    SubagentFinishedHook,
    SessionUpdatedHook,
    TurnFinishedHook,
} from "./hooks.ts";
import type { ExtensionCommandBody } from "../extensions/commands.ts";
import type {
    StatusLineSegment,
    StatusLineSnapshot,
} from "../extensions/status-line.ts";
import type { ModelReasoningEffort } from "../model/types.ts";
import type { ToolPresentation } from "../model/types.ts";
import type { PermissionInputSpec } from "../tools/types.ts";
import type { VeraClientExperimentalTui } from "./experimental-tui.ts";
import type { VeraClientContextSnapshot } from "./context.ts";
import type { ModelMiddleware } from "./model-middleware.ts";
import type { NoticeFacts } from "../engine/notice-facts.ts";

export interface VeraExtensionApi {
    readonly config: JsonValue;
    readonly commands: VeraExtensionCommands;
    readonly tools: VeraExtensionTools;
    readonly agents: VeraExtensionAgents;
    readonly hooks: VeraExtensionHooks;
    readonly sessions: VeraExtensionSessions;
    readonly search: VeraExtensionSearch;
    readonly requests: VeraExtensionRequests;
    readonly storage: VeraExtensionStorage;
    /**
     * The address of a page this extension declares in `contributes.pages`.
     * Undefined until the page server is listening, and after it exits.
     */
    pageUrl(pageId: string): string | undefined;
    onDispose(dispose: VeraExtensionDisposer): void;
}

export interface VeraSearchResult {
    readonly title: string;
    readonly url: string;
    readonly snippet: string;
}

export interface VeraSearchRequest {
    readonly query: string;
    readonly count: number;
    /** The saved key, or the value of `keyEnv`. Undefined when neither is set. */
    readonly key: string | undefined;
    readonly signal: AbortSignal;
}

export interface VeraSearchProviderInfo {
    /** Lowercase letters, digits, and dashes. Unique across all extensions. */
    readonly id: string;
    readonly label: string;
    readonly requiresKey: boolean;
    /** Environment variable read when no key is saved. */
    readonly keyEnv?: string;
}

/** A web search backend, registered from `activate`. */
export interface VeraSearchProvider extends VeraSearchProviderInfo {
    search(request: VeraSearchRequest): Promise<readonly VeraSearchResult[]>;
}

export interface VeraExtensionSearch {
    /** Needs `search.providers.register`. */
    registerProvider(provider: VeraSearchProvider): VeraExtensionDisposer;
    /** Needs `search.providers.use`. */
    providers(): readonly VeraSearchProvider[];
}

export interface VeraExtensionHostRequestOrigin {
    readonly kind: "host" | "host-extension" | "page-module";
}

export interface VeraExtensionPageRequestOrigin {
    readonly kind: "extension-page";
    readonly extensionId: string;
    readonly pageId: string;
}

export type VeraExtensionRequestOrigin = VeraExtensionHostRequestOrigin | VeraExtensionPageRequestOrigin;

export interface VeraExtensionRequestContext {
    readonly signal: AbortSignal;
    readonly origin: VeraExtensionRequestOrigin;
    readonly caller?: string;
}

export type VeraExtensionRequestHandler = (
    payload: JsonValue,
    context: VeraExtensionRequestContext,
) => JsonValue | Promise<JsonValue>;

export interface VeraExtensionRequests {
    /** Needs `requests.handle`. Register during activation. */
    handle(name: string, handler: VeraExtensionRequestHandler): VeraExtensionDisposer;
    call(extensionId: string, name: string, payload?: JsonValue, signal?: AbortSignal): Promise<JsonValue>;
}

/**
 * How a session is named, addressed, and stamped on shells. The host stores
 * the result as an opaque identity; it does not parse the name format.
 */
export interface SessionIdentity {
    readonly name: string;
    /** Addressing key. The host reserves it permanently to one session. */
    readonly key: string;
}

export interface SessionIdentityMintRequest {
    /** True when the key is already reserved and must not be returned. */
    readonly taken: (key: string) => boolean;
}

export interface SessionIdentityProvider {
    /** Names a session whose id the caller supplied. */
    mint(request: SessionIdentityMintRequest): SessionIdentity;
    /**
     * Prefix of an id the host mints, such as `sable-delta`. The host appends
     * a hyphen and 16 random hex characters, and the id becomes the session's
     * name. Lowercase words joined by hyphens, 40 characters at most; anything
     * else makes the host mint a UUID id and call `mint` instead. Without
     * this, host-minted ids are UUIDs.
     */
    nickname?(): string;
    /** Addressing key for a name-shaped value, or `null` when it is not one. */
    keyOf?(value: string): string | null;
}

/** `named` means the session already has a name, or once had one the user cleared. */
export type VeraSessionTitleOutcome = "set" | "named" | "not_found";

/** `queued` means the message is in the session's inbox; its admission rules decide whether a turn starts. */
export type VeraSessionSendOutcome = "queued" | "not_found";

/** `idle` means no turn was running, or it was already stopping. */
export type VeraSessionStopOutcome = "stopped" | "idle" | "not_found";

export interface VeraSessionSendOptions {
    /**
     * Refused for every extension but the `vera.activmem` included with Vera.
     * A running turn reads the message before its next model request instead of after the turn.
     */
    readonly deliver?: "next_step";
}

/** How many attached clients were told to open the screen. `terminalCannot` counts terminals that have no such screen. */
export interface VeraSessionShowOutcome {
    readonly window: number;
    readonly terminal: number;
    readonly terminalCannot: number;
}

export interface VeraSessionAskRequest {
    readonly sessionId: string;
    readonly question: string;
    readonly maxTokens?: number;
    readonly signal?: AbortSignal;
}

export interface VeraSessionAskResult {
    readonly text: string;
    readonly model: string;
    readonly provider?: string;
}

export interface VeraExtensionSessions {
    registerState(read: (sessionId: string) => import("../extensions/session-state.ts").ExtensionSessionState): VeraExtensionDisposer;
    registerIdentity(provider: SessionIdentityProvider): VeraExtensionDisposer;
    /** Needs `sessions.title`. Names a session that has never been named. Only usable after activation. */
    setTitle(sessionId: string, title: string): Promise<VeraSessionTitleOutcome>;
    /**
     * Needs `sessions.ask`. Asks an open session's own model one question on
     * top of its last request. Nothing is added to the session but billing,
     * no tool runs, and it never falls back to another model.
     */
    ask(request: VeraSessionAskRequest): Promise<VeraSessionAskResult>;
    /**
     * Needs `sessions.send`. Puts text in an open session's inbox, from this
     * extension. The text is what the session's model reads. It never counts
     * as the user's words.
     */
    send(sessionId: string, text: string, options?: VeraSessionSendOptions): Promise<VeraSessionSendOutcome>;
    /**
     * Refused for every extension but the `vera.activmem` included with Vera,
     * which also needs `sessions.send`. Ends the running turn, including a
     * compaction inside it, and records the reason in the conversation. The
     * session then starts no turn by itself until a user prompt, or until the
     * same extension sends it a message after this call returns. That message
     * starts a turn that reads the reason first, unless the user pressed Stop
     * since, or prompts the user had queued are still held. Throws when a
     * session process does not answer, so the turn may still be running, and
     * when the turn was stopped but the reason was not recorded.
     */
    stop(sessionId: string, reason: string): Promise<VeraSessionStopOutcome>;
    /**
     * Needs `sessions.show`. Asks the windows and terminals attached to a
     * session to open one of Vera's own screens, by the id Vera lists for it.
     * Nothing is changed or answered, and a client that attaches later is not told.
     */
    show(sessionId: string, target: string): Promise<VeraSessionShowOutcome>;
}

/**
 * Where an extension keeps its own state, one directory per extension, created
 * on first read. `profile` belongs to the installation the user selected and is
 * the default; `machine` is for the rare state that has to be one picture for
 * the whole machine no matter which profile is running.
 */
export interface VeraExtensionStorage {
    readonly profile: string;
    readonly machine: string;
}

export type VeraExtensionDisposer = () => void | Promise<void>;

export interface VeraExtensionModule {
    activate(vera: VeraExtensionApi): void | Promise<void>;
}

export interface VeraExtensionCommands {
    register(spec: VeraExtensionCommandSpec): void;
}

export interface VeraExtensionTools {
    register(spec: VeraExtensionToolSpec): void;
    /**
     * Replaces the description of a tool this extension registered. Throws for
     * another extension's tool or a name it did not register. The same text is
     * a no-op. The change reaches the model's next request; a restarted host
     * uses the description the extension registers.
     */
    setDescription(name: string, description: string): void;
    onProcessOutcome(handler: VeraExtensionProcessOutcomeHandler): void;
}

/**
 * Agents an extension ships.
 *
 * The lowest-precedence source: a file of the same name in the repo or the
 * user's profile shadows it, and the `[d]` writer refuses it, because there is
 * no file of the extension's to write into.
 */
export interface VeraExtensionAgents {
    register(spec: VeraExtensionAgentSpec): void;
    /**
     * Needs `agents.investigate`. Runs the explorer agent on `readonly` as a
     * hidden child of an open session and returns its final reply. Only usable after activation.
     */
    investigate(request: VeraInvestigateRequest): Promise<VeraInvestigateResult>;
}

export interface VeraInvestigateRequest {
    readonly sessionId: string;
    readonly question: string;
    /** Defaults to 5 minutes; at most 15. */
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
}

export type VeraInvestigateOutcome =
    | "answered"
    | "failed"
    | "cancelled"
    | "timed_out";

export interface VeraInvestigateResult {
    readonly outcome: VeraInvestigateOutcome;
    /** Empty unless the outcome is `answered`. */
    readonly text: string;
    readonly error?: string;
    /** Absent unless the run returned; a cancelled or timed-out run may leave an unnamed child. */
    readonly runSessionId?: string;
}

export interface VeraExtensionAgentSpec {
    readonly name: string;
    readonly description?: string;
    readonly instructions: string;
    readonly subagentAssignment?: string;
    /** Omitted means every tool. Present is a restriction to exactly these. */
    readonly tools?: readonly string[];
    readonly skills?: readonly string[];
    readonly posture?: string;
    readonly forbiddenAccess?: readonly string[];
    readonly defaultPair?: {
        readonly name: string;
        readonly effort?: string;
    };
    readonly nudges?: readonly {
        readonly on: string;
        readonly text: string;
    }[];
    /** True when only this extension starts the agent. The host leaves it out of every agent list and refuses it by name from a user or a model. */
    readonly hidden?: boolean;
}

export interface VeraExtensionHooks {
    registerModelMiddleware(middleware: ModelMiddleware, options?: never): VeraExtensionDisposer;
    registerPreToolUse(hook: PreToolUseHook, options?: HookFailureOptions): VeraExtensionDisposer;
    registerPostToolUse(hook: PostToolUseHook, options?: HookFailureOptions): VeraExtensionDisposer;
    registerPreTurn(hook: PreTurnHook, options?: HookFailureOptions): VeraExtensionDisposer;
    /** Needs `hooks.turn_ending`. */
    registerTurnEnding(hook: TurnEndingHook, options?: HookFailureOptions): VeraExtensionDisposer;
    registerSessionStart(hook: SessionStartHook, options?: HookFailureOptions): VeraExtensionDisposer;
    /** Needs `hooks.turn_finished`. */
    registerTurnFinished(hook: TurnFinishedHook, options?: HookFailureOptions): VeraExtensionDisposer;
    /** Needs `hooks.session_updated`. */
    registerSessionUpdated(hook: SessionUpdatedHook, options?: HookFailureOptions): VeraExtensionDisposer;
    /** Needs `hooks.pre_compact`. */
    registerPreCompact(hook: PreCompactHook, options?: HookFailureOptions): VeraExtensionDisposer;
    /** Needs `hooks.context_size_trigger`. */
    registerContextSizeTrigger(hook: ContextSizeTriggerHook, options?: HookFailureOptions): VeraExtensionDisposer;
    /** Needs `hooks.session_end`. */
    registerSessionEnd(hook: SessionEndHook, options?: HookFailureOptions): VeraExtensionDisposer;
    /** Needs `hooks.subagent_finished`. */
    registerSubagentFinished(hook: SubagentFinishedHook, options?: HookFailureOptions): VeraExtensionDisposer;
    registerModelRequest(
        namespace: string,
        hook: ModelRequestHook,
        options?: never,
    ): VeraExtensionDisposer;
    registerCommand(spec: VeraExtensionCommandHookSpec): VeraExtensionDisposer;
}

export interface VeraExtensionCommandHookSpec {
    /** A Vera phase, or, when `protocol` is not `"vera"`, that protocol's event name such as `"Stop"`. */
    readonly phase:
        | "pre_tool_use"
        | "post_tool_use"
        | "session_start"
        | "pre_turn"
        | "turn_ending"
        | "pre_compact"
        | "context_size_trigger"
        | "session_end"
        | "subagent_finished"
        | "PreToolUse"
        | "SessionStart"
        | "UserPromptSubmit"
        | "Stop"
        | "SubagentStop"
        | "PreCompact"
        | "SessionEnd";
    /** Executable plus arguments; never interpreted by a shell. */
    readonly argv: readonly string[];
    /** Wire format used on stdin/stdout. Defaults to Vera's native format. */
    readonly protocol?: "vera" | "claude";
    readonly timeoutMs?: number;
    readonly onFailure?: HookFailureOptions["onFailure"];
}

export interface VeraExtensionToolSpec {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Readonly<Record<string, unknown>>;
    readonly parallel?: boolean;
    readonly permissionOperation?: string;
    readonly permissionInputs?: readonly PermissionInputSpec[];
    /** A required string input checked as a shell command. */
    readonly commandInput?: string;
    /** Restrict this tool to sessions that were not spawned by another agent. */
    readonly invocation?: "top_level";
    /** Offer and run this tool only while one of these agents is selected. */
    readonly agents?: readonly string[];
    /**
     * False leaves the tool out of every session until the user sets it to
     * `always` in the `tool_loading` setting. Absent means on.
     */
    readonly enabledByDefault?: boolean;
    /** Per-call deadline. Omitted uses the registry default. */
    readonly timeoutMs?: number;
    readonly run: VeraExtensionToolHandler;
}

export interface VeraExtensionProcessOutcome {
    readonly processId: string;
    readonly description: string;
    readonly pid: number;
    readonly startedAt: string;
    readonly outcome: "settled" | "interrupted";
    readonly elapsedMs?: number;
    readonly exitCode?: number;
    readonly outputTail?: string;
    readonly outputTruncated?: boolean;
    readonly cleanupWarning?: readonly number[];
}

export type VeraExtensionProcessOutcomeHandler = (
    outcome: VeraExtensionProcessOutcome,
    signal: AbortSignal,
) => string | Promise<string>;

export interface VeraExtensionProcessSnapshot {
    readonly processId: string;
    readonly pid: number;
    readonly status: "running" | "exited";
    readonly elapsedMs: number;
    readonly output: string;
    readonly exitCode?: number;
    readonly terminationError?: string;
}

export interface VeraExtensionProcessRunning {
    readonly kind: "running" | "exited";
    readonly snapshot: VeraExtensionProcessSnapshot;
}

export interface VeraExtensionProcessAborted {
    readonly kind: "aborted";
    readonly snapshot: VeraExtensionProcessSnapshot;
    readonly terminated: boolean;
}

export interface VeraExtensionProcessRejected {
    readonly kind: "rejected";
    readonly reason: string;
}

export type VeraExtensionProcessStartResult =
    | VeraExtensionProcessRunning
    | VeraExtensionProcessAborted
    | VeraExtensionProcessRejected;

export interface VeraExtensionToolRequest {
    readonly input: Readonly<Record<string, unknown>>;
    readonly workspace: string;
    /** Absent when the tool runs outside a stored session. */
    readonly sessionId?: string;
    readonly signal: AbortSignal;
    /** Available only when the tool declares a command input. */
    readonly startProcess?: (description: string) => Promise<VeraExtensionProcessStartResult>;
}

export interface VeraExtensionToolResult {
    /** Image files returned by the tool, copied into the owning session. */
    readonly imagePaths?: readonly string[];
    readonly output: string;
    readonly isError?: boolean;
    /**
     * Optional client-facing rendering kept outside model input. The engine
     * persists and publishes it only after the tool result is durable.
     */
    readonly presentation?: ToolPresentation;
}

export type VeraExtensionToolHandler = (
    request: VeraExtensionToolRequest,
) => VeraExtensionToolResult | Promise<VeraExtensionToolResult>;

export interface VeraExtensionCommandSpec {
    readonly name: string;
    readonly description: string;
    readonly usage: string;
    /** Per-call deadline. Omitted uses the registry default. */
    readonly timeoutMs?: number;
    readonly run: VeraExtensionCommandHandler;
}

export interface VeraExtensionCommandRequest {
    readonly sessionId?: string;
    readonly sessionPath?: string;
    readonly argumentsText: string;
    readonly workspace: string;
    readonly signal: AbortSignal;
}

export type VeraExtensionCommandHandler = (
    request: VeraExtensionCommandRequest,
) => ExtensionCommandBody | Promise<ExtensionCommandBody>;

export interface VeraClientExtensionApi {
    readonly storage: VeraExtensionStorage;
    readonly config: JsonValue;
    readonly commands: VeraClientExtensionCommands;
    readonly compose: VeraClientExtensionCompose;
    readonly preferences: VeraClientExtensionPreferences;
    readonly modelSettings: VeraClientExtensionModelSettings;
    readonly ui: VeraClientExtensionUi;
    readonly keybindings: VeraClientExtensionKeybindings;
    readonly statusLine: VeraClientExtensionStatusLine;
    readonly messages: VeraClientExtensionMessages;
    readonly context: VeraClientExtensionContext;
    readonly thread: VeraClientExtensionThread;
    readonly sessions: VeraClientExtensionSessions;
    readonly conversation: VeraClientExtensionConversation;
    readonly oneshot: VeraClientExtensionOneshot;
    readonly agents: VeraClientExtensionAgents;
    readonly tips: VeraClientExtensionTips;
    readonly host: VeraClientExtensionHost;
    /** Experimental, TUI-only component host. Not a portable SDK surface. */
    readonly experimentalTui: VeraClientExperimentalTui;
    onDispose(dispose: VeraExtensionDisposer): void;
}

/** Calls a handler this extension registered with `vera.requests.handle` on the host. */
export interface VeraClientExtensionHost {
    /** Needs `client.host.request`. Rejects with the handler's error message. */
    request(name: string, payload?: JsonValue, signal?: AbortSignal): Promise<JsonValue>;
}

export interface VeraClientExtensionContext {
    sources(signal?: AbortSignal): Promise<import("../customize/types.ts").CustomizationCatalog>;
    /** Reads a visible agent's local snapshot, or the focused one when omitted. */
    current(agent?: VeraClientAgentRef): VeraClientContextSnapshot;
}

export type VeraClientAgentPane = "main" | "sidebar";
export type VeraClientAgentAttachmentLifetime = "ephemeral" | "durable";

export interface VeraClientAgentRef {
    readonly agentId: string;
}

export interface VeraClientVisibleAgent {
    readonly agentId: string;
    readonly pane: VeraClientAgentPane;
    readonly mention?: string;
}

export interface VeraClientAttachedAgent {
    readonly agentId: string;
    readonly mention?: string;
}

export interface VeraClientAgentCreateRequest {
    readonly pane: VeraClientAgentPane;
    readonly attachmentLifetime?: VeraClientAgentAttachmentLifetime;
    readonly mention?: string;
    readonly statusLabel?: string;
    readonly workspace?: string;
    readonly approvalMode?: string;
    /** Create from an existing hosted agent instead of a fresh session. */
    readonly source?: {
        readonly type: "branch";
        readonly agentId: string;
    };
    /** Keep inherited context model-visible but out of this pane's transcript. */
    readonly hideInheritedMessages?: boolean;
    /** Model context appended after a branch and before its first turn. */
    readonly initialMessages?: readonly {
        readonly role: "user";
        readonly text: string;
        readonly hidden?: boolean;
        readonly compactionBarrier?: boolean;
    }[];
}

export interface VeraClientAgentOpenRequest {
    readonly agentId: string;
    readonly pane: VeraClientAgentPane;
    readonly attachmentLifetime?: VeraClientAgentAttachmentLifetime;
    readonly mention?: string;
    readonly statusLabel?: string;
}

export interface VeraClientAgentMessageRequest {
    readonly agentId: string;
    readonly text: string;
    readonly imagePaths?: readonly string[];
}

export interface VeraClientAgentContextSyncResult {
    readonly outcome:
        | "synced"
        | "unchanged"
        | "busy"
        | "stale_cursor"
        | "not_found"
        | "failed";
    readonly turns: number;
}

/**
 * Experimental client-only addressing for the two visible hosted-agent
 * participants. This is plain data and does not cross the runtime boundary.
 */
export interface VeraClientExperimentalHostedAgentAddressing {
    readonly primary: string;
    readonly secondary: string;
    readonly broadcast?: string;
}

/** Hosted-agent operations; the client owns attachment and presentation. */
export interface VeraClientExtensionAgents {
    visible(): readonly VeraClientVisibleAgent[];
    attached(): readonly VeraClientAttachedAgent[];
    /** Sets the aliases for the extension's currently visible agent surface. */
    declareExperimentalAddressing(
        addressing: VeraClientExperimentalHostedAgentAddressing,
    ): void;
    create(
        request: VeraClientAgentCreateRequest,
        signal?: AbortSignal,
    ): Promise<VeraClientAgentRef>;
    open(
        request: VeraClientAgentOpenRequest,
        signal?: AbortSignal,
    ): Promise<void>;
    syncContext(
        agentId: string,
        signal?: AbortSignal,
    ): Promise<VeraClientAgentContextSyncResult>;
    message(
        request: VeraClientAgentMessageRequest,
        signal?: AbortSignal,
    ): Promise<void>;
}

export interface VeraClientExtensionModule {
    activateClient(vera: VeraClientExtensionApi): void | Promise<void>;
}

export interface VeraClientExtensionCommands {
    register(spec: VeraClientExtensionCommandSpec): void;
}

export interface VeraClientExtensionCommandSpec {
    readonly name: string;
    /** Older names that run this command. Clients list only `name`. */
    readonly aliases?: readonly string[];
    readonly description: string;
    readonly usage: string;
    readonly palette?: VeraClientExtensionPaletteEntry;
    /** Human interaction owns the lifetime; TUI close still cancels it. */
    readonly interactive?: boolean;
    /** Whether this command consumes images submitted with its invocation. */
    readonly acceptsImages?: boolean;
    /**
     * What the first argument names, so the client can complete it. The
     * client owns the list: `model` completes from the model pool, and
     * `mention` from the names this extension offered the composer.
     */
    readonly arguments?: "model" | "mention";
    /** Whether this command belongs on client surfaces and may run right now. */
    readonly when?: () => boolean;
    readonly run: VeraClientExtensionCommandHandler;
}

export interface VeraClientExtensionPaletteEntry {
    readonly label: string;
    readonly description?: string;
    readonly group?: "Session" | "Settings" | "Extensions";
    readonly keyHint?: string;
}

export interface VeraClientExtensionCommandRequest {
    readonly argumentsText: string;
    readonly workspace: string;
    readonly imageCount: number;
    readonly imagePaths: readonly string[];
    readonly signal: AbortSignal;
}

export type VeraClientExtensionCommandHandler = (
    request: VeraClientExtensionCommandRequest,
) => ExtensionCommandBody | void | Promise<ExtensionCommandBody | void>;

export interface VeraClientExtensionPreferences {
    get(key: string): Promise<JsonValue | undefined>;
    set(key: string, value: JsonValue): Promise<void>;
    delete(key: string): Promise<void>;
}

export interface VeraClientModelSettingsSnapshot {
    readonly provider?: string;
    readonly model: string;
    readonly reasoningEffort?: ModelReasoningEffort;
    /**
     * The level the user asked for, present only while the model does not
     * publish it and `reasoningEffort` is the substitute in effect.
     */
    readonly requestedReasoningEffort?: ModelReasoningEffort;
    readonly availableReasoningEfforts?: readonly ModelReasoningEffort[];
    readonly availableModels?: readonly VeraClientAvailableModel[];
    /** The pool: the models the user admitted, newest first. */
    readonly pooled?: readonly VeraClientPooledModel[];
    readonly contextWindow?: number;
}

export interface VeraClientAvailableModel {
    readonly provider: string;
    readonly model: string;
    readonly label: string;
    readonly description: string;
    readonly recommended?: boolean;
    readonly recommendedOrder?: number;
    readonly role?: string;
    readonly contextWindow?: number;
    /** Empty means the model has no reasoning control at all. */
    readonly levels: readonly VeraClientReasoningLevel[];
    readonly defaultLevel?: string;
}

/**
 * Whether one model can be run right now, and what the pool knows about it.
 * Derived from `current()`, so it answers the same question the model picker
 * answers about a row.
 */
export interface VeraClientModelAvailability {
    /** The model is offered by a connected provider, so a switch would land. */
    readonly runnable: boolean;
    readonly pooled: boolean;
    /** True once probe evidence exists; false for an unpooled model. */
    readonly verified: boolean;
}

export interface VeraClientPooledModel {
    readonly provider: string;
    readonly model: string;
    readonly label: string;
    /** The user's own name for this entry, when it has one. */
    readonly poolName?: string;
    /** False when the model cannot run right now, never a reason to omit it. */
    readonly available: boolean;
    /** True once probe or rejection evidence exists for this model. */
    readonly verified: boolean;
    readonly description?: string;
    readonly recommended?: boolean;
    readonly recommendedOrder?: number;
    readonly role?: string;
    readonly contextWindow?: number;
    readonly levels: readonly VeraClientReasoningLevel[];
    readonly defaultLevel?: string;
}

export interface VeraClientReasoningLevel {
    readonly id: string;
    readonly label: string;
    readonly description?: string;
}

export interface VeraClientModelSettingsPatch {
    readonly provider?: string;
    readonly model?: string;
    readonly reasoningEffort?: ModelReasoningEffort | null;
}

export interface VeraClientModelSettingsAccepted {
    readonly status: "accepted";
    readonly settings: VeraClientModelSettingsSnapshot;
}

export interface VeraClientModelSettingsRejected {
    readonly status: "rejected";
    readonly reason: "invalid" | "unavailable";
}

export type VeraClientModelSettingsUpdateResult =
    | VeraClientModelSettingsAccepted
    | VeraClientModelSettingsRejected;

export type VeraClientModelSettingsListener = (
    settings: VeraClientModelSettingsSnapshot,
) => void;

export interface VeraClientExtensionModelSettings {
    current(): VeraClientModelSettingsSnapshot | undefined;
    update(
        patch: VeraClientModelSettingsPatch,
        signal?: AbortSignal,
    ): Promise<VeraClientModelSettingsUpdateResult>;
    onChanged(listener: VeraClientModelSettingsListener): VeraExtensionDisposer;
    /**
     * Whether a given model could be switched to right now. Read-only, and
     * derived from the same snapshot `current()` returns, so an extension does
     * not have to re-implement the runnable, pooled and verified rules. An
     * omitted provider matches the model on any provider.
     *
     * Capability: `client.model_settings`, the one `current()` already needs.
     */
    availability(
        model: { readonly provider?: string; readonly model: string },
    ): VeraClientModelAvailability;
    /**
     * The current model's own reasoning levels, most capable first. Derived
     * from `current().availableModels` by matching provider and model, the
     * same lookup the TUI's own level pane does, so an extension never has
     * to carry that filter itself. Empty when the model is unrecognised or
     * has no reasoning control at all; that is not an error.
     */
    currentLevels(): readonly VeraClientReasoningLevel[];
    /**
     * Which of `currentLevels()` the model is actually sitting on, by id.
     * This is not always `current().reasoningEffort`: that field holds what
     * the user last asked for, which may be a word this model does not know,
     * and placing it is a rule extensions must not re-derive. Undefined only
     * when there is nothing to sit on, matching an empty `currentLevels()`.
     */
    currentLevel(): string | undefined;
}

export interface VeraClientPickerRow {
    readonly id: string;
    readonly label: string;
    readonly description?: string;
    readonly meta?: string;
    readonly current?: boolean;
    readonly group?: string;
    // Shown once above each run of rows with the same heading and group; the cursor skips it.
    readonly heading?: string;
    readonly details?: readonly string[];
}

export interface VeraClientPickerAction {
    readonly id: string;
    readonly label: string;
    readonly keys: readonly string[];
    readonly button?: boolean;
}

export interface VeraClientPickerRequest {
    readonly layout?: "list-detail" | "menu";
    // "full" takes the whole screen even when the rows are few.
    readonly size?: "fit" | "full";
    readonly searchPlaceholder?: string;
    readonly searchable?: boolean;
    readonly title: string;
    readonly subtitle?: string;
    readonly rows: readonly VeraClientPickerRow[];
    readonly selectedId?: string;
    readonly actions: readonly VeraClientPickerAction[];
}

export interface VeraClientPickerSelection {
    readonly outcome: "selected";
    readonly rowId: string;
    readonly actionId: string;
}

export interface VeraClientPickerCancellation {
    readonly outcome: "cancelled";
}

export type VeraClientPickerResult =
    | VeraClientPickerSelection
    | VeraClientPickerCancellation;

export interface VeraClientExtensionUi {
    requestPicker(
        request: VeraClientPickerRequest,
        signal?: AbortSignal,
    ): Promise<VeraClientPickerResult>;
    /**
     * Post one line into the transcript. For the thing an extension did that
     * the user would otherwise have to infer, which a keybinding especially
     * has no other way to say. The client owns where it lands and how long it
     * stays; nothing is returned, and nothing waits. Empty text is refused.
     *
     * Capability: `client.ui.notice`.
     */
    notice(
        text: string,
        options?: {
            readonly tone?: "primary" | "soft" | "error";
            /** Keep the line in transcript replay without adding model context. */
            readonly replay?: boolean;
        },
    ): void;
    /**
     * Puts a notice this extension's host half raised with facts into one
     * line. Called once per notice; return nothing to drop it.
     *
     * Capability: `client.ui.notice`.
     */
    registerNoticeRenderer(render: VeraClientNoticeRenderer): void;
    /**
     * Write a labeled block into the transcript, for text long enough that a
     * notice line would not carry it: another model's answer, a summary, a
     * rendered result. Markdown is rendered.
     *
     * Capability: `client.ui.transcript`.
     */
    transcript(block: VeraClientTranscriptBlock): void;
    /**
     * Scroll to an entry from `thread.entries()`, loading earlier pages as
     * needed, or to the end. Resolves false if the entry is absent, the view
     * changes, or a newer reveal takes over. Rejects if a page request fails.
     *
     * Capability: `client.ui.reveal`.
     */
    reveal(target: VeraClientRevealTarget): Promise<boolean>;
    /**
     * A region beside the transcript that this extension owns while it is
     * open. One extension holds it at a time; opening it while another has it
     * fails rather than taking it.
     *
     * Capability: `client.ui.sidebar`.
     */
    readonly sidebar: VeraClientExtensionSidebar;
    /**
     * Names the composer completes after an `@`. The extension is the only one
     * that knows what it named, so it hands the list over; the client decides
     * how completing feels.
     *
     * Capability: `client.ui.mentions`.
     */
    readonly mentions: VeraClientExtensionMentions;
    /**
     * Who the next message is going to, when it is not the agent. The client
     * shows the name where the user is about to type, because a message that
     * leaves by a different door than usual has to say so before it is sent
     * rather than after.
     *
     * The client is told a name, not a rule: routing stays with the extension
     * that decided it.
     *
     * Capability: `client.ui.addressing`.
     */
    readonly addressing: VeraClientExtensionAddressing;
}

export interface VeraClientExtensionAddressing {
    /** A name to show, or nothing when the agent is the recipient again. */
    set(name: string | undefined): void;
}

export interface VeraClientExtensionMentions {
    /**
     * Replaces the whole list. Each name is one word, with no `@` on it and no
     * whitespace in it.
     */
    set(names: readonly string[]): void;
}

export interface VeraClientExtensionSidebar {
    registerSummary(render: VeraClientSidebarSummaryRenderer): void;
    /** Claims the sidebar. It is a column of blocks, with no chrome of its own. */
    open(): void;
    /** Adds a block to the bottom. Empty label or text is refused. */
    append(block: VeraClientTranscriptBlock): void;
    clear(): void;
    close(): void;
    /**
     * Registers the handler the client calls when the user asks to close
     * this pane generically (for example `/close` while it is focused).
     * At most one handler per extension.
     */
    onCloseRequested(handler: () => void | Promise<void>): void;
}

export interface VeraClientSidebarSummaryRow {
    readonly label: string;
    readonly value: string;
}

export interface VeraClientSidebarSummarySnapshot {
    readonly extensionState?: import("../extensions/session-state.ts").ExtensionSessionStates;
    readonly usage?: VeraClientSessionUsage;
}

export interface VeraClientNotice {
    readonly key: string;
    readonly facts: NoticeFacts;
}

export type VeraClientNoticeRenderer = (
    notice: VeraClientNotice,
) => string | undefined;

export type VeraClientSidebarSummaryRenderer = (
    snapshot: VeraClientSidebarSummarySnapshot,
) => readonly VeraClientSidebarSummaryRow[];

/** Narrow, invocation-bound access to the client-owned composer. */
export interface VeraClientExtensionCompose {
    registerSuggester(spec: VeraClientExtensionComposeSuggesterSpec): void;
    /**
     * Inserts text at the current selection, or at the cursor when there is no
     * selection. The target is the composer that invoked the current command
     * or keybinding; changing conversations or panes makes that target stale.
     * This never focuses or submits the composer.
     *
     * Capability: `client.compose.write`.
     */
    insert(text: string): VeraClientComposeWriteResult;
    /**
     * Focuses the same invocation-bound composer when no higher-priority
     * surface owns input. It never dismisses or focuses through an overlay.
     *
     * Capability: `client.compose.write`.
     */
    focus(): VeraClientComposeFocusResult;
}

export type VeraClientComposeWriteResult =
    | { readonly status: "accepted" }
    | { readonly status: "stale" };

export type VeraClientComposeFocusResult =
    | { readonly status: "accepted" }
    | { readonly status: "stale" }
    | { readonly status: "ineligible" };

/**
 * A compose-time offer to select an agent this extension ships.
 *
 * Core never guesses intent from what you are typing. A suggester does, and it
 * exists only inside an extension you installed (installing it is the
 * consent). Accepting goes through the ordinary, loud select path.
 */
export interface VeraClientExtensionComposeSuggesterSpec {
    /**
     * Stable identity for session dismissal. Omit only when this extension
     * registers at most one suggester for the target agent.
     */
    readonly id?: string;
    /** The agent to offer. Usually one this extension also registered. */
    readonly agent: string;
    /** One line, shown under the composer while `match` holds. */
    readonly hint: string;
    /**
     * Only offer while one of these agents is selected. Omit to allow every
     * current agent. This scopes an offer; it does not change its target.
     */
    readonly fromAgents?: readonly string[];
    /**
     * A pure predicate over the composer's text. No network, no model calls,
     * no side effects: the client debounces it and calls it on every keystroke
     * that survives the debounce, and never on empty input.
     */
    match(text: string): boolean;
}

export interface VeraClientExtensionKeybindings {
    register(spec: VeraClientExtensionKeybindingSpec): void;
}

export interface VeraClientExtensionKeybindingSpec {
    readonly id: string;
    readonly description: string;
    readonly keys: readonly string[];
    /**
     * Where the chord applies. Absent means everywhere an extension chord can
     * be reached, which is every surface with no overlay open.
     */
    readonly scope?: string;
    /**
     * Whether the user may move this chord in `tui.json`.
     *
     * Absent means no. Only a binding that opens a visible picker should say
     * yes: a remappable key that changes state without showing anything is how
     * blind cycling gets rebuilt from the outside.
     */
    readonly remappable?: boolean;
    /** How the chord is written in a footer, when a surface shows it. */
    readonly hint?: string;
    readonly run: VeraClientExtensionKeybindingHandler;
}

export interface VeraClientExtensionKeybindingRequest {
    readonly workspace: string;
    readonly signal: AbortSignal;
}

export type VeraClientExtensionKeybindingHandler = (
    request: VeraClientExtensionKeybindingRequest,
) => void | Promise<void>;

export type VeraClientStatusSnapshot = StatusLineSnapshot;
export type VeraClientStatusSegment = StatusLineSegment;

export interface VeraClientExtensionStatusLine {
    register(spec: VeraClientExtensionStatusLineSpec): void;
}

export interface VeraClientExtensionStatusLineSpec {
    readonly render: VeraClientStatusLineRenderer;
}

export interface VeraClientExtensionTips {
    register(spec: VeraClientExtensionTipSpec): void;
}

/**
 * A line the client may show in its own tip rotation.
 *
 * The text is fixed rather than rendered on demand: a tip is prose about a
 * key, and a client that had to call out to paint one would be waiting on an
 * extension in the middle of a frame. `when` is the only code the client runs,
 * it is synchronous, and a `when` that throws is read as "not now" rather than
 * taken as a failure worth telling the user about.
 */
export interface VeraClientExtensionTipSpec {
    readonly id: string;
    readonly text: string;
    /**
     * Client launches that must pass before this tip may repeat. Defaults to
     * 10, which is deliberately shy: an extension's tip competes with the
     * client's own for one line.
     */
    readonly cooldownLaunches?: number;
    readonly when?: (context: VeraClientTipContext) => boolean;
}

/** What the client knows about itself when it asks for a tip. */
export interface VeraClientTipContext {
    /** How many times this client has been started, this start included. */
    readonly launches: number;
    readonly pooledCount: number;
    readonly namedPoolCount: number;
    readonly anyVerified: boolean;
    /** Whether the model picker is the surface asking. */
    readonly inModelPicker: boolean;
}

/**
 * Called during a repaint, so it must be synchronous and quick: returning a
 * promise counts as an invalid result, and the client keeps its own rendering
 * rather than waiting. One extension owns the whole segment list; a second
 * registration is refused at load.
 */
export type VeraClientStatusLineRenderer = (
    snapshot: VeraClientStatusSnapshot,
) => readonly VeraClientStatusSegment[];

/**
 * A block an extension writes into the transcript the user is reading.
 *
 * It is a view, not a message: nothing here reaches the model, and it is gone
 * when the conversation changes. An extension that wants the agent to see the
 * text puts it in a message instead.
 */
export interface VeraClientTranscriptBlock {
    /** Names the source, rendered above the text. */
    readonly label: string;
    readonly text: string;
    /**
     * Who is talking, for when the block is quoted into a message. The label
     * is written to be read in place and often carries more than a name, so a
     * quotation attributed to it reads badly. Defaults to the label.
     */
    readonly speaker?: string;
}

/**
 * The conversation this client is showing, as a thing that can be replaced.
 *
 * Switching conversations leaves an extension holding state about one the user
 * has left: seats, panes, anything per-conversation. The listener is where it
 * lets go. No capability gates it, since it grants nothing.
 */
export interface VeraClientExtensionConversation {
    onChanged(listener: () => void): void;
}

/**
 * The conversation between the user and the agent, as this client shows it.
 *
 * Capability: `client.thread.read`.
 */
export interface VeraClientExtensionThread {
    /**
     * A snapshot of the thread, oldest first: what the user said and what the
     * agent answered. Tool calls, notices, and extension output are not in it.
     */
    read(): readonly VeraClientThreadTurn[];
    /**
     * The same thread as facts, oldest first, with the work in between: tool
     * calls and results, edits, checklist writes, failed turns. Notices and
     * extension output are not in it.
     */
    entries(): readonly VeraClientThreadEntry[];
    /**
     * True while older entries exist that `entries()` does not include yet.
     * Stays false on a client that cannot page history. Inside a command or
     * keybinding, throws an AbortError once the user has left the conversation
     * it started in.
     */
    readonly hasEarlier: boolean;
    /**
     * Loads the next older page into `entries()`. Resolves once that page is
     * in, or at once when nothing is left or the client cannot page. Calls made
     * while a page is out share it. Rejects when the page fails or adds nothing,
     * and the entries stay as they were. Aborting the signal rejects this call
     * only; a page already requested keeps loading. Inside a command or
     * keybinding, rejects with an AbortError once the user has left the
     * conversation it started in.
     */
    loadEarlier(signal?: AbortSignal): Promise<void>;
}

export interface VeraClientThreadTurn {
    readonly role: "user" | "assistant";
    readonly text: string;
}

export interface VeraClientThreadEntryFacts {
    /** Absent on the turn still running. Pass it to `ui.reveal` to show the entry. */
    readonly id?: string;
    /** Epoch ms. Stored entries carry the host's write time; the running turn carries when this client saw it. */
    readonly at?: number;
    /** On the last entry of a finished turn. */
    readonly turnDurationMs?: number;
}

export interface VeraClientThreadMessage extends VeraClientThreadEntryFacts {
    readonly kind: "user" | "assistant";
    readonly text: string;
}

export interface VeraClientThreadToolCall extends VeraClientThreadEntryFacts {
    readonly kind: "tool_call";
    readonly tool: string;
    readonly args: Readonly<Record<string, unknown>>;
}

export interface VeraClientThreadToolResult extends VeraClientThreadEntryFacts {
    readonly kind: "tool_result";
    readonly tool: string;
    readonly output: string;
    readonly isError: boolean;
    readonly exitCode?: number;
}

export interface VeraClientThreadEdit extends VeraClientThreadEntryFacts {
    readonly kind: "edit";
    readonly path: string;
}

export interface VeraClientThreadChecklistItem {
    readonly text: string;
    readonly done: boolean;
    /** Done by this write and open before it. */
    readonly justDone?: true;
}

export interface VeraClientThreadChecklist extends VeraClientThreadEntryFacts {
    readonly kind: "checklist";
    readonly path: string;
    readonly items: readonly VeraClientThreadChecklistItem[];
}

export interface VeraClientThreadFailure extends VeraClientThreadEntryFacts {
    readonly kind: "failure";
    readonly outcome: "error" | "aborted";
}

export type VeraClientThreadEntry =
    | VeraClientThreadMessage
    | VeraClientThreadToolCall
    | VeraClientThreadToolResult
    | VeraClientThreadEdit
    | VeraClientThreadChecklist
    | VeraClientThreadFailure;

/** Where `ui.reveal` scrolls: one entry by its `id`, or the end of the thread. */
export type VeraClientRevealTarget =
    | { readonly entryId: string }
    | { readonly end: true };

/**
 * Every session in the active profile, as plain immutable facts.
 *
 * Capability: `client.sessions.read`.
 *
 * Read in three widening steps. Identity fields cost nothing and always
 * arrive. Anything in `facts` costs the host a read of the session file, so it
 * is computed only for the names passed in `include`, and only for the page
 * asked for. A fact that was not requested, or that the session has no answer
 * for, is absent; it is never zero, so a reader must check before summing.
 */
export interface VeraClientExtensionSessions {
    list(
        request?: VeraClientSessionListRequest,
    ): Promise<VeraClientSessionPage>;
}

export type VeraClientSessionFactName =
    | "usage"
    | "context"
    | "failure"
    | "model";

export interface VeraClientSessionListRequest {
    readonly include?: readonly VeraClientSessionFactName[];
    readonly limit?: number;
    /** From a previous page's `nextCursor`. Absent starts at the top. */
    readonly cursor?: string;
    readonly order?: "id" | "recent";
}

export interface VeraClientSessionPage {
    readonly sessions: readonly VeraClientSession[];
    /** Absent once the listing is exhausted. */
    readonly nextCursor?: string;
    /** Sessions in the whole listing, not in this page. */
    readonly total?: number;
}

export interface VeraClientSession {
    readonly id: string;
    readonly title?: string;
    readonly workspace: string;
    /** Present when the session works in its own folder rather than a repo folder. */
    readonly chat?: true;
    readonly kind: "interactive" | "background";
    readonly status:
        | "idle"
        | "working"
        | "waiting"
        | "completed"
        | "closed"
        | "failed";
    /** Whether anything is happening in this session right now. */
    readonly live: boolean;
    readonly createdAt?: string;
    readonly updatedAt?: string;
    readonly facts?: VeraClientSessionFacts;
}

export interface VeraClientSessionFacts {
    readonly usage?: VeraClientSessionUsage;
    /**
     * The provider's own token count for the most recent request. Never a
     * transcript size and never a message-only estimate, so it is safe to
     * present as the session's real context size.
     */
    readonly context?: VeraClientSessionContext;
    readonly model?: VeraClientSessionModel;
    readonly failure?: VeraClientSessionFailure;
}

export interface VeraClientSessionUsage {
    readonly rows: readonly VeraClientSessionUsageRow[];
}

export interface VeraClientSessionUsageRow {
    readonly provider: string;
    readonly model: string;
    readonly calls: number;
    readonly durationMs: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens: number;
    /** Absent when no call in this row reported cache writes. */
    readonly cacheWriteInputTokens?: number;
    readonly reasoningTokens: number;
    readonly totalTokens: number;
    /** Absent when no call in this row reported a price. */
    readonly cost?: number;
    readonly callsWithoutCost: number;
}

export interface VeraClientSessionContext {
    readonly tokens: number;
    /** Absent for a model whose window Vera has no entry for. */
    readonly capacity?: number;
    readonly estimated: boolean;
    readonly measuredAt?: string;
}

export interface VeraClientSessionModel {
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
}

export interface VeraClientSessionFailure {
    readonly at: string;
    readonly provider: string;
    readonly model: string;
    readonly kind: string;
    readonly detail: string;
    readonly statusCode?: number;
}

/**
 * A silent one-shot model call. Named model, messages in, text out.
 *
 * The named model answers or the call fails. Vera never substitutes another
 * one, because an extension that asked for a specific model has no use for a
 * different model's answer. A oneshot runs no tools, streams nothing, and adds
 * nothing to the session. `systemPrompt` is whatever the caller passes; omit
 * it and the host sends "".
 */
export interface VeraClientExtensionOneshot {
    (request: VeraClientOneshotRequest): Promise<VeraClientOneshotResult>;
}

export interface VeraClientOneshotRequest {
    readonly model: string;
    readonly provider?: string;
    readonly reasoningEffort?: string;
    readonly systemPrompt?: string;
    readonly messages: readonly VeraClientOneshotMessage[];
    readonly maxTokens?: number;
}

export interface VeraClientOneshotMessage {
    readonly role: "user" | "assistant";
    readonly content: string;
}

export interface VeraClientOneshotResult {
    readonly text: string;
    /** Which model answered. Diagnostic only; it is the one that was asked. */
    readonly model: string;
    readonly provider?: string;
}

export interface VeraClientExtensionMessages {
    /**
     * See each message the user submits before the client sends it.
     *
     * Slash commands never reach an interceptor: `/name` is dispatched by the
     * client's own registry, so an interceptor sees only what would otherwise
     * become a prompt.
     */
    intercept(handler: VeraClientMessageInterceptor): void;
}

export interface VeraClientOutgoingMessage {
    /** The submitted text, with image chips and collapsed pastes expanded. */
    readonly text: string;
    readonly workspace: string;
    /** How many images travel with the message; their bytes are not exposed. */
    readonly imageCount: number;
}

/**
 * What the client does with a submitted message.
 *
 * `pass` and an absent decision mean the same thing, so an interceptor that
 * returns nothing cannot accidentally swallow a message. `replace` sends the
 * given text instead; the client keeps the original in submit history, since
 * that is what the user typed and would want to recall.
 *
 * `injectedPrefix` counts the leading characters of `text` the interceptor
 * added. The model is sent all of it, and the client shows the rest, so an
 * extension's own machinery does not read as the user's words. An interceptor
 * that leaves it out is shown whole.
 */
export type VeraClientMessageDecision =
    | { readonly kind: "pass" }
    | { readonly kind: "handled" }
    | {
        readonly kind: "replace";
        readonly text: string;
        readonly injectedPrefix?: number;
    };

export type VeraClientMessageInterceptor = (
    message: VeraClientOutgoingMessage,
    signal: AbortSignal,
) =>
    | VeraClientMessageDecision
    | undefined
    | Promise<VeraClientMessageDecision | undefined>;
