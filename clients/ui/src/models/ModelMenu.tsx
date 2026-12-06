import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

import { catalogRefreshNotice } from "../../../shared/catalog-freshness.ts";
import type { ProviderStatus } from "../protocol/bridge.ts";
import { beginCatalogRefresh, endCatalogRefresh, refreshCatalogs, refreshTargets } from "./catalog-refresh.ts";

import { ChevronRightIcon } from "../components/Icons.tsx";
import { useDiscover } from "../pagepane/useDiscover.ts";
import { allModels, NUMBERED_ROWS, onShortlist, type ModelRef } from "./catalog.ts";
import type { ModelControls } from "./controls.ts";
import { buildMenuRows, allFavoritesUnavailable, moveFocus, numberKeySlot, pickOrder, providerLabel, rowTitle, shortlistSub, type MenuModelRow } from "./menuRows.ts";
import { ModelMenuRow } from "./ModelMenuRow.tsx";
import type { RecentModelLoader } from "./recent.ts";
import type { ModelEntry, ModelSettings } from "./settings.ts";

export interface ModelMenuProps {
    readonly controls: ModelControls;
    readonly settings: ModelSettings;
    readonly loadRecent: RecentModelLoader;
    readonly onClose: () => void;
    readonly onBrowse: () => void;
    readonly style?: CSSProperties;
    // The search the menu opens with.
    readonly initialQuery?: string;
}

export function ModelMenu({ controls, settings, loadRecent, onClose, onBrowse, style, initialQuery = "" }: ModelMenuProps) {
    const discover = useDiscover();
    const [query, setQuery] = useState(initialQuery);
    const [page, setPage] = useState(0);
    const [recent, setRecent] = useState<readonly ModelRef[]>([]);
    const [focus, setFocus] = useState<number | undefined>(undefined);
    const [reason, setReason] = useState<string | undefined>(undefined);
    const [providers, setProviders] = useState<readonly ProviderStatus[]>([]);
    const [refreshing, setRefreshing] = useState(false);
    const [refreshStatus, setRefreshStatus] = useState<string | undefined>();
    const refreshLock = useRef(false);
    useEffect(() => loadRecent((models) => {
        setRecent(models);
        setFocus(undefined);
    }), [loadRecent]);
    useEffect(() => {
        let live = true;
        void controls.catalogBridge.listProviders().then((result) => {
            if (!live) return;
            if (result.ok) {
                setProviders(result.providers);
                setFocus(undefined);
            } else setRefreshStatus(result.reason);
        }).catch(() => { if (live) setRefreshStatus("Could not list providers."); });
        return () => { live = false; };
    }, [controls.catalogBridge, settings.providers, settings.refreshableProviders]);
    const targets = refreshTargets(providers, settings.refreshableProviders);
    const notice = catalogRefreshNotice(settings.providers, settings.refreshableProviders);
    const refresh = async (): Promise<void> => {
        if (refreshLock.current || targets.length === 0 || !beginCatalogRefresh(controls.catalogBridge)) return;
        refreshLock.current = true;
        setRefreshing(true);
        const failures = await refreshCatalogs(controls.catalogBridge, targets, controls.workspace, controls.reloadCatalog, (name) => setRefreshStatus(`Refreshing ${name} models`));
        setRefreshStatus(failures.length === 0 ? "Models refreshed" : `Refresh finished. ${failures.join("; ")}`);
        refreshLock.current = false;
        endCatalogRefresh(controls.catalogBridge);
        setRefreshing(false);
    };
    const choice = controls.choice;
    const connectedProviders = new Set(providers.filter((provider) => provider.connected && provider.enabled).map((provider) => provider.id));
    const rows = buildMenuRows(settings, choice, query, { connectedProviders, recent, page });
    const order = pickOrder(rows);
    const focused = focus === undefined ? undefined : order[focus];

    const pick = (entry: ModelEntry): void => {
        controls.actions.pick({ provider: entry.provider, model: entry.model });
        onClose();
    };
    const pin = (entry: ModelEntry): void => {
        setReason(undefined);
        void controls.actions.shortlist({ provider: entry.provider, model: entry.model }, true).then(setReason);
    };
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        const slot = numberKeySlot(event.key, rows.searching);
        if (slot !== undefined) {
            event.preventDefault();
            const row = rows.shortlist[slot];
            if (row?.entry.available) pick(row.entry);
            return;
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setFocus(moveFocus(order.length, focus, event.key === "ArrowDown" ? 1 : -1));
            return;
        }
        if (event.key === "Enter" && event.target instanceof HTMLInputElement && focused !== undefined) {
            event.preventDefault();
            pick(focused.entry);
        }
    };
    const renderRow = (row: MenuModelRow, section: string, sub: string, hint?: number, canPin = false) => (
        <ModelMenuRow
            key={`${section}:${row.entry.provider}/${row.entry.model}`}
            entry={row.entry}
            sub={sub}
            title={rowTitle(settings, row.entry)}
            current={row.current}
            focused={focused === row}
            hint={hint}
            onPick={() => pick(row.entry)}
            onPin={canPin && !onShortlist(settings, row.entry) ? () => pin(row.entry) : undefined}
        />
    );

    return (
        <div className="model-menu menu" role="menu" data-popover="above-end" style={style} onKeyDown={onKeyDown}>
            <label className="model-search">
                <input
                    autoFocus
                    placeholder="Search models"
                    aria-label="Search models"
                    value={query}
                    onChange={(event) => {
                        setQuery(event.target.value);
                        setPage(0);
                        setFocus(undefined);
                    }}
                />
            </label>
            {rows.searching ? null : (
                <>
                    <button type="button" className="menu-item model-item" aria-disabled="true" title="The host does not serve this">
                        <span className="model-item-name">Auto</span>
                    </button>
                    <div className="menu-separator" />
                </>
            )}
            {rows.recommended.length === 0 ? null : (
                <>
                    <div className="model-label">Recommended</div>
                    {rows.recommended.map((row) => renderRow(row, "recommended", row.entry.role ?? providerLabel(settings, row.entry.provider)))}
                </>
            )}
            {rows.searching ? null : (
                <>
                    <div className="model-label">Favorites</div>
                    {settings.shortlist.length === 0 ? <p className="model-empty">You have no favorites. Add some in All models.</p> : null}
                    {allFavoritesUnavailable(settings) ? <p className="model-empty">None of your favorites is offered now. Manage them in All models.</p> : null}
                    {rows.shortlist.map((row, index) => renderRow(row, "favorite", shortlistSub(settings, row.entry), index >= NUMBERED_ROWS ? undefined : index + 1))}
                </>
            )}
            {rows.recent.length === 0 ? null : (
                <>
                    <div className="model-label">Recent</div>
                    {rows.recent.map((row) => renderRow(row, "recent", providerLabel(settings, row.entry.provider)))}
                </>
            )}
            <div className="model-label">{rows.searching ? "Search results" : "All models"}</div>
            {rows.catalogTotal === 0 ? <p className="model-empty">{rows.searching ? "No model matches" : "No models available"}</p> : (
                <div className="model-catalog-page" aria-label={rows.searching ? "Search results" : "All models"}>
                    {rows.groups.map((group) => (
                        <div key={group.provider}>
                            <div className="model-provider">{providerLabel(settings, group.provider)}</div>
                            {group.rows.map((row) => renderRow(row, "catalog", providerLabel(settings, row.entry.provider), undefined, true))}
                        </div>
                    ))}
                </div>
            )}
            {rows.pages <= 1 ? null : (
                <div className="model-page-controls">
                    <button type="button" disabled={rows.page === 0} onClick={() => { setPage(rows.page - 1); setFocus(undefined); }}>Previous</button>
                    <span>{rows.page + 1} / {rows.pages}</span>
                    <button type="button" disabled={rows.page + 1 === rows.pages} onClick={() => { setPage(rows.page + 1); setFocus(undefined); }}>Next</button>
                </div>
            )}
            {reason === undefined ? null : <p className="model-note">{reason}</p>}
            <div className="menu-separator" />
            <button type="button" className="menu-item model-item" aria-disabled="true" title="The host does not serve this">
                <span className="model-item-text">
                    <span className="model-item-name">Fast</span>
                    <span className="model-item-sub model-item-desc">Answer sooner; think less between tool calls</span>
                </span>
                <span className="model-switch" role="switch" aria-checked={false} aria-label="Fast">
                    <i />
                </span>
            </button>
            <div className="menu-separator" />
            <button type="button" className="menu-item model-item" disabled={refreshing || targets.length === 0} onClick={() => { void refresh(); }}>
                <span className="model-item-name">Refresh models</span>
            </button>
            {notice === undefined ? null : <p className="model-empty">{notice}</p>}
            {refreshStatus === undefined ? null : <p className="model-empty" role="status">{refreshStatus}</p>}
            <button
                type="button"
                className="menu-item model-item model-menu-footer"
                onClick={() => {
                    onClose();
                    onBrowse();
                }}
            >
                <span className="model-item-name">All models</span>
                <span className="model-count">{allModels(settings).length}</span>
                <ChevronRightIcon className="model-chevron" />
            </button>
            <button type="button" className="menu-item model-item model-menu-footer" disabled={!discover.available} onClick={() => { onClose(); discover.open(); }}>
                <span className="model-item-name">Discover models</span>
                <ChevronRightIcon className="model-chevron" />
            </button>
        </div>
    );
}
