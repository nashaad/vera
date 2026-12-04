import { formatBuildFailure } from "../release/build-diagnostics.ts";
import { isCompiledRelease, runtimePath } from "../release/runtime-path.ts";
import { resolveOpenTuiExport } from "../release/opentui-path.ts";
import { extensionStorage } from "./storage.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname } from "node:path";

import { inferReasoningSelection } from "../model/reasoning-effort.ts";
import type { JsonValue } from "../sdk/hooks.ts";
import type {
    VeraClientNotice,
    VeraClientNoticeRenderer,
    VeraClientSidebarSummaryRenderer,
    VeraClientSidebarSummarySnapshot,
    VeraClientSidebarSummaryRow,
    VeraClientAvailableModel,
    VeraClientExtensionApi,
    VeraClientExtensionCommandHandler,
    VeraClientExtensionCommandSpec,
    VeraClientExtensionKeybindingHandler,
    VeraClientExtensionKeybindingSpec,
    VeraClientExtensionModule,
    VeraClientExtensionStatusLineSpec,
    VeraClientMessageDecision,
    VeraClientOneshotRequest,
    VeraClientThreadTurn,
    VeraClientThreadEntry,
    VeraClientRevealTarget,
    VeraClientSessionListRequest,
    VeraClientSessionPage,
    VeraClientTranscriptBlock,
    VeraClientOneshotResult,
    VeraClientMessageInterceptor,
    VeraClientExtensionComposeSuggesterSpec,
    VeraClientExtensionTipSpec,
    VeraClientTipContext,
    VeraClientStatusLineRenderer,
    VeraClientModelSettingsListener,
    VeraClientModelSettingsPatch,
    VeraClientModelSettingsSnapshot,
    VeraClientModelSettingsUpdateResult,
    VeraClientPickerRequest,
    VeraClientPickerResult,
    VeraClientModelAvailability,
    VeraClientReasoningLevel,
    VeraClientAgentCreateRequest,
    VeraClientAgentContextSyncResult,
    VeraClientAgentOpenRequest,
    VeraClientAgentMessageRequest,
    VeraClientAgentRef,
    VeraClientVisibleAgent,
    VeraClientAttachedAgent,
    VeraClientExperimentalHostedAgentAddressing,
    VeraClientComposeFocusResult,
    VeraClientComposeWriteResult,
    VeraExtensionDisposer,
} from "../sdk/extensions.ts";
import type { VeraClientContextSnapshot } from "../sdk/context.ts";
import type {
    VeraClientExperimentalTui,
    VeraExperimentalTuiViewSpec,
    VeraExperimentalTuiAgentSurfaceSnapshot,
    VeraExperimentalTuiRawViewSpec,
    VeraExperimentalTuiTranscriptRenderableSpec,
    VeraExperimentalTuiDocument,
    VeraExperimentalTuiSecretRequest,
} from "../sdk/experimental-tui.ts";
import {
    EXTENSION_COMMAND_RESULT_VERSION,
    isExtensionCommandName,
    parseExtensionCommandBody,
    type ExtensionCommandBody,
    type ExtensionCommandResult,
    isExtensionCommandArgumentKind,
    type ExtensionCommandArgumentKind,
} from "./commands.ts";
import { loadExtensionManifest } from "./manifest.ts";
import { runExtensionOperation } from "./operation.ts";
import {
    parseStatusLineSegments,
    type StatusLineSegment,
    type StatusLineSnapshot,
} from "./status-line.ts";

const DEFAULT_ACTIVATION_TIMEOUT_MS = 5_000;
const DEFAULT_HANDLER_TIMEOUT_MS = 10_000;
const DEFAULT_DISPOSE_TIMEOUT_MS = 2_000;
const INSPECT_REPORT_SDK_PATH = runtimePath(fileURLToPath(
    new URL("../sdk/inspect-report.ts", import.meta.url),
), "src/sdk/inspect-report.ts");

const CLIENT_COMMAND_CAPABILITY = "client.commands.register";
const CLIENT_KEYBINDING_CAPABILITY = "client.keybindings.register";
const CLIENT_PREFERENCES_CAPABILITY = "client.preferences";
const CLIENT_MODEL_SETTINGS_CAPABILITY = "client.model_settings";
const CLIENT_PICKER_CAPABILITY = "client.ui.picker";
const CLIENT_NOTICE_CAPABILITY = "client.ui.notice";
const CLIENT_STATUS_LINE_CAPABILITY = "client.status_line";
const CLIENT_MESSAGE_INTERCEPT_CAPABILITY = "client.messages.intercept";
const CLIENT_ONESHOT_CAPABILITY = "client.oneshot";
const CLIENT_TRANSCRIPT_CAPABILITY = "client.ui.transcript";
const CLIENT_HOST_REQUEST_CAPABILITY = "client.host.request";
const CLIENT_CONTEXT_CAPABILITY = "client.context.read";
const CLIENT_SIDEBAR_CAPABILITY = "client.ui.sidebar";
const CLIENT_MENTIONS_CAPABILITY = "client.ui.mentions";
const CLIENT_ADDRESSING_CAPABILITY = "client.ui.addressing";
const CLIENT_THREAD_CAPABILITY = "client.thread.read";
const CLIENT_REVEAL_CAPABILITY = "client.ui.reveal";
const CLIENT_SESSIONS_CAPABILITY = "client.sessions.read";
const CLIENT_TIPS_CAPABILITY = "client.tips.register";
const CLIENT_COMPOSE_SUGGESTER_CAPABILITY = "client.compose.suggester";
const CLIENT_COMPOSE_WRITE_CAPABILITY = "client.compose.write";
const CLIENT_AGENTS_CAPABILITY = "client.agents";
const CLIENT_EXPERIMENTAL_TUI_CAPABILITY = "client.experimental_tui";

const DEFAULT_TIP_COOLDOWN_LAUNCHES = 10;

const DEFAULT_STATUS_LINE_BUDGET_MS = 50;
const STATUS_LINE_FAILURE_LIMIT = 3;

export interface ClientExtensionConfig {
    readonly path: string;
    readonly enabled: boolean;
    readonly config: JsonValue;
}

export interface ClientExtensionCommandDescriptor {
    readonly name: string;
    readonly aliases?: readonly string[];
    readonly description: string;
    readonly usage: string;
    readonly source: string;
    readonly arguments?: ExtensionCommandArgumentKind;
    readonly acceptsImages?: boolean;
    readonly isAvailable?: () => boolean;
    readonly palette?: {
        readonly label: string;
        readonly description?: string;
        readonly group?: "Session" | "Settings" | "Extensions";
        readonly keyHint?: string;
    };
}

export interface ClientExtensionTipDescriptor {
    readonly id: string;
    readonly text: string;
    readonly cooldownLaunches: number;
    readonly source: string;
    isRelevant(context: VeraClientTipContext): boolean;
}

export interface ClientExtensionComposeSuggesterDescriptor {
    readonly id: string;
    readonly agent: string;
    readonly hint: string;
    readonly source: string;
    readonly fromAgents?: readonly string[];
    matches(text: string): boolean;
}

export interface ClientExtensionKeybindingDescriptor {
    readonly id: string;
    readonly description: string;
    readonly keys: readonly string[];
    readonly source: string;
    readonly scope?: string;
    readonly remappable?: boolean;
    readonly hint?: string;
}

export interface ClientExtensionRegistryFailure {
    readonly path: string;
    readonly extensionId?: string;
    readonly message: string;
}

export interface ClientExtensionPreferencesAdapter {
    get(namespace: string, key: string): Promise<JsonValue | undefined>;
    set(namespace: string, key: string, value: JsonValue): Promise<void>;
    delete(namespace: string, key: string): Promise<void>;
}

export interface ClientExtensionModelSettingsAdapter {
    current(): VeraClientModelSettingsSnapshot | undefined;
    update(
        patch: VeraClientModelSettingsPatch,
        signal: AbortSignal,
    ): Promise<VeraClientModelSettingsUpdateResult>;
    subscribe(
        listener: VeraClientModelSettingsListener,
    ): VeraExtensionDisposer;
}

export interface ClientExtensionPickerAdapter {
    request(
        extensionId: string,
        request: VeraClientPickerRequest,
        signal: AbortSignal,
    ): Promise<VeraClientPickerResult>;
}

export interface ClientExtensionOneshotAdapter {
    request(
        extensionId: string,
        request: VeraClientOneshotRequest,
        signal: AbortSignal,
    ): Promise<VeraClientOneshotResult>;
}

export interface ClientExtensionNoticeAdapter {
    post(
        extensionId: string,
        text: string,
        options?: {
            readonly tone?: "primary" | "soft" | "error";
            readonly replay?: boolean;
        },
    ): void;
}

export interface ClientExtensionTranscriptAdapter {
    append(extensionId: string, block: VeraClientTranscriptBlock): void;
}

export type ClientExtensionHostRequest = (
    extensionId: string,
    name: string,
    payload: JsonValue,
    signal: AbortSignal,
) => Promise<JsonValue>;

export interface ClientExtensionContextAdapter {
    sources?(signal: AbortSignal): Promise<import("../customize/types.ts").CustomizationCatalog>;
    current(agent?: VeraClientAgentRef): VeraClientContextSnapshot;
}

export interface ClientExtensionComposeAdapter {
    capture(extensionId: string): object | undefined;
    insert(
        extensionId: string,
        target: object,
        text: string,
    ): VeraClientComposeWriteResult;
    focus(
        extensionId: string,
        target: object,
    ): VeraClientComposeFocusResult;
}

export interface ClientExtensionSidebarAdapter {
    open(extensionId: string): void;
    append(extensionId: string, block: VeraClientTranscriptBlock): void;
    clear(extensionId: string): void;
    close(extensionId: string): void;
}

export interface ClientExtensionMentionsAdapter {
    set(extensionId: string, names: readonly string[]): void;
}

export interface ClientExtensionAddressingAdapter {
    set(extensionId: string, name: string | undefined): void;
}

export interface ClientExtensionThreadAdapter {
    read(extensionId: string): readonly VeraClientThreadTurn[];
    entries(extensionId: string): readonly VeraClientThreadEntry[];
    hasEarlier(extensionId: string): boolean;
    loadEarlier(extensionId: string, signal?: AbortSignal): Promise<void>;
}

export interface ClientExtensionRevealAdapter {
    reveal(extensionId: string, target: VeraClientRevealTarget): Promise<boolean>;
}

export interface ClientExtensionSessionsAdapter {
    list(
        extensionId: string,
        request: VeraClientSessionListRequest,
    ): Promise<VeraClientSessionPage>;
}

export interface ClientExtensionAgentsAdapter {
    visible(extensionId: string): readonly VeraClientVisibleAgent[];
    attached?(extensionId: string): readonly VeraClientAttachedAgent[];
    create(
        extensionId: string,
        request: VeraClientAgentCreateRequest,
        signal: AbortSignal,
    ): Promise<VeraClientAgentRef>;
    open(
        extensionId: string,
        request: VeraClientAgentOpenRequest,
        signal: AbortSignal,
    ): Promise<void>;
    syncContext?(
        extensionId: string,
        agentId: string,
        signal: AbortSignal,
    ): Promise<VeraClientAgentContextSyncResult>;
    message(
        extensionId: string,
        request: VeraClientAgentMessageRequest,
        signal: AbortSignal,
    ): Promise<void>;
}

export interface ClientExtensionExperimentalTuiAdapter {
    requestSecret?(extensionId: string, request: VeraExperimentalTuiSecretRequest, signal: AbortSignal): Promise<string | undefined>;
    mount(
        extensionId: string,
        spec: VeraExperimentalTuiViewSpec,
    ): VeraExtensionDisposer;
    mountRenderable(
        extensionId: string,
        spec: VeraExperimentalTuiRawViewSpec,
    ): VeraExtensionDisposer;
    appendTranscriptRenderable?: (
        extensionId: string,
        spec: VeraExperimentalTuiTranscriptRenderableSpec,
    ) => VeraExtensionDisposer;
    openDocument?(
        extensionId: string,
        document: VeraExperimentalTuiDocument,
    ): void;
    events: {
        on(
            extensionId: string,
            event: "conversation_changed" | "transcript_changed" | "agent_event",
            listener: (...args: any[]) => void | Promise<void>,
        ): VeraExtensionDisposer;
    };
    agentSurface: {
        current(
            extensionId: string,
        ): VeraExperimentalTuiAgentSurfaceSnapshot | undefined;
        cycleLayout(extensionId: string): boolean;
        toggleFocus(extensionId: string): boolean;
    };
}

export interface StartClientExtensionRegistryOptions {
    readonly extensions: readonly ClientExtensionConfig[];
    readonly preferences: ClientExtensionPreferencesAdapter;
    readonly modelSettings: ClientExtensionModelSettingsAdapter;
    readonly picker: ClientExtensionPickerAdapter;
    readonly notice: ClientExtensionNoticeAdapter;
    readonly oneshot?: ClientExtensionOneshotAdapter;
    readonly transcript?: ClientExtensionTranscriptAdapter;
    readonly context?: ClientExtensionContextAdapter;
    readonly hostRequest?: ClientExtensionHostRequest;
    readonly compose?: ClientExtensionComposeAdapter;
    readonly sidebar?: ClientExtensionSidebarAdapter;
    readonly mentions?: ClientExtensionMentionsAdapter;
    readonly addressing?: ClientExtensionAddressingAdapter;
    readonly thread?: ClientExtensionThreadAdapter;
    readonly reveal?: ClientExtensionRevealAdapter;
    readonly sessions?: ClientExtensionSessionsAdapter;
    readonly agents?: ClientExtensionAgentsAdapter;
    readonly experimentalTui?: ClientExtensionExperimentalTuiAdapter;
    readonly reservedCommandNames?: readonly string[];
    readonly reservedKeybindingKeys?: readonly string[];
    readonly activationTimeoutMs?: number;
    readonly handlerTimeoutMs?: number;
    readonly disposeTimeoutMs?: number;
    readonly statusLineBudgetMs?: number;
    readonly signal?: AbortSignal;
    readonly onFailure?: (failure: ClientExtensionRegistryFailure) => void;
}

export interface ClientExtensionRegistry {
    loadedExtensionIds(): readonly string[];
    commands(): readonly ClientExtensionCommandDescriptor[];
    keybindings(): readonly ClientExtensionKeybindingDescriptor[];
    tips(): readonly ClientExtensionTipDescriptor[];
    composeSuggesters(): readonly ClientExtensionComposeSuggesterDescriptor[];
    invokeCommand(
        name: string,
        argumentsText: string,
        workspace: string,
        signal?: AbortSignal,
        imageCount?: number,
        imagePaths?: readonly string[],
    ): Promise<ExtensionCommandResult | undefined>;
    invokeKeybinding(
        id: string,
        workspace: string,
        signal?: AbortSignal,
    ): Promise<void>;
    hasMessageInterceptors(): boolean;
    interceptMessage(
        message: OutgoingClientMessage,
        signal?: AbortSignal,
    ): Promise<VeraClientMessageDecision>;
    conversationChanged(): void;
    requestPaneClose(extensionId: string): boolean;
    statusLineOwner(): string | undefined;
    renderSidebarSummary(snapshot: VeraClientSidebarSummarySnapshot): readonly VeraClientSidebarSummaryRow[];
    renderNotice(source: string, notice: VeraClientNotice): string | undefined;
    renderStatusLine(
        snapshot: StatusLineSnapshot,
    ): readonly StatusLineSegment[] | undefined;
    experimentalHostedAgentAddressing(
        extensionId: string | undefined,
    ): VeraClientExperimentalHostedAgentAddressing | undefined;
    close(): Promise<void>;
}

export interface OutgoingClientMessage {
    readonly text: string;
    readonly workspace: string;
    readonly imageCount: number;
}

interface RegisteredCommand {
    readonly descriptor: ClientExtensionCommandDescriptor;
    readonly run: VeraClientExtensionCommandHandler;
    readonly interactive: boolean;
}

interface RegisteredTip {
    readonly descriptor: ClientExtensionTipDescriptor;
}

interface RegisteredKeybinding {
    readonly descriptor: ClientExtensionKeybindingDescriptor;
    readonly run: VeraClientExtensionKeybindingHandler;
}

interface ActiveInvocation {
    readonly controller: AbortController;
    readonly completion: Promise<void>;
}

interface ComposeInvocation {
    readonly target: object;
    active: boolean;
}

interface LoadedClientExtension {
    readonly sidebarSummaries: readonly VeraClientSidebarSummaryRenderer[];
    readonly noticeRenderer: VeraClientNoticeRenderer | undefined;
    readonly id: string;
    readonly path: string;
    readonly commands: readonly RegisteredCommand[];
    readonly keybindings: readonly RegisteredKeybinding[];
    readonly tips: readonly RegisteredTip[];
    readonly composeSuggesters:
        readonly ClientExtensionComposeSuggesterDescriptor[];
    readonly statusLine: VeraClientStatusLineRenderer | undefined;
    readonly messageInterceptor: VeraClientMessageInterceptor | undefined;
    readonly closeRequestHandler: (() => void | Promise<void>) | undefined;
    readonly hostedAgentAddressing: () =>
        VeraClientExperimentalHostedAgentAddressing | undefined;
    readonly conversationListeners: readonly (() => void)[];
    readonly disposers: readonly VeraExtensionDisposer[];
    readonly activeInvocations: Set<ActiveInvocation>;
    readonly invocationSignal: AsyncLocalStorage<AbortSignal>;
    readonly composeInvocation: AsyncLocalStorage<ComposeInvocation>;
    readonly markUnavailable: () => void;
    disposing: boolean;
}

interface CommandOwner {
    readonly extension: LoadedClientExtension;
    readonly command: RegisteredCommand;
}

interface KeybindingOwner {
    readonly extension: LoadedClientExtension;
    readonly keybinding: RegisteredKeybinding;
}

interface StatusLineOwner {
    readonly extension: LoadedClientExtension;
    readonly render: VeraClientStatusLineRenderer;
    failures: number;
}

function validateMentionNames(names: readonly string[]): readonly string[] {
    if (!Array.isArray(names)) {
        throw new Error("Mention names must be an array");
    }
    return names.map((name) => {
        if (typeof name !== "string" || !/^[^\s@]+$/.test(name)) {
            throw new Error(`Invalid mention name: ${String(name)}`);
        }
        return name;
    });
}

export async function startClientExtensionRegistry(
    options: StartClientExtensionRegistryOptions,
): Promise<ClientExtensionRegistry> {
    const activationTimeoutMs = options.activationTimeoutMs
        ?? DEFAULT_ACTIVATION_TIMEOUT_MS;
    const handlerTimeoutMs = options.handlerTimeoutMs
        ?? DEFAULT_HANDLER_TIMEOUT_MS;
    const disposeTimeoutMs = options.disposeTimeoutMs
        ?? DEFAULT_DISPOSE_TIMEOUT_MS;
    const reservedCommands = new Set(options.reservedCommandNames ?? []);
    const reservedKeybindings = new Set(options.reservedKeybindingKeys ?? []);
    const loaded: LoadedClientExtension[] = [];
    const extensionIds = new Set<string>();
    const commands = new Map<string, CommandOwner>();
    const keybindings = new Map<string, KeybindingOwner>();
    const tips = new Map<string, RegisteredTip>();
    const statusLineBudgetMs = options.statusLineBudgetMs
        ?? DEFAULT_STATUS_LINE_BUDGET_MS;
    let statusLine: StatusLineOwner | undefined;
    let closing: Promise<void> | undefined;

    for (const configured of options.extensions) {
        if (!configured.enabled) {
            continue;
        }

        let extension: LoadedClientExtension | undefined;
        let extensionId: string | undefined;
        try {
            const manifest = loadExtensionManifest(configured.path);
            if (!manifest.manifest.capabilities.some((capability) =>
                capability.startsWith("client.")
            )) {
                continue;
            }
            extensionId = manifest.manifest.id;
            if (extensionIds.has(extensionId)) {
                throw new Error(`Duplicate extension ID: ${extensionId}`);
            }
            extension = await activateClientExtension({
                id: extensionId,
                path: configured.path,
                entrypointPath: manifest.entrypointPath,
                capabilities: manifest.manifest.capabilities,
                config: configured.config,
                preferences: options.preferences,
                modelSettings: options.modelSettings,
                picker: options.picker,
                notice: options.notice,
                oneshot: options.oneshot,
                transcript: options.transcript,
                context: options.context,
                hostRequest: options.hostRequest,
                compose: options.compose,
                sidebar: options.sidebar,
                mentions: options.mentions,
                addressing: options.addressing,
                thread: options.thread,
                reveal: options.reveal,
                sessions: options.sessions,
                agents: options.agents,
                experimentalTui: options.experimentalTui,
                activationTimeoutMs,
                signal: options.signal,
            });
            validateOwnership(
                extension,
                commands,
                keybindings,
                statusLine,
                reservedCommands,
                reservedKeybindings,
            );
            loaded.push(extension);
            if (extension.statusLine !== undefined) {
                statusLine = {
                    extension,
                    render: extension.statusLine,
                    failures: 0,
                };
            }
            extensionIds.add(extension.id);
            for (const command of extension.commands) {
                commands.set(command.descriptor.name, { extension, command });
            }
            for (const keybinding of extension.keybindings) {
                keybindings.set(keybinding.descriptor.id, {
                    extension,
                    keybinding,
                });
            }
            for (const tip of extension.tips) {
                tips.set(tip.descriptor.id, tip);
            }
        } catch (error) {
            let message = errorMessage(error);
            if (extension !== undefined) {
                try {
                    await disposeClientExtension(extension, disposeTimeoutMs);
                } catch (cleanupError) {
                    message += `; cleanup failed: ${errorMessage(cleanupError)}`;
                }
            }
            safelyReportFailure(options.onFailure, {
                path: configured.path,
                ...(extensionId === undefined ? {} : { extensionId }),
                message,
            });
            if (options.signal?.aborted) {
                break;
            }
        }
    }

    return {
        loadedExtensionIds(): readonly string[] {
            return loaded.map((extension) => extension.id);
        },
        commands(): readonly ClientExtensionCommandDescriptor[] {
            return [...commands.values()].map(
                ({ command }) => command.descriptor,
            );
        },
        composeSuggesters(): readonly ClientExtensionComposeSuggesterDescriptor[] {
            return loaded.flatMap((extension) => extension.composeSuggesters);
        },
        tips(): readonly ClientExtensionTipDescriptor[] {
            return [...tips.values()].map(({ descriptor }) => descriptor);
        },
        keybindings(): readonly ClientExtensionKeybindingDescriptor[] {
            return [...keybindings.values()].map(
                ({ keybinding }) => keybinding.descriptor,
            );
        },
        async invokeCommand(
            name,
            argumentsText,
            workspace,
            signal,
            imageCount = 0,
            imagePaths = [],
        ): Promise<ExtensionCommandResult | undefined> {
            if (closing !== undefined) {
                throw new Error("Client extension registry is closing");
            }
            if (!Number.isSafeInteger(imageCount) || imageCount < 0) {
                throw new Error("Client extension image count must be non-negative");
            }
            if (
                !Array.isArray(imagePaths)
                || imagePaths.some((path) => typeof path !== "string")
            ) {
                throw new Error("Client extension image paths must be strings");
            }
            const owner = commands.get(name);
            if (
                owner === undefined || owner.extension.disposing
                || !(owner.command.descriptor.isAvailable?.() ?? true)
            ) {
                throw new Error(`Client extension command /${name} is unavailable`);
            }
            if (imageCount > 0 && !owner.command.descriptor.acceptsImages) {
                throw new Error(`Client extension command /${name} does not accept images`);
            }
            if (imagePaths.length !== imageCount) {
                throw new Error("Every submitted image must have a readable source path");
            }
            const target = options.compose?.capture(owner.extension.id);
            const invoke = () => invokeTracked(
                owner.extension,
                (operationSignal) => owner.command.run({
                    argumentsText,
                    workspace,
                    imageCount,
                    imagePaths: [...imagePaths],
                    signal: operationSignal,
                }),
                owner.command.interactive ? undefined : handlerTimeoutMs,
                `Client extension ${owner.extension.id}/${name}`,
                signal,
            );
            let body: ExtensionCommandBody | void;
            if (target === undefined) {
                body = await invoke();
            } else {
                const context: ComposeInvocation = { target, active: true };
                try {
                    body = await owner.extension.composeInvocation.run(
                        context,
                        invoke,
                    );
                } finally {
                    context.active = false;
                }
            }
            if (body === undefined) {
                return undefined;
            }
            const parsed = parseExtensionCommandBody(body);
            if (parsed === undefined) {
                throw new Error(
                    `Client extension ${owner.extension.id}/${name} returned an invalid result`,
                );
            }
            return {
                version: EXTENSION_COMMAND_RESULT_VERSION,
                source: `${owner.extension.id}/${name}`,
                body: parsed,
            };
        },
        async invokeKeybinding(id, workspace, signal): Promise<void> {
            if (closing !== undefined) {
                throw new Error("Client extension registry is closing");
            }
            const owner = keybindings.get(id);
            if (owner === undefined || owner.extension.disposing) {
                throw new Error(`Client extension keybinding ${id} is unavailable`);
            }
            const target = options.compose?.capture(owner.extension.id);
            const invoke = () => invokeTracked(
                owner.extension,
                (operationSignal) => owner.keybinding.run({
                    workspace,
                    signal: operationSignal,
                }),
                handlerTimeoutMs,
                `Client extension ${owner.extension.id}/${id}`,
                signal,
            );
            if (target === undefined) {
                await invoke();
            } else {
                const context: ComposeInvocation = { target, active: true };
                try {
                    await owner.extension.composeInvocation.run(context, invoke);
                } finally {
                    context.active = false;
                }
            }
        },
        hasMessageInterceptors(): boolean {
            return closing === undefined
                && loaded.some((extension) =>
                    extension.messageInterceptor !== undefined
                    && !extension.disposing
                );
        },
        async interceptMessage(
            message: OutgoingClientMessage,
            signal?: AbortSignal,
        ): Promise<VeraClientMessageDecision> {
            if (closing !== undefined) {
                return { kind: "pass" };
            }
            for (const extension of loaded) {
                const intercept = extension.messageInterceptor;
                if (intercept === undefined || extension.disposing) {
                    continue;
                }
                let returned: unknown;
                try {
                    returned = await invokeTracked(
                        extension,
                        (operationSignal) => intercept(
                            { ...message },
                            operationSignal,
                        ),
                        handlerTimeoutMs,
                        `Client extension ${extension.id} message interceptor`,
                        signal,
                    );
                } catch (error) {
                    safelyReportFailure(options.onFailure, {
                        path: extension.path,
                        extensionId: extension.id,
                        message: `message interceptor failed: ${errorMessage(error)}`,
                    });
                    continue;
                }
                const decision = parseMessageDecision(returned);
                if (decision === undefined) {
                    safelyReportFailure(options.onFailure, {
                        path: extension.path,
                        extensionId: extension.id,
                        message: "message interceptor returned an invalid decision",
                    });
                    continue;
                }
                if (decision.kind !== "pass") {
                    return decision;
                }
            }
            return { kind: "pass" };
        },
        conversationChanged(): void {
            for (const extension of loaded) {
                if (extension.disposing) continue;
                for (const listener of extension.conversationListeners) {
                    try {
                        listener();
                    } catch (error) {
                        safelyReportFailure(options.onFailure, {
                            path: extension.path,
                            extensionId: extension.id,
                            message: `conversation listener failed: ${
                                errorMessage(error)
                            }`,
                        });
                    }
                }
            }
        },
        requestPaneClose(extensionId: string): boolean {
            const extension = loaded.find((candidate) => candidate.id === extensionId);
            const handler = extension?.closeRequestHandler;
            if (handler === undefined || extension?.disposing) {
                return false;
            }
            try {
                void Promise.resolve(handler()).catch(() => undefined);
            } catch {
                // The owning pane stays open; nothing else can resolve this failure.
            }
            return true;
        },
        statusLineOwner(): string | undefined {
            return statusLine?.extension.id;
        },
        renderSidebarSummary(snapshot): readonly VeraClientSidebarSummaryRow[] {
            if (closing !== undefined) return [];
            return loaded.filter((extension) => !extension.disposing).flatMap((extension) =>
                extension.sidebarSummaries.flatMap((render) => {
                    try {
                        const rows = render(structuredClone(snapshot));
                        if (!Array.isArray(rows) || rows.length > 4 || rows.some((row) =>
                            typeof row.label !== "string" || typeof row.value !== "string"
                            || row.label.length > 40 || row.value.length > 80
                            || /[\r\n\x1b]/.test(row.label + row.value))) return [];
                        return rows;
                    } catch {
                        return [];
                    }
                }));
        },
        renderNotice(source: string, notice: VeraClientNotice): string | undefined {
            if (closing !== undefined) return undefined;
            const extension = loaded.find((candidate) =>
                candidate.id === source && !candidate.disposing);
            if (extension?.noticeRenderer === undefined) return undefined;
            try {
                const text: unknown = extension.noticeRenderer(structuredClone(notice));
                if (typeof text !== "string" || text.trim().length === 0
                    || text.length > 240 || /[\r\n\x1b]/.test(text)) return undefined;
                return text;
            } catch {
                return undefined;
            }
        },
        renderStatusLine(
            snapshot: StatusLineSnapshot,
        ): readonly StatusLineSegment[] | undefined {
            const owner = statusLine;
            if (
                owner === undefined
                || closing !== undefined
                || owner.extension.disposing
            ) {
                return undefined;
            }
            const started = performance.now();
            let returned: unknown;
            try {
                returned = owner.render(structuredClone(snapshot));
            } catch (error) {
                return failStatusLine(owner, errorMessage(error));
            }
            const elapsed = performance.now() - started;
            const segments = parseStatusLineSegments(returned);
            if (segments === undefined) {
                return failStatusLine(
                    owner,
                    "status line renderer returned an invalid result",
                );
            }
            if (elapsed > statusLineBudgetMs) {
                return failStatusLine(
                    owner,
                    `status line render took ${Math.round(elapsed)}ms,`
                        + ` over the ${statusLineBudgetMs}ms budget`,
                );
            }
            owner.failures = 0;
            return segments;
        },
        experimentalHostedAgentAddressing(
            extensionId: string | undefined,
        ): VeraClientExperimentalHostedAgentAddressing | undefined {
            if (extensionId === undefined) return undefined;
            const extension = loaded.find((candidate) =>
                candidate.id === extensionId
                && !candidate.disposing
            );
            const addressing = extension?.hostedAgentAddressing();
            return addressing === undefined
                ? undefined
                : structuredClone(addressing);
        },
        close(): Promise<void> {
            closing ??= close();
            return closing;
        },
    };

    function failStatusLine(owner: StatusLineOwner, message: string): undefined {
        owner.failures += 1;
        const retired = owner.failures >= STATUS_LINE_FAILURE_LIMIT;
        if (retired) {
            statusLine = undefined;
        }
        safelyReportFailure(options.onFailure, {
            path: owner.extension.path,
            extensionId: owner.extension.id,
            message: retired
                ? `${message}; status line handed back to the client`
                : message,
        });
        return undefined;
    }

    async function close(): Promise<void> {
        commands.clear();
        keybindings.clear();
        tips.clear();
        statusLine = undefined;
        const failures: string[] = [];
        for (const extension of loaded.toReversed()) {
            try {
                await disposeClientExtension(extension, disposeTimeoutMs);
            } catch (error) {
                failures.push(`${extension.id}: ${errorMessage(error)}`);
            }
        }
        loaded.length = 0;
        extensionIds.clear();
        if (failures.length > 0) {
            throw new Error(
                `Client extension registry cleanup failed: ${failures.join("; ")}`,
            );
        }
    }
}

interface ActivateClientExtensionOptions {
    readonly id: string;
    readonly path: string;
    readonly entrypointPath: string;
    readonly capabilities: readonly string[];
    readonly config: JsonValue;
    readonly preferences: ClientExtensionPreferencesAdapter;
    readonly modelSettings: ClientExtensionModelSettingsAdapter;
    readonly picker: ClientExtensionPickerAdapter;
    readonly notice: ClientExtensionNoticeAdapter;
    readonly oneshot: ClientExtensionOneshotAdapter | undefined;
    readonly transcript: ClientExtensionTranscriptAdapter | undefined;
    readonly sidebar: ClientExtensionSidebarAdapter | undefined;
    readonly mentions: ClientExtensionMentionsAdapter | undefined;
    readonly addressing: ClientExtensionAddressingAdapter | undefined;
    readonly thread: ClientExtensionThreadAdapter | undefined;
    readonly reveal: ClientExtensionRevealAdapter | undefined;
    readonly sessions: ClientExtensionSessionsAdapter | undefined;
    readonly agents: ClientExtensionAgentsAdapter | undefined;
    readonly experimentalTui: ClientExtensionExperimentalTuiAdapter | undefined;
    readonly context: ClientExtensionContextAdapter | undefined;
    readonly hostRequest: ClientExtensionHostRequest | undefined;
    readonly compose: ClientExtensionComposeAdapter | undefined;
    readonly activationTimeoutMs: number;
    readonly signal?: AbortSignal;
}

async function activateClientExtension(
    options: ActivateClientExtensionOptions,
): Promise<LoadedClientExtension> {
    const commands: RegisteredCommand[] = [];
    const keybindings: RegisteredKeybinding[] = [];
    const tips: RegisteredTip[] = [];
    const composeSuggesters: ClientExtensionComposeSuggesterDescriptor[] = [];
    const composeSuggesterIds = new Set<string>();
    const commandNames = new Set<string>();
    const keybindingIds = new Set<string>();
    const tipIds = new Set<string>();
    const experimentalTuiViewIds = new Set<string>();
    const disposers: VeraExtensionDisposer[] = [];
    const conversationListeners: (() => void)[] = [];
    const invocationSignal = new AsyncLocalStorage<AbortSignal>();
    const composeInvocation = new AsyncLocalStorage<ComposeInvocation>();
    let statusLine: VeraClientStatusLineRenderer | undefined;
    const sidebarSummaries: VeraClientSidebarSummaryRenderer[] = [];
    let noticeRenderer: VeraClientNoticeRenderer | undefined;
    let messageInterceptor: VeraClientMessageInterceptor | undefined;
    let closeRequestHandler: (() => void | Promise<void>) | undefined;
    let hostedAgentAddressing:
        | VeraClientExperimentalHostedAgentAddressing
        | undefined;
    let phase: "activating" | "active" | "unavailable" = "activating";
    let activationCompletion: Promise<unknown> | undefined;
    let activationSettled = false;
    const hasCapability = (capability: string): boolean =>
        options.capabilities.includes(capability);
    const requireCapability = (capability: string): void => {
        if (!hasCapability(capability)) {
            throw new Error(
                `Extension ${options.id} did not declare ${capability}`,
            );
        }
    };
    const requireAvailable = (): void => {
        if (phase === "unavailable") {
            throw new Error(`Client extension ${options.id} is unavailable`);
        }
    };
    const requireSidebar = (): ClientExtensionSidebarAdapter => {
        requireAvailable();
        requireCapability(CLIENT_SIDEBAR_CAPABILITY);
        if (options.sidebar === undefined) {
            throw new Error("This client has no sidebar");
        }
        return options.sidebar;
    };

    const requireMentions = (): ClientExtensionMentionsAdapter => {
        requireAvailable();
        requireCapability(CLIENT_MENTIONS_CAPABILITY);
        if (options.mentions === undefined) {
            throw new Error("This client cannot complete mentions");
        }
        return options.mentions;
    };

    const requireAddressing = (): ClientExtensionAddressingAdapter => {
        requireAvailable();
        requireCapability(CLIENT_ADDRESSING_CAPABILITY);
        if (options.addressing === undefined) {
            throw new Error("This client cannot show who a message is for");
        }
        return options.addressing;
    };

    const requireThread = (): ClientExtensionThreadAdapter => {
        requireAvailable();
        requireCapability(CLIENT_THREAD_CAPABILITY);
        if (options.thread === undefined) {
            throw new Error("This client has no thread to read");
        }
        return options.thread;
    };

    const requireSessions = (): ClientExtensionSessionsAdapter => {
        requireAvailable();
        requireCapability(CLIENT_SESSIONS_CAPABILITY);
        if (options.sessions === undefined) {
            throw new Error("This client cannot list sessions");
        }
        return options.sessions;
    };
    const requireAgents = (): ClientExtensionAgentsAdapter => {
        requireAvailable();
        requireCapability(CLIENT_AGENTS_CAPABILITY);
        if (options.agents === undefined) {
            throw new Error("This client cannot attach agents");
        }
        return options.agents;
    };
    const requireExperimentalTui = (): ClientExtensionExperimentalTuiAdapter => {
        requireAvailable();
        requireCapability(CLIENT_EXPERIMENTAL_TUI_CAPABILITY);
        if (options.experimentalTui === undefined) {
            throw new Error("This client has no experimental TUI host");
        }
        return options.experimentalTui;
    };
    const readContext = (agent?: VeraClientAgentRef): VeraClientContextSnapshot => {
        requireAvailable();
        requireCapability(CLIENT_CONTEXT_CAPABILITY);
        if (agent !== undefined && (typeof agent !== "object" || agent === null
            || typeof agent.agentId !== "string" || agent.agentId.trim().length === 0)) {
            throw new Error("Client context requires an agent ID");
        }
        const snapshot = agent === undefined
            ? options.context?.current()
            : options.context?.current({ agentId: agent.agentId });
        return snapshot ?? { availability: "unavailable" };
    };
    const requireCompose = (): ClientExtensionComposeAdapter => {
        requireAvailable();
        requireCapability(CLIENT_COMPOSE_WRITE_CAPABILITY);
        if (options.compose === undefined) {
            throw new Error("This client cannot edit the composer");
        }
        return options.compose;
    };

    const api: VeraClientExtensionApi = Object.freeze({
        storage: extensionStorage(options.id),
        config: structuredClone(options.config),
        commands: Object.freeze({
            register(spec: VeraClientExtensionCommandSpec): void {
                requireRegistrationPhase(phase, "commands");
                requireCapability(CLIENT_COMMAND_CAPABILITY);
                validateCommandSpec(spec);
                for (const name of [spec.name, ...(spec.aliases ?? [])]) {
                    if (commandNames.has(name)) {
                        throw new Error(`Duplicate client extension command: ${name}`);
                    }
                    commandNames.add(name);
                }
                commands.push({
                    descriptor: {
                        name: spec.name,
                        ...(spec.aliases === undefined
                            ? {}
                            : { aliases: [...spec.aliases] }),
                        description: spec.description.trim(),
                        usage: spec.usage.trim(),
                        source: options.id,
                        ...(spec.acceptsImages === true
                            ? { acceptsImages: true }
                            : {}),
                        ...(spec.arguments === undefined
                            ? {}
                            : { arguments: spec.arguments }),
                        ...(spec.when === undefined
                            ? {}
                            : {
                                isAvailable: () => {
                                    try {
                                        return spec.when?.() ?? true;
                                    } catch {
                                        return false;
                                    }
                                },
                            }),
                        ...(spec.palette === undefined
                            ? {}
                            : { palette: structuredClone(spec.palette) }),
                    },
                    run: spec.run,
                    interactive: spec.interactive === true,
                });
            },
        }),
        preferences: Object.freeze({
            async get(key: string): Promise<JsonValue | undefined> {
                requireAvailable();
                requireCapability(CLIENT_PREFERENCES_CAPABILITY);
                validatePreferenceKey(key);
                const value = await options.preferences.get(options.id, key);
                return value === undefined ? undefined : structuredClone(value);
            },
            async set(key: string, value: JsonValue): Promise<void> {
                requireAvailable();
                requireCapability(CLIENT_PREFERENCES_CAPABILITY);
                validatePreferenceKey(key);
                await options.preferences.set(
                    options.id,
                    key,
                    structuredClone(value),
                );
            },
            async delete(key: string): Promise<void> {
                requireAvailable();
                requireCapability(CLIENT_PREFERENCES_CAPABILITY);
                validatePreferenceKey(key);
                await options.preferences.delete(options.id, key);
            },
        }),
        modelSettings: Object.freeze({
            current(): VeraClientModelSettingsSnapshot | undefined {
                requireAvailable();
                requireCapability(CLIENT_MODEL_SETTINGS_CAPABILITY);
                return copySettings(options.modelSettings.current());
            },
            update(
                patch: VeraClientModelSettingsPatch,
                signal?: AbortSignal,
            ): Promise<VeraClientModelSettingsUpdateResult> {
                requireAvailable();
                requireCapability(CLIENT_MODEL_SETTINGS_CAPABILITY);
                validateSettingsPatch(patch);
                const operationSignal = signal
                    ?? invocationSignal.getStore()
                    ?? new AbortController().signal;
                return options.modelSettings.update(
                    structuredClone(patch),
                    operationSignal,
                ).then(copySettingsUpdate);
            },
            onChanged(listener: VeraClientModelSettingsListener): VeraExtensionDisposer {
                requireRegistrationPhase(phase, "model settings listeners");
                requireCapability(CLIENT_MODEL_SETTINGS_CAPABILITY);
                if (typeof listener !== "function") {
                    throw new Error("Model settings listener must be a function");
                }
                const subscribed = options.modelSettings.subscribe((settings) => {
                    listener(structuredClone(settings));
                });
                let subscribedNow = true;
                const unsubscribe = async (): Promise<void> => {
                    if (!subscribedNow) {
                        return;
                    }
                    subscribedNow = false;
                    await subscribed();
                };
                disposers.push(unsubscribe);
                return unsubscribe;
            },
            currentLevels(): readonly VeraClientReasoningLevel[] {
                requireAvailable();
                requireCapability(CLIENT_MODEL_SETTINGS_CAPABILITY);
                return currentModelLevels(options.modelSettings.current());
            },
            currentLevel(): string | undefined {
                requireAvailable();
                requireCapability(CLIENT_MODEL_SETTINGS_CAPABILITY);
                return currentModelLevel(options.modelSettings.current());
            },
            availability(
                model: { readonly provider?: string; readonly model: string },
            ): VeraClientModelAvailability {
                requireAvailable();
                requireCapability(CLIENT_MODEL_SETTINGS_CAPABILITY);
                validateModelReference(model);
                return modelAvailability(
                    options.modelSettings.current(),
                    model,
                );
            },
        }),
        ui: Object.freeze({
            requestPicker(
                request: VeraClientPickerRequest,
                signal?: AbortSignal,
            ): Promise<VeraClientPickerResult> {
                requireAvailable();
                requireCapability(CLIENT_PICKER_CAPABILITY);
                validatePickerRequest(request);
                const operationSignal = signal
                    ?? invocationSignal.getStore()
                    ?? new AbortController().signal;
                return options.picker.request(
                    options.id,
                    structuredClone(request),
                    operationSignal,
                ).then((result) => structuredClone(result));
            },
            notice(
                text: string,
                noticeOptions?: {
                    readonly tone?: "primary" | "soft" | "error";
                    readonly replay?: boolean;
                },
            ): void {
                requireAvailable();
                requireCapability(CLIENT_NOTICE_CAPABILITY);
                options.notice.post(
                    options.id,
                    validateNoticeText(text),
                    validateNoticeOptions(noticeOptions),
                );
            },
            registerNoticeRenderer(render: VeraClientNoticeRenderer): void {
                requireRegistrationPhase(phase, "notice renderer");
                requireCapability(CLIENT_NOTICE_CAPABILITY);
                if (typeof render !== "function") {
                    throw new Error("Notice renderer must be a function");
                }
                if (noticeRenderer !== undefined) {
                    throw new Error(
                        `Extension ${options.id} registered more than one notice renderer`,
                    );
                }
                noticeRenderer = render;
            },
            transcript(block: VeraClientTranscriptBlock): void {
                requireAvailable();
                requireCapability(CLIENT_TRANSCRIPT_CAPABILITY);
                const validated = validateTranscriptBlock(block);
                if (options.transcript === undefined) {
                    throw new Error("This client has no transcript to write to");
                }
                options.transcript.append(options.id, validated);
            },
            async reveal(target: VeraClientRevealTarget): Promise<boolean> {
                requireAvailable();
                requireCapability(CLIENT_REVEAL_CAPABILITY);
                const validated = validateRevealTarget(target);
                if (options.reveal === undefined) {
                    throw new Error("This client has no transcript to reveal");
                }
                return options.reveal.reveal(options.id, validated);
            },
            sidebar: Object.freeze({
                registerSummary(render: VeraClientSidebarSummaryRenderer): void {
                    requireRegistrationPhase(phase, "sidebar summary");
                    requireCapability("client.ui.sidebar_summary");
                    if (typeof render !== "function") throw new Error("Sidebar summary needs a renderer");
                    sidebarSummaries.push(render);
                },
                open(): void {
                    requireSidebar().open(options.id);
                },
                append(block: VeraClientTranscriptBlock): void {
                    const adapter = requireSidebar();
                    adapter.append(options.id, validateTranscriptBlock(block));
                },
                clear(): void {
                    requireSidebar().clear(options.id);
                },
                close(): void {
                    requireSidebar().close(options.id);
                },
                onCloseRequested(handler: () => void | Promise<void>): void {
                    requireRegistrationPhase(phase, "sidebar close handler");
                    requireCapability(CLIENT_SIDEBAR_CAPABILITY);
                    if (typeof handler !== "function") {
                        throw new Error("Sidebar close handler must be a function");
                    }
                    if (closeRequestHandler !== undefined) {
                        throw new Error(
                            `Extension ${options.id} registered more than one sidebar close handler`,
                        );
                    }
                    closeRequestHandler = handler;
                },
            }),
            mentions: Object.freeze({
                set(names: readonly string[]): void {
                    const adapter = requireMentions();
                    adapter.set(options.id, validateMentionNames(names));
                },
            }),
            addressing: Object.freeze({
                set(name: string | undefined): void {
                    const adapter = requireAddressing();
                    const shown = name?.trim();
                    adapter.set(
                        options.id,
                        shown === undefined || shown.length === 0
                            ? undefined
                            : shown,
                    );
                },
            }),
        }),
        agents: Object.freeze({
            visible(): readonly VeraClientVisibleAgent[] {
                return requireAgents().visible(options.id)
                    .map((agent) => structuredClone(agent));
            },
            attached(): readonly VeraClientAttachedAgent[] {
                return (requireAgents().attached?.(options.id) ?? [])
                    .map((agent) => structuredClone(agent));
            },
            declareExperimentalAddressing(
                addressing: VeraClientExperimentalHostedAgentAddressing,
            ): void {
                requireAvailable();
                requireAgents();
                hostedAgentAddressing = validateExperimentalHostedAgentAddressing(
                    addressing,
                );
            },
            create(
                request: VeraClientAgentCreateRequest,
                signal?: AbortSignal,
            ): Promise<VeraClientAgentRef> {
                const operationSignal = signal
                    ?? invocationSignal.getStore()
                    ?? new AbortController().signal;
                return requireAgents().create(
                    options.id,
                    validateAgentCreateRequest(request),
                    operationSignal,
                );
            },
            open(
                request: VeraClientAgentOpenRequest,
                signal?: AbortSignal,
            ): Promise<void> {
                const operationSignal = signal
                    ?? invocationSignal.getStore()
                    ?? new AbortController().signal;
                return requireAgents().open(
                    options.id,
                    validateAgentOpenRequest(request),
                    operationSignal,
                );
            },
            syncContext(
                agentId: string,
                signal?: AbortSignal,
            ): Promise<VeraClientAgentContextSyncResult> {
                const operationSignal = signal
                    ?? invocationSignal.getStore()
                    ?? new AbortController().signal;
                if (typeof agentId !== "string" || agentId.trim().length === 0) {
                    throw new Error("Agent context sync requires an agent ID");
                }
                const syncContext = requireAgents().syncContext;
                return syncContext === undefined
                    ? Promise.resolve({ outcome: "not_found", turns: 0 })
                    : syncContext(options.id, agentId, operationSignal);
            },
            message(
                request: VeraClientAgentMessageRequest,
                signal?: AbortSignal,
            ): Promise<void> {
                const operationSignal = signal
                    ?? invocationSignal.getStore()
                    ?? new AbortController().signal;
                return requireAgents().message(
                    options.id,
                    validateAgentMessageRequest(request),
                    operationSignal,
                );
            },
        }),
        experimentalTui: Object.freeze({
            requestSecret(request: VeraExperimentalTuiSecretRequest, signal?: AbortSignal): Promise<string | undefined> {
                const host = requireExperimentalTui();
                if (!host.requestSecret) throw new Error("Secret entry is unavailable on this client.");
                return host.requestSecret(options.id, structuredClone(request), signal ?? invocationSignal.getStore() ?? new AbortController().signal);
            },
            mount(spec: VeraExperimentalTuiViewSpec): VeraExtensionDisposer {
                validateExperimentalTuiViewSpec(spec);
                if (experimentalTuiViewIds.has(spec.id)) {
                    throw new Error(
                        `Duplicate experimental TUI view: ${spec.id}`,
                    );
                }
                const mounted = requireExperimentalTui().mount(options.id, spec);
                experimentalTuiViewIds.add(spec.id);
                let active = true;
                const dispose = async (): Promise<void> => {
                    if (!active) return;
                    active = false;
                    experimentalTuiViewIds.delete(spec.id);
                    await mounted();
                };
                disposers.push(dispose);
                return dispose;
            },
            mountRenderable(
                spec: VeraExperimentalTuiRawViewSpec,
            ): VeraExtensionDisposer {
                validateExperimentalTuiRawViewSpec(spec);
                if (experimentalTuiViewIds.has(spec.id)) {
                    throw new Error(
                        `Duplicate experimental TUI view: ${spec.id}`,
                    );
                }
                const mounted = requireExperimentalTui().mountRenderable(
                    options.id,
                    spec,
                );
                experimentalTuiViewIds.add(spec.id);
                let active = true;
                const dispose = async (): Promise<void> => {
                    if (!active) return;
                    active = false;
                    experimentalTuiViewIds.delete(spec.id);
                    await mounted();
                };
                disposers.push(dispose);
                return dispose;
            },
            appendTranscriptRenderable(
                spec: VeraExperimentalTuiTranscriptRenderableSpec,
            ): VeraExtensionDisposer {
                validateExperimentalTuiTranscriptRenderableSpec(spec);
                if (experimentalTuiViewIds.has(spec.id)) {
                    throw new Error(
                        `Duplicate experimental TUI view: ${spec.id}`,
                    );
                }
                const append = requireExperimentalTui().appendTranscriptRenderable;
                if (append === undefined) {
                    throw new Error(
                        "This client cannot append transcript renderables",
                    );
                }
                const mounted = append(options.id, spec);
                experimentalTuiViewIds.add(spec.id);
                let active = true;
                const dispose = async (): Promise<void> => {
                    if (!active) return;
                    active = false;
                    experimentalTuiViewIds.delete(spec.id);
                    await mounted();
                };
                disposers.push(dispose);
                return dispose;
            },
            openDocument(document: VeraExperimentalTuiDocument): void {
                validateExperimentalTuiDocument(document);
                const open = requireExperimentalTui().openDocument;
                if (open === undefined) {
                    throw new Error(
                        "This client cannot open markdown reports",
                    );
                }
                open(options.id, document);
            },
            events: Object.freeze({
                on(...args: unknown[]): VeraExtensionDisposer {
                    const [event, listener] = args;
                    requireExperimentalTui();
                    if (
                        event !== "conversation_changed"
                        && event !== "transcript_changed"
                        && event !== "agent_event"
                    ) {
                        throw new Error("Unknown experimental TUI event");
                    }
                    if (typeof listener !== "function") {
                        throw new Error("Experimental TUI event listener must be a function");
                    }
                    const subscribed = options.experimentalTui!.events.on(
                        options.id,
                        event as never,
                        listener as never,
                    );
                    let active = true;
                    const dispose = async (): Promise<void> => {
                        if (!active) return;
                        active = false;
                        await subscribed();
                    };
                    disposers.push(dispose);
                    return dispose;
                },
            }),
            agentSurface: Object.freeze({
                current(): VeraExperimentalTuiAgentSurfaceSnapshot | undefined {
                    return requireExperimentalTui().agentSurface.current(options.id);
                },
                cycleLayout(): boolean {
                    return requireExperimentalTui().agentSurface.cycleLayout(
                        options.id,
                    );
                },
                toggleFocus(): boolean {
                    return requireExperimentalTui().agentSurface.toggleFocus(
                        options.id,
                    );
                },
            }),
        }) as VeraClientExperimentalTui,
        keybindings: Object.freeze({
            register(spec: VeraClientExtensionKeybindingSpec): void {
                requireRegistrationPhase(phase, "keybindings");
                requireCapability(CLIENT_KEYBINDING_CAPABILITY);
                validateKeybindingSpec(spec);
                if (keybindingIds.has(spec.id)) {
                    throw new Error(`Duplicate client extension keybinding: ${spec.id}`);
                }
                keybindingIds.add(spec.id);
                keybindings.push({
                    descriptor: {
                        id: spec.id,
                        description: spec.description.trim(),
                        keys: [...spec.keys],
                        source: options.id,
                        ...(spec.scope === undefined ? {} : { scope: spec.scope }),
                        ...(spec.remappable === undefined
                            ? {}
                            : { remappable: spec.remappable }),
                        ...(spec.hint === undefined ? {} : { hint: spec.hint }),
                    },
                    run: spec.run,
                });
            },
        }),
        compose: Object.freeze({
            insert(text: string): VeraClientComposeWriteResult {
                const adapter = requireCompose();
                if (typeof text !== "string") {
                    throw new Error("Composer insertion text must be a string");
                }
                const invocation = composeInvocation.getStore();
                return invocation === undefined || !invocation.active
                    ? { status: "stale" }
                    : adapter.insert(options.id, invocation.target, text);
            },
            focus(): VeraClientComposeFocusResult {
                const adapter = requireCompose();
                const invocation = composeInvocation.getStore();
                return invocation === undefined || !invocation.active
                    ? { status: "stale" }
                    : adapter.focus(options.id, invocation.target);
            },
            registerSuggester(
                spec: VeraClientExtensionComposeSuggesterSpec,
            ): void {
                requireRegistrationPhase(phase, "compose");
                requireCapability(CLIENT_COMPOSE_SUGGESTER_CAPABILITY);
                if (
                    typeof spec !== "object" || spec === null
                    || (
                        spec.id !== undefined
                        && (
                            typeof spec.id !== "string"
                            || spec.id.trim().length === 0
                        )
                    )
                    || typeof spec.agent !== "string"
                    || spec.agent.trim().length === 0
                    || typeof spec.hint !== "string"
                    || spec.hint.trim().length === 0
                    || (
                        spec.fromAgents !== undefined
                        && (
                            !Array.isArray(spec.fromAgents)
                            || spec.fromAgents.length === 0
                            || spec.fromAgents.some((agent) =>
                                typeof agent !== "string"
                                || agent.trim().length === 0
                            )
                        )
                    )
                    || typeof spec.match !== "function"
                ) {
                    throw new Error(
                        "Invalid client extension compose suggester registration",
                    );
                }
                const id = spec.id?.trim() ?? spec.agent.trim();
                if (composeSuggesterIds.has(id)) {
                    throw new Error(
                        `Duplicate client extension compose suggester: ${id}`,
                    );
                }
                composeSuggesterIds.add(id);
                const match = spec.match;
                composeSuggesters.push({
                    id,
                    agent: spec.agent.trim(),
                    hint: spec.hint.trim(),
                    source: options.id,
                    ...(spec.fromAgents === undefined
                        ? {}
                        : {
                            fromAgents: [...new Set(
                                spec.fromAgents.map((agent) => agent.trim()),
                            )],
                        }),
                    matches(text) {
                        if (text.trim().length === 0) return false;
                        try {
                            return match(text) === true;
                        } catch {
                            return false;
                        }
                    },
                });
            },
        }),
        tips: Object.freeze({
            register(spec: VeraClientExtensionTipSpec): void {
                requireRegistrationPhase(phase, "tips");
                requireCapability(CLIENT_TIPS_CAPABILITY);
                validateTipSpec(spec);
                if (tipIds.has(spec.id)) {
                    throw new Error(
                        `Duplicate client extension tip: ${spec.id}`,
                    );
                }
                tipIds.add(spec.id);
                const when = spec.when;
                tips.push({
                    descriptor: {
                        id: `${options.id}:${spec.id}`,
                        text: spec.text.trim(),
                        cooldownLaunches: spec.cooldownLaunches
                            ?? DEFAULT_TIP_COOLDOWN_LAUNCHES,
                        source: options.id,
                        isRelevant(context) {
                            if (when === undefined) return true;
                            try {
                                return when(structuredClone(context)) === true;
                            } catch {
                                return false;
                            }
                        },
                    },
                });
            },
        }),
        statusLine: Object.freeze({
            register(spec: VeraClientExtensionStatusLineSpec): void {
                requireRegistrationPhase(phase, "status line renderers");
                requireCapability(CLIENT_STATUS_LINE_CAPABILITY);
                validateStatusLineSpec(spec);
                if (statusLine !== undefined) {
                    throw new Error(
                        `Extension ${options.id} registered more than one status line renderer`,
                    );
                }
                statusLine = spec.render;
            },
        }),
        oneshot(request: VeraClientOneshotRequest): Promise<
            VeraClientOneshotResult
        > {
            requireAvailable();
            requireCapability(CLIENT_ONESHOT_CAPABILITY);
            validateOneshotRequest(request);
            const adapter = options.oneshot;
            if (adapter === undefined) {
                return Promise.reject(
                    new Error("This client cannot run a oneshot model call"),
                );
            }
            return adapter.request(
                options.id,
                structuredClone(request),
                invocationSignal.getStore() ?? new AbortController().signal,
            ).then((result) => structuredClone(result));
        },
        messages: Object.freeze({
            intercept(handler: VeraClientMessageInterceptor): void {
                requireRegistrationPhase(phase, "message interceptors");
                requireCapability(CLIENT_MESSAGE_INTERCEPT_CAPABILITY);
                if (typeof handler !== "function") {
                    throw new Error(
                        "Client extension message interceptor must be a function",
                    );
                }
                if (messageInterceptor !== undefined) {
                    throw new Error(
                        `Extension ${options.id} registered more than one message interceptor`,
                    );
                }
                messageInterceptor = handler;
            },
        }),
        host: Object.freeze({
            async request(name: string, payload: JsonValue = null, signal?: AbortSignal): Promise<JsonValue> {
                requireAvailable();
                requireCapability(CLIENT_HOST_REQUEST_CAPABILITY);
                if (options.hostRequest === undefined) throw new Error("This client cannot reach the host");
                const value = await options.hostRequest(options.id, name, structuredClone(payload),
                    signal ?? invocationSignal.getStore() ?? new AbortController().signal);
                return structuredClone(value);
            },
        }),
        context: Object.freeze({
            async sources(signal?: AbortSignal) {
                requireAvailable();
                requireCapability(CLIENT_CONTEXT_CAPABILITY);
                if (options.context?.sources === undefined) throw new Error("This client cannot browse sources");
                return structuredClone(await options.context.sources(signal ?? invocationSignal.getStore() ?? new AbortController().signal));
            },
            current(agent?: VeraClientAgentRef): VeraClientContextSnapshot {
                return structuredClone(readContext(agent));
            },
        }),
        thread: Object.freeze({
            read(): readonly VeraClientThreadTurn[] {
                return requireThread().read(options.id);
            },
            entries(): readonly VeraClientThreadEntry[] {
                return structuredClone(requireThread().entries(options.id));
            },
            get hasEarlier(): boolean {
                return requireThread().hasEarlier(options.id);
            },
            async loadEarlier(signal?: AbortSignal): Promise<void> {
                await requireThread().loadEarlier(options.id, signal);
            },
        }),
        sessions: Object.freeze({
            list(
                request: VeraClientSessionListRequest = {},
            ): Promise<VeraClientSessionPage> {
                return requireSessions().list(options.id, request);
            },
        }),
        conversation: Object.freeze({
            onChanged(listener: () => void): void {
                requireRegistrationPhase(phase, "conversation listeners");
                if (typeof listener !== "function") {
                    throw new Error(
                        "Client extension conversation listener must be a function",
                    );
                }
                conversationListeners.push(listener);
            },
        }),
        onDispose(dispose: VeraExtensionDisposer): void {
            requireRegistrationPhase(phase, "disposal");
            if (typeof dispose !== "function") {
                throw new Error("Client extension disposer must be a function");
            }
            disposers.push(dispose);
        },
    });

    try {
        await runExtensionOperation(
            async () => {
                try {
                    const imported = await importFreshClientExtension(
                        options.entrypointPath,
                    );
                    const extension = parseClientExtensionModule(imported);
                    if (extension === undefined) {
                        throw new Error(
                            "Client extension entrypoint must export an activateClient function",
                        );
                    }
                    await extension.activateClient(api);
                } finally {
                    activationSettled = true;
                }
            },
            {
                timeoutMs: options.activationTimeoutMs,
                timeoutMessage:
                    `Client extension ${options.id} activation timed out after ${options.activationTimeoutMs}ms`,
                abortMessage:
                    `Client extension ${options.id} activation was cancelled`,
                signal: options.signal,
                onExecutionStart(execution) {
                    activationCompletion = execution;
                },
            },
        );
        phase = "active";
    } catch (error) {
        phase = "unavailable";
        if (activationSettled) {
            await runDisposers(disposers);
        } else {
            void activationCompletion?.finally(async () => {
                await runDisposers(disposers);
            }).catch(() => undefined);
        }
        throw error;
    }

    return {
        id: options.id,
        path: options.path,
        commands,
        keybindings,
        tips,
        composeSuggesters,
        statusLine,
        sidebarSummaries,
        noticeRenderer,
        messageInterceptor,
        closeRequestHandler,
        hostedAgentAddressing: () => hostedAgentAddressing,
        disposers,
        conversationListeners,
        activeInvocations: new Set(),
        invocationSignal,
        composeInvocation,
        markUnavailable: () => {
            phase = "unavailable";
        },
        disposing: false,
    };
}

async function invokeTracked<T>(
    extension: LoadedClientExtension,
    operation: (signal: AbortSignal) => T | Promise<T>,
    timeoutMs: number | undefined,
    label: string,
    signal?: AbortSignal,
): Promise<T> {
    const controller = new AbortController();
    const abort = (): void => controller.abort(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
        abort();
    }
    let active: ActiveInvocation | undefined;
    try {
        return await runExtensionOperation(
            (operationSignal) => extension.invocationSignal.run(
                operationSignal,
                () => operation(operationSignal),
            ),
            {
            timeoutMs,
            timeoutMessage: `${label} timed out after ${timeoutMs ?? 0}ms`,
            abortMessage: `${label} was cancelled`,
            signal: controller.signal,
            onExecutionStart(execution) {
                active = {
                    controller,
                    completion: execution.then(
                        () => undefined,
                        () => undefined,
                    ),
                };
                extension.activeInvocations.add(active);
            },
            },
        );
    } finally {
        if (active !== undefined) {
            void active.completion.finally(() => {
                extension.activeInvocations.delete(active!);
            });
        }
        signal?.removeEventListener("abort", abort);
    }
}

async function disposeClientExtension(
    extension: LoadedClientExtension,
    timeoutMs: number,
): Promise<void> {
    if (extension.disposing) {
        return;
    }
    extension.disposing = true;
    extension.markUnavailable();
    for (const invocation of extension.activeInvocations) {
        invocation.controller.abort();
    }
    await runExtensionOperation(
        async () => {
            await Promise.all(
                [...extension.activeInvocations].map(
                    ({ completion }) => completion,
                ),
            );
            await runDisposers(extension.disposers);
        },
        {
            timeoutMs,
            timeoutMessage:
                `Client extension ${extension.id} disposal timed out after ${timeoutMs}ms`,
            abortMessage:
                `Client extension ${extension.id} disposal was cancelled`,
        },
    );
}

async function runDisposers(
    disposers: readonly VeraExtensionDisposer[],
): Promise<void> {
    const failures: string[] = [];
    for (const [index, dispose] of disposers.toReversed().entries()) {
        try {
            await dispose();
        } catch (error) {
            failures.push(
                `disposer ${disposers.length - index}: ${errorMessage(error)}`,
            );
        }
    }
    if (failures.length > 0) {
        throw new Error(`Client extension cleanup failed: ${failures.join("; ")}`);
    }
}

function validateOwnership(
    extension: LoadedClientExtension,
    commands: ReadonlyMap<string, CommandOwner>,
    keybindings: ReadonlyMap<string, KeybindingOwner>,
    statusLine: StatusLineOwner | undefined,
    reservedCommands: ReadonlySet<string>,
    reservedKeybindings: ReadonlySet<string>,
): void {
    if (extension.statusLine !== undefined && statusLine !== undefined) {
        throw new Error(
            `Client extension status line from ${extension.id} collides with ${statusLine.extension.id}`,
        );
    }
    const claimed = new Map<string, string>();
    for (const owner of commands.values()) {
        claimed.set(owner.command.descriptor.name, owner.extension.id);
        for (const alias of owner.command.descriptor.aliases ?? []) {
            claimed.set(alias, owner.extension.id);
        }
    }
    for (const command of extension.commands) {
        for (const name of [
            command.descriptor.name,
            ...(command.descriptor.aliases ?? []),
        ]) {
            if (reservedCommands.has(name)) {
                throw new Error(
                    `Client extension command /${name} from ${extension.id} is reserved`,
                );
            }
            const existing = claimed.get(name);
            if (existing !== undefined) {
                throw new Error(
                    `Client extension command /${name} from ${extension.id} collides with ${existing}`,
                );
            }
        }
    }
    const occupiedKeys = new Map<string, string>();
    for (const owner of keybindings.values()) {
        for (const key of owner.keybinding.descriptor.keys) {
            occupiedKeys.set(key, owner.extension.id);
        }
    }
    for (const keybinding of extension.keybindings) {
        const id = keybinding.descriptor.id;
        const existing = keybindings.get(id);
        if (existing !== undefined) {
            throw new Error(
                `Client extension keybinding ${id} from ${extension.id} collides with ${existing.extension.id}`,
            );
        }
        for (const key of keybinding.descriptor.keys) {
            if (reservedKeybindings.has(key)) {
                throw new Error(
                    `Client extension keybinding ${key} from ${extension.id} is reserved`,
                );
            }
            const owner = occupiedKeys.get(key);
            if (owner !== undefined) {
                throw new Error(
                    `Client extension keybinding ${key} from ${extension.id} collides with ${owner}`,
                );
            }
            occupiedKeys.set(key, extension.id);
        }
    }
}

function validateCommandSpec(spec: VeraClientExtensionCommandSpec): void {
    if (
        typeof spec !== "object"
        || spec === null
        || !isExtensionCommandName(spec.name)
        || (spec.aliases !== undefined
            && (!Array.isArray(spec.aliases)
                || spec.aliases.length === 0
                || spec.aliases.some((alias) =>
                    !isExtensionCommandName(alias) || alias === spec.name
                )))
        || typeof spec.description !== "string"
        || spec.description.trim().length === 0
        || typeof spec.usage !== "string"
        || spec.usage.trim().length === 0
        || (spec.interactive !== undefined
            && typeof spec.interactive !== "boolean")
        || (spec.acceptsImages !== undefined
            && typeof spec.acceptsImages !== "boolean")
        || (spec.arguments !== undefined
            && !isExtensionCommandArgumentKind(spec.arguments))
        || (spec.when !== undefined && typeof spec.when !== "function")
        || typeof spec.run !== "function"
    ) {
        throw new Error("Invalid client extension command registration");
    }
}

function validateKeybindingSpec(
    spec: VeraClientExtensionKeybindingSpec,
): void {
    if (
        typeof spec !== "object"
        || spec === null
        || !isRegistrationId(spec.id)
        || typeof spec.description !== "string"
        || spec.description.trim().length === 0
        || !Array.isArray(spec.keys)
        || spec.keys.length === 0
        || spec.keys.some((key) =>
            typeof key !== "string" || key.trim().length === 0
        )
        || (spec.scope !== undefined
            && (typeof spec.scope !== "string" || spec.scope.length === 0))
        || (spec.remappable !== undefined
            && typeof spec.remappable !== "boolean")
        || (spec.hint !== undefined && typeof spec.hint !== "string")
        || typeof spec.run !== "function"
    ) {
        throw new Error("Invalid client extension keybinding registration");
    }
}

function validateTipSpec(spec: VeraClientExtensionTipSpec): void {
    if (
        typeof spec !== "object"
        || spec === null
        || !isRegistrationId(spec.id)
        || typeof spec.text !== "string"
        || spec.text.trim().length === 0
        || (spec.cooldownLaunches !== undefined
            && (!Number.isInteger(spec.cooldownLaunches)
                || spec.cooldownLaunches < 0))
        || (spec.when !== undefined && typeof spec.when !== "function")
    ) {
        throw new Error("Invalid client extension tip registration");
    }
}

function validateStatusLineSpec(spec: VeraClientExtensionStatusLineSpec): void {
    if (
        typeof spec !== "object"
        || spec === null
        || typeof spec.render !== "function"
    ) {
        throw new Error("Invalid client extension status line registration");
    }
}

function validateExperimentalTuiViewSpec(
    spec: VeraExperimentalTuiViewSpec,
): void {
    if (
        typeof spec !== "object"
        || spec === null
        || !isRegistrationId(spec.id)
        || spec.slot !== "transcript-top"
        && spec.slot !== "transcript-bottom"
        && spec.slot !== "footer"
        && spec.slot !== "composer-adornment"
        && spec.slot !== "overlay"
        || (spec.title !== undefined
            && (typeof spec.title !== "string" || spec.title.trim().length === 0))
        || (spec.modal !== undefined && typeof spec.modal !== "boolean")
        || (spec.focusable !== undefined && typeof spec.focusable !== "boolean")
        || (spec.visible !== undefined && typeof spec.visible !== "function")
        || typeof spec.render !== "function"
        || (spec.onKey !== undefined && typeof spec.onKey !== "function")
        || (spec.onAction !== undefined && typeof spec.onAction !== "function")
        || (spec.keybindings !== undefined
            && (!Array.isArray(spec.keybindings)
                || spec.keybindings.some((binding) =>
                    typeof binding !== "object"
                    || binding === null
                    || !Array.isArray(binding.keys)
                    || binding.keys.length === 0
                    || binding.keys.some((key: unknown) =>
                        typeof key !== "string" || key.trim().length === 0
                    )
                    || typeof binding.action !== "string"
                    || binding.action.trim().length === 0
                )))
    ) {
        throw new Error("Invalid experimental TUI view registration");
    }
}

function validateExperimentalTuiRawViewSpec(
    spec: VeraExperimentalTuiRawViewSpec,
): void {
    if (
        typeof spec !== "object"
        || spec === null
        || !isRegistrationId(spec.id)
        || spec.slot !== "transcript-top"
        && spec.slot !== "transcript-bottom"
        && spec.slot !== "footer"
        && spec.slot !== "composer-adornment"
        && spec.slot !== "overlay"
        || (spec.modal !== undefined && typeof spec.modal !== "boolean")
        || (spec.visible !== undefined && typeof spec.visible !== "function")
        || (spec.onKey !== undefined && typeof spec.onKey !== "function")
        || typeof spec.create !== "function"
    ) {
        throw new Error("Invalid experimental raw TUI view registration");
    }
}

function validateExperimentalTuiTranscriptRenderableSpec(
    spec: VeraExperimentalTuiTranscriptRenderableSpec,
): void {
    if (
        typeof spec !== "object"
        || spec === null
        || !isRegistrationId(spec.id)
        || typeof spec.create !== "function"
        || (spec.onResize !== undefined && typeof spec.onResize !== "function")
    ) {
        throw new Error(
            "Invalid experimental TUI transcript renderable registration",
        );
    }
}

function validateExperimentalTuiDocument(
    document: VeraExperimentalTuiDocument,
): void {
    if (
        typeof document !== "object"
        || document === null
        || typeof document.title !== "string"
        || document.title.trim().length === 0
        || (typeof document.markdown !== "string"
            && typeof document.markdown !== "function")
        || (typeof document.markdown === "string"
            && document.markdown.length === 0)
        || (document.action !== undefined && (typeof document.action.label !== "string" || typeof document.action.run !== "function"))
        || (document.editorPath !== undefined && (typeof document.editorPath !== "string" || document.editorPath.trim().length === 0 || document.action !== undefined))
        || (document.onEditorClosed !== undefined && typeof document.onEditorClosed !== "function")
        || (document.onClose !== undefined && typeof document.onClose !== "function")
        || (document.source !== undefined && (typeof document.source !== "object" || document.source === null
            || typeof document.source.text !== "string" || typeof document.source.markdown !== "boolean"))
        || (document.footerText !== undefined
            && typeof document.footerText !== "string")
    ) {
        throw new Error("Invalid experimental TUI document");
    }
}

function validatePreferenceKey(key: string): void {
    if (!isRegistrationId(key)) {
        throw new Error(`Invalid client extension preference key: ${key}`);
    }
}

function validateSettingsPatch(patch: VeraClientModelSettingsPatch): void {
    if (
        typeof patch !== "object"
        || patch === null
        || (patch.provider === undefined
            && patch.model === undefined
            && patch.reasoningEffort === undefined)
        || (patch.provider !== undefined
            && (typeof patch.provider !== "string"
                || patch.provider.trim().length === 0))
        || (patch.model !== undefined
            && (typeof patch.model !== "string"
                || patch.model.trim().length === 0))
        || (patch.reasoningEffort !== undefined
            && patch.reasoningEffort !== null
            && !isReasoningEffort(patch.reasoningEffort))
    ) {
        throw new Error("Invalid client extension model settings patch");
    }
}

function validatePickerRequest(request: VeraClientPickerRequest): void {
    if (
        typeof request !== "object"
        || request === null
        || typeof request.title !== "string"
        || request.title.trim().length === 0
        || (request.subtitle !== undefined
            && (typeof request.subtitle !== "string"
                || request.subtitle.trim().length === 0))
        || (request.searchable !== undefined && typeof request.searchable !== "boolean")
        || (request.layout !== undefined && !["list-detail", "menu"].includes(request.layout))
        || (request.size !== undefined && !["fit", "full"].includes(request.size))
        || (request.searchPlaceholder !== undefined && typeof request.searchPlaceholder !== "string")
        || !Array.isArray(request.rows)
        || request.rows.length === 0
        || !Array.isArray(request.actions)
        || request.actions.length === 0
    ) {
        throw new Error("Invalid client extension picker request");
    }
    const rowIds = new Set<string>();
    for (const row of request.rows) {
        if (
            !isRegistrationId(row.id)
            || rowIds.has(row.id)
            || typeof row.label !== "string"
            || row.label.trim().length === 0
            || (row.group !== undefined && typeof row.group !== "string")
            || (row.heading !== undefined && (typeof row.heading !== "string" || row.heading.trim().length === 0))
            || (row.details !== undefined && (!Array.isArray(row.details) || row.details.some((line: unknown) => typeof line !== "string")))
        ) {
            throw new Error("Invalid client extension picker row");
        }
        rowIds.add(row.id);
    }
    const actionIds = new Set<string>();
    for (const action of request.actions) {
        if (
            !isRegistrationId(action.id)
            || actionIds.has(action.id)
            || typeof action.label !== "string"
            || action.label.trim().length === 0
            || !Array.isArray(action.keys)
            || action.keys.length === 0
            || (action.button !== undefined && typeof action.button !== "boolean")
        ) {
            throw new Error("Invalid client extension picker action");
        }
        actionIds.add(action.id);
    }
    if (
        request.selectedId !== undefined
        && !rowIds.has(request.selectedId)
    ) {
        throw new Error("Client extension picker selectedId is not a row");
    }
}

function parseClientExtensionModule(
    value: unknown,
): VeraClientExtensionModule | undefined {
    if (
        typeof value !== "object"
        || value === null
        || !("activateClient" in value)
        || typeof value.activateClient !== "function"
    ) {
        return undefined;
    }
    return {
        activateClient:
            value.activateClient as VeraClientExtensionModule["activateClient"],
    };
}

async function importFreshClientExtension(
    entrypointPath: string,
): Promise<unknown> {
    const tuiModule = isCompiledRelease()
        ? pathToFileURL(resolveOpenTuiExport(dirname(process.execPath), ".")).href
        : import.meta.resolve("@opentui/core");
    const build = await Bun.build({
        entrypoints: [entrypointPath],
        target: "bun",
        format: "esm",
        sourcemap: "inline",
        throw: false,
        external: [tuiModule],
        plugins: [{
            name: "vera-client-sdk",
            setup(builder) {
                builder.onResolve(
                    { filter: /^@opentui\/core$/ },
                    () => ({ path: "core", namespace: "client-tui-runtime" }),
                );
                builder.onLoad(
                    { filter: /.*/, namespace: "client-tui-runtime" },
                    async () => {
                        const runtime = await import(tuiModule);
                        const exports = Object.keys(runtime).join(", ");
                        return {
                            contents: `export { ${exports} } from ${JSON.stringify(tuiModule)};`,
                            loader: "js",
                        };
                    },
                );
                builder.onResolve(
                    { filter: /^vera\/sdk\/inspect-report$/ },
                    () => ({ path: INSPECT_REPORT_SDK_PATH }),
                );
            },
        }],
    });
    if (!build.success) {
        throw new Error(formatBuildFailure("Client extension build failed", build.logs));
    }
    const output = build.outputs[0];
    if (output === undefined) {
        throw new Error("Client extension build produced no module");
    }
    const source = await output.text();
    const moduleUrl = URL.createObjectURL(new Blob([source], {
        type: "text/javascript",
    }));
    try {
        return await import(moduleUrl);
    } finally {
        URL.revokeObjectURL(moduleUrl);
    }
}

function requireRegistrationPhase(
    phase: "activating" | "active" | "unavailable",
    contribution: string,
): void {
    if (phase !== "activating") {
        throw new Error(
            `Client extension ${contribution} must be registered during activation`,
        );
    }
}

function isRegistrationId(value: string): boolean {
    return typeof value === "string"
        && /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(value);
}

function isReasoningEffort(value: unknown): boolean {
    return typeof value === "string" && value.length > 0;
}

function copySettings(
    settings: VeraClientModelSettingsSnapshot | undefined,
): VeraClientModelSettingsSnapshot | undefined {
    return settings === undefined ? undefined : structuredClone(settings);
}

function copySettingsUpdate(
    result: VeraClientModelSettingsUpdateResult,
): VeraClientModelSettingsUpdateResult {
    return structuredClone(result);
}

function currentModelLevels(
    settings: VeraClientModelSettingsSnapshot | undefined,
): readonly VeraClientReasoningLevel[] {
    const current = currentAvailableModel(settings);
    return current === undefined ? [] : structuredClone(current.levels);
}

function currentModelLevel(
    settings: VeraClientModelSettingsSnapshot | undefined,
): string | undefined {
    const current = currentAvailableModel(settings);
    if (current === undefined || current.levels.length === 0) {
        return undefined;
    }
    return inferReasoningSelection(
        settings?.reasoningEffort ?? "",
        current.levels.map((level) => level.id),
        current.defaultLevel,
    ).providerEffort;
}

function modelAvailability(
    settings: VeraClientModelSettingsSnapshot | undefined,
    model: { readonly provider?: string; readonly model: string },
): VeraClientModelAvailability {
    const matches = (candidate: { provider: string; model: string }): boolean =>
        candidate.model === model.model
        && (model.provider === undefined
            || candidate.provider === model.provider);
    const pooled = (settings?.pooled ?? []).find(matches);
    const offered = (settings?.availableModels ?? []).some(matches);
    return {
        runnable: offered || pooled?.available === true,
        pooled: pooled !== undefined,
        verified: pooled?.verified === true,
    };
}

function validateModelReference(
    model: { readonly provider?: string; readonly model: string },
): void {
    if (
        typeof model !== "object" || model === null
        || typeof model.model !== "string" || model.model.length === 0
        || (model.provider !== undefined && typeof model.provider !== "string")
    ) {
        throw new Error("Invalid client extension model reference");
    }
}

function validateNoticeText(text: string): string {
    const trimmed = typeof text === "string" ? text.trim() : "";
    if (trimmed.length === 0) {
        throw new Error("Client extension notice text must not be empty");
    }
    return trimmed;
}

function validateNoticeOptions(
    options: {
        readonly tone?: "primary" | "soft" | "error";
        readonly replay?: boolean;
    } | undefined,
): {
    readonly tone?: "primary" | "soft" | "error";
    readonly replay?: boolean;
} | undefined {
    if (options === undefined) return undefined;
    if (
        typeof options !== "object"
        || options === null
        || (options.tone !== undefined
            && options.tone !== "primary"
            && options.tone !== "soft"
            && options.tone !== "error")
        || (options.replay !== undefined && typeof options.replay !== "boolean")
    ) {
        throw new Error("Client extension notice options are invalid");
    }
    return { ...options };
}

function validateAgentPane(pane: unknown): "main" | "sidebar" {
    if (pane !== "main" && pane !== "sidebar") {
        throw new Error("Client extension agent pane must be main or sidebar");
    }
    return pane;
}

function validateAgentAttachmentLifetime(
    lifetime: unknown,
): "ephemeral" | "durable" | undefined {
    if (lifetime === undefined) return undefined;
    if (lifetime !== "ephemeral" && lifetime !== "durable") {
        throw new Error(
            "Client extension agent attachment lifetime must be ephemeral or durable",
        );
    }
    return lifetime;
}

function validateAgentCreateRequest(
    request: VeraClientAgentCreateRequest,
): VeraClientAgentCreateRequest {
    const workspace = request?.workspace?.trim();
    const approvalMode = request?.approvalMode?.trim();
    const mention = validateOptionalAgentMention(request?.mention);
    const statusLabel = validateOptionalAgentStatusLabel(request?.statusLabel);
    const attachmentLifetime = validateAgentAttachmentLifetime(
        request?.attachmentLifetime,
    );
    const sourceAgentId = request?.source?.agentId?.trim();
    const initialMessages = validateAgentInitialMessages(request?.initialMessages);
    if (
        request?.source !== undefined
        && (request.source.type !== "branch"
            || sourceAgentId === undefined
            || sourceAgentId.length === 0
            || sourceAgentId.length > 256)
    ) {
        throw new Error("Client extension agent source must name a branch agent");
    }
    if (initialMessages.length > 0 && sourceAgentId === undefined) {
        throw new Error("Client extension initial messages require a branch source");
    }
    if (
        request?.hideInheritedMessages !== undefined
        && typeof request.hideInheritedMessages !== "boolean"
    ) {
        throw new Error("Client extension inherited-message visibility is invalid");
    }
    return {
        pane: validateAgentPane(request?.pane),
        ...(attachmentLifetime === undefined ? {} : { attachmentLifetime }),
        ...(mention === undefined ? {} : { mention }),
        ...(statusLabel === undefined ? {} : { statusLabel }),
        ...(workspace === undefined || workspace.length === 0
            ? {}
            : { workspace }),
        ...(approvalMode === undefined || approvalMode.length === 0
            ? {}
            : { approvalMode }),
        ...(sourceAgentId === undefined
            ? {}
            : { source: { type: "branch" as const, agentId: sourceAgentId } }),
        ...(initialMessages.length === 0 ? {} : { initialMessages }),
        ...(request.hideInheritedMessages === true
            ? { hideInheritedMessages: true }
            : {}),
    };
}

function validateAgentInitialMessages(
    messages: VeraClientAgentCreateRequest["initialMessages"],
): NonNullable<VeraClientAgentCreateRequest["initialMessages"]> {
    if (messages === undefined) return [];
    if (!Array.isArray(messages) || messages.length > 8) {
        throw new Error("Client extension initial messages must contain at most 8 items");
    }
    const validated = messages.map((message) => {
        const text = message?.text?.trim();
        if (
            message?.role !== "user"
            || text === undefined
            || text.length === 0
            || text.length > 16_000
            || (message.hidden !== undefined
                && typeof message.hidden !== "boolean")
            || (message.compactionBarrier !== undefined
                && typeof message.compactionBarrier !== "boolean")
        ) {
            throw new Error("Client extension initial message is invalid");
        }
        return {
            role: "user" as const,
            text,
            ...(message.hidden === undefined ? {} : { hidden: message.hidden }),
            ...(message.compactionBarrier === undefined
                ? {}
                : { compactionBarrier: message.compactionBarrier }),
        };
    });
    const bytes = new TextEncoder().encode(JSON.stringify(validated)).byteLength;
    if (bytes > 48 * 1_024) {
        throw new Error("Client extension initial messages exceed 48 KiB");
    }
    return validated;
}

function validateAgentOpenRequest(
    request: VeraClientAgentOpenRequest,
): VeraClientAgentOpenRequest {
    const agentId = request?.agentId?.trim();
    if (agentId === undefined || agentId.length === 0) {
        throw new Error("Client extension must name an agent to open");
    }
    const mention = validateOptionalAgentMention(request.mention);
    const statusLabel = validateOptionalAgentStatusLabel(request.statusLabel);
    const attachmentLifetime = validateAgentAttachmentLifetime(
        request.attachmentLifetime,
    );
    return {
        agentId,
        pane: validateAgentPane(request.pane),
        ...(attachmentLifetime === undefined ? {} : { attachmentLifetime }),
        ...(mention === undefined ? {} : { mention }),
        ...(statusLabel === undefined ? {} : { statusLabel }),
    };
}

function validateOptionalAgentStatusLabel(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    const label = typeof value === "string" ? value.trim() : "";
    if (label.length === 0 || label.length > 24 || /[\r\n]/.test(label)) {
        throw new Error("Client extension agent status label must be 1-24 characters");
    }
    return label;
}

function validateOptionalAgentMention(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    const mention = typeof value === "string" ? value.trim() : "";
    if (mention.length === 0 || /\s/.test(mention) || mention.startsWith("@")) {
        throw new Error("Client extension agent mention must be one bare word");
    }
    return mention;
}

function validateExperimentalHostedAgentAddressing(
    value: VeraClientExperimentalHostedAgentAddressing,
): VeraClientExperimentalHostedAgentAddressing {
    if (typeof value !== "object" || value === null) {
        throw new Error("Invalid experimental hosted-agent addressing");
    }
    const primary = validateHostedAgentAlias(value.primary, "primary");
    const secondary = validateHostedAgentAlias(value.secondary, "secondary");
    const broadcast = value.broadcast === undefined
        ? undefined
        : validateHostedAgentAlias(value.broadcast, "broadcast");
    if (primary === secondary) {
        throw new Error("Experimental hosted-agent aliases must be distinct");
    }
    if (broadcast === primary || broadcast === secondary) {
        throw new Error("Experimental hosted-agent aliases must be distinct");
    }
    return {
        primary,
        secondary,
        ...(broadcast === undefined ? {} : { broadcast }),
    };
}

function validateHostedAgentAlias(value: unknown, role: string): string {
    if (
        typeof value !== "string"
        || value.length === 0
        || !/^[^\s@]+$/.test(value)
        || (role !== "broadcast" && value === "all")
    ) {
        throw new Error(
            `Invalid experimental hosted-agent ${role} alias`,
        );
    }
    return value;
}

function validateAgentMessageRequest(
    request: VeraClientAgentMessageRequest,
): VeraClientAgentMessageRequest {
    const agentId = request?.agentId?.trim();
    const text = typeof request?.text === "string" ? request.text.trim() : "";
    if (
        request.imagePaths !== undefined
        && (!Array.isArray(request.imagePaths)
            || request.imagePaths.some((path) => typeof path !== "string"))
    ) {
        throw new Error("Client extension agent image paths must be strings");
    }
    const imagePaths = request.imagePaths?.map((path) => path.trim());
    if (agentId === undefined || agentId.length === 0) {
        throw new Error("Client extension must name an agent to message");
    }
    if (text.length === 0 && (imagePaths?.length ?? 0) === 0) {
        throw new Error("Client extension agent message must have text or an image");
    }
    if (imagePaths?.some((path) => path.length === 0)) {
        throw new Error("Client extension agent image paths must not be empty");
    }
    return {
        agentId,
        text,
        ...(imagePaths === undefined || imagePaths.length === 0
            ? {}
            : { imagePaths }),
    };
}

function validateOneshotRequest(request: VeraClientOneshotRequest): void {
    if (typeof request?.model !== "string" || request.model.trim().length === 0) {
        throw new Error("Oneshot request must name a model");
    }
    if (!Array.isArray(request.messages) || request.messages.length === 0) {
        throw new Error("Oneshot request must carry at least one message");
    }
    for (const message of request.messages) {
        if (message?.role !== "user" && message?.role !== "assistant") {
            throw new Error("Oneshot message role must be user or assistant");
        }
        if (typeof message.content !== "string" || message.content.length === 0) {
            throw new Error("Oneshot message content must not be empty");
        }
    }
}

function validateRevealTarget(target: VeraClientRevealTarget): VeraClientRevealTarget {
    if (typeof target === "object" && target !== null) {
        if ("entryId" in target && typeof target.entryId === "string" && target.entryId.length > 0) {
            return { entryId: target.entryId };
        }
        if ("end" in target && target.end === true) return { end: true };
    }
    throw new Error("Reveal needs an entryId or end: true");
}

function validateTranscriptBlock(
    block: VeraClientTranscriptBlock,
): VeraClientTranscriptBlock {
    const label = typeof block?.label === "string" ? block.label.trim() : "";
    const text = typeof block?.text === "string" ? block.text.trim() : "";
    if (label.length === 0) {
        throw new Error("Client extension transcript block must have a label");
    }
    if (text.length === 0) {
        throw new Error("Client extension transcript block must have text");
    }
    const speaker = typeof block?.speaker === "string"
        ? block.speaker.trim()
        : "";
    return {
        label,
        text,
        ...(speaker.length === 0 ? {} : { speaker }),
    };
}

function currentAvailableModel(
    settings: VeraClientModelSettingsSnapshot | undefined,
): VeraClientAvailableModel | undefined {
    return (settings?.availableModels ?? []).find((candidate) =>
        candidate.provider === settings?.provider
        && candidate.model === settings?.model
    );
}

function safelyReportFailure(
    report: StartClientExtensionRegistryOptions["onFailure"],
    failure: ClientExtensionRegistryFailure,
): void {
    try {
        report?.(failure);
    } catch {
    }
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** An absent decision is `pass`: an interceptor that only wanted to look at the message returns nothing, and that must not swallow it. */
function parseMessageDecision(
    value: unknown,
): VeraClientMessageDecision | undefined {
    if (value === undefined || value === null) {
        return { kind: "pass" };
    }
    if (typeof value !== "object") {
        return undefined;
    }
    const kind = Reflect.get(value, "kind");
    if (kind === "pass" || kind === "handled") {
        return { kind };
    }
    if (kind !== "replace") {
        return undefined;
    }
    const text = Reflect.get(value, "text");
    if (typeof text !== "string" || text.trim().length === 0) {
        return undefined;
    }
    const injectedPrefix = Reflect.get(value, "injectedPrefix");
    if (injectedPrefix === undefined) {
        return { kind: "replace", text };
    }
    return typeof injectedPrefix === "number"
            && Number.isInteger(injectedPrefix)
            && injectedPrefix > 0
            && injectedPrefix < text.length
        ? { kind: "replace", text, injectedPrefix }
        : undefined;
}
