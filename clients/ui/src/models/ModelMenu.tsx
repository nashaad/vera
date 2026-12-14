import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

import { ChevronRightIcon } from "../components/Icons.tsx";
import type { ProviderStatus } from "../protocol/bridge.ts";
import { useDiscover } from "../pagepane/useDiscover.ts";
import { showToast } from "../overlays/toasts.ts";
import { useDesktopFlags } from "../state/useDesktopFlags.ts";
import { NUMBERED_ROWS, type ModelRef } from "./catalog.ts";
import type { ModelControls } from "./controls.ts";
import { favoriteKey, setFavoriteEntry, useFavoriteEntries } from "./favorites.ts";
import {
    allFavoritesUnavailable,
    buildMenuRows,
    moveFocus,
    numberKeySlot,
    pickOrder,
    providerLabel,
    PROVIDER_ROW_LIMIT,
    RECENT_LIMIT,
    rowTitle,
    type MenuModelRow,
    type ModelMenuTab,
} from "./menuRows.ts";
import { ModelMenuRow, UNAVAILABLE } from "./ModelMenuRow.tsx";
import type { RecentModelLoader } from "./recent.ts";
import type { ModelEntry, ModelSettings } from "./settings.ts";
import { useWindowedSpans } from "./useWindowedRows.ts";

// Heights in --vera-space units; the stylesheet uses the same numbers.
const LABEL_SPAN = 7;
const GROUP_SPAN = 8;
const ROW_SPAN = 9;
const MORE_SPAN = 7;
const EMPTY_SPAN = 9;
const RULE_SPAN = 3;

type MenuItem =
    | { readonly kind: "label"; readonly id: string; readonly text: string }
    | { readonly kind: "rule"; readonly id: string }
    | { readonly kind: "group"; readonly id: string; readonly provider?: string; readonly label: string; readonly count: number; readonly open: boolean; readonly recommended: boolean }
    | { readonly kind: "row"; readonly id: string; readonly row: MenuModelRow; readonly meta: string; readonly check: boolean; readonly hint?: number }
    | { readonly kind: "more"; readonly id: string; readonly provider: string; readonly total: number }
    | { readonly kind: "empty"; readonly id: string; readonly text: string };

export interface ModelMenuProps {
    readonly controls: ModelControls;
    readonly settings: ModelSettings;
    readonly loadRecent: RecentModelLoader;
    readonly onClose: () => void;
    readonly onBrowse: (provider?: string) => void;
    readonly style?: CSSProperties;
    // The search the menu opens with.
    readonly initialQuery?: string;
}

export function ModelMenu({ controls, settings, loadRecent, onClose, onBrowse, style, initialQuery = "" }: ModelMenuProps) {
    const discover = useDiscover();
    const flags = useDesktopFlags();
    const [query, setQuery] = useState(initialQuery);
    const [tab, setTab] = useState<ModelMenuTab>("all");
    const [recent, setRecent] = useState<readonly ModelRef[]>([]);
    const [focus, setFocus] = useState<number | undefined>(undefined);
    const [providers, setProviders] = useState<readonly ProviderStatus[]>([]);
    const [recommendedOpen, setRecommendedOpen] = useState(true);
    const currentProvider = controls.choice?.provider ?? settings.provider;
    const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set(currentProvider === undefined ? [] : [currentProvider]));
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
            }
        }).catch(() => {});
        return () => { live = false; };
    }, [controls.catalogBridge, settings.providers, settings.refreshableProviders]);
    const choice = controls.choice;
    const favorites = useFavoriteEntries(settings);
    const liveSettings = favorites === settings.shortlist ? settings : { ...settings, shortlist: favorites };
    const connectedProviders = new Set(providers.filter((provider) => provider.connected && provider.enabled).map((provider) => provider.id));
    const rows = buildMenuRows(liveSettings, choice, query, { connectedProviders, recent });
    const order = pickOrder(rows, tab, openGroups, recommendedOpen);
    const focused = focus === undefined ? undefined : order[focus];
    const toggleGroup = (provider: string): void => {
        setOpenGroups((current) => {
            const next = new Set(current);
            if (next.has(provider)) next.delete(provider);
            else next.add(provider);
            return next;
        });
        setFocus(undefined);
    };

    const items: MenuItem[] = [];
    // The current model keeps its check only in the first place it appears in this menu.
    let checkedCurrent = false;
    const firstCheck = (row: MenuModelRow): boolean => {
        if (!row.current || checkedCurrent) return false;
        checkedCurrent = true;
        return true;
    };
    const addRows = (section: string, list: readonly MenuModelRow[], meta: (row: MenuModelRow) => string, hintAt?: number): void => {
        list.forEach((row, index) => items.push({
            kind: "row", id: `${section}:${row.entry.provider}/${row.entry.model}`, row,
            meta: meta(row), check: firstCheck(row), ...(hintAt !== undefined && index < hintAt ? { hint: index + 1 } : {}),
        }));
    };
    if (rows.searching) {
        items.push({ kind: "label", id: "search", text: "Search results" });
        if (rows.search.length === 0) items.push({ kind: "empty", id: "search-empty", text: "No model matches" });
        addRows("search", rows.search, (row) => providerLabel(liveSettings, row.entry.provider));
    } else if (tab === "favorites") {
        items.push({ kind: "label", id: "favorites", text: "Favorites" });
        if (favorites.length === 0) items.push({ kind: "empty", id: "favorites-empty", text: "Star a model to keep it here" });
        if (allFavoritesUnavailable(liveSettings)) items.push({ kind: "empty", id: "favorites-unavailable", text: "None of your favorites is offered now. Manage them in All models." });
        addRows("favorite", rows.shortlist, (row) => providerLabel(liveSettings, row.entry.provider));
    } else {
        items.push({ kind: "label", id: "recent", text: "Recent" });
        addRows("recent", rows.recent, (row) => providerLabel(liveSettings, row.entry.provider), RECENT_LIMIT);
        if (rows.recommended.length > 0) {
            items.push({ kind: "rule", id: "rule-recommended" });
            items.push({ kind: "group", id: "recommended", label: "Recommended", count: rows.recommended.length, open: recommendedOpen, recommended: true });
            if (recommendedOpen) addRows("recommended", rows.recommended, (row) => providerLabel(liveSettings, row.entry.provider));
        }
        items.push({ kind: "rule", id: "rule-providers" });
        items.push({ kind: "label", id: "providers", text: "Providers" });
        if (rows.groups.length === 0) items.push({ kind: "empty", id: "providers-empty", text: "No models available" });
        for (const group of rows.groups) {
            const open = openGroups.has(group.provider);
            items.push({
                kind: "group", id: `group:${group.provider}`, provider: group.provider,
                label: providerLabel(liveSettings, group.provider), count: group.total, open, recommended: false,
            });
            if (!open) continue;
            addRows(`group:${group.provider}`, group.rows.slice(0, PROVIDER_ROW_LIMIT), () => "");
            if (group.total > PROVIDER_ROW_LIMIT) {
                items.push({ kind: "more", id: `more:${group.provider}`, provider: group.provider, total: group.listed });
            }
        }
    }

    const spans = items.map((item) => item.kind === "label" ? LABEL_SPAN
        : item.kind === "group" ? GROUP_SPAN
            : item.kind === "row" ? ROW_SPAN
                : item.kind === "more" ? MORE_SPAN
                    : item.kind === "rule" ? RULE_SPAN : EMPTY_SPAN);
    const listRef = useRef<HTMLDivElement>(null);
    const [view, setView] = useState({ top: 0, height: 0 });
    const [measured, setMeasured] = useState(false);
    const measure = useCallback(() => {
        const list = listRef.current;
        if (list === null) return;
        const next = { top: list.scrollTop, height: list.clientHeight };
        // The footers reserve the same scrollbar width so their carets share the groups' right edge.
        list.parentElement?.style.setProperty("--model-list-gutter", `${list.offsetWidth - list.clientWidth}px`);
        setMeasured(true);
        setView((current) => (current.top === next.top && current.height === next.height ? current : next));
    }, []);
    useLayoutEffect(() => {
        measure();
    }, [measure, items.length, query, tab]);
    useEffect(() => {
        const list = listRef.current;
        if (list === null || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(list);
        return () => observer.disconnect();
    }, [measure]);
    const windowed = useWindowedSpans(spans, 56, { top: view.top, height: measured && view.height > 0 ? view.height : 400, offset: 0, scroller: listRef });
    useEffect(() => {
        if (focused === undefined) return;
        const index = items.findIndex((item) => item.kind === "row" && item.row === focused);
        if (index < 0) return;
        windowed.reveal(index);
        measure();
    }, [focus, query, tab, items.length, measure]);
    useEffect(() => {
        if (listRef.current === null) return;
        listRef.current.scrollTop = 0;
        measure();
    }, [query, tab, measure]);

    const pick = (entry: ModelEntry): void => {
        controls.actions.pick({ provider: entry.provider, model: entry.model });
        onClose();
    };
    // Number keys are handled for the whole document: clicking a heading or the list can take focus
    // out of the menu while it stays open, and the keys must still pick.
    const latestKeys = useRef({ rows, tab, pick });
    useEffect(() => {
        latestKeys.current = { rows, tab, pick };
    });
    useEffect(() => {
        const onNumberKey = (event: globalThis.KeyboardEvent): void => {
            if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
            if (document.querySelector("[aria-modal='true']") !== null) return;
            const { rows: current, tab: activeTab, pick: choose } = latestKeys.current;
            const slot = activeTab === "all" ? numberKeySlot(event.key, current.searching) : undefined;
            if (slot === undefined) return;
            event.preventDefault();
            event.stopPropagation();
            const row = current.recent[slot];
            if (row === undefined) return;
            if (row.entry.available) choose(row.entry);
            else showToast(`${row.entry.shortLabel ?? row.entry.label}: ${UNAVAILABLE}`, "danger");
        };
        document.addEventListener("keydown", onNumberKey, true);
        return () => document.removeEventListener("keydown", onNumberKey, true);
    }, []);
    const toggleFavorite = (entry: ModelEntry, on: boolean): void => {
        setFavoriteEntry(entry, on);
        void controls.actions.shortlist({ provider: entry.provider, model: entry.model }, on).then((reason) => {
            if (reason !== undefined) setFavoriteEntry(entry, !on);
        });
    };
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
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
    const renderRow = (row: MenuModelRow, meta: string, check: boolean, hint?: number): ReactNode => {
        const title = rowTitle(liveSettings, row.entry);
        return (
            <ModelMenuRow
                entry={row.entry}
                meta={meta}
                title={row.entry.role === undefined || row.entry.role === "" ? title : `${title} · ${row.entry.role}`}
                current={check}
                focused={focused === row}
                hint={hint}
                favorite={favorites.some((entry) => favoriteKey(entry) === favoriteKey(row.entry))}
                onPick={() => pick(row.entry)}
                onPin={(on) => toggleFavorite(row.entry, on)}
            />
        );
    };
    const renderItem = (item: MenuItem): ReactNode => {
        if (item.kind === "label") return <div className="model-label">{item.text}</div>;
        if (item.kind === "rule") return <div className="model-section-rule" role="separator" />;
        if (item.kind === "empty") return <p className="model-empty">{item.text}</p>;
        if (item.kind === "row") return renderRow(item.row, item.meta, item.check, item.hint);
        if (item.kind === "more") {
            return (
                <button
                    type="button"
                    className="model-more"
                    onClick={() => { onClose(); onBrowse(item.provider); }}
                >
                    <span>Show all {item.total} in Settings</span>
                    <ChevronRightIcon className="model-chevron" />
                </button>
            );
        }
        const provider = item.provider;
        const toggle = (): void => {
            if (item.recommended) {
                setRecommendedOpen((open) => !open);
                setFocus(undefined);
            } else if (provider !== undefined) {
                toggleGroup(provider);
            }
        };
        return (
            <div
                className="model-group"
                data-open={item.open}
                onClick={(event) => {
                    if ((event.target as HTMLElement).closest?.("button") != null) return;
                    toggle();
                }}
            >
                <button
                    type="button"
                    className="model-group-toggle"
                    aria-expanded={item.open}
                    onClick={toggle}
                >
                    <span className="model-group-name">{item.label}</span>
                    <span className="model-group-count">{item.count}</span>
                </button>
                <ChevronRightIcon className="model-group-chevron" />
            </div>
        );
    };

    return (
        <div className="model-menu menu" role="menu" data-popover="above-end" style={style} onKeyDown={onKeyDown}>
            <div ref={listRef} className="model-menu-list" onScroll={measure}>
                <div style={{ height: windowed.top }} />
                {items.slice(windowed.start, windowed.end).map((item) => (
                    <div key={item.id} className={item.kind === "row" ? "model-window-row" : undefined}>{renderItem(item)}</div>
                ))}
                <div style={{ height: windowed.bottom }} />
            </div>
            <div className="model-menu-footers">
                <button
                    type="button"
                    className="menu-item model-item model-menu-footer"
                    title="Settings > Models"
                    onClick={() => {
                        onClose();
                        onBrowse();
                    }}
                >
                    <span className="model-item-name">More models</span>
                    <ChevronRightIcon className="model-chevron" />
                </button>
                {flags.discover === "on" ? <button type="button" className="menu-item model-item model-menu-footer" title="Discover pane" disabled={!discover.available} onClick={() => { onClose(); discover.open(); }}>
                    <span className="model-item-name">Discover models</span>
                    <ChevronRightIcon className="model-chevron" />
                </button> : null}
            </div>
            <div className="model-menu-tools">
                <label className="model-search">
                    <input
                        autoFocus
                        placeholder="Search models"
                        aria-label="Search models"
                        value={query}
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setFocus(undefined);
                        }}
                    />
                </label>
                <div className="model-tabs" role="tablist" aria-label="Models">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "all"}
                        className="model-tab"
                        data-active={tab === "all"}
                        onClick={() => { setTab("all"); setFocus(undefined); }}
                    >
                        All
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "favorites"}
                        className="model-tab"
                        data-active={tab === "favorites"}
                        onClick={() => { setTab("favorites"); setFocus(undefined); }}
                    >
                        Favorites
                    </button>
                </div>
            </div>
        </div>
    );
}
