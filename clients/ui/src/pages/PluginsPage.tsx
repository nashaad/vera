import { useCallback, useEffect, useMemo, useState } from "react";

import { RefreshIcon, SearchIcon, WarningIcon } from "../components/Icons.tsx";
import { requestNewChatPrefill } from "../composer/newChatPrefill.ts";
import {
    folderChoices,
    KIND_LABELS,
    latchedFolder,
    type CustomizeKind,
} from "../customize/catalog.ts";
import { DiscoverThemes } from "../customize/DiscoverThemes.tsx";
import { useDesktopExtensions } from "../customize/useDesktopExtensions.ts";
import { useFolderCustomizations } from "../customize/useFolderCustomizations.ts";
import { AddMenu } from "../plugins/AddMenu.tsx";
import { catalogListing, pluginListings, type PluginListing } from "../plugins/catalog.ts";
import { usePluginsChanged } from "../plugins/changes.ts";
import { DiscoverPlugins } from "../plugins/DiscoverPlugins.tsx";
import { ExtensionPreview } from "../plugins/ExtensionPreview.tsx";
import { removeInstalledPlugin, turnPlugin } from "../plugins/installedActions.ts";
import { useInstallStates } from "../plugins/installState.ts";
import {
    pluginItems,
    pluginNoMatch,
    pluginOff,
    pluginSections,
    type PluginItem,
    type PluginScope,
} from "../plugins/items.ts";
import { PluginInstallDialogs } from "../plugins/PluginInstallDialogs.tsx";
import { PluginMenu } from "../plugins/PluginMenu.tsx";
import { PluginSectionBlock } from "../plugins/PluginSections.tsx";
import { PluginSheet } from "../plugins/PluginSheet.tsx";
import { PluginSheetSignIn } from "../plugins/PluginSheetSignIn.tsx";
import { RemovePluginSheet } from "../plugins/RemovePluginSheet.tsx";
import { usePluginReport } from "../plugins/report.ts";
import { useExtensionFailures } from "../plugins/useExtensionFailures.ts";
import { usePluginInstall } from "../plugins/usePluginInstall.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { folderName } from "../protocol/sessionGroups.ts";
import { useActiveSession } from "../session/activeSession.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { EmptyState } from "./Page.tsx";
import { useRouter } from "./router.tsx";

type PluginsMode = "yours" | "discover";

const KIND_TABS: readonly CustomizeKind[] = ["plugins", "extensions", "skills"];
const NO_IDS: readonly string[] = [];

interface Place {
    readonly mode: PluginsMode;
    readonly kind: CustomizeKind;
    readonly query: string;
}

// The plugin page replaces this one, so the view being left is kept for the way back.
let returnPlace: Place | undefined;

function takeReturnPlace(): Place | undefined {
    const place = returnPlace;
    returnPlace = undefined;
    return place;
}

function desktopBridge(): DesktopBridge | undefined {
    return typeof window === "undefined" ? undefined : window.veraDesktop;
}

export function PluginsPage({ visible = true }: { readonly visible?: boolean }) {
    const { connection } = useViewEnvironment();
    const { navigate } = useRouter();
    const active = useActiveSession();
    const bridge = desktopBridge();
    const rows = connection.sessionRows ?? [];
    const folders = folderChoices(rows);

    // Starts at the folder on screen; otherwise the latest folder is kept until the user picks another.
    const [chosen, setChosen] = useState<string | undefined>(() => (active === undefined || active.chat ? undefined : active.folder));
    const folder = latchedFolder(chosen, folders);
    useEffect(() => {
        if (chosen === undefined && folder !== undefined) setChosen(folder);
    }, [chosen, folder]);

    const [reload, setReload] = useState(0);
    const [returning] = useState(takeReturnPlace);
    const [kind, setKind] = useState<CustomizeKind>(returning?.kind ?? "skills");
    const [query, setQuery] = useState(returning?.query ?? "");
    const [builtinOpen, setBuiltinOpen] = useState(false);
    const [expanded, setExpanded] = useState<readonly PluginScope[]>([]);
    const [picked, setPicked] = useState<PluginItem | undefined>(undefined);
    const [rowMenu, setRowMenu] = useState<{ readonly item: PluginItem; readonly x: number; readonly y: number } | undefined>(undefined);
    const [mode, setMode] = useState<PluginsMode>(returning?.mode ?? "yours");
    const [removing, setRemoving] = useState<{ readonly id: string; readonly name: string } | undefined>(undefined);
    // The plugin status line shows on Discover and on the Plugins kind.
    const reportShown = visible && (mode === "discover" || kind === "plugins");
    const { report: pluginReport, begin: beginPluginReport, changed: pluginsChanged } = usePluginReport(reportShown);
    const [skillsReport, setSkillsReport] = useState<string | undefined>(undefined);
    const yours = mode === "yours";

    const attached = connection.phase === "attached";
    const reading = useFolderCustomizations(bridge, folder, attached, reload);
    const failures = useExtensionFailures(bridge, attached, reload);
    const extensions = useDesktopExtensions(bridge);
    const refreshExtensions = extensions.refresh;
    const folderLabel = folder === undefined ? undefined : folderName(folder);
    const home = connection.ready?.home;
    const searching = query.trim().length > 0;

    // Discover installs extensions outside this hook, so read the list again when the kind is opened.
    useEffect(() => {
        if (yours && kind === "extensions") refreshExtensions();
    }, [yours, kind, refreshExtensions]);

    const items = useMemo(() => {
        if (reading.phase !== "ready") return [];
        return pluginItems(
            reading.reading,
            failures.phase === "ok" ? failures.failures : [],
            extensions.list.phase === "ready" ? extensions.list.extensions : [],
        );
    }, [reading, failures, extensions.list]);
    // Install records are read only for what is on screen: all of Discover, or the catalog names among the installed plugins.
    const catalogIds = useMemo(() => pluginListings().map((listing) => listing.id), []);
    const installedCatalogIds = useMemo(
        () => catalogIds.filter((id) => items.some((item) => item.kind === "plugins" && item.name === id)),
        [catalogIds, items],
    );
    const installStates = useInstallStates(bridge, !yours ? catalogIds : kind === "plugins" ? installedCatalogIds : NO_IDS);
    const readFilesAgain = useCallback(() => setReload((current) => current + 1), []);
    usePluginsChanged(readFilesAgain);
    const refreshPlugins = (): void => {
        readFilesAgain();
        installStates.reread();
    };
    const install = usePluginInstall(bridge, beginPluginReport, pluginsChanged);
    const sections = useMemo(() => pluginSections(items, kind, query), [items, kind, query]);

    useEffect(() => {
        setExpanded([]);
    }, [kind, query, folder]);

    useEffect(() => {
        setBuiltinOpen(false);
    }, [kind, folder]);

    // The open sheet follows its row: a removed extension closes it, and a switch flip shows the new state.
    useEffect(() => {
        if (picked === undefined || items.length === 0) return;
        const current = items.find((item) => item.key === picked.key);
        if (current === undefined) setPicked(undefined);
        else if (current !== picked) setPicked(current);
    }, [items, picked]);

    function listingFor(item: PluginItem): PluginListing | undefined {
        if (item.kind !== "plugins" || installStates.stateOf(item.name).phase !== "installed") return undefined;
        return catalogListing(item.name);
    }

    function openListing(listing: PluginListing): void {
        returnPlace = { mode, kind, query };
        navigate({ kind: "plugin", id: listing.id });
    }

    function openItem(item: PluginItem): void {
        const listing = listingFor(item);
        if (listing === undefined) setPicked(item);
        else openListing(listing);
    }

    function installedMenu(item: PluginItem) {
        if (item.kind !== "plugins" || bridge === undefined) return undefined;
        const plugin = { id: item.name, name: listingFor(item)?.name ?? item.name };
        const off = pluginOff(item);
        return {
            off,
            onToggle: () => { void turnPlugin(bridge, plugin, off, beginPluginReport(), pluginsChanged); },
            onRemove: () => setRemoving(plugin),
        };
    }

    // The sheet closes first, so the outcome on the page is in view.
    function sheetActions(item: PluginItem) {
        const actions = installedMenu(item);
        if (actions === undefined) return undefined;
        return {
            off: actions.off,
            onToggle: () => { setPicked(undefined); actions.onToggle(); },
            onRemove: () => { setPicked(undefined); actions.onRemove(); },
        };
    }

    function sheetSignIn(item: PluginItem) {
        if (item.kind !== "plugins" || bridge === undefined) return undefined;
        return <PluginSheetSignIn plugin={item.name} bridge={bridge} beginReport={beginPluginReport} changed={pluginsChanged} />;
    }

    function confirmRemove(): void {
        if (bridge === undefined || removing === undefined) return;
        setRemoving(undefined);
        void removeInstalledPlugin(bridge, removing, beginPluginReport(), pluginsChanged);
    }

    function tryNow(item: PluginItem): void {
        requestNewChatPrefill(`/${item.name}`);
        setPicked(undefined);
        navigate({ kind: "home", ...(folder === undefined ? {} : { folder }) });
    }

    async function openSkills(scope: "home" | "folder"): Promise<void> {
        if (bridge === undefined) return;
        setSkillsReport(undefined);
        const opened = await bridge.openSkillsFolder(scope, scope === "folder" ? folder : undefined).catch(() => false);
        if (!opened) setSkillsReport("The skills folder could not be opened.");
    }

    function discoverBody() {
        const plugins = (
            <DiscoverPlugins
                states={installStates}
                installing={install.busy}
                onInstall={install.open}
                onOpen={openListing}
            />
        );
        if (bridge !== undefined) return <>{plugins}<DiscoverThemes bridge={bridge} /></>;
        return (
            <>
                {plugins}
                <EmptyState title="Themes and extensions">
                    <span>
                        The web client has no catalog for these. Install an extension from a folder with{" "}
                        <span className="customize-code">{"/extension install <path>"}</span> in the terminal, then open Yours to see it.
                    </span>
                    <span className="customize-empty-action">
                        <button type="button" className="ghost-btn" onClick={() => setMode("yours")}>
                            Open Yours
                        </button>
                    </span>
                </EmptyState>
            </>
        );
    }

    function listBody() {
        if (!attached) {
            return (
                <EmptyState title="Vera is not connected">
                    Plugins reads what a session in this folder loads. Connect to Vera to see it.
                </EmptyState>
            );
        }
        if (reading.phase === "failed") {
            return (
                <>
                    <p className="customize-note" data-tone="danger">{reading.reason}</p>
                    <button type="button" className="ghost-btn" onClick={refreshPlugins}>Retry</button>
                </>
            );
        }
        if (reading.phase !== "ready") return <p className="customize-note">Reading…</p>;
        return (
            <>
                {reading.reading.warnings.map((warning, index) => (
                    <p key={`${index}:${warning}`} className="customize-note plugins-warning"><WarningIcon />{warning}</p>
                ))}
                {failures.phase === "failed" ? (
                    <p className="customize-note">Extension failures could not be read: {failures.reason}</p>
                ) : null}
                {extensions.list.phase === "failed" ? (
                    <p className="customize-note">The extension list could not be read: {extensions.list.reason}</p>
                ) : null}
                {kind === "extensions" ? <ExtensionPreview extensions={extensions} /> : null}
                {kind === "extensions" && extensions.report !== undefined ? (
                    <p className="customize-note" role="status" data-tone={extensions.report.ok ? undefined : "danger"} data-desktop-extension-report={extensions.report.ok}>
                        {extensions.report.message}
                    </p>
                ) : null}
                {searching && sections.length === 0 ? (
                    <p className="plugin-no-match" data-plugin-no-match>{pluginNoMatch(kind, query)}</p>
                ) : null}
                {sections.map((section) => (
                    <PluginSectionBlock
                        key={section.scope}
                        section={section}
                        kind={kind}
                        folder={folder}
                        folderLabel={folderLabel}
                        folders={folders}
                        home={home}
                        open={section.scope !== "builtin" || searching || builtinOpen}
                        expanded={expanded.includes(section.scope)}
                        onToggle={() => setBuiltinOpen(!builtinOpen)}
                        onExpand={() => setExpanded([...expanded, section.scope])}
                        onPickFolder={setChosen}
                        listingFor={listingFor}
                        onOpen={openItem}
                        onMenu={(item, point) => setRowMenu({ item, ...point })}
                    />
                ))}
            </>
        );
    }

    return (
        <div className="page-scroll">
            <div className="page plugins-frame">
                <div className="page-inner plugins-page" data-wide="true">
                    <div className="plugins-heading">
                        <h1 className="page-title">Plugins</h1>
                        <p className="page-lede">{folderLabel === undefined ? "What Vera loads for a new chat." : `What Vera loads for ${folderLabel}.`}</p>
                    </div>
                    <div className="customize-seg plugins-mode" role="group" aria-label="Plugins view">
                        <button type="button" aria-pressed={yours} onClick={() => setMode("yours")}>Yours</button>
                        <button type="button" aria-pressed={!yours} onClick={() => setMode("discover")}>Discover</button>
                    </div>
            {yours ? (
                <div className="toolbar plugins-toolbar">
                    <label className="search-field plugins-search">
                        <SearchIcon />
                        <input
                            type="search"
                            aria-label={`Search ${KIND_LABELS[kind].plural.toLowerCase()}`}
                            placeholder={`Search ${KIND_LABELS[kind].plural.toLowerCase()}`}
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                    </label>
                    <div className="plugins-kinds" role="group" aria-label="Plugin kinds">
                        {KIND_TABS.map((candidate) => (
                            <button
                                key={candidate}
                                type="button"
                                aria-pressed={kind === candidate}
                                data-kind={candidate}
                                onClick={() => setKind(candidate)}
                            >
                                {KIND_LABELS[candidate].plural}
                            </button>
                        ))}
                    </div>
                    <button type="button" className="ghost-btn plugins-reload" aria-label="Reload" title="Reload" onClick={refreshPlugins}>
                        <RefreshIcon />
                    </button>
                    <AddMenu extensions={extensions} kind={kind} pluginBusy={install.busy || bridge === undefined} choosePlugin={() => install.open()}
                        bridge={bridge} home={home} folder={folder} createSkill={() => {
                            requestNewChatPrefill("/create-skill");
                            navigate({ kind: "home", ...(folder === undefined ? {} : { folder }) });
                        }} openSkills={(scope) => { void openSkills(scope); }} />
                </div>
            ) : null}
            {yours && kind === "skills" && skillsReport !== undefined ? (
                <p className="customize-note" role="status" data-tone="danger">{skillsReport}</p>
            ) : null}
            {(!yours || kind === "plugins") && pluginReport !== undefined ? (
                <p className="customize-note" role="status" data-tone={pluginReport.ok ? undefined : "danger"} data-plugin-install-report={pluginReport.ok}>
                    {pluginReport.message}
                </p>
            ) : null}
            {yours ? listBody() : discoverBody()}
                </div>
            </div>
            <PluginInstallDialogs install={install} />
            {removing === undefined ? null : (
                <RemovePluginSheet name={removing.name} onCancel={() => setRemoving(undefined)} onConfirm={confirmRemove} />
            )}
            {picked === undefined ? null : (
                <PluginSheet
                    key={picked.key}
                    item={picked}
                    folderLabel={folderLabel}
                    extensions={extensions}
                    installed={sheetActions(picked)}
                    signIn={sheetSignIn(picked)}
                    onClose={() => setPicked(undefined)}
                    onTryNow={tryNow}
                />
            )}
            {rowMenu === undefined ? null : (
                <PluginMenu
                    item={rowMenu.item}
                    x={rowMenu.x}
                    y={rowMenu.y}
                    onClose={() => setRowMenu(undefined)}
                    installed={installedMenu(rowMenu.item)}
                />
            )}
        </div>
    );
}
