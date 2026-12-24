import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { CheckIcon, MoreIcon, PlusIcon, WarningIcon } from "../components/Icons.tsx";
import { requestNewChatPrefill } from "../composer/newChatPrefill.ts";
import { folderChoices } from "../customize/catalog.ts";
import { useDesktopExtensions } from "../customize/useDesktopExtensions.ts";
import { useFolderCustomizations } from "../customize/useFolderCustomizations.ts";
import { showToast } from "../overlays/toasts.ts";
import { AddMenu, InstallButton } from "../plugins/AddMenu.tsx";
import { catalogListing, pluginListings, type PluginListing } from "../plugins/catalog.ts";
import { usePluginsChanged } from "../plugins/changes.ts";
import { ExtensionPreview } from "../plugins/ExtensionPreview.tsx";
import { useInstallStates } from "../plugins/installState.ts";
import { ItemIcon } from "../plugins/ItemIcon.tsx";
import { rowMenu } from "../plugins/itemMenu.ts";
import { pluginItems, pluginName, pluginOff, type PluginItem } from "../plugins/items.ts";
import { MenuButton } from "../plugins/MenuButton.tsx";
import { useDownForOwnReconnect } from "../plugins/ownReconnect.ts";
import { PageHeader } from "../plugins/PageHeader.tsx";
import { PageSections } from "../plugins/PageSections.tsx";
import { PageTabs } from "../plugins/PageTabs.tsx";
import { PluginInstallDialogs } from "../plugins/PluginInstallDialogs.tsx";
import { PluginRow } from "../plugins/PluginRow.tsx";
import { PluginSheet } from "../plugins/PluginSheet.tsx";
import { PluginSheetSignIn } from "../plugins/PluginSheetSignIn.tsx";
import { useToastReports } from "../plugins/report.ts";
import { RowSignIn } from "../plugins/RowSignIn.tsx";
import {
    noMatchLine,
    pluginsTabSections,
    skillsTabSections,
    type PluginsTab,
    type SectionId,
    type SectionRow,
} from "../plugins/sections.ts";
import { useChosenFolder } from "../plugins/useChosenFolder.ts";
import { useExtensionFailures } from "../plugins/useExtensionFailures.ts";
import { useInstallChooser } from "../plugins/useInstallChooser.ts";
import { useItemChanges } from "../plugins/useItemChanges.tsx";
import { useNewRow } from "../plugins/useNewRow.ts";
import { usePluginInstall } from "../plugins/usePluginInstall.ts";
import { usePluginsNeedingSignIn } from "../plugins/usePluginsNeedingSignIn.ts";
import { skillWarningText } from "../plugins/skillWarnings.ts";
import { signInPlugin } from "../plugins/usePluginSignIn.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { folderName } from "../protocol/sessionGroups.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { EmptyState } from "./Page.tsx";
import { useRouter } from "./router.tsx";

const NO_IDS: readonly string[] = [];

interface Place {
    readonly tab: PluginsTab;
    readonly query: string;
    readonly opened: ReadonlySet<SectionId>;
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
    const bridge = desktopBridge();
    if (bridge === undefined) return <WebPluginsPage />;
    return <DesktopPluginsPage bridge={bridge} visible={visible} />;
}

function WebPluginsPage() {
    return (
        <PageColumn>
            <PageHeader />
            <EmptyState title="Plugins and skills">
                <span>
                    These are managed in the desktop app. To install an extension here, run{" "}
                    <span className="customize-code">{"/extension install <path>"}</span> in the terminal.
                </span>
            </EmptyState>
        </PageColumn>
    );
}

function PageColumn({ children }: { readonly children: ReactNode }) {
    return (
        <div className="page-scroll">
            <div className="page plugins-frame">
                <div className="page-inner plugins-page">{children}</div>
            </div>
        </div>
    );
}

function DesktopPluginsPage({ bridge, visible }: { readonly bridge: DesktopBridge; readonly visible: boolean }) {
    const { connection } = useViewEnvironment();
    const { navigate } = useRouter();
    const attached = connection.phase === "attached";
    const reconnecting = useDownForOwnReconnect(connection.phase);
    const folders = folderChoices(connection.sessionRows ?? []);
    const [folder, pickFolder] = useChosenFolder(folders);

    const [returning] = useState(takeReturnPlace);
    const [tab, setTab] = useState<PluginsTab>(returning?.tab ?? "plugins");
    const [query, setQuery] = useState(returning?.query ?? "");
    const [opened, setOpened] = useState<ReadonlySet<SectionId>>(returning?.opened ?? new Set());
    const [picked, setPicked] = useState<string | undefined>(undefined);
    const [newKey, setNewKey] = useState<string | undefined>(undefined);

    const [reload, setReload] = useState(0);
    const reading = useFolderCustomizations(bridge, folder, attached, reload);
    const failures = useExtensionFailures(bridge, attached, reload);
    const extensions = useDesktopExtensions(bridge);
    const { begin, changed } = useToastReports();
    const install = usePluginInstall(bridge, begin, changed);
    const chooser = useInstallChooser(bridge, { plugin: install, extension: extensions });
    const needingSignIn = usePluginsNeedingSignIn(bridge, visible && tab === "plugins");

    const items = useMemo(() => {
        if (reading.phase !== "ready") return [];
        return pluginItems(
            reading.reading,
            failures.phase === "ok" ? failures.failures : [],
            extensions.list.phase === "ready" ? extensions.list.extensions : [],
        );
    }, [reading, failures, extensions.list]);
    const listings = useMemo(() => pluginListings(), []);
    // Only the installed plugins that are also in the catalog have an install record to read.
    const installedCatalogIds = useMemo(
        () => listings.map(({ id }) => id).filter((id) => items.some((item) => item.kind === "plugins" && item.name === id)),
        [listings, items],
    );
    const installStates = useInstallStates(bridge, tab === "plugins" ? installedCatalogIds : NO_IDS);

    const readFilesAgain = useCallback(() => setReload((current) => current + 1), []);
    usePluginsChanged(readFilesAgain);
    const readAgain = (): void => {
        readFilesAgain();
        installStates.reread();
        extensions.refresh();
    };

    // The catalog page installs extensions without this page knowing, so the list is read again when shown.
    const refreshExtensions = extensions.refresh;
    useEffect(() => {
        // The host can move an extension into a plugin while it starts.
        if (visible && attached && tab === "plugins") refreshExtensions();
    }, [visible, attached, tab, refreshExtensions]);

    useEffect(() => {
        if (extensions.report !== undefined) showToast(extensions.report.message, extensions.report.ok ? "success" : "danger", extensions.report.about);
    }, [extensions.report]);

    // A package waiting to be confirmed is shown on the Plugins tab, whichever tab asked for it.
    const installing = install.sheet !== undefined || extensions.preview !== undefined;
    useEffect(() => {
        if (!installing) return;
        setTab("plugins");
        setQuery("");
    }, [installing]);

    const settled = reading.phase === "ready" && failures.phase !== "loading" && extensions.list.phase !== "loading";
    useNewRow(items, settled, useCallback((key: string) => {
        setNewKey(key);
        setOpened((current) => new Set(current).add("yours"));
    }, []));

    function listingFor(item: PluginItem): PluginListing | undefined {
        if (item.kind !== "plugins" || installStates.stateOf(item.name).phase !== "installed") return undefined;
        return catalogListing(item.name);
    }

    const { changesFor, confirmation } = useItemChanges({
        bridge,
        extensions,
        shownName: (item) => listingFor(item)?.name,
        beginReport: begin,
        changed,
        onRemoving: () => setPicked(undefined),
    });

    function openListing(listing: PluginListing): void {
        returnPlace = { tab, query, opened };
        navigate({ kind: "plugin", id: listing.id });
    }

    function openItem(item: PluginItem): void {
        const listing = listingFor(item);
        if (listing === undefined) setPicked(item.key);
        else openListing(listing);
    }

    function newChat(prefill: string): void {
        requestNewChatPrefill(prefill);
        setPicked(undefined);
        navigate({ kind: "home", ...(folder === undefined ? {} : { folder }) });
    }

    async function openSkillsFolder(): Promise<void> {
        const open = await bridge.openSkillsFolder("folder", folder).catch(() => false);
        if (!open) showToast("The skills folder could not be opened.", "danger");
    }

    function pickTab(next: PluginsTab): void {
        setTab(next);
        setQuery("");
        setOpened(new Set());
    }

    function toggleSection(id: SectionId): void {
        const next = new Set(opened);
        if (!next.delete(id)) next.add(id);
        setOpened(next);
    }

    function renderRow(row: SectionRow) {
        if (row.type === "listing") return renderListingRow(row.listing);
        const { item } = row;
        const off = pluginOff(item);
        const menu = rowMenu(item, { bridge, changes: changesFor(item), onTry: (skill) => newChat(`/${skill.name}`) });
        const needsSignIn = item.kind === "plugins" && !off && needingSignIn.includes(item.name);
        return (
            <PluginRow
                key={row.key}
                id={item.name}
                name={row.name}
                description={row.description}
                kind={item.kind}
                off={off}
                reveal={row.key === newKey}
                onOpen={() => openItem(item)}
            >
                {needsSignIn ? (
                    <RowSignIn
                        name={row.name}
                        onSignIn={() => { void signInPlugin(bridge, { id: item.name, name: row.name }, begin, changed); }}
                    />
                ) : null}
                {off ? <span className="plugin-row-off">Off</span> : null}
                <span className="plugin-row-end">
                    {item.kind === "skills" && !off ? <span className="plugin-row-on" title="On"><CheckIcon /></span> : null}
                    {menu.entries.length === 0 ? null : (
                        <MenuButton
                            className="plugin-row-more"
                            align="end"
                            aria-label={`More for ${row.name}`}
                            entries={menu.entries}
                            onRun={menu.run}
                        >
                            <MoreIcon />
                        </MenuButton>
                    )}
                </span>
            </PluginRow>
        );
    }

    function renderListingRow(listing: PluginListing) {
        return (
            <PluginRow
                key={listing.id}
                id={listing.id}
                name={listing.name}
                description={listing.tagline}
                kind="listing"
                onOpen={() => openListing(listing)}
            >
                <span className="plugin-row-end">
                    <button
                        type="button"
                        className="plugin-row-add"
                        aria-label={`Add ${listing.name}`}
                        disabled={install.busy}
                        onClick={() => install.open(listing)}
                    >
                        <PlusIcon />
                    </button>
                </span>
            </PluginRow>
        );
    }

    function body() {
        // The list already read stays up while a change this window made restarts the host.
        if (!attached && !(reconnecting && reading.phase === "ready")) {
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
                    <button type="button" className="ghost-btn" onClick={readAgain}>Retry</button>
                </>
            );
        }
        if (reading.phase !== "ready") return <p className="customize-note">Reading…</p>;
        const sections = tab === "plugins"
            ? pluginsTabSections(items, listings, query, opened)
            : skillsTabSections(items, folder, reading.reading.folderMissing === true, query, opened);
        const noMatch = noMatchLine(query, sections);
        const nothingInstalled = tab === "plugins" && sections.length === 0 && noMatch === undefined
            && extensions.list.phase !== "loading";
        return (
            <>
                {tab === "skills" && query.trim() === "" ? reading.reading.skillWarnings?.map((warning, index) => (
                    <p key={`${index}:${warning}`} className="customize-note plugins-warning"><WarningIcon />{skillWarningText(warning)}</p>
                )) : null}
                {failures.phase === "failed" ? (
                    <p className="customize-note">Extension failures could not be read: {failures.reason}</p>
                ) : null}
                {extensions.list.phase === "failed" ? (
                    <p className="customize-note">The extension list could not be read: {extensions.list.reason}</p>
                ) : null}
                {tab === "plugins" ? <ExtensionPreview extensions={extensions} /> : null}
                {noMatch === undefined ? null : <p className="plugin-no-match" data-plugin-no-match>{noMatch}</p>}
                {nothingInstalled ? (
                    <div className="plugins-empty">
                        <ItemIcon name="mcp" size="sheet" />
                        <p>No plugins yet</p>
                        <p>Plugins connect Vera to other apps and add new features.</p>
                        <InstallButton platform={bridge.platform} busy={install.busy} onInstall={chooser.choose} />
                    </div>
                ) : null}
                <PageSections
                    sections={sections}
                    opened={opened}
                    onToggle={toggleSection}
                    folder={folder === undefined ? undefined : {
                        folder,
                        folders,
                        missing: reading.reading.folderMissing === true,
                        onPick: (next) => {
                            pickFolder(next);
                            setOpened(new Set());
                        },
                        onOpenSkills: () => { void openSkillsFolder(); },
                    }}
                    renderRow={renderRow}
                />
            </>
        );
    }

    const pickedItem = items.find((item) => item.key === picked);
    const pickedChanges = pickedItem === undefined ? undefined : changesFor(pickedItem);

    return (
        <PageColumn>
            <PageHeader
                search={{ label: `Search ${tab}`, query, onQuery: setQuery }}
                onReload={() => {
                    readAgain();
                    showToast("Reloaded");
                }}
            >
                <AddMenu
                    platform={bridge.platform}
                    busy={install.busy || extensions.busy}
                    onInstall={chooser.choose}
                    onCreateSkill={() => newChat("/create-skill")}
                />
            </PageHeader>
            <PageTabs tab={tab} onPick={pickTab} />
            <div role="tabpanel">{body()}</div>
            <PluginInstallDialogs install={install} />
            {pickedItem === undefined ? null : (
                <PluginSheet
                    key={pickedItem.key}
                    item={pickedItem}
                    folderLabel={folder === undefined ? undefined : folderName(folder)}
                    // Turning off closes the sheet first, so the outcome is in view.
                    installed={pickedChanges === undefined ? undefined : {
                        off: pickedChanges.off,
                        onToggle: () => { setPicked(undefined); pickedChanges.onToggle(); },
                        onRemove: pickedChanges.onRemove,
                    }}
                    signIn={pickedItem.kind === "plugins"
                        ? <PluginSheetSignIn plugin={pickedItem.name} bridge={bridge} beginReport={begin} changed={changed} />
                        : undefined}
                    onClose={() => setPicked(undefined)}
                    onTryNow={(item) => newChat(`/${item.name}`)}
                />
            )}
            {/* After the sheet, so that the question is drawn over it. */}
            {confirmation}
        </PageColumn>
    );
}
