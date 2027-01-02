import { includedExtensions } from "../../../src/extensions/included.ts";
import { isIncludedExtensionOn } from "../../../src/extensions/included-state.ts";
import { extensionServesHost, loadExtensionManifest } from "../../../src/extensions/manifest.ts";
import {
    removeExtension,
    setAnyExtensionEnabled,
    type ExtensionListEntry,
} from "../../../src/extensions/manager.ts";
import { renderExtensionMutation } from "../../../src/extensions/manager-command.ts";
import { listPlugins, type PluginListEntry } from "../../../src/plugins/manager.ts";
import { loadPluginPackage } from "../../../src/plugins/manifest.ts";
import {
    clientExtensionReloadFailed,
    clientExtensionReloadStarted,
    clientExtensionReloadSucceeded,
    reloadTuiClientExtensions,
} from "../client-extension-reload.ts";
import {
    handleTuiExtensionsListKey,
    openTuiExtensionsList,
    openTuiExtensionsListError,
    syncTuiExtensionsList,
    type TuiExtensionListRow,
    type TuiExtensionsListKey,
    type TuiExtensionsListState,
} from "../extensions-list.ts";
import { appendTuiError, appendTuiNotice, appendTuiNoticeCard, tuiNoticeCardLines, type TuiState } from "../state.ts";
import { focusActiveSurface } from "./focus-switch.ts";
import { renderState } from "./render-state.ts";
import type { TuiRuntime } from "./runtime.ts";
import { activeComposerContext } from "./composer-context.ts";

const EXTENSION_NOTICE_KEY = "extensions";

/** The host sends this after config.json changes its extension set. */
export const EXTENSION_CONFIG_NOTICE_KEY = "extensions_config";

const HOST_RESTART_NOTICE =
    "The TUI side reloads now; restart the host for the host side.";

export function openExtensionsList(rt: TuiRuntime): void {
    rt.extensionsDialog = undefined;
    rt.documentDialog = undefined;
    rt.diagnosticsDialog = undefined;
    rt.doctorDialog = undefined;
    rt.commandPalette = undefined;
    rt.modelSwitcher = undefined;
    rt.help = undefined;
    rt.extensionsList = loadExtensionsList(rt);
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
    refreshHostExtensionLoadFailures(rt);
}

// The host loads extensions once at startup, so its failures change only on restart.
function refreshHostExtensionLoadFailures(rt: TuiRuntime): void {
    const read = rt.dependencies.readHostExtensionLoadFailures;
    if (read === undefined) return;
    void read().then((failures) => {
        if (rt.shuttingDown) return;
        rt.hostExtensionLoadFailures = failures;
        if (rt.extensionsList === undefined || rt.extensionsList.screen === "error") return;
        refreshOpenExtensionsList(rt);
        renderState(rt);
        focusActiveSurface(rt);
    }, () => {
        // The list still shows what the client can see without the host.
    });
}

export function applyExtensionsListKey(
    rt: TuiRuntime,
    key: TuiExtensionsListKey,
): boolean {
    if (rt.extensionsList === undefined) return false;
    const transition = handleTuiExtensionsListKey(rt.extensionsList, key);
    if (!transition.handled) return false;
    if (transition.command !== undefined) {
        runExtensionSettings(rt, transition.command);
        return true;
    }
    if (transition.mutate !== undefined) {
        applyExtensionsListMutation(rt, transition.mutate.operation, transition.mutate.entry);
        return true;
    }
    rt.extensionsList = transition.state;
    if (rt.extensionsList === undefined) {
        rt.extensionsListView.box.visible = false;
        rt.composer.focus();
    }
    renderState(rt);
    if (rt.extensionsList !== undefined) focusActiveSurface(rt);
    return true;
}

export function refreshOpenExtensionsList(rt: TuiRuntime): void {
    if (rt.extensionsList === undefined) return;
    const selected = rt.extensionsList.rows[rt.extensionsList.selectedIndex];
    rt.extensionsList = syncTuiExtensionsList(
        rt.extensionsList,
        readExtensionEntries(rt),
        loadedExtensionIds(rt),
    );
    rt.extensionsList = withSettingsCommands(rt, rt.extensionsList);
    if (
        selected !== undefined
        && rt.extensionsList.rows[rt.extensionsList.selectedIndex]?.id !== selected.id
    ) {
        rt.extensionsList = {
            ...rt.extensionsList,
            selectedIndex: selectedIndexOf(rt.extensionsList, selected),
        };
    }
}

function loadExtensionsList(
    rt: TuiRuntime,
    selectedId?: string,
): TuiExtensionsListState {
    try {
        return withSettingsCommands(rt, openTuiExtensionsList(
            readExtensionEntries(rt),
            loadedExtensionIds(rt),
            selectedId,
        ));
    } catch (error) {
        return openTuiExtensionsListError(
            error instanceof Error ? error.message : String(error),
        );
    }
}

function applyExtensionsListMutation(
    rt: TuiRuntime,
    operation: "enable" | "disable" | "remove",
    entry: TuiExtensionListRow,
): void {
    try {
        // Read before the mutation: Remove deletes the managed copy. A failed
        // copy has nothing on the host to unload.
        const servesHost = entry.status === "failed" && operation !== "enable"
            ? false
            : readServesHost(entry.path);
        const record = operation === "remove"
            ? removeExtension(entry.id)
            : setAnyExtensionEnabled(entry.id, operation === "enable");
        const mutation = renderExtensionMutation(operation, record).trimEnd();
        const line = servesHost ? `${mutation} ${reconnectHint(operation)}` : mutation;
        const changes = [
            ...tuiNoticeCardLines(
                rt.state,
                EXTENSION_NOTICE_KEY,
                HOST_RESTART_NOTICE,
            ),
            line,
        ];
        rt.state = appendTuiNoticeCard(
            rt.state,
            [...changes, HOST_RESTART_NOTICE].join("\n"),
            changes.length === 1 ? line : multipleChangesSummary(changes),
            EXTENSION_NOTICE_KEY,
        );
        const previousScreen = rt.extensionsList?.screen;
        const selectedId = operation === "remove" ? undefined : entry.id;
        rt.extensionsList = loadExtensionsList(rt, selectedId);
        if (operation !== "remove" && previousScreen === "detail") {
            rt.extensionsList = {
                ...rt.extensionsList,
                screen: "detail",
                actionIndex: 0,
            };
        }
        reloadClientExtensionsForList(rt);
        renderState(rt);
        focusActiveSurface(rt);
    } catch (error) {
        rt.state = appendTuiError(
            rt.state,
            `Extension operation failed: ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
        renderState(rt);
        focusActiveSurface(rt);
    }
}

function readServesHost(path: string): boolean {
    try {
        return extensionServesHost(loadExtensionManifest(path).manifest);
    } catch {
        // An unreadable manifest may still be loaded by the running host.
        return true;
    }
}

function reconnectHint(operation: "enable" | "disable" | "remove"): string {
    return `Use Reconnect host (Ctrl+P) to ${operation === "enable" ? "load" : "unload"} it.`;
}

const RECONNECT_PREFIX = "Use Reconnect host (Ctrl+P)";

function multipleChangesSummary(changes: readonly string[]): string {
    const summary = `${changes.length} extension changes`;
    const needsReconnect = changes.some((change) => change.includes(RECONNECT_PREFIX));
    return needsReconnect ? `${summary}. Use Reconnect host (Ctrl+P) to apply them.` : summary;
}

/** Folds a host notice about config.json into the extensions card and reloads the client half. */
export function applyExtensionConfigNotice(
    rt: TuiRuntime,
    update: { readonly key: string; readonly text?: string },
): boolean {
    if (update.key !== EXTENSION_CONFIG_NOTICE_KEY) return false;
    const folded = foldExtensionConfigNotice(rt.state, update.text);
    if (folded !== undefined) rt.state = folded;
    reloadClientExtensionsForList(rt);
    renderState(rt);
    return true;
}

/** Returns the state with the line on the extensions card, or undefined when it is already there. */
export function foldExtensionConfigNotice(
    state: TuiState,
    text: string | undefined,
): TuiState | undefined {
    const line = text?.trimEnd();
    if (line === undefined || line.length === 0) return undefined;
    const changes = tuiNoticeCardLines(state, EXTENSION_NOTICE_KEY, HOST_RESTART_NOTICE);
    // A replayed notice repeats a line the card already holds.
    if (changes.includes(line)) return undefined;
    const next = [...changes, line];
    return appendTuiNoticeCard(
        state,
        [...next, HOST_RESTART_NOTICE].join("\n"),
        next.length === 1 ? line : multipleChangesSummary(next),
        EXTENSION_NOTICE_KEY,
    );
}

function reloadClientExtensionsForList(rt: TuiRuntime): void {
    if (rt.clientExtensionReloadPending) return;
    rt.clientExtensionReloadPending = true;
    rt.clientExtensionReload = clientExtensionReloadStarted();
    void reloadTuiClientExtensions({
        configuration: {
            disabledIncludedExtensions: rt.disabledIncludedExtensions,
            experimental: rt.experimental,
            clientExtensions: rt.configuredClientExtensions,
        },
        refreshConfiguration: rt.dependencies.loadClientExtensionConfiguration,
        applyConfiguration(configuration) {
            rt.disabledIncludedExtensions = configuration.disabledIncludedExtensions;
            rt.experimental = configuration.experimental;
            rt.configuredClientExtensions = configuration.clientExtensions;
        },
        host: rt.clientExtensionHost,
        start(signal, extensions, failures) {
            return rt.startConfiguredClientExtensionHost(
                signal,
                extensions,
                failures,
            );
        },
    }).then((loadedIds) => {
        if (rt.shuttingDown) return;
        rt.clientExtensionReload = clientExtensionReloadSucceeded(loadedIds);
        refreshOpenExtensionsList(rt);
        renderState(rt);
        if (rt.extensionsList !== undefined) focusActiveSurface(rt);
    }).catch((error) => {
        if (rt.shuttingDown) return;
        const outcome = clientExtensionReloadFailed(
            error,
            rt.clientExtensionHost.current()?.loadedExtensionIds() ?? [],
        );
        rt.clientExtensionReload = outcome.snapshot;
        rt.state = appendTuiNotice(rt.state, outcome.notice);
        refreshOpenExtensionsList(rt);
        renderState(rt);
        if (rt.extensionsList !== undefined) focusActiveSurface(rt);
    }).finally(() => {
        rt.clientExtensionReloadPending = false;
    });
}

export function readExtensionEntries(rt: TuiRuntime): readonly ExtensionListEntry[] {
    const entries: ExtensionListEntry[] = [];
    const clientEnabled = new Map<string, boolean>();
    for (const config of rt.configuredClientExtensions) {
        try {
            const { manifest } = loadExtensionManifest(config.path);
            clientEnabled.set(manifest.id, config.enabled);
        } catch {
            // Activation reports invalid configured paths separately.
        }
    }
    for (const included of includedExtensions()) {
        let manifest;
        try {
            manifest = loadExtensionManifest(included.path).manifest;
        } catch (error) {
            entries.push({ id: included.path, included: true, core: included.core, enabled: false,
                managed: false, path: included.path, source: included.core ? "Core" : "Included",
                error: error instanceof Error ? error.message : String(error) });
            continue;
        }
        if (entries.some((entry) => entry.id === manifest.id)) continue;
        entries.push({ id: manifest.id, version: manifest.version, included: true, core: included.core,
            enabled: clientEnabled.get(manifest.id) ?? isIncludedExtensionOn(manifest.id, {
                disabled_included_extensions: rt.disabledIncludedExtensions,
                experimental: rt.experimental,
            }), managed: false,
            path: included.path, source: included.core ? "Core" : "Included", capabilities: manifest.capabilities });
    }
    for (const entry of pluginExtensionEntries(listPlugins().plugins)) {
        if (!entries.some((included) => included.id === entry.id)) entries.push(entry);
    }
    return entries.map((entry) => withHostLoadFailure(rt, entry));
}


export function pluginExtensionEntries(plugins: readonly PluginListEntry[]): readonly ExtensionListEntry[] {
    const entries: ExtensionListEntry[] = [];
    for (const plugin of plugins) {
        const parts = [
            { kind: "host" as const, id: plugin.record.components.host_extension },
            { kind: "desktop" as const, id: plugin.record.components.desktop_extension },
        ];
        let pkg: ReturnType<typeof loadPluginPackage> | undefined;
        let problem: string | undefined;
        try { pkg = loadPluginPackage(plugin.path); } catch (error) {
            problem = error instanceof Error ? error.message : String(error);
        }
        for (const part of parts) {
            if (part.id === null || entries.some((entry) => entry.id === part.id)) continue;
            const component = part.kind === "host" ? pkg?.components.host_extension : pkg?.components.desktop_extension;
            const error = problem ?? (component?.id === part.id ? undefined : "Plugin extension is missing");
            entries.push({
                id: part.id, enabled: plugin.record.enabled, managed: false,
                path: component?.directory ?? plugin.path, source: `Plugin ${plugin.record.name}`,
                ...(component === null || component === undefined ? {} : { version: component.version }),
                ...(part.kind !== "host" || pkg?.components.host_extension === null
                    || pkg?.components.host_extension === undefined
                    ? {} : { capabilities: pkg.components.host_extension.capabilities }),
                ...(error === undefined ? {} : { error }),
            });
        }
    }
    return entries;
}

function withHostLoadFailure(rt: TuiRuntime, entry: ExtensionListEntry): ExtensionListEntry {
    if (entry.error !== undefined || !entry.enabled) return entry;
    const failure = rt.hostExtensionLoadFailures.find((candidate) =>
        candidate.extensionId === entry.id || candidate.extensionId === entry.path
    );
    return failure === undefined ? entry : { ...entry, error: failure.message };
}

export function applyPluginExtensionStates(
    state: TuiExtensionsListState,
    plugins: readonly PluginListEntry[],
): TuiExtensionsListState {
    const byName = new Map(plugins.map(({ record }) => [record.name, record]));
    return { ...state, rows: state.rows.map((row) => {
        const plugin = row.source?.startsWith("Plugin ") ? byName.get(row.source.slice(7)) : undefined;
        if (plugin === undefined) return row;
        return { ...row, settingsCommands: [],
            ...(row.error !== undefined ? {} : { status: plugin.enabled ? "enabled" as const : "disabled" as const }) };
    }) };
}

function withSettingsCommands(rt: TuiRuntime, state: TuiExtensionsListState): TuiExtensionsListState {
    const commands = rt.clientExtensionRegistry?.commands() ?? [];
    const pluginState = applyPluginExtensionStates(state, listPlugins().plugins);
    return { ...pluginState, rows: pluginState.rows.map((row) => ({ ...row,
        settingsCommands: row.source?.startsWith("Plugin ") !== true && row.loaded ? commands
            .filter((command) => command.source === row.id && command.palette?.group === "Settings" && (command.isAvailable?.() ?? true))
            .map((command) => ({ name: command.name, label: command.palette!.label })) : [],
    })) };
}

function runExtensionSettings(rt: TuiRuntime, command: string): void {
    const previous = rt.extensionsList;
    if (!previous || rt.extensionCommandPending || !rt.clientExtensionRegistry) return;
    rt.extensionsList = undefined;
    const draft = activeComposerContext(rt);
    draft.extensionCommandPending = true;
    renderState(rt);
    void rt.clientExtensionRegistry.invokeCommand(command, "", rt.client.workspace ?? process.cwd())
        .catch((error) => {
            if (!rt.shuttingDown) rt.state = appendTuiError(rt.state, error instanceof Error ? error.message : "Extension settings failed.");
        }).finally(() => {
            draft.extensionCommandPending = false;
            if (rt.shuttingDown) return;
            const selected = previous.rows[previous.selectedIndex];
            rt.extensionsList = { ...loadExtensionsList(rt, selected?.id), screen: "detail" };
            renderState(rt);
            focusActiveSurface(rt);
        });
}

function loadedExtensionIds(rt: TuiRuntime): ReadonlySet<string> {
    return new Set(rt.clientExtensionHost.current()?.loadedExtensionIds() ?? []);
}

function selectedIndexOf(
    state: TuiExtensionsListState,
    selected: TuiExtensionListRow,
): number {
    const index = state.rows.findIndex((row) => row.id === selected.id);
    return index === -1 ? state.selectedIndex : index;
}
