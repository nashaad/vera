import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
    defineAgent,
    DEFAULT_AGENT,
    type AgentDefinition,
} from "../agents/definition.ts";
import {
    findCatalogAgent,
    loadAgentCatalog,
} from "../agents/catalog.ts";
import {
    resolveAgentSnapshot,
    type AgentSnapshot,
} from "../agents/snapshot.ts";
import { configuredTurnPolicy } from "../turn-policy.ts";
import {
    createLiveVeraConfigReader,
    searchToolOptionsOf,
    type VeraConfig,
} from "../config.ts";
import {
    BUILT_IN_PERMISSION_MODE_NAMES,
    builtInPermissionMode,
} from "../engine/permissions.ts";
import type { SessionModelUsage, TranscriptEntry } from "../engine/protocol.ts";
import {
    isConfigurationRequiredUiRequestUpdate,
    isToolApprovalUiRequestUpdate,
    isUserQuestionUiRequestUpdate,
    type UiRequestUpdate,
} from "../engine/protocol.ts";
import { EngineEventBus, type EngineEvent } from "../engine/events.ts";
import { runHeadlessLoop } from "../engine/run-turn.ts";
import { SessionStore } from "../store/session-store.ts";
import { historyPageFromStore, type HistoryPageResult } from "../host/history-page.ts";
import { ToolHooks } from "../engine/hooks.ts";
import type { PreTurnHook, TurnEndingHook } from "./hooks.ts";
import type { VeraHost } from "./host.ts";
import {
    checkFunctionTools,
    registeredFunctionTool,
    type FunctionTool,
} from "./function-tools.ts";
import type { RegisteredTool } from "../tools/types.ts";
import {
    ToolCallRecord,
    usageSince,
    type AgentRunToolCall,
} from "./run-record.ts";
import {
    ResidentAgent,
    ResidentAgentClosedError,
    type AgentAttachment,
} from "../host/resident-agent.ts";
import {
    cachedContextWindow,
    readCachedWindowIndex,
} from "../model/cached-windows.ts";
import { availableReasoningEfforts, bundledStartingReasoningEffort, contextWindowForModel } from "../engine/model-settings.ts";
import { loadPoolFile } from "../model/pool-file-loader.ts";
import { splitModelId } from "../model/pool-file.ts";
import { resolvePoolRef } from "../model/pool-names.ts";
import type {
    ModelAdapter,
    ModelReasoningEffort,
    ModelSubstitution,
} from "../model/types.ts";
import {
    veraProfileDirectory,
} from "../profile-paths.ts";
import { createAuthStorage } from "../providers/auth-storage.ts";
import { createConfiguredModelAdapter } from "../providers/configured.ts";
import {
    defaultRunAdapterFactory,
    homeConfig,
    type RunAdapterFactory,
} from "./home-run.ts";
import {
    applyModelRequestOptions,
    ProviderRoutingAdapter,
} from "../providers/routing.ts";
import {
    SdkRuntime,
    sdkHistoryPage,
    TOOL_CALL_ROUTE,
    ToolCallAdapter,
    type ClaimedSession,
    type ToolRunResult,
} from "./tool-call.ts";

export type { ToolRunOutcome, ToolRunResult } from "./tool-call.ts";

export interface VeraCreateOptions {
    /** Default workspace for agents created by this Vera instance. */
    readonly workspace?: string;
    /** Permission ceiling shared by every binding from this runtime. */
    readonly posture?: string;
    /** An already parsed config, primarily for embedding and tests. */
    readonly config?: VeraConfig;
    /** Adapter construction seam for custom runtimes and deterministic tests. */
    readonly createAdapter?: (
        config: VeraConfig,
        workspace: string,
    ) => ModelAdapter;
}

/**
 * One hostless bounded turn against the daily home. Config and credentials
 * are read; the only write is this run's temporary session directory.
 */
export interface VeraRunOptions<Output = never> {
    readonly prompt: string;
    readonly agent?: AgentDefinition | string;
    readonly workspace?: string;
    readonly provider?: string;
    readonly model?: string;
    readonly effort?: ModelReasoningEffort;
    readonly posture?: string;
    readonly tools?: readonly string[];
    readonly signal?: AbortSignal;
    readonly output?: AgentOutputSchema<Output>;
    readonly config?: VeraConfig;
    readonly createAdapter?: RunAdapterFactory;
    readonly sessionPath?: string;
}

/** Runtime overrides applied while binding one shared agent definition. */
export interface VeraAgentOptions {
    readonly workspace?: string;
    readonly provider?: string;
    readonly model?: string;
    readonly reasoningEffort?: ModelReasoningEffort;
    /** Caller functions the model may call. Binding one is consent to run it. */
    readonly functions?: readonly FunctionTool[];
}

export type { FunctionTool } from "./function-tools.ts";
export type { AgentRunToolCall } from "./run-record.ts";

/** Minimal parser contract implemented by schema libraries and plain objects. */
export interface AgentOutputSchema<Output> {
    readonly parse: (value: unknown) => Output;
}

export interface AgentRunOptions<Output = never> {
    readonly signal?: AbortSignal;
    readonly output?: AgentOutputSchema<Output>;
    /**
     * Once per user turn, after the prompt is committed and before the first
     * model call. May observe, restrict tools, change model or effort, add
     * context after the prompt, or block the turn. It cannot rewrite messages
     * or the system prompt.
     */
    readonly prepareTurn?: PreTurnHook;
    /**
     * When the model gives a final reply with no tool calls. May return
     * `continue` with context to run the model once more in the same turn.
     * The result text is the last reply.
     */
    readonly beforeTurnEnds?: TurnEndingHook;
    /** Durable SessionStore path. Omitted means a temporary file that is deleted. */
    readonly sessionPath?: string;
    /**
     * Named session in this Vera instance's runtime directory. A later run
     * with the same name continues it. Deleted by `vera.close()`.
     */
    readonly session?: string;
}

export type AgentRunOutcome = "completed" | "failed" | "aborted";
export type AgentRunErrorKind = "model" | "runtime" | "aborted" | "schema";

export interface AgentRunModelIdentity {
    readonly provider: string;
    readonly model: string;
}

export interface AgentRunResult<Output = never> {
    readonly outcome: AgentRunOutcome;
    /** What the agent answered: the text of its last reply. */
    readonly text: string;
    /** Every word the agent said, including narration between tool calls. */
    readonly transcript: string;
    readonly output?: Output;
    readonly model: AgentRunModelIdentity;
    /** This run's model usage, even when a named session continues. */
    readonly usage?: SessionModelUsage;
    readonly substitutions: readonly ModelSubstitution[];
    /** Tools the agent ran, in the order they started. */
    readonly tools: readonly AgentRunToolCall[];
    readonly error?: AgentRunError;
}

export interface AgentRunError {
    readonly kind: AgentRunErrorKind;
    readonly message: string;
}

interface BoundAgentOptions {
    readonly definition: AgentDefinition | string;
    readonly binding: VeraAgentOptions;
    readonly workspace: string;
    readonly profileDirectory: string;
    readonly config: VeraConfig;
    readonly runtimePosture: string;
    readonly createAdapter: RunAdapterFactory;
    readonly readRequestOptionsConfig: () => VeraConfig;
    readonly readToolConfig: () => VeraConfig;
    readonly runtime: SdkRuntime;
}

interface ResolvedAgentOptions {
    readonly definition: AgentDefinition;
    readonly workspace: string;
    readonly config: VeraConfig;
    readonly model: string;
    readonly reasoningEffort?: ModelReasoningEffort;
    readonly posture: string;
    readonly functions: readonly RegisteredTool[];
    readonly createAdapter: RunAdapterFactory;
    readonly readRequestOptionsConfig: () => VeraConfig;
    readonly readToolConfig: () => VeraConfig;
}

interface ResolvedDefaultPair {
    readonly provider: string;
    readonly model: string;
    readonly reasoningEffort?: ModelReasoningEffort;
}

/**
 * Host-independent Vera runtime for ordinary application code.
 *
 * This sits above the engine loop and below workflow policy. Application code
 * owns sequence, branching, and concurrency. Each run owns one bounded turn.
 */
export class Vera {
    private constructor(
        private readonly config: VeraConfig,
        private readonly workspace: string,
        private readonly profileDirectory: string,
        private readonly runtimePosture: string,
        private readonly createAdapter: RunAdapterFactory,
        private readonly readRequestOptionsConfig: () => VeraConfig,
        private readonly readToolConfig: () => VeraConfig,
        private readonly runtime: SdkRuntime = new SdkRuntime(),
    ) {}

    static async connect(): Promise<VeraHost> {
        const { connectHost } = await import("./host.ts");
        return connectHost();
    }

    static async create(options: VeraCreateOptions = {}): Promise<Vera> {
        const workspace = options.workspace ?? process.cwd();
        const profileDirectory = veraProfileDirectory();
        const config = options.config
            ?? homeConfig(profileDirectory);
        const readRequestOptionsConfig = options.config === undefined
            ? createLiveVeraConfigReader(config, {
                path: join(profileDirectory, "config.json"),
            })
            : () => config;
        const runtimePosture = options.posture ?? config.approval_mode;
        requirePermissionMode(runtimePosture, config);
        return new Vera(
            config,
            workspace,
            profileDirectory,
            runtimePosture,
            options.createAdapter ?? defaultAdapterFactory(),
            readRequestOptionsConfig,
            readRequestOptionsConfig,
        );
    }

    /**
     * One bounded turn with no resident host and no socket. Reads the daily
     * home. Does not call `create()`.
     */
    static async run<Output = never>(
        options: VeraRunOptions<Output>,
    ): Promise<AgentRunResult<Output>> {
        if (options.prompt.trim().length === 0) {
            throw new Error("Agent prompt must not be empty");
        }
        const workspace = options.workspace ?? process.cwd();
        const profileDirectory = veraProfileDirectory();
        const config = options.config
            ?? homeConfig(profileDirectory);
        const runtimePosture = options.posture ?? config.approval_mode;
        requirePermissionMode(runtimePosture, config);
        const vera = new Vera(
            config,
            workspace,
            profileDirectory,
            runtimePosture,
            options.createAdapter ?? defaultRunAdapterFactory(),
            () => config,
            options.config === undefined
                ? createLiveVeraConfigReader(config, { path: join(profileDirectory, "config.json") })
                : () => config,
        );
        const definition = options.agent ?? (
            options.tools === undefined
                ? DEFAULT_AGENT
                : { ...DEFAULT_AGENT, tools: options.tools }
        );
        try {
            const result = await vera.agent(definition, {
                workspace,
                ...(options.provider === undefined ? {} : { provider: options.provider }),
                ...(options.model === undefined ? {} : { model: options.model }),
                ...(options.effort === undefined
                    ? {}
                    : { reasoningEffort: options.effort }),
            }).run(options.prompt, {
                ...(options.signal === undefined ? {} : { signal: options.signal }),
                ...(options.output === undefined ? {} : { output: options.output }),
                ...(options.sessionPath === undefined
                    ? {}
                    : { sessionPath: options.sessionPath }),
            });
            return mapCredentialFailure(result);
        } finally {
            await vera.close();
        }
    }

    agent(
        definition: AgentDefinition | string,
        options: VeraAgentOptions = {},
    ): Agent {
        const normalized = typeof definition === "string"
            ? definition
            : bindableDefinition(
                isShippedDefaultAgent(definition)
                    ? definition
                    : defineAgent(definition),
            );
        if (typeof normalized !== "string") {
            effectivePosture(this.runtimePosture, normalized, this.config);
        }
        checkFunctionTools(options.functions ?? []);
        return new Agent({
            definition: normalized,
            binding: options,
            workspace: options.workspace ?? this.workspace,
            profileDirectory: this.profileDirectory,
            config: this.config,
            runtimePosture: this.runtimePosture,
            createAdapter: this.createAdapter,
            readRequestOptionsConfig: this.readRequestOptionsConfig,
            readToolConfig: this.readToolConfig,
            runtime: this.runtime,
        });
    }

    /**
     * Runs one tool call under this instance's posture, as if a model had
     * asked for it. Approval prompts are refused, so `ask` tools are denied.
     */
    async tool(
        name: string,
        input: Readonly<Record<string, unknown>> = {},
    ): Promise<ToolRunResult> {
        if (name.trim().length === 0) {
            throw new Error("Tool name must not be empty");
        }
        const events = new EngineEventBus();
        let denied: string | undefined;
        let finished: { readonly output: string; readonly isError: boolean } | undefined;
        events.subscribe((event: EngineEvent) => {
            if (event.type === "tool_denied") {
                denied ??= event.reason;
            }
            if (
                event.type === "ui_request"
                && event.request.type === "tool_approval"
            ) {
                denied ??= `${event.request.reason} No one can approve it here.`;
            }
            if (event.type === "tool_execution_finished") {
                finished = {
                    output: event.result.content.map((part) => part.text).join(""),
                    isError: event.result.isError,
                };
            }
        });
        const config: VeraConfig = {
            ...this.config,
            provider: TOOL_CALL_ROUTE.provider,
            model: TOOL_CALL_ROUTE.model,
            fallback: undefined,
        };
        const bound: BoundAgentOptions = {
            definition: defineAgent({
                name: "tool-call",
                instructions: "Run the requested tool once.",
                tools: [name],
            }),
            binding: TOOL_CALL_ROUTE,
            workspace: this.workspace,
            profileDirectory: this.profileDirectory,
            config,
            runtimePosture: this.runtimePosture,
            createAdapter: () => new ToolCallAdapter(name, input),
            readRequestOptionsConfig: () => config,
            readToolConfig: this.readToolConfig,
            runtime: this.runtime,
        };
        const result = await runAgentTurn(bound, "Run the tool.", {}, events);
        if (denied !== undefined) {
            return { outcome: "denied", output: denied };
        }
        if (result.outcome !== "completed") {
            throw new Error(result.error?.message ?? `Tool ${name} did not run`);
        }
        if (finished === undefined) {
            throw new Error(`No tool named ${name}`);
        }
        return {
            outcome: finished.isError ? "failed" : "completed",
            output: finished.output,
        };
    }

    async *history(session: string): AsyncIterableIterator<readonly TranscriptEntry[]> {
        const store = await SessionStore.openReadOnly(await this.runtime.sessionPath(session));
        try {
            let before: string | undefined;
            do {
                this.runtime.assertOpen();
                const result = await historyPageFromStore(store, before, { allowOversized: true });
                if (result.kind !== "page") throw new Error(`Cannot read history for session ${session}: ${result.kind}`);
                yield result.entries;
                before = result.page.olderBefore;
            } while (before !== undefined);
        } finally {
            await store.closeReadOnly();
        }
    }

    async [sdkHistoryPage](session: string, before?: string): Promise<HistoryPageResult> {
        const store = await SessionStore.openReadOnly(await this.runtime.sessionPath(session));
        try {
            return await historyPageFromStore(store, before, { allowOversized: true });
        } finally {
            await store.closeReadOnly();
        }
    }

    /** Deletes this instance's runtime directory, including named sessions. */
    async close(): Promise<void> {
        await this.runtime.close();
    }
}

export class Agent {
    constructor(private readonly options: BoundAgentOptions) {}

    async run<Output = never>(
        prompt: string,
        options: AgentRunOptions<Output> = {},
    ): Promise<AgentRunResult<Output>> {
        return await runAgentTurn(this.options, prompt, options);
    }
}

async function runAgentTurn<Output>(
    bound: BoundAgentOptions,
    prompt: string,
    options: AgentRunOptions<Output>,
    events?: EngineEventBus,
): Promise<AgentRunResult<Output>> {
    if (prompt.trim().length === 0) {
        throw new Error("Agent prompt must not be empty");
    }
    if (options.session !== undefined && options.sessionPath !== undefined) {
        throw new Error("Pass session or sessionPath, not both");
    }
    options.signal?.throwIfAborted();
    const resolved = await resolveAgentOptions(bound);
    const claimed = options.session === undefined
        ? undefined
        : await bound.runtime.claimSession(options.session);
    try {
        return await runResolvedTurn(
            resolved,
            prompt,
            options,
            claimed,
            events,
            bound.runtime,
        );
    } finally {
        claimed?.release();
    }
}

async function runResolvedTurn<Output>(
    resolved: ResolvedAgentOptions,
    prompt: string,
    options: AgentRunOptions<Output>,
    claimed: ClaimedSession | undefined,
    events: EngineEventBus | undefined,
    runtime: SdkRuntime,
): Promise<AgentRunResult<Output>> {
    const id = randomUUID();
    const durableSessionPath = claimed?.path ?? options.sessionPath;
    const temporaryDirectory = durableSessionPath === undefined
        ? await mkdtemp(join(tmpdir(), "vera-sdk-"))
        : undefined;
    const sessionPath = durableSessionPath
        ?? join(temporaryDirectory!, `${id}.jsonl`);
    if (durableSessionPath !== undefined) {
        await mkdir(dirname(durableSessionPath), { recursive: true, mode: 0o700 });
    }
    // Tools resolve relative paths against the session header's cwd.
    const sessionStore = claimed?.exists === true
        ? await SessionStore.open(sessionPath)
        : await SessionStore.create(sessionPath, {
            sessionId: id,
            cwd: resolved.workspace,
        });
    const usageBefore = sessionStore.usageSummary();
    const toolCalls = new ToolCallRecord();
    const bus = events ?? new EngineEventBus();
    const stopRecording = bus.subscribe((event) => toolCalls.observe(event));
    const resident = new ResidentAgent(id, resolved.workspace);
    const attachment = resident.attach();
    let transcript = "";
    let text = "";
    let usage: SessionModelUsage | undefined;
    let outcome: AgentRunOutcome = "completed";
    let error: AgentRunError | undefined;
    const substitutions: ModelSubstitution[] = [];
    let loop: Promise<void> | undefined;
    let loopFailure: unknown;
    const abort = (): void => {
        try {
            attachment.send({ type: "abort" });
        } catch {
            // A settled turn needs no second cancellation.
        }
    };
    try {
        const scratchDir = await runtime.scratchDir(sessionStore.header.id);
        const configuredAdapter = resolved.createAdapter(
            resolved.config,
            resolved.workspace,
            { sessionId: sessionStore.header.id, sessionPath },
        );
        const adapter = new ProviderRoutingAdapter(
            () => configuredAdapter,
            resolved.config.provider,
            undefined,
            (request, provider) => applyModelRequestOptions(
                request,
                resolved.readRequestOptionsConfig(),
                provider,
            ),
        );
        const contextWindow = sdkContextWindow(
            resolved.config.provider,
            resolved.model,
        );
        const reviewerEfforts = availableReasoningEfforts(
            resolved.config.provider, resolved.model, { bundledOnly: true },
        );
        const selected = withFunctionNames(
            resolveAgentSnapshot(resolved.definition),
            resolved.functions,
        );
        const hooks = new ToolHooks();
        if (options.prepareTurn !== undefined) {
            hooks.registerPreTurn(options.prepareTurn);
        }
        if (options.beforeTurnEnds !== undefined) {
            hooks.registerTurnEnding(options.beforeTurnEnds);
        }
        loop = runHeadlessLoop(
            resident.engine,
            adapter,
            resolved.model,
            resolved.reasoningEffort,
            {
                approvalMode: resolved.posture,
                offerTools: resolved.definition.tools?.length !== 0
                    || resolved.functions.length > 0,
                loadOptionalContext: false,
                instructionRoot: {
                    path: resolved.workspace,
                    source: "workspace",
                },
            },
            {
                readModelSettings: () => ({
                    provider: resolved.config.provider,
                    model: resolved.model,
                    availableReasoningEfforts: reviewerEfforts,
                    ...(resolved.reasoningEffort === undefined
                        ? {}
                        : { reasoningEffort: resolved.reasoningEffort }),
                    ...(contextWindow === undefined
                        ? {}
                        : { contextWindow }),
                    ...(resolved.config.context_limit === undefined
                        ? {}
                        : { contextLimit: resolved.config.context_limit }),
                }),
                readPolicy: () => configuredTurnPolicy(resolved.config),
                readToolOptions: () => searchToolOptionsOf(resolved.readToolConfig()),
                readSelectedAgent: () => selected,
                ...(options.prepareTurn === undefined && options.beforeTurnEnds === undefined
                    ? {}
                    : { hooks }),
                sessionStore,
                scratchDir,
                eventBus: bus,
                ...(resolved.functions.length === 0
                    ? {}
                    : { extensionTools: resolved.functions }),
            },
        ).catch((caught: unknown) => {
            loopFailure = caught;
            resident.fail(randomUUID(), errorMessage(caught));
        });
        if (options.signal?.aborted === true) {
            abort();
        } else {
            options.signal?.addEventListener("abort", abort, { once: true });
        }
        resident.sendPrompt(prompt);
        for (;;) {
            const update = await attachment.receive();
            if (update.type === "assistant_delta") {
                transcript += update.text;
                text += update.text;
                continue;
            }
            if (update.type === "tool_started") {
                text = "";
                continue;
            }
            if (update.type === "hook_context" && update.phase === "turn_ending") {
                text = "";
                continue;
            }
            if (update.type === "model_substitution") {
                substitutions.push(update);
                continue;
            }
            if (update.type === "ui_request") {
                refuseHeadlessUiRequest(attachment, update);
                continue;
            }
            if (update.type === "agent_failed") {
                outcome = "failed";
                error = { kind: "runtime", message: update.detail };
                break;
            }
            if (update.type !== "turn_finished") continue;
            usage = update.usage === undefined
                ? undefined
                : usageSince(usageBefore, update.usage);
            if (update.outcome === "aborted") {
                outcome = "aborted";
                error = {
                    kind: "aborted",
                    message: update.error ?? "Agent run was aborted",
                };
            }
            if (update.outcome === "error") {
                outcome = "failed";
                error = {
                    kind: "model",
                    message: update.error ?? "Model run failed",
                };
            }
            break;
        }
    } finally {
        stopRecording();
        options.signal?.removeEventListener("abort", abort);
        attachment.detach();
        resident.close();
        try {
            await loop;
            if (
                loopFailure !== undefined
                && outcome !== "failed"
                && !(loopFailure instanceof ResidentAgentClosedError)
            ) {
                throw loopFailure;
            }
        } finally {
            if (temporaryDirectory !== undefined) {
                await rm(temporaryDirectory, { recursive: true, force: true });
            }
        }
    }

    let output: Output | undefined;
    let hasOutput = false;
    if (outcome === "completed" && options.output !== undefined) {
        try {
            output = options.output.parse(structuredValue(text));
            hasOutput = true;
        } catch (caught) {
            outcome = "failed";
            error = {
                kind: "schema",
                message: `Structured output failed validation: ${errorMessage(caught)}`,
            };
        }
    }

    const used = usage?.rows.at(-1);
    return {
        outcome,
        text,
        transcript,
        ...(hasOutput ? { output: output as Output } : {}),
        model: {
            provider: used?.provider ?? resolved.config.provider,
            model: used?.model ?? resolved.model,
        },
        ...(usage === undefined ? {} : { usage }),
        substitutions,
        tools: toolCalls.list(),
        ...(error === undefined ? {} : { error }),
    };
}

/**
 * The window the bound model serves, read from the bundled catalog and then
 * from what provider discovery cached. Without it the turn has no capacity and
 * falls back to flat budgets, which a small local model cannot pay.
 */
function sdkContextWindow(
    provider: string | undefined,
    model: string,
): number | undefined {
    return contextWindowForModel(provider, model, undefined, { bundledOnly: true })
        ?? cachedContextWindow(provider, model, readCachedWindowIndex());
}

async function resolveAgentOptions(
    options: BoundAgentOptions,
): Promise<ResolvedAgentOptions> {
    const definition = typeof options.definition === "string"
        ? await catalogDefinition(
            options.definition,
            options.workspace,
            options.profileDirectory,
            options.config,
        )
        : options.definition;
    bindableDefinition(definition);
    const posture = effectivePosture(
        options.runtimePosture,
        definition,
        options.config,
    );
    const pair = options.binding.provider === undefined
            && options.binding.model === undefined
        ? defaultPair(
            definition,
            options.workspace,
            options.profileDirectory,
        )
        : undefined;
    const provider = options.binding.provider
        ?? pair?.provider
        ?? options.config.provider;
    const model = options.binding.model
        ?? pair?.model
        ?? options.config.model;
    if (provider.length === 0 || model.length === 0) {
        throw new Error(
            `No model route: pass provider and model to the agent, or add config.json to ${options.profileDirectory}`,
        );
    }
    const selectedConfig: VeraConfig = {
        ...options.config,
        provider,
        model,
        ...(provider === options.config.provider ? {} : { fallback: undefined }),
    };
    return {
        definition,
        workspace: options.workspace,
        config: selectedConfig,
        model,
        reasoningEffort: options.binding.reasoningEffort
            ?? pair?.reasoningEffort
            ?? bundledStartingReasoningEffort(
                provider,
                model,
                selectedConfig.reasoning_effort,
            ),
        posture,
        functions: (options.binding.functions ?? []).map(registeredFunctionTool),
        createAdapter: options.createAdapter,
        readRequestOptionsConfig: options.readRequestOptionsConfig,
        readToolConfig: options.readToolConfig,
    };
}

async function catalogDefinition(
    name: string,
    workspace: string,
    profileDirectory: string,
    config: VeraConfig,
): Promise<AgentDefinition> {
    const catalog = await loadAgentCatalog({
        repoRoot: workspace,
        userDirectory: join(profileDirectory, "agents"),
        permissionModes: permissionModeNames(config),
        interactive: false,
    });
    const found = findCatalogAgent(catalog, name);
    if (found === undefined) {
        throw new Error(`No agent named ${name}`);
    }
    return found.definition;
}

function defaultPair(
    definition: AgentDefinition,
    workspace: string,
    profileDirectory: string,
): ResolvedDefaultPair | undefined {
    if (definition.defaultPair === undefined) return undefined;
    const pool = loadPoolFile({
        userPath: join(profileDirectory, "pool.json"),
        repoRoot: workspace,
    }).merged;
    const id = resolvePoolRef(pool, definition.defaultPair.name);
    if (id === undefined) return undefined;
    const bound = splitModelId(id);
    if (bound === undefined) return undefined;
    return {
        provider: bound.provider,
        model: bound.model,
        ...(definition.defaultPair.effort === undefined
            ? {}
            : { reasoningEffort: definition.defaultPair.effort }),
    };
}

// An agent that names its tools must also name its functions, or the turn filters them out.
function withFunctionNames(
    selected: AgentSnapshot,
    functions: readonly RegisteredTool[],
): AgentSnapshot {
    if (selected.tools === undefined || functions.length === 0) return selected;
    return {
        ...selected,
        tools: [
            ...selected.tools,
            ...functions.map((tool) => tool.definition.name),
        ].sort(),
    };
}

function bindableDefinition(definition: AgentDefinition): AgentDefinition {
    if (definition.nudges !== undefined) {
        throw new Error(
            `Agent ${definition.name} carries nudges, which an embedded run cannot show`,
        );
    }
    return definition;
}

function isShippedDefaultAgent(definition: AgentDefinition): boolean {
    return definition.name === DEFAULT_AGENT.name
        && definition.instructions === "";
}

function effectivePosture(
    runtimePosture: string,
    definition: AgentDefinition,
    config: VeraConfig,
): string {
    requirePermissionMode(runtimePosture, config);
    const requested = definition.posture ?? runtimePosture;
    requirePermissionMode(requested, config);
    if (definition.forbiddenAccess?.includes(requested) === true) {
        throw new Error(
            `Agent ${definition.name} forbids permission mode ${requested}`,
        );
    }
    if (requested === runtimePosture) return requested;
    const runtimeRank = builtInPostureRank(runtimePosture);
    const requestedRank = builtInPostureRank(requested);
    if (runtimeRank === undefined || requestedRank === undefined) {
        throw new Error(
            `Agent ${definition.name} posture ${requested} cannot be proven no wider than runtime posture ${runtimePosture}`,
        );
    }
    if (requestedRank > runtimeRank) {
        throw new Error(
            `Agent ${definition.name} posture ${requested} would widen runtime posture ${runtimePosture}`,
        );
    }
    return requested;
}

function builtInPostureRank(name: string): number | undefined {
    const rank = BUILT_IN_PERMISSION_MODE_NAMES.indexOf(name);
    return rank < 0 ? undefined : rank;
}

function requirePermissionMode(name: string, config: VeraConfig): void {
    if (
        builtInPermissionMode(name) === undefined
        && config.permission_modes?.[name] === undefined
    ) {
        throw new Error(`No permission mode named ${name}`);
    }
}

function permissionModeNames(config: VeraConfig): readonly string[] {
    return [
        ...BUILT_IN_PERMISSION_MODE_NAMES,
        ...Object.keys(config.permission_modes ?? {}),
    ];
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function structuredValue(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch (exactError) {
        for (let index = 0; index < text.length; index += 1) {
            if (text[index] !== "{" && text[index] !== "[") continue;
            try {
                return JSON.parse(text.slice(index).trim());
            } catch {
                // Keep looking for one complete JSON value at the end.
            }
        }
        throw exactError;
    }
}

function defaultAdapterFactory(): NonNullable<VeraCreateOptions["createAdapter"]> {
    const authStorage = createAuthStorage();
    return (selected, selectedWorkspace) =>
        createConfiguredModelAdapter(selected, {
            authStorage,
            projectRoot: selectedWorkspace,
        });
}

function mapCredentialFailure<Output>(
    result: AgentRunResult<Output>,
): AgentRunResult<Output> {
    if (result.error === undefined || !isUnusableCredential(result.error.message)) {
        return result;
    }
    return {
        ...result,
        error: {
            ...result.error,
            message: `${result.model.provider} credential is not usable. Set its API key or run vera login, then retry.`,
        },
    };
}

function isUnusableCredential(message: string): boolean {
    const lowered = message.toLowerCase();
    return lowered.includes("expired")
        || lowered.includes("unauthorized")
        || lowered.includes("auth.json")
        || lowered.includes("credential")
        || lowered.includes("401");
}

function refuseHeadlessUiRequest(
    attachment: AgentAttachment,
    update: UiRequestUpdate,
): void {
    if (isToolApprovalUiRequestUpdate(update)) {
        attachment.send({
            type: "ui_response",
            requestId: update.requestId,
            response: { type: "tool_approval", decision: "deny" },
        });
        return;
    }
    if (isUserQuestionUiRequestUpdate(update)) {
        attachment.send({
            type: "ui_response",
            requestId: update.requestId,
            response: { type: "user_question", outcome: "cancelled" },
        });
        return;
    }
    if (isConfigurationRequiredUiRequestUpdate(update)) {
        attachment.send({
            type: "ui_response",
            requestId: update.requestId,
            response: {
                type: "configuration_required",
                outcome: "unavailable",
            },
        });
    }
}
