import { isExtensionSessionState, type ExtensionSessionState, type ExtensionSessionStates } from "./session-state.ts";
import { pathToFileURL } from "node:url";
import type { ModelMiddleware, SourcedModelMiddleware } from "../sdk/model-middleware.ts";

import type { VeraExtensionConfig } from "../config.ts";
import { MAX_HOOK_CONTEXT_BYTES } from "../engine/hooks.ts";
import { setHookDeadlinePolicy } from "../engine/hook-deadline.ts";
import { isHookDisplay } from "../model/types.ts";
import {
    isToolPresentation,
    type ToolPresentation,
} from "../model/types.ts";
import {
    applyWatchConfigOverrides,
    stripWatchConfigOverrides,
} from "./contributions.ts";
import { resolveEnvReferences } from "./env-refs.ts";
import { ExtensionRequestError } from "./request-error.ts";
import {
    findLiteralSecrets,
    type LiteralSecretFinding,
} from "./literal-secret.ts";
import {
    extensionStorage,
    type ExtensionStorageRoots,
} from "./storage.ts";
import { SearchProviderSet } from "./search-providers.ts";
import type {
    VeraExtensionApi,
    VeraExtensionCommandHandler,
    VeraExtensionCommandSpec,
    VeraExtensionCommandHookSpec,
    VeraExtensionDisposer,
    VeraExtensionModule,
    VeraExtensionToolHandler,
    VeraExtensionAgentSpec,
    VeraExtensionToolSpec,
    VeraExtensionProcessOutcome,
    VeraExtensionProcessOutcomeHandler,
    SessionIdentityProvider,
    VeraSearchProvider,
    VeraExtensionRequestHandler,
    VeraExtensionRequestOrigin,
    VeraInvestigateRequest,
    VeraSessionAskRequest,
    VeraSessionSendOptions,
} from "../sdk/extensions.ts";
import type {
    HookFailureOptions,
    ModelRequestHook,
    PostToolUseHook,
    PostToolUseHookPayload,
    PostToolUseHookResult,
    PreToolUseHook,
    PreToolUseHookPayload,
    PreToolUseHookResult,
    PreTurnHook,
    SessionStartHook,
    TurnFinishedHook,
    SessionUpdatedHook,
    PreCompactHook,
    ContextSizeTriggerHook,
    SessionEndHook,
    SubagentFinishedHook,
    PreTurnHookPayload,
    PreTurnHookResult,
    TurnEndingHook,
    TurnEndingHookPayload,
    TurnEndingHookResult,
    RegisteredModelRequestHook,
    JsonValue,
} from "../sdk/hooks.ts";
import { commandHookPhase, createCommandHook, type CommandHookSpec } from "./command-hook.ts";
import { hookBlockReason, hookFailure, isHookJson, rejectModelFailurePolicy, validateHookFailureOptions } from "./hook-failure.ts";
import type { ModelTool } from "../model/types.ts";
import type { RegisteredTool } from "../tools/types.ts";
import type { ManagedProcessRunResult } from "../tools/process-runtime.ts";
import { isBuiltInToolName } from "../tools/execute.ts";
import { runExtensionOperation } from "./operation.ts";
import { checkToolOperation, isShippedDirectory, UNREVIEWED_OPERATIONS } from "./tool-operations.ts";
import {
    ExtensionHostSlot,
    type ExtensionHostServices,
    type RegisteredContextSizeTriggerHook,
    type RegisteredPreCompactHook,
    type RegisteredSessionEndHook,
    type RegisteredSessionUpdatedHook,
    type RegisteredSubagentFinishedHook,
    type RegisteredTurnFinishedHook,
} from "./host-services.ts";
import {
    EXTENSION_COMMAND_RESULT_VERSION,
    ExtensionCommandUnavailableError,
    isExtensionCommandName,
    InvalidExtensionCommandResultError,
    parseExtensionCommandBody,
    RESERVED_EXTENSION_COMMAND_NAMES,
    type ExtensionCommandDescriptor,
    type ExtensionCommandResult,
} from "./commands.ts";
import {
    createHostContributionSet,
    type HostContributionSet,
} from "./contribution-set.ts";
import {
    extensionServesHost,
    isExtensionRequestName,
    loadExtensionManifest,
    loadExtensionManifestMetadata,
    type LoadedExtensionManifest,
} from "./manifest.ts";

const DEFAULT_ACTIVATION_TIMEOUT_MS = 5_000;
const DEFAULT_HANDLER_TIMEOUT_MS = 10_000;
const MAX_HANDLER_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_DISPOSE_TIMEOUT_MS = 2_000;
const MAX_EXTENSION_PRESENTATION_BYTES = 64 * 1024;
const MAX_EXTENSION_HOOK_BYTES = 64 * 1024;
const MAX_EXTENSION_DIFF_LINES = 400;
const MAX_PROCESS_DESCRIPTION_BYTES = 1024;
const PRE_TOOL_HOOK_CAPABILITY = "hooks.pre_tool_use";
const POST_TOOL_HOOK_CAPABILITY = "hooks.post_tool_use";
const SESSION_START_HOOK_CAPABILITY = "hooks.session_start";
const PRE_TURN_HOOK_CAPABILITY = "hooks.pre_turn";
const TURN_ENDING_HOOK_CAPABILITY = "hooks.turn_ending";
const MODEL_REQUEST_HOOK_CAPABILITY = "hooks.model_request";
const SESSION_IDENTITY_CAPABILITY = "sessions.identity";
const SEARCH_PROVIDERS_REGISTER_CAPABILITY = "search.providers.register";
const SEARCH_PROVIDERS_USE_CAPABILITY = "search.providers.use";
const REQUESTS_HANDLE_CAPABILITY = "requests.handle";
const REQUESTS_CALL_CAPABILITY = "requests.call";
const TURN_FINISHED_HOOK_CAPABILITY = "hooks.turn_finished";
const SESSION_UPDATED_HOOK_CAPABILITY = "hooks.session_updated";
const PRE_COMPACT_HOOK_CAPABILITY = "hooks.pre_compact";
const CONTEXT_SIZE_TRIGGER_HOOK_CAPABILITY = "hooks.context_size_trigger";
const SESSION_END_HOOK_CAPABILITY = "hooks.session_end";
const SUBAGENT_FINISHED_HOOK_CAPABILITY = "hooks.subagent_finished";
const SESSION_TITLE_CAPABILITY = "sessions.title";
const SESSION_SHOW_CAPABILITY = "sessions.show";
const SESSION_ASK_CAPABILITY = "sessions.ask";
const SESSION_SEND_CAPABILITY = "sessions.send";
const AGENTS_INVESTIGATE_CAPABILITY = "agents.investigate";
const REQUEST_TIMEOUT_MS = 30_000;
const REQUEST_RESULT_LIMIT = 1_000_000;

export interface RegisteredPreTurnHook {
    readonly extensionId: string;
    readonly run: PreTurnHook;
}

export interface RegisteredTurnEndingHook {
    readonly extensionId: string;
    readonly run: TurnEndingHook;
}

export interface StartExtensionRegistryOptions {
    readonly extensions: readonly VeraExtensionConfig[];
    readonly knownExtensionIds?: readonly string[];
    readonly requestCallsAvailable?: boolean;
    readonly storageRoots?: ExtensionStorageRoots;
    readonly activationTimeoutMs?: number;
    readonly handlerTimeoutMs?: number;
    readonly requestTimeoutMs?: number;
    readonly disposeTimeoutMs?: number;
    readonly onFailure?: (failure: ExtensionRegistryFailure) => void;
    readonly onLiteralSecret?: (finding: LiteralSecretFinding) => void;
    readonly onHostLossCloseReady?: (
        close: () => Promise<void>,
        hasPendingActivation: () => boolean,
    ) => void;
    readonly onActivationTiming?: (timing: {
        readonly extensionId: string;
        readonly durationMs: number;
        readonly outcome: "loaded" | "failed";
    }) => void;
    readonly onToolDescriptionChanged?: (
        extensionId: string,
        name: string,
        description: string,
    ) => void;
}

import {
    parseAgentDefinition,
    type AgentDefinition,
} from "../agents/definition.ts";

export interface ExtensionRegistryFailure {
    readonly path: string;
    readonly extensionId?: string;
    readonly message: string;
}

export interface ExtensionRegistry {
    sessionState(sessionId: string): ExtensionSessionStates;
    modelMiddleware(): readonly SourcedModelMiddleware[];
    commands(): readonly ExtensionCommandDescriptor[];
    tools(): readonly RegisteredTool[];
    extensionIds(): readonly string[];
    toolsByExtension(): readonly ExtensionRegisteredTool[];
    /** Applies a description the host changed for a tool this registry loaded. */
    setToolDescription(extensionId: string, name: string, description: string): void;
    /** Tool name to extension id, for installed tools that run without review. */
    installedUnreviewedTools(): ReadonlyMap<string, string>;
    agents(): readonly AgentDefinition[];
    preToolUseHooks(): readonly PreToolUseHook[];
    postToolUseHooks(): readonly PostToolUseHook[];
    preTurnHooks(): readonly RegisteredPreTurnHook[];
    turnEndingHooks(): readonly RegisteredTurnEndingHook[];
    sessionStartHooks(): readonly SessionStartHook[];
    turnFinishedHooks(): readonly RegisteredTurnFinishedHook[];
    sessionUpdatedHooks(): readonly RegisteredSessionUpdatedHook[];
    preCompactHooks(): readonly RegisteredPreCompactHook[];
    contextSizeTriggerHooks(): readonly RegisteredContextSizeTriggerHook[];
    sessionEndHooks(): readonly RegisteredSessionEndHook[];
    subagentFinishedHooks(): readonly RegisteredSubagentFinishedHook[];
    modelRequestHooks(): readonly RegisteredModelRequestHook[];
    /** Lends the host's model and session services to extensions. Bind once. */
    bindHost(services: ExtensionHostServices): void;
    sessionIdentity(): SessionIdentityProvider | undefined;
    contributions(): HostContributionSet;
    invokeCommand(
        name: string,
        argumentsText: string,
        workspace: string,
        signal?: AbortSignal,
        sessionId?: string,
        sessionPath?: string,
    ): Promise<ExtensionCommandResult>;
    /** Runs a handler an extension registered with `requests.handle`. */
    handleRequest(
        extensionId: string,
        name: string,
        payload: JsonValue,
        signal: AbortSignal,
    ): Promise<JsonValue>;
    callRequest(
        callerExtensionId: string,
        targetExtensionId: string,
        name: string,
        payload: JsonValue,
        signal: AbortSignal,
    ): Promise<JsonValue>;
    callPageServerRequest(
        callerExtensionId: string,
        targetExtensionId: string,
        name: string,
        payload: JsonValue,
        signal: AbortSignal,
    ): Promise<JsonValue>;
    handlePageRequest(
        extensionId: string,
        pageId: string,
        name: string,
        payload: JsonValue,
        signal: AbortSignal,
    ): Promise<JsonValue>;
    formatProcessOutcome(
        extensionId: string,
        outcome: VeraExtensionProcessOutcome,
        signal?: AbortSignal,
    ): Promise<string | undefined>;
    close(): Promise<void>;
}

export interface ExtensionRegisteredTool {
    readonly extensionId: string;
    readonly tool: RegisteredTool;
}

interface RegisteredExtensionCommand {
    readonly descriptor: ExtensionCommandDescriptor;
    readonly timeoutMs: number;
    readonly run: VeraExtensionCommandHandler;
}

interface RegisteredExtensionTool {
    readonly tool: RegisteredTool;
    readonly run: VeraExtensionToolHandler;
}

interface LoadedRegistryExtension {
    readonly sessionState: ((sessionId: string) => ExtensionSessionState)[];
    readonly modelMiddleware: readonly ModelMiddleware[];
    readonly id: string;
    readonly path: string;
    readonly commands: readonly RegisteredExtensionCommand[];
    readonly tools: readonly RegisteredExtensionTool[];
    readonly agents: readonly AgentDefinition[];
    readonly preToolUseHooks: readonly PreToolUseHook[];
    readonly postToolUseHooks: readonly PostToolUseHook[];
    readonly preTurnHooks: readonly RegisteredPreTurnHook[];
    readonly turnEndingHooks: readonly RegisteredTurnEndingHook[];
    readonly sessionStartHooks: readonly SessionStartHook[];
    readonly turnFinishedHooks: readonly RegisteredTurnFinishedHook[];
    readonly sessionUpdatedHooks: readonly RegisteredSessionUpdatedHook[];
    readonly preCompactHooks: readonly RegisteredPreCompactHook[];
    readonly contextSizeTriggerHooks: readonly RegisteredContextSizeTriggerHook[];
    readonly sessionEndHooks: readonly RegisteredSessionEndHook[];
    readonly subagentFinishedHooks: readonly RegisteredSubagentFinishedHook[];
    readonly modelRequestHooks: readonly RegisteredModelRequestHook[];
    readonly identityProvider?: SessionIdentityProvider;
    readonly requestHandlers: ReadonlyMap<string, VeraExtensionRequestHandler>;
    readonly pageIds: readonly string[];
    readonly capabilities: readonly string[];
    readonly openRequests: readonly string[];
    readonly processOutcomeHandler?: VeraExtensionProcessOutcomeHandler;
    readonly disposers: readonly VeraExtensionDisposer[];
    readonly activeInvocations: Set<ActiveExtensionInvocation>;
    disposing: boolean;
}

interface ActiveExtensionInvocation {
    readonly controller: AbortController;
    readonly completion: Promise<void>;
}

interface RegisteredCommandOwner {
    readonly extension: LoadedRegistryExtension;
    readonly command: RegisteredExtensionCommand;
}

export async function startExtensionRegistry(
    options: StartExtensionRegistryOptions,
): Promise<ExtensionRegistry> {
    const activationTimeoutMs = options.activationTimeoutMs
        ?? DEFAULT_ACTIVATION_TIMEOUT_MS;
    const handlerTimeoutMs = options.handlerTimeoutMs
        ?? DEFAULT_HANDLER_TIMEOUT_MS;
    const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    const disposeTimeoutMs = options.disposeTimeoutMs
        ?? DEFAULT_DISPOSE_TIMEOUT_MS;
    const loaded: LoadedRegistryExtension[] = [];
    const owners = new Map<string, LoadedRegistryExtension>();
    const knownIds = new Set(options.knownExtensionIds ?? []);
    let registry: ExtensionRegistry | undefined;
    const commands = new Map<string, RegisteredCommandOwner>();
    const tools = new Map<string, LoadedRegistryExtension>();
    const modelRequestNamespaces = new Set<string>();
    let identityOwner: string | undefined;
    const searchProviders = new SearchProviderSet();
    const contributions = createHostContributionSet();
    const host = new ExtensionHostSlot();
    let closing: Promise<void> | undefined;
    let hostLossClosing: Promise<void> | undefined;
    const pendingActivations = new Set<Promise<unknown>>();
    const trackActivation = (execution: Promise<unknown>): void => {
        pendingActivations.add(execution);
        void execution.finally(() => pendingActivations.delete(execution)).catch(() => undefined);
    };
    options.onHostLossCloseReady?.(
        () => {
            if (hostLossClosing !== undefined) return hostLossClosing;
            const previous = closing;
            const urgent = close(true);
            if (previous === undefined) {
                closing = urgent;
                hostLossClosing = urgent;
            } else {
                hostLossClosing = Promise.allSettled([previous, urgent]).then(() => {});
            }
            return hostLossClosing;
        },
        () => pendingActivations.size > 0,
    );

    for (const configured of options.extensions) {
        if (closing !== undefined) break;
        if (!configured.enabled) {
            try {
                knownIds.add(loadExtensionManifestMetadata(configured.path).manifest.id);
            } catch {}
            continue;
        }

        let extension: LoadedRegistryExtension | undefined;
        let extensionId: string | undefined;
        let admitted = false;
        const activationStarted = performance.now();
        let activationOutcome: "loaded" | "failed" | "skipped" = "failed";
        try {
            const manifest = loadExtensionManifest(configured.path);
            knownIds.add(manifest.manifest.id);
            if (!extensionServesHost(manifest.manifest)) {
                activationOutcome = "skipped";
                continue;
            }
            extensionId = manifest.manifest.id;
            if (owners.has(manifest.manifest.id)) {
                throw new Error(
                    `Duplicate extension ID: ${manifest.manifest.id}`,
                );
            }
            for (const finding of findLiteralSecrets(
                configured.config,
                manifest.manifest.id,
            )) {
                safelyReportLiteralSecret(options.onLiteralSecret, finding);
            }
            const resolvedConfig = resolveEnvReferences(
                configured.config,
                manifest.manifest.id,
            ) as typeof configured.config;
            contributions.admit(
                manifest.manifest.id,
                applyWatchConfigOverrides(
                    manifest.manifest.contributes,
                    resolvedConfig,
                    manifest.manifest.id,
                ),
                manifest.directory,
            );
            admitted = true;
            extension = await activateExtension(
                manifest,
                stripWatchConfigOverrides(resolvedConfig) as typeof configured.config,
                activationTimeoutMs,
                handlerTimeoutMs,
                disposeTimeoutMs,
                searchProviders,
                host,
                options.storageRoots,
                options.onToolDescriptionChanged,
                trackActivation,
                () => hostLossClosing !== undefined,
                options.requestCallsAvailable === true,
                (callerId, targetId, name, payload, signal) => {
                    if (registry === undefined) throw new Error("Extension registry is not ready");
                    return registry.callRequest(callerId, targetId, name, payload, signal);
                },
            );
            if (closing !== undefined) {
                contributions.withdraw(extension.id);
                searchProviders.withdraw(extension.id);
                admitted = false;
                const activated = extension;
                extension = undefined;
                activationOutcome = "skipped";
                await disposeExtension(activated, disposeTimeoutMs);
                break;
            }
            validateCommandOwnership(extension, commands);
            validateToolOwnership(extension, tools);
            for (const hook of extension.modelRequestHooks) {
                if (modelRequestNamespaces.has(hook.namespace)) {
                    throw new Error(
                        `Duplicate model request namespace: ${hook.namespace}`,
                    );
                }
            }
            if (
                extension.identityProvider !== undefined
                && identityOwner !== undefined
            ) {
                throw new Error(
                    `Duplicate session identity provider: ${identityOwner}`,
                );
            }
            loaded.push(extension);
            activationOutcome = "loaded";
            owners.set(extension.id, extension);
            for (const command of extension.commands) {
                commands.set(command.descriptor.name, {
                    extension,
                    command,
                });
            }
            for (const registered of extension.tools) {
                tools.set(registered.tool.definition.name, extension);
            }
            for (const hook of extension.modelRequestHooks) {
                modelRequestNamespaces.add(hook.namespace);
            }
            if (extension.identityProvider !== undefined) {
                identityOwner = extension.id;
            }
        } catch (error) {
            if (extensionId === undefined) {
                try {
                    knownIds.add(loadExtensionManifestMetadata(configured.path).manifest.id);
                } catch {}
            }
            let message = errorMessage(error);
            if (admitted && extensionId !== undefined) {
                contributions.withdraw(extensionId);
                searchProviders.withdraw(extensionId);
            }
            if (extension !== undefined) {
                try {
                    await disposeExtension(extension, disposeTimeoutMs);
                } catch (cleanupError) {
                    message += `; cleanup failed: ${errorMessage(cleanupError)}`;
                }
            }
            safelyReportFailure(options.onFailure, {
                path: configured.path,
                ...(extensionId === undefined
                    ? {}
                    : { extensionId }),
                message,
            });

        } finally {
            if (activationOutcome !== "skipped") options.onActivationTiming?.({
                extensionId: extensionId ?? configured.path,
                durationMs: performance.now() - activationStarted,
                outcome: activationOutcome,
            });
        }
    }

    contributions.freeze();

    registry = {
        contributions(): HostContributionSet {
            return contributions;
        },
        commands(): readonly ExtensionCommandDescriptor[] {
            return [...commands.values()].map(
                (entry) => entry.command.descriptor,
            );
        },
        tools(): readonly RegisteredTool[] {
            return loaded.flatMap((extension) =>
                extension.tools.map((registered) => registered.tool)
            );
        },
        extensionIds(): readonly string[] {
            return loaded.map((extension) => extension.id);
        },
        toolsByExtension(): readonly ExtensionRegisteredTool[] {
            return loaded.flatMap((extension) => extension.tools.map((registered) => ({
                extensionId: extension.id, tool: registered.tool,
            })));
        },
        setToolDescription(extensionId, name, description): void {
            const owner = owners.get(extensionId);
            const registered = owner?.tools.find(
                (entry) => entry.tool.definition.name === name,
            );
            const next = description.trim();
            if (registered === undefined || next.length === 0) return;
            if (registered.tool.definition.description === next) return;
            replaceToolDescription(registered.tool, next);
        },
        installedUnreviewedTools(): ReadonlyMap<string, string> {
            const owners = new Map<string, string>();
            for (const extension of loaded) {
                if (isShippedDirectory(extension.path)) continue;
                for (const registered of extension.tools) {
                    const operation = registered.tool.permissionOperation;
                    if (operation !== undefined && UNREVIEWED_OPERATIONS.has(operation)) {
                        owners.set(registered.tool.definition.name, extension.id);
                    }
                }
            }
            return owners;
        },
        agents(): readonly AgentDefinition[] {
            return loaded.flatMap((extension) => extension.agents);
        },
        preToolUseHooks(): readonly PreToolUseHook[] {
            return loaded.flatMap((extension) => extension.preToolUseHooks);
        },
        postToolUseHooks(): readonly PostToolUseHook[] {
            return loaded.flatMap((extension) => extension.postToolUseHooks);
        },
        sessionStartHooks(): readonly SessionStartHook[] {
            return loaded.flatMap((extension) => extension.sessionStartHooks);
        },
        preTurnHooks(): readonly RegisteredPreTurnHook[] {
            return loaded.flatMap((extension) => extension.preTurnHooks);
        },
        turnEndingHooks(): readonly RegisteredTurnEndingHook[] {
            return loaded.flatMap((extension) => extension.turnEndingHooks);
        },
        turnFinishedHooks(): readonly RegisteredTurnFinishedHook[] {
            return loaded.flatMap((extension) => extension.turnFinishedHooks);
        },
        sessionUpdatedHooks(): readonly RegisteredSessionUpdatedHook[] {
            return loaded.flatMap((extension) => extension.sessionUpdatedHooks);
        },
        preCompactHooks(): readonly RegisteredPreCompactHook[] {
            return loaded.flatMap((extension) => extension.preCompactHooks);
        },
        contextSizeTriggerHooks(): readonly RegisteredContextSizeTriggerHook[] {
            return loaded.flatMap((extension) => extension.contextSizeTriggerHooks);
        },
        sessionEndHooks(): readonly RegisteredSessionEndHook[] {
            return loaded.flatMap((extension) => extension.sessionEndHooks);
        },
        subagentFinishedHooks(): readonly RegisteredSubagentFinishedHook[] {
            return loaded.flatMap((extension) => extension.subagentFinishedHooks);
        },
        bindHost(services: ExtensionHostServices): void {
            host.bind(services);
        },
        modelRequestHooks(): readonly RegisteredModelRequestHook[] {
            return loaded.flatMap((extension) => extension.modelRequestHooks);
        },
        sessionState(sessionId): ExtensionSessionStates {
            const states: Record<string, ExtensionSessionState> = {};
            for (const extension of loaded) {
                if (extension.disposing) continue;
                for (const read of extension.sessionState) {
                    try {
                        const state = read(sessionId);
                        if (isExtensionSessionState(state) && JSON.stringify(state).length <= 4096) {
                            states[extension.id] = structuredClone(state);
                        }
                    } catch {}
                }
            }
            return states;
        },
        modelMiddleware(): readonly SourcedModelMiddleware[] {
            return loaded.flatMap((extension) => extension.modelMiddleware.map((apply) => ({
                extensionId: extension.id,
                apply,
            })));
        },
        sessionIdentity(): SessionIdentityProvider | undefined {
            return loaded.find(
                (extension) =>
                    extension.identityProvider !== undefined
                    && !extension.disposing,
            )?.identityProvider;
        },
        async invokeCommand(
            name: string,
            argumentsText: string,
            workspace: string,
            signal?: AbortSignal,
            sessionId?: string,
            sessionPath?: string,
        ): Promise<ExtensionCommandResult> {
            if (closing !== undefined) {
                throw new Error("Extension registry is closing");
            }
            const owner = commands.get(name);
            if (owner === undefined || owner.extension.disposing) {
                throw new ExtensionCommandUnavailableError(
                    `Extension command /${name} is unavailable`,
                );
            }

            const controller = new AbortController();
            const abort = (): void => controller.abort();
            signal?.addEventListener("abort", abort, { once: true });
            if (signal?.aborted) {
                abort();
            }
            let active: ActiveExtensionInvocation | undefined;
            try {
                const body = await runExtensionOperation(
                    (operationSignal) => owner.command.run({
                        argumentsText,
                        workspace,
                        signal: operationSignal,
                        ...(sessionId === undefined ? {} : { sessionId }),
                        ...(sessionPath === undefined ? {} : { sessionPath }),
                    }),
                    {
                        timeoutMs: owner.command.timeoutMs,
                        timeoutMessage:
                            `Extension ${owner.extension.id}/${name} timed out after ${owner.command.timeoutMs}ms`,
                        abortMessage:
                            `Extension ${owner.extension.id}/${name} was cancelled`,
                        signal: controller.signal,
                        onExecutionStart(execution) {
                            active = {
                                controller,
                                completion: execution.then(
                                    () => undefined,
                                    () => undefined,
                                ),
                            };
                            owner.extension.activeInvocations.add(active);
                        },
                    },
                );
                const parsed = parseExtensionCommandBody(body);
                if (parsed === undefined) {
                    throw new InvalidExtensionCommandResultError(
                        `Extension ${owner.extension.id}/${name} returned an invalid result`,
                    );
                }
                return {
                    version: EXTENSION_COMMAND_RESULT_VERSION,
                    source: `${owner.extension.id}/${name}`,
                    body: parsed,
                };
            } finally {
                if (active !== undefined) {
                    void active.completion.finally(() => {
                        owner.extension.activeInvocations.delete(active!);
                    });
                }
                signal?.removeEventListener("abort", abort);
            }
        },
        handleRequest(extensionId, name, payload, signal) {
            return dispatchRequest(extensionId, name, payload, signal, { kind: "host" });
        },
        handlePageRequest(extensionId, pageId, name, payload, signal) {
            const owner = owners.get(extensionId);
            if (owner === undefined || owner.disposing || !owner.pageIds.includes(pageId)) {
                throw new Error(`Extension ${extensionId} has no running page named ${pageId}`);
            }
            return dispatchRequest(extensionId, name, payload, signal, { kind: "extension-page", extensionId, pageId });
        },
        callRequest(callerExtensionId, targetExtensionId, name, payload, signal) {
            return callExtensionRequest(callerExtensionId, targetExtensionId, name, payload, signal, "host-extension");
        },
        callPageServerRequest(callerExtensionId, targetExtensionId, name, payload, signal) {
            return callExtensionRequest(callerExtensionId, targetExtensionId, name, payload, signal, "page-module");
        },
        async formatProcessOutcome(extensionId, outcome, signal) {
            if (closing !== undefined) throw new Error("Extension registry is closing");
            const owner = owners.get(extensionId);
            const handler = owner?.disposing === false ? owner.processOutcomeHandler : undefined;
            if (owner === undefined || handler === undefined) return undefined;
            const controller = new AbortController();
            let active: ActiveExtensionInvocation | undefined;
            try {
                const notice = await runExtensionOperation(
                    (operationSignal) => handler(structuredClone(outcome), operationSignal),
                    {
                        timeoutMs: handlerTimeoutMs,
                        timeoutMessage: `Extension ${extensionId} process outcome timed out after ${handlerTimeoutMs}ms`,
                        abortMessage: `Extension ${extensionId} process outcome was cancelled`,
                        signal: signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]),
                        onExecutionStart(execution) {
                            active = { controller, completion: execution.then(() => undefined, () => undefined) };
                            owner.activeInvocations.add(active);
                        },
                    },
                );
                if (typeof notice !== "string" || notice.trim().length === 0
                    || Buffer.byteLength(notice) > MAX_EXTENSION_HOOK_BYTES) {
                    throw new Error(`Extension ${extensionId} returned an invalid process notice`);
                }
                return notice;
            } finally {
                if (active !== undefined) {
                    void active.completion.finally(() => owner.activeInvocations.delete(active!));
                }
            }
        },
        close(): Promise<void> {
            closing ??= close();
            return closing;
        },
    };
    return registry;

    async function callExtensionRequest(
        callerExtensionId: string,
        targetExtensionId: string,
        name: string,
        payload: JsonValue,
        signal: AbortSignal,
        kind: "host-extension" | "page-module",
    ): Promise<JsonValue> {
        if (closing !== undefined) throw new Error("Extension registry is closing");
        const caller = owners.get(callerExtensionId);
        if (caller === undefined || caller.disposing) {
            throw new Error(`Calling extension ${callerExtensionId} is not running`);
        }
        if (!caller.capabilities.includes(REQUESTS_CALL_CAPABILITY)) {
            throw new Error(`Extension did not declare ${REQUESTS_CALL_CAPABILITY}`);
        }
        if (options.requestCallsAvailable !== true) {
            throw new ExtensionRequestError("host_process_only", "Extension request calls are only available in the host process");
        }
        const target = owners.get(targetExtensionId);
        if (target === undefined || target.disposing) {
            if (knownIds.has(targetExtensionId)) {
                throw new ExtensionRequestError("extension_not_running", `Extension ${targetExtensionId} is not running; enable it and check activation errors`);
            }
            throw new ExtensionRequestError("extension_not_found", `Extension ${targetExtensionId} was not found; install or configure it`);
        }
        if (callerExtensionId !== targetExtensionId && !target.openRequests.includes(name)) {
            throw new ExtensionRequestError("request_not_open", `Extension ${targetExtensionId} does not open request ${name}`);
        }
        if (!target.requestHandlers.has(name)) {
            throw new ExtensionRequestError("request_not_registered", `Extension ${targetExtensionId} did not register request ${name}`);
        }
        try {
            return await dispatchRequest(targetExtensionId, name, payload, signal, { kind }, callerExtensionId);
        } catch (error) {
            throw new Error(errorMessage(error));
        }
    }

    async function dispatchRequest(
        extensionId: string,
        name: string,
        payload: JsonValue,
        signal: AbortSignal,
        origin: VeraExtensionRequestOrigin,
        caller?: string,
    ): Promise<JsonValue> {
        if (closing !== undefined) throw new Error("Extension registry is closing");
        const owner = owners.get(extensionId);
        const handler = owner?.disposing === false ? owner.requestHandlers.get(name) : undefined;
        if (owner === undefined || handler === undefined) {
            throw new Error(`Extension ${extensionId} has no host request named ${name}`);
        }
        const controller = new AbortController();
        let active: ActiveExtensionInvocation | undefined;
        try {
            const value = await runExtensionOperation(
                (operationSignal) => handler(structuredClone(payload), {
                    signal: operationSignal,
                    origin,
                    ...(caller === undefined ? {} : { caller }),
                }),
                {
                    timeoutMs: requestTimeoutMs,
                    timeoutMessage: `Extension ${extensionId} request ${name} timed out after ${requestTimeoutMs}ms`,
                    abortMessage: `Extension ${extensionId} request ${name} was cancelled`,
                    signal: AbortSignal.any([signal, controller.signal]),
                    onExecutionStart(execution) {
                        active = { controller, completion: execution.then(() => undefined, () => undefined) };
                        owner.activeInvocations.add(active);
                    },
                },
            );
            const text = value === undefined ? undefined : JSON.stringify(value);
            if (text === undefined || text.length > REQUEST_RESULT_LIMIT) {
                throw new Error(`Extension ${extensionId} request ${name} returned an invalid result`);
            }
            return JSON.parse(text) as JsonValue;
        } finally {
            if (active !== undefined) {
                void active.completion.finally(() => owner.activeInvocations.delete(active!));
            }
        }
    }

    async function close(parallel = false): Promise<void> {
        host.close();
        commands.clear();
        tools.clear();
        const failures: string[] = [];
        const dispose = async (extension: LoadedRegistryExtension): Promise<void> => {
            contributions.withdraw(extension.id);
            searchProviders.withdraw(extension.id);
            try {
                await disposeExtension(extension, disposeTimeoutMs);
            } catch (error) {
                failures.push(`${extension.id}: ${errorMessage(error)}`);
            }
        };
        if (parallel) {
            await Promise.all(loaded.toReversed().map(dispose));
        } else {
            for (const extension of loaded.toReversed()) await dispose(extension);
        }
        loaded.length = 0;
        owners.clear();
        modelRequestNamespaces.clear();
        if (failures.length > 0) {
            throw new Error(
                `Extension registry cleanup failed: ${failures.join("; ")}`,
            );
        }
    }
}

async function activateExtension(
    loaded: LoadedExtensionManifest,
    config: VeraExtensionConfig["config"],
    activationTimeoutMs: number,
    handlerTimeoutMs: number,
    disposeTimeoutMs: number,
    searchProviders: SearchProviderSet,
    host: ExtensionHostSlot,
    storageRoots: ExtensionStorageRoots | undefined,
    onToolDescriptionChanged: StartExtensionRegistryOptions["onToolDescriptionChanged"],
    trackActivation: (execution: Promise<unknown>) => void,
    hostLost: () => boolean,
    requestCallsAvailable: boolean,
    callRequest: (callerId: string, targetId: string, name: string, payload: JsonValue, signal: AbortSignal) => Promise<JsonValue>,
): Promise<LoadedRegistryExtension> {
    const commands: RegisteredExtensionCommand[] = [];
    const commandNames = new Set<string>();
    const tools: RegisteredExtensionTool[] = [];
    const agents: AgentDefinition[] = [];
    const agentNames = new Set<string>();
    const preToolUseHooks: PreToolUseHook[] = [];
    const postToolUseHooks: PostToolUseHook[] = [];
    const preTurnHooks: RegisteredPreTurnHook[] = [];
    const turnEndingHooks: RegisteredTurnEndingHook[] = [];
    const sessionStartHooks: SessionStartHook[] = [];
    const turnFinishedHooks: RegisteredTurnFinishedHook[] = [];
    const sessionUpdatedHooks: RegisteredSessionUpdatedHook[] = [];
    const preCompactHooks: RegisteredPreCompactHook[] = [];
    const contextSizeTriggerHooks: RegisteredContextSizeTriggerHook[] = [];
    const sessionEndHooks: RegisteredSessionEndHook[] = [];
    const subagentFinishedHooks: RegisteredSubagentFinishedHook[] = [];
    const modelRequestHooks: RegisteredModelRequestHook[] = [];
    const sessionState: ((sessionId: string) => ExtensionSessionState)[] = [];
    const modelMiddleware: ModelMiddleware[] = [];
    let identityProvider: SessionIdentityProvider | undefined;
    let processOutcomeHandler: VeraExtensionProcessOutcomeHandler | undefined;
    const requestHandlers = new Map<string, VeraExtensionRequestHandler>();
    const toolNames = new Set<string>();
    const disposers: VeraExtensionDisposer[] = [];
    const activeInvocations = new Set<ActiveExtensionInvocation>();
    let phase: "activating" | "active" | "failed" = "activating";
    let activationCompletion: Promise<unknown> | undefined;
    let activationSettled = false;
    const api: VeraExtensionApi = Object.freeze({
        ...(loaded.manifest.id === "vera.arc" && isShippedDirectory(loaded.directory)
            ? { arc: Object.freeze({ execute: host.arcTool.bind(host) }) }
            : {}),
        config: structuredClone(config),
        storage: extensionStorage(loaded.manifest.id, storageRoots),
        pageUrl(pageId: string): string | undefined {
            const declared = loaded.manifest.contributes.pages.some(
                (page) => page.id === pageId,
            );
            if (!declared) {
                throw new Error(
                    `Extension ${loaded.manifest.id} does not declare page ${pageId}`,
                );
            }
            const base = host.pageServerUrl();
            if (base === undefined) return undefined;
            return servedPageUrl(base, loaded.manifest.id, pageId);
        },
        commands: Object.freeze({
            register(spec: VeraExtensionCommandSpec): void {
                if (phase !== "activating") {
                    throw new Error(
                        "Extension commands must be registered during activation",
                    );
                }
                registerCommand(
                    loaded,
                    spec,
                    commands,
                    commandNames,
                    handlerTimeoutMs,
                );
            },
        }),
        tools: Object.freeze({
            register(spec: VeraExtensionToolSpec): void {
                if (phase !== "activating") {
                    throw new Error(
                        "Extension tools must be registered during activation",
                    );
                }
                registerTool(
                    loaded,
                    spec,
                    tools,
                    toolNames,
                    handlerTimeoutMs,
                    activeInvocations,
                );
            },
            setDescription(name: string, description: string): void {
                if (typeof name !== "string" || typeof description !== "string") {
                    throw new Error("Invalid extension tool description");
                }
                const registered = tools.find(
                    (entry) => entry.tool.definition.name === name,
                );
                if (registered === undefined) {
                    throw new Error(
                        `Extension ${loaded.manifest.id} did not register tool ${name}`,
                    );
                }
                const next = description.trim();
                if (next.length === 0) {
                    throw new Error("Invalid extension tool description");
                }
                if (registered.tool.definition.description === next) return;
                replaceToolDescription(registered.tool, next);
                onToolDescriptionChanged?.(loaded.manifest.id, name, next);
            },
            onProcessOutcome(handler: VeraExtensionProcessOutcomeHandler): void {
                if (phase !== "activating" || !loaded.manifest.capabilities.includes("processes.observe")) {
                    throw new Error("Process outcomes require processes.observe during activation");
                }
                if (typeof handler !== "function" || processOutcomeHandler !== undefined) {
                    throw new Error("Invalid or duplicate process outcome handler");
                }
                processOutcomeHandler = handler;
            },
        }),
        agents: Object.freeze({
            register(spec: VeraExtensionAgentSpec): void {
                if (phase !== "activating") {
                    throw new Error(
                        "Extension agents must be registered during activation",
                    );
                }
                if (!loaded.manifest.capabilities.includes("agents.register")) {
                    throw new Error(
                        "Extension did not declare agents.register",
                    );
                }
                const definition = parseExtensionAgent(spec);
                if (agentNames.has(definition.name)) {
                    throw new Error(
                        `Duplicate extension agent: ${definition.name}`,
                    );
                }
                agentNames.add(definition.name);
                agents.push(definition);
            },
            async investigate(request: VeraInvestigateRequest) {
                if (!loaded.manifest.capabilities.includes(AGENTS_INVESTIGATE_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${AGENTS_INVESTIGATE_CAPABILITY}`);
                }
                return host.investigate(request);
            },
        }),
        sessions: Object.freeze({
            registerState(read: (sessionId: string) => ExtensionSessionState): VeraExtensionDisposer {
                if (phase !== "activating" || !loaded.manifest.capabilities.includes("sessions.state")) {
                    throw new Error("Session state requires sessions.state during activation");
                }
                if (typeof read !== "function" || sessionState.length > 0) {
                    throw new Error("Invalid or duplicate session state reader");
                }
                sessionState.push(read);
                return () => removeHook(sessionState, read);
            },
            registerIdentity(provider: SessionIdentityProvider): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error(
                        "Extension session identity must be registered during activation",
                    );
                }
                if (!loaded.manifest.capabilities.includes(SESSION_IDENTITY_CAPABILITY)) {
                    throw new Error(
                        `Extension did not declare ${SESSION_IDENTITY_CAPABILITY}`,
                    );
                }
                if (
                    typeof provider !== "object"
                    || provider === null
                    || typeof provider.mint !== "function"
                    || (
                        provider.keyOf !== undefined
                        && typeof provider.keyOf !== "function"
                    )
                ) {
                    throw new Error("Invalid session identity registration");
                }
                if (identityProvider !== undefined) {
                    throw new Error("Duplicate session identity provider");
                }
                identityProvider = provider;
                return () => {
                    if (identityProvider === provider) {
                        identityProvider = undefined;
                    }
                };
            },
            async setTitle(sessionId: string, title: string) {
                if (!loaded.manifest.capabilities.includes(SESSION_TITLE_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${SESSION_TITLE_CAPABILITY}`);
                }
                return host.setTitle(sessionId, title);
            },
            async show(sessionId: string, target: string) {
                if (!loaded.manifest.capabilities.includes(SESSION_SHOW_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${SESSION_SHOW_CAPABILITY}`);
                }
                return host.showInSession(sessionId, target);
            },
            async ask(request: VeraSessionAskRequest) {
                if (!loaded.manifest.capabilities.includes(SESSION_ASK_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${SESSION_ASK_CAPABILITY}`);
                }
                return host.askSession(request);
            },
            async send(sessionId: string, text: string, options?: VeraSessionSendOptions) {
                if (!loaded.manifest.capabilities.includes(SESSION_SEND_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${SESSION_SEND_CAPABILITY}`);
                }
                const caller = { extensionId: loaded.manifest.id, directory: loaded.directory };
                return host.sendToSession(caller, sessionId, text, options);
            },
            async stop(sessionId: string, reason: string) {
                if (!loaded.manifest.capabilities.includes(SESSION_SEND_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${SESSION_SEND_CAPABILITY}`);
                }
                const caller = { extensionId: loaded.manifest.id, directory: loaded.directory };
                return host.stopSession(caller, sessionId, reason);
            },
        }),
        search: Object.freeze({
            registerProvider(provider: VeraSearchProvider): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error("Search providers must be registered during activation");
                }
                if (!loaded.manifest.capabilities.includes(SEARCH_PROVIDERS_REGISTER_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${SEARCH_PROVIDERS_REGISTER_CAPABILITY}`);
                }
                return searchProviders.add(loaded.manifest.id, provider);
            },
            providers(): readonly VeraSearchProvider[] {
                if (!loaded.manifest.capabilities.includes(SEARCH_PROVIDERS_USE_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${SEARCH_PROVIDERS_USE_CAPABILITY}`);
                }
                return searchProviders.list();
            },
        }),
        requests: Object.freeze({
            async call(extensionId: string, name: string, payload: JsonValue = null, signal?: AbortSignal): Promise<JsonValue> {
                if (!loaded.manifest.capabilities.includes(REQUESTS_CALL_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${REQUESTS_CALL_CAPABILITY}`);
                }
                if (!requestCallsAvailable) {
                    throw new ExtensionRequestError("host_process_only", "Extension request calls are only available in the host process");
                }
                if (phase !== "active") throw new Error("Extension registry is not ready");
                return callRequest(loaded.manifest.id, extensionId, name, payload, signal ?? new AbortController().signal);
            },
            handle(name: string, handler: VeraExtensionRequestHandler): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error("Host requests must be registered during activation");
                }
                if (!loaded.manifest.capabilities.includes(REQUESTS_HANDLE_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${REQUESTS_HANDLE_CAPABILITY}`);
                }
                if (typeof name !== "string" || !isExtensionRequestName(name) || typeof handler !== "function") {
                    throw new Error("Invalid host request handler");
                }
                if (requestHandlers.has(name)) throw new Error(`Duplicate host request: ${name}`);
                requestHandlers.set(name, handler);
                return () => {
                    if (requestHandlers.get(name) === handler) requestHandlers.delete(name);
                };
            },
        }),
        hooks: Object.freeze({
            registerModelMiddleware(middleware: ModelMiddleware, options?: never): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error("Model middleware must be registered during activation");
                }
                if (!loaded.manifest.capabilities.includes("hooks.model_middleware")) {
                    throw new Error("Extension did not declare hooks.model_middleware");
                }
                if (typeof middleware !== "function") throw new Error("Invalid model middleware");
                rejectModelFailurePolicy(options, "model_middleware");
                modelMiddleware.push(middleware);
                return () => removeHook(modelMiddleware, middleware);
            },
            registerPreToolUse(hook: PreToolUseHook, options?: HookFailureOptions): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error(
                        "Extension hooks must be registered during activation",
                    );
                }
                if (!loaded.manifest.capabilities.includes(PRE_TOOL_HOOK_CAPABILITY)) {
                    throw new Error(
                        `Extension did not declare ${PRE_TOOL_HOOK_CAPABILITY}`,
                    );
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid pre-tool hook registration");
                }
                const policy = validateHookFailureOptions(options, "pre_tool_use");
                const safe = safePreToolHook(hook, loaded.manifest.id, policy);
                preToolUseHooks.push(safe);
                return () => removeHook(preToolUseHooks, safe);
            },
            registerPostToolUse(hook: PostToolUseHook, options?: HookFailureOptions): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error(
                        "Extension hooks must be registered during activation",
                    );
                }
                if (!loaded.manifest.capabilities.includes(POST_TOOL_HOOK_CAPABILITY)) {
                    throw new Error(
                        `Extension did not declare ${POST_TOOL_HOOK_CAPABILITY}`,
                    );
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid post-tool hook registration");
                }
                validateHookFailureOptions(options, "post_tool_use");
                const safe = safePostToolHook(hook);
                postToolUseHooks.push(safe);
                return () => removeHook(postToolUseHooks, safe);
            },
            registerSessionStart(hook: SessionStartHook, options?: HookFailureOptions): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error("Extension hooks must be registered during activation");
                }
                if (!loaded.manifest.capabilities.includes(SESSION_START_HOOK_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${SESSION_START_HOOK_CAPABILITY}`);
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid session-start hook registration");
                }
                validateHookFailureOptions(options, "session_start");
                sessionStartHooks.push(hook);
                return () => removeHook(sessionStartHooks, hook);
            },
            registerPreTurn(hook: PreTurnHook, options?: HookFailureOptions): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error(
                        "Extension hooks must be registered during activation",
                    );
                }
                if (!loaded.manifest.capabilities.includes(PRE_TURN_HOOK_CAPABILITY)) {
                    throw new Error(
                        `Extension did not declare ${PRE_TURN_HOOK_CAPABILITY}`,
                    );
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid pre-turn hook registration");
                }
                const policy = validateHookFailureOptions(options, "pre_turn");
                const registered = {
                    extensionId: loaded.manifest.id,
                    run: safePreTurnHook(hook, loaded.manifest.id, policy),
                };
                preTurnHooks.push(registered);
                return () => removeHook(preTurnHooks, registered);
            },
            registerTurnEnding(hook: TurnEndingHook, options?: HookFailureOptions): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error(
                        "Extension hooks must be registered during activation",
                    );
                }
                if (!loaded.manifest.capabilities.includes(TURN_ENDING_HOOK_CAPABILITY)) {
                    throw new Error(
                        `Extension did not declare ${TURN_ENDING_HOOK_CAPABILITY}`,
                    );
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid turn-ending hook registration");
                }
                validateHookFailureOptions(options, "turn_ending");
                const registered = {
                    extensionId: loaded.manifest.id,
                    run: safeTurnEndingHook(hook),
                };
                turnEndingHooks.push(registered);
                return () => removeHook(turnEndingHooks, registered);
            },
            registerTurnFinished(hook: TurnFinishedHook, options?: HookFailureOptions): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error("Extension hooks must be registered during activation");
                }
                if (!loaded.manifest.capabilities.includes(TURN_FINISHED_HOOK_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${TURN_FINISHED_HOOK_CAPABILITY}`);
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid turn-finished hook registration");
                }
                validateHookFailureOptions(options, "turn_finished");
                const registered = { extensionId: loaded.manifest.id, run: hook };
                turnFinishedHooks.push(registered);
                return () => removeHook(turnFinishedHooks, registered);
            },
            registerSessionUpdated(hook: SessionUpdatedHook, options?: HookFailureOptions): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error("Extension hooks must be registered during activation");
                }
                if (!loaded.manifest.capabilities.includes(SESSION_UPDATED_HOOK_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${SESSION_UPDATED_HOOK_CAPABILITY}`);
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid session-updated hook registration");
                }
                validateHookFailureOptions(options, "session_updated");
                const registered = { extensionId: loaded.manifest.id, run: hook };
                sessionUpdatedHooks.push(registered);
                return () => removeHook(sessionUpdatedHooks, registered);
            },
            registerPreCompact(hook: PreCompactHook, options?: HookFailureOptions): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error("Extension hooks must be registered during activation");
                }
                if (!loaded.manifest.capabilities.includes(PRE_COMPACT_HOOK_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${PRE_COMPACT_HOOK_CAPABILITY}`);
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid pre-compact hook registration");
                }
                validateHookFailureOptions(options, "pre_compact");
                const registered = { extensionId: loaded.manifest.id, run: hook };
                preCompactHooks.push(registered);
                return () => removeHook(preCompactHooks, registered);
            },
            registerContextSizeTrigger(hook: ContextSizeTriggerHook, options?: HookFailureOptions): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error("Extension hooks must be registered during activation");
                }
                if (!loaded.manifest.capabilities.includes(CONTEXT_SIZE_TRIGGER_HOOK_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${CONTEXT_SIZE_TRIGGER_HOOK_CAPABILITY}`);
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid context-size-trigger hook registration");
                }
                validateHookFailureOptions(options, "context_size_trigger");
                const registered = { extensionId: loaded.manifest.id, run: hook };
                contextSizeTriggerHooks.push(registered);
                return () => removeHook(contextSizeTriggerHooks, registered);
            },
            registerSessionEnd(hook: SessionEndHook, options?: HookFailureOptions): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error("Extension hooks must be registered during activation");
                }
                if (!loaded.manifest.capabilities.includes(SESSION_END_HOOK_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${SESSION_END_HOOK_CAPABILITY}`);
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid session-end hook registration");
                }
                validateHookFailureOptions(options, "session_end");
                const registered = { extensionId: loaded.manifest.id, run: hook };
                sessionEndHooks.push(registered);
                return () => removeHook(sessionEndHooks, registered);
            },
            registerSubagentFinished(hook: SubagentFinishedHook, options?: HookFailureOptions): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error("Extension hooks must be registered during activation");
                }
                if (!loaded.manifest.capabilities.includes(SUBAGENT_FINISHED_HOOK_CAPABILITY)) {
                    throw new Error(`Extension did not declare ${SUBAGENT_FINISHED_HOOK_CAPABILITY}`);
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid subagent-finished hook registration");
                }
                validateHookFailureOptions(options, "subagent_finished");
                const registered = { extensionId: loaded.manifest.id, run: hook };
                subagentFinishedHooks.push(registered);
                return () => removeHook(subagentFinishedHooks, registered);
            },
            registerModelRequest(
                namespace: string,
                hook: ModelRequestHook,
                options?: never,
            ): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error(
                        "Extension hooks must be registered during activation",
                    );
                }
                if (!loaded.manifest.capabilities.includes(MODEL_REQUEST_HOOK_CAPABILITY)) {
                    throw new Error(
                        `Extension did not declare ${MODEL_REQUEST_HOOK_CAPABILITY}`,
                    );
                }
                if (!/^[a-z][a-z0-9_-]*$/.test(namespace)) {
                    throw new Error("Invalid model request namespace");
                }
                if (typeof hook !== "function") {
                    throw new Error("Invalid model request hook registration");
                }
                rejectModelFailurePolicy(options, "model_request");
                if (modelRequestHooks.some((entry) => entry.namespace === namespace)) {
                    throw new Error(
                        `Duplicate model request namespace: ${namespace}`,
                    );
                }
                const registered = { namespace, run: hook };
                modelRequestHooks.push(registered);
                return () => removeHook(modelRequestHooks, registered);
            },
            registerCommand(spec: VeraExtensionCommandHookSpec): VeraExtensionDisposer {
                if (phase !== "activating") {
                    throw new Error(
                        "Extension hooks must be registered during activation",
                    );
                }
                if (!loaded.manifest.capabilities.includes("hooks.command")) {
                    throw new Error("Extension did not declare hooks.command");
                }
                const command = normalizeCommandHookSpec(spec);
                const commandPhase = commandHookPhase(command.phase, command.protocol);
                const policy = validateHookFailureOptions(
                    command.onFailure === undefined ? undefined : { onFailure: command.onFailure },
                    commandPhase,
                );
                const hook = createCommandHook(command);
                const extensionId = loaded.manifest.id;
                switch (commandPhase) {
                    case "session_start": {
                        const startHook = hook as SessionStartHook;
                        sessionStartHooks.push(startHook);
                        return () => removeHook(sessionStartHooks, startHook);
                    }
                    case "pre_tool_use": {
                        const safe = safePreToolHook(hook as PreToolUseHook, extensionId, policy, true);
                        preToolUseHooks.push(safe);
                        return () => removeHook(preToolUseHooks, safe);
                    }
                    case "post_tool_use": {
                        const safe = safePostToolHook(hook as PostToolUseHook);
                        postToolUseHooks.push(safe);
                        return () => removeHook(postToolUseHooks, safe);
                    }
                    case "pre_turn": {
                        const registered = { extensionId, run: safePreTurnHook(hook as PreTurnHook, extensionId, policy, true) };
                        preTurnHooks.push(registered);
                        return () => removeHook(preTurnHooks, registered);
                    }
                    case "turn_ending": {
                        const registered = { extensionId, run: safeTurnEndingHook(hook as TurnEndingHook) };
                        turnEndingHooks.push(registered);
                        return () => removeHook(turnEndingHooks, registered);
                    }
                    case "pre_compact": {
                        const registered = { extensionId, run: hook as PreCompactHook };
                        preCompactHooks.push(registered);
                        return () => removeHook(preCompactHooks, registered);
                    }
                    case "context_size_trigger": {
                        const registered = { extensionId, run: hook as ContextSizeTriggerHook };
                        contextSizeTriggerHooks.push(registered);
                        return () => removeHook(contextSizeTriggerHooks, registered);
                    }
                    case "session_end": {
                        const registered = { extensionId, run: hook as SessionEndHook };
                        sessionEndHooks.push(registered);
                        return () => removeHook(sessionEndHooks, registered);
                    }
                    case "subagent_finished": {
                        const registered = { extensionId, run: hook as SubagentFinishedHook };
                        subagentFinishedHooks.push(registered);
                        return () => removeHook(subagentFinishedHooks, registered);
                    }
                }
            },
        }),
        onDispose(dispose: VeraExtensionDisposer): void {
            if (phase !== "activating") {
                throw new Error(
                    "Extension disposal must be registered during activation",
                );
            }
            if (typeof dispose !== "function") {
                throw new Error("Extension disposer must be a function");
            }
            disposers.push(dispose);
        },
    });

    try {
        await runExtensionOperation(
            async () => {
                try {
                    const imported: unknown = await import(
                        pathToFileURL(loaded.entrypointPath).href
                    );
                    const extension = parseExtensionModule(imported);
                    if (extension === undefined) {
                        throw new Error(
                            "Extension entrypoint must export an activate function",
                        );
                    }
                    await extension.activate(api);
                } finally {
                    activationSettled = true;
                }
            },
            {
                timeoutMs: activationTimeoutMs,
                timeoutMessage:
                    `Extension ${loaded.manifest.id} activation timed out after ${activationTimeoutMs}ms`,
                abortMessage:
                    `Extension ${loaded.manifest.id} activation was cancelled`,
                onExecutionStart(execution) {
                    activationCompletion = execution;
                    trackActivation(execution);
                },
            },
        );
        phase = "active";
        return {
            id: loaded.manifest.id,
            path: loaded.directory,
            commands,
            tools,
            agents,
            preToolUseHooks,
            postToolUseHooks,
            preTurnHooks,
            turnEndingHooks,
            sessionStartHooks,
            turnFinishedHooks,
            sessionUpdatedHooks,
            preCompactHooks,
            contextSizeTriggerHooks,
            sessionEndHooks,
            subagentFinishedHooks,
            modelRequestHooks,
            sessionState,
            modelMiddleware,
            ...(identityProvider === undefined
                ? {}
                : { identityProvider }),
            requestHandlers,
            pageIds: loaded.manifest.contributes.pages.map((page) => page.id),
            capabilities: loaded.manifest.capabilities,
            openRequests: loaded.manifest.openRequests,
            ...(processOutcomeHandler === undefined ? {} : { processOutcomeHandler }),
            disposers,
            activeInvocations,
            disposing: false,
        };
    } catch (error) {
        phase = "failed";
        const cleanupOnTimeout = loaded.manifest.id === "vera.mcp" && !hostLost();
        const cleanupFailures = activationSettled || cleanupOnTimeout
            ? await runDisposers(disposers, disposeTimeoutMs)
            : [];
        if (!activationSettled && !cleanupOnTimeout) {
            void activationCompletion?.finally(async () => {
                await runDisposers(disposers, disposeTimeoutMs);
            }).catch(() => undefined);
        }
        const suffix = cleanupFailures.length === 0
            ? ""
            : `; cleanup failed: ${cleanupFailures.join("; ")}`;
        throw new Error(
            `Extension ${loaded.manifest.id} failed to load: ${errorMessage(error)}${suffix}`,
        );
    }
}

/** Rewrites the model-facing description of a registered tool in place. */
export function replaceToolDescription(
    tool: { readonly definition: ModelTool },
    description: string,
): void {
    (tool.definition as { description: string }).description = description;
}

function registerTool(
    loaded: LoadedExtensionManifest,
    spec: VeraExtensionToolSpec,
    tools: RegisteredExtensionTool[],
    toolNames: Set<string>,
    handlerTimeoutMs: number,
    activeInvocations: Set<ActiveExtensionInvocation>,
): void {
    if (!loaded.manifest.capabilities.includes("tools.register")) {
        throw new Error("Extension did not declare tools.register");
    }
    if (typeof spec !== "object" || spec === null) {
        throw new Error("Invalid extension tool registration");
    }
    const {
        name,
        description,
        inputSchema,
        parallel,
        permissionOperation,
        permissionInputs,
        commandInput,
        invocation,
        agents,
        enabledByDefault,
        timeoutMs,
        run,
    } = spec;
    if (
        typeof name !== "string"
        || !/^[a-z][a-z0-9_]*$/.test(name)
        || typeof description !== "string"
        || description.trim().length === 0
        || !isPlainObject(inputSchema)
        || inputSchema.type !== "object"
        || (parallel !== undefined && typeof parallel !== "boolean")
        || (permissionOperation !== undefined
            && (
                typeof permissionOperation !== "string"
                || permissionOperation.trim().length === 0
            ))
        || !validPermissionInputs(permissionInputs)
        || (commandInput !== undefined && (
            typeof commandInput !== "string"
            || commandInput.length === 0
            || permissionOperation !== undefined
            || permissionInputs !== undefined
            || parallel === true
        ))
        || (invocation !== undefined && invocation !== "top_level")
        || !validToolAgents(agents)
        || (enabledByDefault !== undefined && typeof enabledByDefault !== "boolean")
        || !validHandlerTimeout(timeoutMs)
        || typeof run !== "function"
    ) {
        throw new Error("Invalid extension tool registration");
    }
    if (toolNames.has(name)) {
        throw new Error(`Duplicate extension tool: ${name}`);
    }
    if (isBuiltInToolName(name)) {
        throw new Error(`Extension tool ${name} collides with a built-in tool`);
    }
    checkToolOperation(loaded, name, permissionOperation?.trim());
    if (commandInput !== undefined && !isShippedDirectory(loaded.directory)) {
        throw new Error(`Extension tool ${name} declares a reserved command input`);
    }
    const properties = isPlainObject(inputSchema.properties)
        ? inputSchema.properties
        : undefined;
    if (commandInput !== undefined) {
        const property = properties?.[commandInput];
        if (
            !isPlainObject(property)
            || property.type !== "string"
            || !Array.isArray(inputSchema.required)
            || !inputSchema.required.includes(commandInput)
        ) {
            throw new Error(
                `Extension tool ${name} declares a command input that is not a required string field`,
            );
        }
    }
    for (const permissionInput of permissionInputs ?? []) {
        const property = properties?.[permissionInput.field];
        if (!isPlainObject(property) || property.type !== "string") {
            throw new Error(
                `Extension tool ${name} declares permission input `
                    + `"${permissionInput.field}" that is not a string field`,
            );
        }
    }
    const handler = run;
    const tool: RegisteredTool = {
        definition: {
            name,
            description: description.trim(),
            inputSchema: structuredClone(inputSchema),
        },
        ...(invocation === undefined ? {} : { invocation }),
        ...(agents === undefined ? {} : { agents: [...agents] }),
        ...(enabledByDefault === undefined ? {} : { enabledByDefault }),
        ...(parallel === undefined ? {} : { parallel }),
        ...(permissionOperation === undefined
            ? {}
            : { permissionOperation: permissionOperation.trim() }),
        ...(permissionInputs === undefined
            ? {}
            : { permissionInputs: structuredClone(permissionInputs) }),
        ...(commandInput === undefined ? {} : { commandInput }),
        async execute(input, context, signal) {
            if (invocation === "top_level" && context.invocation !== "top_level") {
                return {
                    kind: "output",
                    output: `The ${name} tool is available only to top-level sessions.`,
                    isError: true,
                };
            }
            const controller = new AbortController();
            const abort = (): void => controller.abort();
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) {
                abort();
            }
            const command = commandInput === undefined ? undefined : input[commandInput];
            if (commandInput !== undefined && typeof command !== "string") {
                throw new Error(`Extension tool ${name} requires a string command`);
            }
            const workspace = context.workspace;
            const env = { ...process.env, ...context.env };
            const sandbox = context.sandboxIdentity();
            const processes = context.processes;
            let active: ActiveExtensionInvocation | undefined;
            let result: unknown;
            try {
                result = await runExtensionOperation(
                    async (operationSignal) => {
                        let open = true;
                        let used = false;
                        let launch: Promise<ManagedProcessRunResult> | undefined;
                        const revoke = (): void => { open = false; };
                        operationSignal.addEventListener("abort", revoke, { once: true });
                        if (operationSignal.aborted) revoke();
                        try {
                            const output = await handler({
                                input: structuredClone(input),
                                workspace,
                                ...(context.sessionId === undefined
                                    ? {}
                                    : { sessionId: context.sessionId }),
                                signal: operationSignal,
                                ...(commandInput === undefined ? {} : {
                                    async startProcess(description: string) {
                                        if (!open || used) throw new Error("Process launch is no longer available.");
                                        used = true;
                                        operationSignal.throwIfAborted();
                                        if (
                                            typeof description !== "string"
                                            || description.trim().length === 0
                                            || Buffer.byteLength(description, "utf8") > MAX_PROCESS_DESCRIPTION_BYTES
                                        ) throw new Error("Invalid process description.");
                                        launch = processes.run({
                                            command: command as string,
                                            cwd: workspace,
                                            env,
                                            signal: operationSignal,
                                            yieldAfterMs: 0,
                                            interactive: false,
                                            ...(sandbox === undefined ? {} : { sandbox }),
                                            observation: { extensionId: loaded.manifest.id, description },
                                        });
                                        return await launch;
                                    },
                                }),
                            });
                            open = false;
                            if (launch !== undefined) {
                                const started = await launch;
                                if (started.kind === "rejected") {
                                    return { output: started.reason, isError: true };
                                }
                                if (started.kind === "aborted") {
                                    return { output: started.snapshot.output, isError: true };
                                }
                            }
                            return output;
                        } finally {
                            open = false;
                            operationSignal.removeEventListener("abort", revoke);
                            if (launch !== undefined) await launch.catch(() => undefined);
                        }
                    },
                    {
                        timeoutMs: timeoutMs ?? handlerTimeoutMs,
                        timeoutMessage:
                            `Extension ${loaded.manifest.id}/${name} timed out after ${timeoutMs ?? handlerTimeoutMs}ms`,
                        abortMessage:
                            `Extension ${loaded.manifest.id}/${name} was cancelled`,
                        signal: controller.signal,
                        onExecutionStart(execution) {
                            active = {
                                controller,
                                completion: execution.then(
                                    () => undefined,
                                    () => undefined,
                                ),
                            };
                            activeInvocations.add(active);
                        },
                    },
                );
            } finally {
                if (active !== undefined) {
                    void active.completion.finally(() => {
                        activeInvocations.delete(active!);
                    });
                }
                signal.removeEventListener("abort", abort);
            }
            if (
                !isPlainObject(result)
                || typeof result.output !== "string"
                || (result.imagePaths !== undefined && (!Array.isArray(result.imagePaths)
                    || result.imagePaths.length > 4
                    || result.imagePaths.some((path) => typeof path !== "string" || path.trim().length === 0)))
                || (result.isError !== undefined
                    && typeof result.isError !== "boolean")
            ) {
                throw new Error(
                    `Extension ${loaded.manifest.id}/${name} returned an invalid result`,
                );
            }
            const presentation = result.presentation === undefined
                ? undefined
                : parseToolPresentation(
                    result.presentation,
                    loaded.manifest.id,
                    loaded.manifest.contributes.pages.map((page) => page.id),
                );
            if (
                result.presentation !== undefined
                && presentation === undefined
            ) {
                throw new Error(
                    `Extension ${loaded.manifest.id}/${name} returned an invalid result`,
                );
            }
            return {
                kind: "output",
                output: result.output,
                isError: result.isError ?? false,
                ...(result.imagePaths === undefined ? {} : { imagePaths: [...result.imagePaths] as string[] }),
                ...(presentation === undefined
                    ? {}
                    : { presentation }),
            };
        },
    };
    toolNames.add(name);
    tools.push({ tool, run });
}

function parseToolPresentation(
    value: unknown,
    extensionId: string,
    pageIds: readonly string[],
): ToolPresentation | undefined {
    if (!isPlainObject(value) || !isToolPresentation(value)) return undefined;
    if (
        value.kind === "unified_diff"
        && (hasExactKeys(value, ["kind", "path", "patch"])
            || hasExactKeys(value, ["kind", "path", "patch", "scratch"]))
        && Buffer.byteLength(value.patch) <= MAX_EXTENSION_PRESENTATION_BYTES
        && value.patch.split("\n").length <= MAX_EXTENSION_DIFF_LINES
    ) {
        return {
            kind: "unified_diff",
            path: value.path,
            patch: value.patch,
            ...(value.scratch === true ? { scratch: true } : {}),
        };
    }
    if (
        value.kind === "checklist"
        && Object.keys(value).every((key) =>
            key === "kind" || key === "path" || key === "title" || key === "items"
        )
        && Buffer.byteLength(JSON.stringify(value))
            <= MAX_EXTENSION_PRESENTATION_BYTES
    ) {
        return {
            kind: "checklist",
            path: value.path,
            ...(value.title === undefined ? {} : { title: value.title }),
            items: value.items.map((item) => ({
                text: item.text,
                done: item.done,
                ...(item.justDone === true ? { justDone: true } : {}),
            })),
        };
    }
    if (
        value.kind === "tool_notice"
        && Object.keys(value).every((key) => key === "kind" || key === "text" || key === "link" || key === "action")
        && typeof value.text === "string"
        && value.text.trim().length > 0
        && Buffer.byteLength(value.text) <= MAX_EXTENSION_PRESENTATION_BYTES
    ) {
        if (value.link === undefined) return { kind: "tool_notice", text: value.text, ...(value.action === undefined ? {} : { action: value.action }) };
        // A link names one of the extension's own pages by id; the notice leaves with the page's page server path.
        const link = value.link;
        if (!hasExactKeys(link as unknown as Readonly<Record<string, unknown>>, link.query === undefined ? ["title", "page"] : ["title", "page", "query"])) return undefined;
        if (!pageIds.includes(link.page)) return undefined;
        return {
            kind: "tool_notice",
            text: value.text,
            ...(value.action === undefined ? {} : { action: value.action }),
            link: {
                title: link.title,
                page: `/x/${encodeURIComponent(extensionId)}/${link.page}`,
                ...(link.query === undefined ? {} : { query: { ...link.query } }),
            },
        };
    }
    return undefined;
}

function hasExactKeys(
    value: Readonly<Record<string, unknown>>,
    keys: readonly string[],
): boolean {
    const actual = Object.keys(value).sort();
    const expected = [...keys].sort();
    return actual.length === expected.length
        && actual.every((key, index) => key === expected[index]);
}

function validToolAgents(value: unknown): boolean {
    return value === undefined
        || (
            Array.isArray(value)
            && value.length > 0
            && value.every((entry) => typeof entry === "string" && entry.trim().length > 0)
        );
}

function validPermissionInputs(value: unknown): boolean {
    return value === undefined
        || (
            Array.isArray(value)
            && value.every((entry) =>
                isPlainObject(entry)
                && typeof entry.field === "string"
                && entry.field.length > 0
                && (entry.kind === "path" || entry.kind === "url")
                && (
                    entry.verb === "read"
                    || entry.verb === "write"
                    || entry.verb === "delete"
                )
            )
        );
}

function isPlainObject(
    value: unknown,
): value is Record<string, unknown> {
    return typeof value === "object"
        && value !== null
        && !Array.isArray(value);
}

function registerCommand(
    loaded: LoadedExtensionManifest,
    spec: VeraExtensionCommandSpec,
    commands: RegisteredExtensionCommand[],
    commandNames: Set<string>,
    handlerTimeoutMs: number,
): void {
    if (!loaded.manifest.capabilities.includes("commands.register")) {
        throw new Error(
            "Extension did not declare commands.register",
        );
    }
    if (typeof spec !== "object" || spec === null) {
        throw new Error("Invalid extension command registration");
    }
    const {
        name,
        description,
        usage,
        timeoutMs,
        run,
    } = spec;
    if (
        typeof name !== "string"
        || !isExtensionCommandName(name)
        || typeof description !== "string"
        || description.trim().length === 0
        || typeof usage !== "string"
        || usage.trim().length === 0
        || !validHandlerTimeout(timeoutMs)
        || typeof run !== "function"
    ) {
        throw new Error("Invalid extension command registration");
    }
    if (commandNames.has(name)) {
        throw new Error(`Duplicate extension command: ${name}`);
    }
    commandNames.add(name);
    commands.push({
        descriptor: {
            name,
            description: description.trim(),
            usage: usage.trim(),
            source: loaded.manifest.id,
        },
        timeoutMs: timeoutMs ?? handlerTimeoutMs,
        run,
    });
}

function validHandlerTimeout(value: unknown): boolean {
    return value === undefined
        || (typeof value === "number"
            && Number.isInteger(value)
            && value > 0
            && value <= MAX_HANDLER_TIMEOUT_MS);
}

function validateCommandOwnership(
    extension: LoadedRegistryExtension,
    commands: ReadonlyMap<string, RegisteredCommandOwner>,
): void {
    for (const command of extension.commands) {
        const name = command.descriptor.name;
        if (RESERVED_EXTENSION_COMMAND_NAMES.includes(
            name as typeof RESERVED_EXTENSION_COMMAND_NAMES[number],
        )) {
            throw new Error(
                `Extension command /${name} from ${extension.id} collides with a built-in client command`,
            );
        }
        const existing = commands.get(name);
        if (existing !== undefined) {
            throw new Error(
                `Extension command /${name} from ${extension.id} collides with ${existing.extension.id}`,
            );
        }
    }
}

function validateToolOwnership(
    extension: LoadedRegistryExtension,
    tools: ReadonlyMap<string, LoadedRegistryExtension>,
): void {
    for (const registered of extension.tools) {
        const name = registered.tool.definition.name;
        const existing = tools.get(name);
        if (existing !== undefined) {
            throw new Error(
                `Extension tool ${name} from ${extension.id} collides with ${existing.id}`,
            );
        }
    }
}

async function disposeExtension(
    extension: LoadedRegistryExtension,
    timeoutMs: number,
): Promise<void> {
    if (extension.disposing) {
        return;
    }
    extension.disposing = true;
    for (const invocation of extension.activeInvocations) {
        invocation.controller.abort();
    }
    const failures: string[] = [];
    try {
        await runExtensionOperation(
            () => Promise.allSettled(
                [...extension.activeInvocations].map(
                    (invocation) => invocation.completion,
                ),
            ),
            {
                timeoutMs,
                timeoutMessage:
                    `Extension ${extension.id} active handlers did not stop after ${timeoutMs}ms`,
                abortMessage:
                    `Extension ${extension.id} active handler wait was cancelled`,
            },
        );
    } catch (error) {
        failures.push(errorMessage(error));
    }
    if (failures.length === 0) {
        failures.push(...await runDisposers(extension.disposers, timeoutMs));
    }
    if (failures.length > 0) {
        throw new Error(
            `Extension ${extension.id} cleanup failed: ${failures.join("; ")}`,
        );
    }
}

async function runDisposers(
    disposers: readonly VeraExtensionDisposer[],
    timeoutMs: number,
): Promise<string[]> {
    const failures: string[] = [];
    for (const [index, dispose] of disposers.toReversed().entries()) {
        try {
            await runExtensionOperation(
                () => dispose(),
                {
                    timeoutMs,
                    timeoutMessage:
                        `Extension disposer timed out after ${timeoutMs}ms`,
                    abortMessage: "Extension disposer was cancelled",
                },
            );
        } catch (error) {
            failures.push(
                `disposer ${disposers.length - index}: ${errorMessage(error)}`,
            );
        }
    }
    return failures;
}

function normalizeCommandHookSpec(
    spec: VeraExtensionCommandHookSpec,
): CommandHookSpec {
    if (typeof spec !== "object" || spec === null) {
        throw new Error("Invalid command hook registration");
    }
    return {
        phase: spec.phase,
        argv: [...(spec.argv ?? [])],
        ...(spec.protocol === undefined ? {} : { protocol: spec.protocol }),
        ...(spec.timeoutMs === undefined ? {} : { timeoutMs: spec.timeoutMs }),
        ...(spec.onFailure === undefined ? {} : { onFailure: spec.onFailure }),
    };
}

function safePreToolHook(
    hook: PreToolUseHook,
    extensionId: string,
    policy: HookFailureOptions["onFailure"] | undefined,
    command = false,
): PreToolUseHook {
    const failure = (detail: string): PreToolUseHookResult => policy === "deny"
        ? { power: "block", reason: hookBlockReason(extensionId, "pre_tool_use", detail) }
        : { power: "observe" };
    const safe: PreToolUseHook = async (payload: PreToolUseHookPayload): Promise<PreToolUseHookResult> => {
        let result: PreToolUseHookResult;
        try {
            result = await hook(structuredClone(payload));
        } catch (error) {
            return policy === "deny" ? failure(hookFailure(error, command)) : { power: "observe" };
        }
        try {
            if (!isPreToolUseResult(result)) return failure("returned an invalid result");
            const cloned = structuredClone(result);
            return policy === undefined || isHookJson(cloned) ? cloned : failure("returned an invalid result");
        } catch {
            return failure("returned an invalid result");
        }
    };
    if (policy !== undefined) {
        setHookDeadlinePolicy(safe, {
            onFailure: policy,
            blockReason: (detail) => hookBlockReason(extensionId, "pre_tool_use", detail),
        });
    }
    return safe;
}

function safePostToolHook(hook: PostToolUseHook): PostToolUseHook {
    return async (payload: PostToolUseHookPayload): Promise<PostToolUseHookResult> => {
        try {
            const result = await hook(structuredClone(payload));
            return isPostToolUseResult(result) ? structuredClone(result) : { power: "observe" };
        } catch {
            return { power: "observe" };
        }
    };
}

function safePreTurnHook(
    hook: PreTurnHook,
    extensionId: string,
    policy: HookFailureOptions["onFailure"] | undefined,
    command = false,
): PreTurnHook {
    const failure = (detail: string): PreTurnHookResult => policy === "deny"
        ? { power: "block", reason: hookBlockReason(extensionId, "pre_turn", detail) }
        : { power: "observe" };
    const safe: PreTurnHook = async (payload: PreTurnHookPayload): Promise<PreTurnHookResult> => {
        let result: PreTurnHookResult;
        try {
            result = await hook(structuredClone(payload));
        } catch (error) {
            return policy === "deny" ? failure(hookFailure(error, command)) : { power: "observe" };
        }
        try {
            if (!isPreTurnResult(result)) return failure("returned an invalid result");
            const cloned = structuredClone(result);
            return policy === undefined || isHookJson(cloned) ? cloned : failure("returned an invalid result");
        } catch {
            return failure("returned an invalid result");
        }
    };
    if (policy !== undefined) {
        setHookDeadlinePolicy(safe, {
            onFailure: policy,
            blockReason: (detail) => hookBlockReason(extensionId, "pre_turn", detail),
        });
    }
    return safe;
}

function safeTurnEndingHook(hook: TurnEndingHook): TurnEndingHook {
    return async (payload: TurnEndingHookPayload): Promise<TurnEndingHookResult> => {
        try {
            const result = await hook(structuredClone(payload));
            return isTurnEndingResult(result) ? structuredClone(result) : { power: "observe" };
        } catch {
            return { power: "observe" };
        }
    };
}

function isTurnEndingResult(value: unknown): value is TurnEndingHookResult {
    if (!isPlainObject(value) || typeof value.power !== "string") return false;
    if (value.power === "observe") return true;
    return value.power === "continue"
        && typeof value.context === "string"
        && value.context.length > 0
        && Buffer.byteLength(value.context, "utf8") <= MAX_HOOK_CONTEXT_BYTES
        && isOptionalHookDisplay(value.display);
}

function isOptionalHookDisplay(value: unknown): boolean {
    return value === undefined || value === "" || isHookDisplay(value);
}

function isPreToolUseResult(value: unknown): value is PreToolUseHookResult {
    if (!isPlainObject(value) || typeof value.power !== "string") return false;
    if (value.power === "observe") return true;
    if (value.power === "mutate") {
        return isPlainObject(value.input)
            && boundedHookData(value.input);
    }
    if (value.power === "block") {
        return typeof value.reason === "string"
            && value.reason.length > 0
            && boundedHookData(value.reason);
    }
    return value.power === "replace"
        && isToolResultValue(value.result)
        && boundedHookData(value.result);
}

function isPostToolUseResult(value: unknown): value is PostToolUseHookResult {
    if (!isPlainObject(value) || typeof value.power !== "string") return false;
    if (value.power === "observe") return true;
    if (value.power !== "mutate" || !isPlainObject(value.patch)) return false;
    const patch = value.patch;
    return (patch.content === undefined || isHookTextContentArray(patch.content))
        && (patch.content === undefined || boundedHookData(patch.content))
        && (patch.isError === undefined || typeof patch.isError === "boolean");
}

function isPreTurnResult(value: unknown): value is PreTurnHookResult {
    if (!isPlainObject(value) || typeof value.power !== "string") return false;
    if (value.power === "observe") return true;
    if (value.power === "block") {
        return typeof value.reason === "string"
            && value.reason.length > 0
            && boundedHookData(value.reason);
    }
    if (value.power !== "mutate") return false;
    if (value.tools !== undefined) {
        if (
            !Array.isArray(value.tools)
            || value.tools.some((name) => typeof name !== "string" || name.length === 0)
            || !boundedHookData(value.tools)
        ) {
            return false;
        }
    }
    if (value.model !== undefined) {
        if (typeof value.model !== "string" || value.model.length === 0) {
            return false;
        }
    }
    if (value.reasoningEffort !== undefined) {
        if (
            typeof value.reasoningEffort !== "string"
            || value.reasoningEffort.length === 0
        ) {
            return false;
        }
    }
    if (value.context !== undefined) {
        if (
            typeof value.context !== "string"
            || Buffer.byteLength(value.context, "utf8") > MAX_HOOK_CONTEXT_BYTES
        ) {
            return false;
        }
    }
    return isOptionalHookDisplay(value.display);
}

function boundedHookData(value: unknown): boolean {
    try {
        return Buffer.byteLength(JSON.stringify(value), "utf8")
            <= MAX_EXTENSION_HOOK_BYTES;
    } catch {
        return false;
    }
}

function isToolResultValue(value: unknown): boolean {
    return isPlainObject(value)
        && typeof value.isError === "boolean"
        && isHookTextContentArray(value.content);
}

function isHookTextContentArray(value: unknown): boolean {
    return Array.isArray(value)
        && value.every((item) =>
            isPlainObject(item)
            && item.type === "text"
            && typeof item.text === "string"
        );
}

function removeHook<Hook>(hooks: Hook[], hook: Hook): void {
    const index = hooks.indexOf(hook);
    if (index !== -1) hooks.splice(index, 1);
}

function parseExtensionModule(value: unknown): VeraExtensionModule | undefined {
    if (
        typeof value !== "object"
        || value === null
        || !("activate" in value)
        || typeof value.activate !== "function"
    ) {
        return undefined;
    }
    return { activate: value.activate as VeraExtensionModule["activate"] };
}

function safelyReportLiteralSecret(
    report: StartExtensionRegistryOptions["onLiteralSecret"],
    finding: LiteralSecretFinding,
): void {
    try {
        report?.(finding);
    } catch {
    }
}

function safelyReportFailure(
    report: StartExtensionRegistryOptions["onFailure"],
    failure: ExtensionRegistryFailure,
): void {
    try {
        report?.(failure);
    } catch {
    }
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function parseExtensionAgent(spec: VeraExtensionAgentSpec): AgentDefinition {
    if (
        typeof spec !== "object" || spec === null
        || typeof spec.name !== "string"
        || typeof spec.instructions !== "string"
    ) {
        throw new Error("Invalid extension agent registration");
    }
    const frontmatter: Record<string, unknown> = {
        ...(spec.description === undefined
            ? {}
            : { description: spec.description }),
        ...(spec.tools === undefined ? {} : { tools: spec.tools }),
        ...(spec.skills === undefined ? {} : { skills: spec.skills }),
        ...(spec.posture === undefined ? {} : { posture: spec.posture }),
        ...(spec.forbiddenAccess === undefined
            ? {}
            : { forbidden_access: spec.forbiddenAccess }),
        ...(spec.defaultPair === undefined
            ? {}
            : { default_pair: spec.defaultPair }),
        ...(spec.subagentAssignment === undefined ? {} : {
            subagent_assignment: spec.subagentAssignment,
        }),
        ...(spec.nudges === undefined ? {} : { nudges: spec.nudges }),
    };
    if (spec.hidden !== undefined && typeof spec.hidden !== "boolean") {
        throw new Error("Invalid extension agent registration");
    }
    const parsed = parseAgentDefinition(
        spec.name,
        `---\n${JSON.stringify(frontmatter)}\n---\n${spec.instructions}`,
    );
    return spec.hidden === true ? { ...parsed, hidden: true } : parsed;
}

function servedPageUrl(base: string, extensionId: string, pageId: string): string {
    const root = base.endsWith("/") ? base : `${base}/`;
    return `${root}x/${encodeURIComponent(extensionId)}/${pageId}`;
}
