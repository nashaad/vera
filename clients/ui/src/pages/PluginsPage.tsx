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
import { SLACK_CATALOG_ID, SLACK_LISTING } from "../plugins/slack.ts";
import type { DesktopBridge, PluginInstallPreviewResult, PluginRecordState } from "../protocol/bridge.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { useRouter } from "./router.tsx";

type Preview = Extract<PluginInstallPreviewResult, { ok: true }>;
type Report = { readonly ok: boolean; readonly message: string };
type MenuPoint = { readonly x: number; readonly y: number };

interface CatalogRow {
    readonly key: string;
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
    return row.key === "catalog:slack" ? SLACK_LISTING.id : row.name;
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
        { kind: "item", label: "Add Slack plugin", command: "slack" },
        { kind: "item", label: "Install from folder", command: "folder" },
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
    const [slackRecord, setSlackRecord] = useState<PluginRecordState | null | undefined>(undefined);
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
            setSlackRecord(null);
            return undefined;
        }
        let live = true;
        bridge.readPluginState("slack").then(
            (result) => {
                if (live) setSlackRecord(result.ok ? result.record : null);
            },
            () => {
                if (live) setSlackRecord(null);
            },
        );
        return () => {
            live = false;
        };
    }, [bridge, reload]);

    const searching = query.trim().length > 0;
    const rows = useMemo(() => {
        const slack: CatalogRow = {
            key: "catalog:slack",
            name: SLACK_LISTING.name,
            description: SLACK_LISTING.description,
            meta: `${SLACK_LISTING.publisher} • ${SLACK_LISTING.tagline}`,
            installed: slackRecord !== null && slackRecord !== undefined,
            enabled: slackRecord?.enabled ?? false,
        };
        const others = installed
            .filter((item) => item.name !== "slack")
            .map((item): CatalogRow => ({
                key: `catalog:${item.key}`,
                name: item.name,
                description: item.description.length === 0 ? "An installed plugin." : item.description,
                meta: `Vera • ${item.description.length === 0 ? "Installed plugin" : item.description}`,
                installed: true,
                enabled: !(item.source?.status === "disabled"),
                ...(item.source?.path === undefined ? {} : { path: item.source.path }),
                item,
            }));
        return [slack, ...others];
    }, [installed, slackRecord]);
    const visible = rows.filter((row) => matches(row, query));

    async function openPreview(source?: "slack"): Promise<void> {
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
                const notes = pluginRestartNotes(result.result.preview);
                setReport({ ok: true, message: [`Installed ${result.result.preview.name}.`, ...notes].join(" ") });
                if (result.result.preview.name === SLACK_LISTING.id) {
                    setSlackRecord({ name: result.result.preview.name, version: result.result.preview.version, enabled: true });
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
            setReport(result.ok ? { ok: true, message: result.message } : { ok: false, message: result.reason });
            if (result.ok) {
                if (row.key === "catalog:slack") setSlackRecord((current) => current === null || current === undefined ? current : { ...current, enabled: result.enabled ?? !row.enabled });
                setReload((current) => current + 1);
            }
            return;
        }
        if (command === "remove") {
            const result = await bridge.removePlugin(installName(row));
            setReport(result.ok ? { ok: true, message: result.message } : { ok: false, message: result.reason });
            if (result.ok) {
                if (row.key === "catalog:slack") setSlackRecord(null);
                setReload((current) => current + 1);
            }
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
                                            if (row.key === "catalog:slack") navigate({ kind: "plugin", id: "slack" });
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
                                            data-plugin-row-install={row.key === "catalog:slack" ? "slack" : row.name}
                                            disabled={busy || bridge === undefined}
                                            onClick={() => { void openPreview(row.key === "catalog:slack" ? SLACK_CATALOG_ID : undefined); }}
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
                                if (command === "slack") void openPreview(SLACK_CATALOG_ID);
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
