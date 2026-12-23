import { useEffect, useMemo, useRef, useState } from "react";

import {
    BlocksIcon,
    ChevronDownIcon,
    MoreIcon,
    PlusIcon,
    SearchIcon,
    XIcon,
} from "../components/Icons.tsx";
import type { MenuEntry } from "../commands/menus.ts";
import { useFolderCustomizations } from "../customize/useFolderCustomizations.ts";
import { ContextMenu } from "../workbench/ContextMenu.tsx";
import { PluginInstallPreview, PluginInstallRefusal, pluginRestartNotes } from "../plugins/PluginInstallPreview.tsx";
import { pluginItems, type PluginItem } from "../plugins/items.ts";
import {
    catalogListing,
    listingNeedsSignIn,
    PLUGIN_LISTINGS,
} from "../plugins/catalog.ts";
import type {
    DesktopBridge,
    PluginCatalogId,
    PluginInstallPreviewResult,
    PluginRecordState,
} from "../protocol/bridge.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { useRouter } from "./router.tsx";

type Preview = Extract<PluginInstallPreviewResult, { ok: true }>;
type Report = { readonly ok: boolean; readonly message: string };
type MenuPoint = { readonly x: number; readonly y: number };
type CatalogRecords = Readonly<Partial<Record<PluginCatalogId, PluginRecordState | null>>>;

interface CatalogRow {
    readonly key: string;
    readonly catalogId?: PluginCatalogId;
    readonly name: string;
    readonly description: string;
    readonly meta: string;
    readonly installed: boolean;
    readonly enabled: boolean;
    readonly path?: string;
    readonly item?: PluginItem;
}

function desktopBridge(): DesktopBridge | undefined {
    return typeof window === "undefined" ? undefined : window.veraDesktop;
}

function installName(row: CatalogRow): string {
    return row.catalogId ?? row.name;
}

function matches(row: CatalogRow, query: string): boolean {
    const wanted = query.trim().toLowerCase();
    if (wanted.length === 0) return true;
    return [row.name, row.description, row.meta].some((value) => value.toLowerCase().includes(wanted));
}

// The detail page replaces this one, so the search is kept here until the person changes it.
let rememberedQuery = "";

function addEntries(): readonly MenuEntry[] {
    return [
        ...PLUGIN_LISTINGS.map((listing) => ({
            kind: "item" as const,
            label: `Add ${listing.name} plugin`,
            command: `catalog:${listing.id}`,
        })),
        { kind: "item" as const, label: "Install from folder", command: "folder" },
    ];
}

export function PluginsPage() {
    const { connection } = useViewEnvironment();
    const { navigate, route } = useRouter();
    const bridge = desktopBridge();
    const attached = connection.phase === "attached";

    const [query, setQuery] = useState(rememberedQuery);
    const [reload, setReload] = useState(0);
    const [preview, setPreview] = useState<Preview | undefined>(undefined);
    const [refusal, setRefusal] = useState<string | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    const [report, setReport] = useState<Report | undefined>(undefined);
    const [addMenu, setAddMenu] = useState<MenuPoint | undefined>(undefined);
    const [rowMenu, setRowMenu] = useState<{ readonly row: CatalogRow; readonly point: MenuPoint } | undefined>(undefined);
    const [catalogRecords, setCatalogRecords] = useState<CatalogRecords>({});
    const previousKind = useRef<string | undefined>(undefined);

    useEffect(() => {
        rememberedQuery = query;
    }, [query]);

    // The tab stays mounted while its plugin page is open, so the installed state is read again on return.
    useEffect(() => {
        if (route.kind === "customize" && previousKind.current !== undefined && previousKind.current !== route.kind) {
            setReload((current) => current + 1);
        }
        previousKind.current = route.kind;
    }, [route.kind]);

    const reading = useFolderCustomizations(bridge, undefined, attached, reload);
    const installed = useMemo(
        () => reading.phase === "ready" ? pluginItems(reading.reading, [], []).filter((item) => item.kind === "plugins") : [],
        [reading],
    );

    useEffect(() => {
        if (bridge === undefined) {
            setCatalogRecords({});
            return undefined;
        }
        let live = true;
        void Promise.all(PLUGIN_LISTINGS.map(async (listing) => ({
            id: listing.id,
            record: await bridge.readPluginState(listing.id).then(
                (result) => result.ok ? result.record : null,
                () => null,
            ),
        }))).then((entries) => {
            if (!live) return;
            const next: Partial<Record<PluginCatalogId, PluginRecordState | null>> = {};
            for (const entry of entries) next[entry.id] = entry.record;
            setCatalogRecords(next);
        }, () => {
            if (live) setCatalogRecords({});
        });
        return () => {
            live = false;
        };
    }, [bridge, reload]);

    const searching = query.trim().length > 0;
    const rows = useMemo(() => {
        const catalogRows: CatalogRow[] = PLUGIN_LISTINGS.map((listing) => {
            const record = catalogRecords[listing.id];
            return {
                key: `catalog:${listing.id}`,
                catalogId: listing.id,
                name: listing.name,
                description: listing.description,
                meta: `${listing.publisher} • ${listing.tagline}`,
                installed: record !== null && record !== undefined,
                enabled: record?.enabled ?? false,
            };
        });
        const others = installed
            .filter((item) => catalogListing(item.name) === undefined)
            .map((item): CatalogRow => ({
                key: `installed:${item.key}`,
                name: item.name,
                description: item.description.length === 0 ? "An installed plugin." : item.description,
                meta: `Vera • ${item.description.length === 0 ? "Installed plugin" : item.description}`,
                installed: true,
                enabled: !(item.source?.status === "disabled"),
                ...(item.source?.path === undefined ? {} : { path: item.source.path }),
                item,
            }));
        return [...catalogRows, ...others];
    }, [installed, catalogRecords]);
    const visible = rows.filter((row) => matches(row, query));

    async function openPreview(source?: PluginCatalogId): Promise<void> {
        if (bridge === undefined || busy) return;
        setBusy(true);
        setReport(undefined);
        setRefusal(undefined);
        try {
            const result = await bridge.previewPluginInstall(source);
            if (result.ok) setPreview(result);
            else if ("reason" in result) setRefusal(result.reason);
        } catch {
            setRefusal("Vera could not read that plugin folder.");
        } finally {
            setBusy(false);
        }
    }

    async function install(): Promise<void> {
        if (bridge === undefined || preview === undefined || busy) return;
        setBusy(true);
        try {
            const result = await bridge.installPlugin(preview.token);
            setPreview(undefined);
            if (result.ok) {
                const installedPreview = result.result.preview;
                const listing = catalogListing(installedPreview.name);
                const signIn = listing !== undefined && listingNeedsSignIn(listing);
                const notes = pluginRestartNotes(installedPreview, { signIn });
                setReport({ ok: true, message: [`Installed ${installedPreview.name}.`, ...notes].join(" ") });
                if (listing !== undefined) {
                    const id = listing.id;
                    setCatalogRecords((current) => ({
                        ...current,
                        [id]: { name: installedPreview.name, version: installedPreview.version, enabled: true },
                    }));
                }
                if (installedPreview.needs_host_restart && !signIn) {
                    const reconnected = await bridge.reconnectWhenIdle();
                    if (!reconnected.ok) {
                        setReport({ ok: false, message: `Installed ${installedPreview.name}, but Vera could not reconnect (${reconnected.reason}). Use Reconnect host (Ctrl+P).` });
                    }
                }
                setReload((current) => current + 1);
            } else {
                setReport({ ok: false, message: result.reason });
            }
        } catch {
            setPreview(undefined);
            setReport({ ok: false, message: "Vera could not install that plugin." });
        } finally {
            setBusy(false);
        }
    }

    async function change(row: CatalogRow, command: string): Promise<void> {
        if (bridge === undefined) return;
        if (command === "toggle") {
            const result = await bridge.setPluginEnabled(installName(row), !row.enabled);
            if (!result.ok) {
                setReport({ ok: false, message: result.reason });
                return;
            }
            if (row.catalogId !== undefined) {
                setCatalogRecords((current) => {
                    const previous = current[row.catalogId!];
                    return previous === null || previous === undefined
                        ? current
                        : { ...current, [row.catalogId!]: { ...previous, enabled: result.enabled ?? !row.enabled } };
                });
            }
            setReload((current) => current + 1);
            const reconnected = await bridge.reconnectWhenIdle();
            setReport(reconnected.ok
                ? { ok: true, message: result.message.replace(/ Restart the host.*$/, ". Vera reconnected to apply it.") }
                : { ok: false, message: `${result.message} Vera could not reconnect (${reconnected.reason}). Use Reconnect host (Ctrl+P).` });
            return;
        }
        if (command === "remove") {
            const result = await bridge.removePlugin(installName(row));
            if (!result.ok) {
                setReport({ ok: false, message: result.reason });
                return;
            }
            if (row.catalogId !== undefined) {
                setCatalogRecords((current) => ({ ...current, [row.catalogId!]: null }));
            }
            setReload((current) => current + 1);
            const reconnected = await bridge.reconnectWhenIdle({ force: true });
            setReport(reconnected.ok
                ? { ok: true, message: result.message.replace(/ Restart the host.*$/, ". Vera reconnected.") }
                : { ok: false, message: `${result.message} Vera could not reconnect (${reconnected.reason}). Use Reconnect host (Ctrl+P).` });
            return;
        }
        if (command === "reveal" && row.path !== undefined) {
            await bridge.revealFolder(row.path);
            return;
        }
        if (row.item !== undefined && row.path !== undefined) {
            await bridge.revealFolder(row.path);
        }
    }

    function rowEntries(row: CatalogRow): readonly MenuEntry[] {
        return [
            { kind: "item", label: row.enabled ? "Turn off" : "Turn on", command: "toggle" },
            { kind: "item", label: "Remove", command: "remove" },
            ...(row.path === undefined ? [] : [
                { kind: "separator" as const },
                { kind: "item" as const, label: "Open folder", command: "reveal" },
            ]),
        ];
    }

    const previewListing = preview === undefined ? undefined : catalogListing(preview.preview.name);

    return (
        <div className="page-scroll">
            <div className="page">
                <div className="page-inner catalog-page" data-wide="true">
                    <header className="catalog-head">
                        <h1 className="catalog-title">Plugins</h1>
                        <p className="catalog-lede">Connect plugins to let Vera work across your tools.</p>
                    </header>

                    <div className="catalog-toolbar">
                        <label className="catalog-search">
                            <SearchIcon />
                            <input
                                type="search"
                                aria-label="Search plugins"
                                placeholder="Search plugins"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                            />
                            {searching ? (
                                <button
                                    type="button"
                                    className="catalog-clear"
                                    aria-label="Clear search"
                                    data-plugin-search-clear
                                    onClick={() => setQuery("")}
                                >
                                    <XIcon />
                                </button>
                            ) : null}
                        </label>
                        <button
                            type="button"
                            className="catalog-add"
                            aria-haspopup="menu"
                            aria-expanded={addMenu !== undefined}
                            data-plugin-add
                            onClick={(event) => {
                                const box = event.currentTarget.getBoundingClientRect();
                                setAddMenu({ x: box.right - 8, y: box.bottom + 4 });
                            }}
                        >
                            <PlusIcon />
                            Add
                            <ChevronDownIcon />
                        </button>
                    </div>

                    {report === undefined ? null : (
                        <p className="catalog-note" role="status" data-tone={report.ok ? undefined : "danger"}>{report.message}</p>
                    )}
                    {reading.phase === "failed" ? <p className="catalog-note" data-tone="danger">{reading.reason}</p> : null}

                    {visible.length === 0 ? (
                        <p className="catalog-no-match" data-plugin-no-match>No plugins match “{query.trim()}”.</p>
                    ) : (
                        <ul className="catalog-grid">
                            {visible.map((row) => (
                                <li key={row.key} className="catalog-row" data-name={row.name} data-installed={row.installed}>
                                    <button
                                        type="button"
                                        className="catalog-row-main"
                                        onClick={() => {
                                            if (row.catalogId !== undefined) navigate({ kind: "plugin", id: row.catalogId });
                                            else if (row.path !== undefined) void bridge?.revealFolder(row.path);
                                        }}
                                    >
                                        <span className="catalog-tile"><BlocksIcon /></span>
                                        <span className="catalog-row-body">
                                            <span className="catalog-row-name">
                                                {row.name}
                                                {row.installed && !row.enabled ? <span className="catalog-off">Off</span> : null}
                                            </span>
                                            <span className="catalog-row-desc">{searching ? row.meta : row.description}</span>
                                        </span>
                                    </button>
                                    {row.installed ? (
                                        <button
                                            type="button"
                                            className="catalog-row-action"
                                            aria-label={`More for ${row.name}`}
                                            aria-haspopup="menu"
                                            data-plugin-row-menu={row.name}
                                            onClick={(event) => {
                                                const box = event.currentTarget.getBoundingClientRect();
                                                setRowMenu({ row, point: { x: box.right - 8, y: box.bottom + 6 } });
                                            }}
                                        >
                                            <MoreIcon />
                                        </button>
                                    ) : (
                                        <button
                                            type="button"
                                            className="catalog-row-action catalog-row-plus"
                                            aria-label={`Install ${row.name}`}
                                            data-plugin-row-install={row.catalogId ?? row.name}
                                            disabled={busy || bridge === undefined}
                                            onClick={() => { void openPreview(row.catalogId); }}
                                        >
                                            <PlusIcon />
                                        </button>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}

                    {addMenu === undefined ? null : (
                        <ContextMenu
                            entries={addEntries()}
                            x={addMenu.x}
                            y={addMenu.y}
                            align="end"
                            onRun={(command) => {
                                setAddMenu(undefined);
                                if (command.startsWith("catalog:")) void openPreview(command.slice("catalog:".length) as PluginCatalogId);
                                else void openPreview();
                            }}
                            onClose={() => setAddMenu(undefined)}
                        />
                    )}
                    {rowMenu === undefined ? null : (
                        <ContextMenu
                            entries={rowEntries(rowMenu.row)}
                            x={rowMenu.point.x}
                            y={rowMenu.point.y}
                            align="end"
                            onRun={(command) => {
                                const row = rowMenu.row;
                                setRowMenu(undefined);
                                void change(row, command);
                            }}
                            onClose={() => setRowMenu(undefined)}
                        />
                    )}
                    {refusal === undefined ? null : <PluginInstallRefusal reason={refusal} onClose={() => setRefusal(undefined)} />}
                    {preview === undefined ? null : (
                        <PluginInstallPreview
                            preview={preview.preview}
                            signIn={previewListing !== undefined && listingNeedsSignIn(previewListing)}
                            busy={busy}
                            onCancel={() => setPreview(undefined)}
                            onInstall={() => { void install(); }}
                        />
                    )}
                </div>
            </div>
        </div>
    );
}
