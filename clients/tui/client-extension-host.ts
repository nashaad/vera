import type { VeraExtensionConfig } from "../../src/config.ts";
import { loadOptionalSetupAwareVeraConfig as loadOptionalVeraConfig } from "../../src/config/effective.ts";
import { PLUGIN_BROWSER_COMMAND, PLUGIN_BROWSER_EXTENSION } from "../../src/core-extensions/customize/commands.ts";
import { hostExtensionConfigs } from "../../src/extensions/host-set.ts";
import type { IncludedExperimentalSettings } from "../../src/extensions/included-state.ts";
import { readPluginExtensionSnapshot } from "../../src/extensions/plugin-parts.ts";
import { selectedVeraHome } from "../../src/profile-paths.ts";
import {
    startClientExtensionRegistry,
    type ClientExtensionAddressingAdapter,
    type ClientExtensionAgentsAdapter,
    type ClientExtensionComposeAdapter,
    type ClientExtensionOneshotAdapter,
    type ClientExtensionContextAdapter,
    type ClientExtensionHostRequest,
    type ClientExtensionExperimentalTuiAdapter,
    type ClientExtensionMentionsAdapter,
    type ClientExtensionModelSettingsAdapter,
    type ClientExtensionPickerAdapter,
    type ClientExtensionRegistry,
    type ClientExtensionRegistryFailure,
    type ClientExtensionSidebarAdapter,
    type ClientExtensionThreadAdapter,
    type ClientExtensionRevealAdapter,
    type ClientExtensionSessionsAdapter,
    type ClientExtensionTranscriptAdapter,
} from "../../src/extensions/client-registry.ts";
import type {
    VeraClientOneshotRequest,
    VeraClientOneshotResult,
    VeraClientPickerRequest,
    VeraClientPickerResult,
    VeraClientThreadTurn,
    VeraClientThreadEntry,
    VeraClientRevealTarget,
    VeraClientSessionListRequest,
    VeraClientSessionPage,
    VeraClientTranscriptBlock,
} from "../../src/sdk/extensions.ts";
import type { VeraClientContextSnapshot } from "../../src/sdk/context.ts";
import {
    deleteTuiExtensionPreference,
    loadTuiExtensionPreference,
    saveTuiExtensionPreference,
} from "./theme-preference.ts";
import {
    registerExtensionTuiCommands,
    type TuiCommandRegistry,
} from "./commands.ts";
import { tuiChordOwner } from "./keymap.ts";

export interface StartTuiClientExtensionHostOptions {
    readonly extensions: readonly VeraExtensionConfig[];
    readonly currentModelSettings: ClientExtensionModelSettingsAdapter["current"];
    readonly currentContext?: ClientExtensionContextAdapter["current"];
    readonly readSources?: ClientExtensionContextAdapter["sources"];
    readonly requestExtension?: ClientExtensionHostRequest;
    readonly compose: ClientExtensionComposeAdapter;
    readonly updateModelSettings: ClientExtensionModelSettingsAdapter["update"];
    readonly subscribeModelSettings: ClientExtensionModelSettingsAdapter["subscribe"];
    readonly requestPicker: ClientExtensionPickerAdapter["request"];
    readonly requestOneshot: ClientExtensionOneshotAdapter["request"];
    readonly openSidebar: ClientExtensionSidebarAdapter["open"];
    readonly appendSidebar: ClientExtensionSidebarAdapter["append"];
    readonly clearSidebar: ClientExtensionSidebarAdapter["clear"];
    readonly closeSidebar: ClientExtensionSidebarAdapter["close"];
    readonly setMentions: ClientExtensionMentionsAdapter["set"];
    readonly setAddressing: ClientExtensionAddressingAdapter["set"];
    readonly agents: ClientExtensionAgentsAdapter;
    readonly experimentalTui: ClientExtensionExperimentalTuiAdapter;
    readonly readThread: ClientExtensionThreadAdapter["read"];
    readonly readThreadEntries: ClientExtensionThreadAdapter["entries"];
    readonly readThreadHasEarlier: ClientExtensionThreadAdapter["hasEarlier"];
    readonly loadThreadEarlier: ClientExtensionThreadAdapter["loadEarlier"];
    readonly reveal: ClientExtensionRevealAdapter["reveal"];
    readonly listSessions?: ClientExtensionSessionsAdapter["list"];
    readonly appendTranscript: (
        block: VeraClientTranscriptBlock,
    ) => void;
    readonly postNotice: (
        text: string,
        options?: {
            readonly tone?: "primary" | "soft" | "error";
            readonly replay?: boolean;
        },
    ) => void;
    readonly commandRegistry: TuiCommandRegistry;
    readonly signal?: AbortSignal;
    readonly onFailure: (failure: ClientExtensionRegistryFailure) => void;
}

export interface TuiClientExtensionHostBindings {
    readonly extensions: () => readonly VeraExtensionConfig[];
    readonly currentModelSettings: ClientExtensionModelSettingsAdapter["current"];
    readonly currentContext?: ClientExtensionContextAdapter["current"];
    readonly readSources?: ClientExtensionContextAdapter["sources"];
    readonly requestExtension?: ClientExtensionHostRequest;
    readonly compose: ClientExtensionComposeAdapter;
    readonly updateModelSettings: ClientExtensionModelSettingsAdapter["update"];
    readonly subscribeModelSettings: ClientExtensionModelSettingsAdapter["subscribe"];
    readonly requestPicker: (
        request: VeraClientPickerRequest,
        signal: AbortSignal,
    ) => Promise<VeraClientPickerResult>;
    readonly requestOneshot: (
        request: VeraClientOneshotRequest,
        signal: AbortSignal,
    ) => Promise<VeraClientOneshotResult>;
    readonly openSidebar: ClientExtensionSidebarAdapter["open"];
    readonly appendSidebar: ClientExtensionSidebarAdapter["append"];
    readonly clearSidebar: ClientExtensionSidebarAdapter["clear"];
    readonly closeSidebar: ClientExtensionSidebarAdapter["close"];
    readonly setMentions: (names: readonly string[]) => void;
    readonly setAddressing: (name: string | undefined) => void;
    readonly agents: ClientExtensionAgentsAdapter;
    readonly experimentalTui: ClientExtensionExperimentalTuiAdapter;
    readonly readThread: () => readonly VeraClientThreadTurn[];
    readonly readThreadEntries: () => readonly VeraClientThreadEntry[];
    readonly readThreadHasEarlier: () => boolean;
    readonly loadThreadEarlier: (signal?: AbortSignal) => Promise<void>;
    readonly reveal: (target: VeraClientRevealTarget) => Promise<boolean>;
    readonly listSessions?: (
        request: VeraClientSessionListRequest,
    ) => Promise<VeraClientSessionPage>;
    readonly appendTranscript: (block: VeraClientTranscriptBlock) => void;
    readonly postNotice: StartTuiClientExtensionHostOptions["postNotice"];
    readonly commandRegistry: TuiCommandRegistry;
    readonly onFailure: (
        failure: ClientExtensionRegistryFailure,
        failureSink?: string[],
    ) => void;
}

export interface TuiClientExtensionHostController {
    current(): ClientExtensionRegistry | undefined;
    reload(
        start?: (signal: AbortSignal) => Promise<ClientExtensionRegistry>,
    ): Promise<ClientExtensionRegistry | undefined>;
    close(): Promise<void>;
}

export function createTuiClientExtensionHostStarter(
    options: TuiClientExtensionHostBindings,
): (
    signal: AbortSignal,
    extensions?: readonly VeraExtensionConfig[],
    failureSink?: string[],
) => Promise<ClientExtensionRegistry> {
    return async function startConfiguredClientExtensionHost(
        signal,
        extensions = options.extensions(),
        failureSink,
    ): Promise<ClientExtensionRegistry> {
        let activeFailureSink = failureSink;
        const registry = await startTuiClientExtensionHost({
            extensions,
            currentModelSettings: options.currentModelSettings,
            currentContext: options.currentContext,
            readSources: options.readSources,
            requestExtension: options.requestExtension,
            compose: options.compose,
            updateModelSettings: options.updateModelSettings,
            subscribeModelSettings: options.subscribeModelSettings,
            requestPicker: (_extensionId, request, requestSignal) =>
                options.requestPicker(request, requestSignal),
            requestOneshot: (_extensionId, request, requestSignal) =>
                options.requestOneshot(request, requestSignal),
            openSidebar: options.openSidebar,
            appendSidebar: options.appendSidebar,
            clearSidebar: options.clearSidebar,
            closeSidebar: options.closeSidebar,
            setMentions: (_extensionId, names) => options.setMentions(names),
            setAddressing: (_extensionId, name) => options.setAddressing(name),
            agents: options.agents,
            experimentalTui: options.experimentalTui,
            readThread: (_extensionId) => options.readThread(),
            readThreadEntries: (_extensionId) => options.readThreadEntries(),
            readThreadHasEarlier: (_extensionId) => options.readThreadHasEarlier(),
            loadThreadEarlier: (_extensionId, signal) => options.loadThreadEarlier(signal),
            reveal: (_extensionId, target) => options.reveal(target),
            ...(options.listSessions === undefined ? {} : {
                listSessions: (
                    _extensionId: string,
                    request: VeraClientSessionListRequest,
                ) => options.listSessions!(request),
            }),
            appendTranscript: options.appendTranscript,
            postNotice: options.postNotice,
            commandRegistry: options.commandRegistry,
            onFailure: (failure) => options.onFailure(failure, activeFailureSink),
            signal,
        });
        activeFailureSink = undefined;
        return registry;
    };
}

export function createTuiClientExtensionHostController(
    start: (signal: AbortSignal) => Promise<ClientExtensionRegistry>,
    onChange: (registry: ClientExtensionRegistry | undefined) => void,
): TuiClientExtensionHostController {
    let registry: ClientExtensionRegistry | undefined;
    let closed = false;
    let tail = Promise.resolve();
    let activating: AbortController | undefined;

    const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
        const result = tail.then(operation, operation);
        tail = result.then(() => undefined, () => undefined);
        return result;
    };

    return {
        current: () => registry,
        reload(
            replacementStart = start,
        ): Promise<ClientExtensionRegistry | undefined> {
            return enqueue(async () => {
                if (closed) return undefined;
                const previous = registry;
                registry = undefined;
                if (previous !== undefined) {
                    onChange(undefined);
                }
                await previous?.close();
                if (closed) return undefined;
                const controller = new AbortController();
                activating = controller;
                let replacement: ClientExtensionRegistry;
                try {
                    replacement = await replacementStart(controller.signal);
                } finally {
                    if (activating === controller) {
                        activating = undefined;
                    }
                }
                if (closed) {
                    await replacement.close();
                    return undefined;
                }
                registry = replacement;
                onChange(replacement);
                return replacement;
            });
        },
        close(): Promise<void> {
            closed = true;
            activating?.abort();
            return enqueue(async () => {
                const previous = registry;
                registry = undefined;
                if (previous !== undefined) {
                    onChange(undefined);
                }
                await previous?.close();
            });
        },
    };
}

export function readTuiClientExtensionConfiguration(): {
    readonly disabledIncludedExtensions: readonly string[];
    readonly experimental?: IncludedExperimentalSettings;
    readonly clientExtensions: readonly VeraExtensionConfig[];
} {
    const config = loadOptionalVeraConfig();
    return {
        disabledIncludedExtensions: config?.disabled_included_extensions ?? [],
        experimental: config?.experimental,
        clientExtensions: config?.extensions ?? [],
    };
}

export function configuredTuiClientExtensions(
    disabledIncludedExtensions: readonly string[],
    extensions: readonly VeraExtensionConfig[] = [],
    experimental?: IncludedExperimentalSettings,
): readonly VeraExtensionConfig[] {
    return hostExtensionConfigs(
        { disabled_included_extensions: disabledIncludedExtensions, experimental, extensions },
        readPluginExtensionSnapshot(selectedVeraHome()),
    );
}

export async function startTuiClientExtensionHost(
    options: StartTuiClientExtensionHostOptions,
): Promise<ClientExtensionRegistry> {
    const registry = await startClientExtensionRegistry({
        extensions: options.extensions,
        preferences: {
            async get(namespace, key) {
                return loadTuiExtensionPreference(namespace, key);
            },
            async set(namespace, key, value) {
                saveTuiExtensionPreference(namespace, key, value);
            },
            async delete(namespace, key) {
                deleteTuiExtensionPreference(namespace, key);
            },
        },
        modelSettings: {
            current: options.currentModelSettings,
            update: options.updateModelSettings,
            subscribe: options.subscribeModelSettings,
        },
        picker: { request: options.requestPicker },
        oneshot: { request: options.requestOneshot },
        sidebar: {
            open: options.openSidebar,
            append: options.appendSidebar,
            clear: options.clearSidebar,
            close: options.closeSidebar,
        },
        mentions: { set: options.setMentions },
        addressing: { set: options.setAddressing },
        agents: options.agents,
        experimentalTui: options.experimentalTui,
        thread: {
            read: options.readThread,
            entries: options.readThreadEntries,
            hasEarlier: options.readThreadHasEarlier,
            loadEarlier: options.loadThreadEarlier,
        },
        reveal: { reveal: options.reveal },
        ...(options.listSessions === undefined
            ? {}
            : { sessions: { list: options.listSessions } }),
        hostRequest: options.requestExtension,
        context: {
            sources: options.readSources,
            current: options.currentContext
                ?? (() => ({ availability: "unavailable" } satisfies VeraClientContextSnapshot)),
        },
        compose: options.compose,
        transcript: {
            append(_extensionId, block) {
                options.appendTranscript(block);
            },
        },
        notice: {
            post(_extensionId, text, noticeOptions) {
                options.postNotice(text, noticeOptions);
            },
        },
        reservedCommandNames: options.commandRegistry.reservedCommandNames(),
        reservedKeybindingKeys: [],
        onFailure: options.onFailure,
        signal: options.signal,
    });
    let disposeCommands: (() => void) | undefined;
    try {
        for (const binding of registry.keybindings()) {
            for (const key of binding.keys) {
                const owner = tuiChordOwner(key);
                if (owner !== undefined && owner.extensionId !== binding.id) {
                    options.postNotice(
                        `${binding.id} cannot use ${key}: Vera already uses it to ${owner.description.toLowerCase()}`,
                    );
                }
            }
        }
        disposeCommands = registerExtensionTuiCommands(
            options.commandRegistry,
            registry.commands().filter((command) =>
                command.source !== PLUGIN_BROWSER_EXTENSION
                || command.name !== PLUGIN_BROWSER_COMMAND
            ),
            "client",
        );
    } catch (error) {
        try {
            await registry.close();
        } catch (cleanupError) {
            throw new Error(
                `${errorMessage(error)}; cleanup failed: ${errorMessage(cleanupError)}`,
            );
        }
        throw error;
    }

    let closing: Promise<void> | undefined;
    return {
        ...registry,
        close(): Promise<void> {
            closing ??= (async () => {
                disposeCommands?.();
                await registry.close();
            })();
            return closing;
        },
    };
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
