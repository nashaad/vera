import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { SavedFilter } from "../../../../packages/arc/src/types.ts";
import { BookmarkIcon } from "../components/Icons.tsx";
import { ArcCommandMenu } from "../pages/arc/ArcCommandMenu.tsx";
import type { ArcListRoute, Route } from "../pages/routes.ts";
import { notifySavedFilters, SavedFilterList, subscribeSavedFilters, type ArcSavedFilterSource } from "../pages/arc/saved-filters.ts";

export interface SavedFilterFocus {
    readonly filter: SavedFilter;
    readonly previous: Element;
}

interface SavedFilterNavProps {
    readonly source: ArcSavedFilterSource;
    readonly route: Route;
    readonly visit: (route: ArcListRoute) => void;
    readonly initialFocus?: SavedFilterFocus;
}

export function SavedFilterNav({ source, route, visit, initialFocus }: SavedFilterNavProps) {
    const list = useMemo(() => new SavedFilterList(source), [source]);
    const state = useSyncExternalStore(list.subscribe, list.snapshot, list.snapshot);
    const extraList = useMemo(() => new SavedFilterList(source), [source]);
    const extra = useSyncExternalStore(extraList.subscribe, extraList.snapshot, extraList.snapshot);
    const [more, setMore] = useState(false);
    const [cursor, setCursor] = useState<string | null>(null);
    const [deleteError, setDeleteError] = useState<string | null>(null);
    const [created, setCreated] = useState<SavedFilter | null>(initialFocus?.filter ?? null);
    const pendingFocus = useRef<Element | null>(initialFocus?.previous ?? null);
    const createdButton = useRef<HTMLButtonElement>(null);
    const moreButton = useRef<HTMLButtonElement>(null);
    const dialog = useRef<HTMLDivElement>(null);
    const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const routeRef = useRef(route);
    routeRef.current = route;

    useEffect(() => {
        const refresh = (removedId?: number) => {
            if (removedId !== undefined) setCreated((current) => current?.id === removedId ? null : current);
            setCursor(null);
            setMore(false);
            void list.load();
        };
        const unsubscribe = subscribeSavedFilters(source, refresh);
        refresh();
        return unsubscribe;
    }, [list, source]);

    useEffect(() => {
        const onCreated = (event: Event) => {
            const detail = (event as CustomEvent<{ source: ArcSavedFilterSource; savedFilter: SavedFilter }>).detail;
            if (detail.source !== source) return;
            const active = document.activeElement;
            pendingFocus.current = active?.closest("[data-arc-save-filter]") ? active : null;
            setCreated(detail.savedFilter);
        };
        document.addEventListener("arc-saved-filter-created", onCreated);
        return () => document.removeEventListener("arc-saved-filter-created", onCreated);
    }, [source]);

    useLayoutEffect(() => {
        const previous = pendingFocus.current;
        if (!previous) return;
        pendingFocus.current = null;
        if (document.activeElement === previous || document.activeElement === document.body) createdButton.current?.focus();
    }, [created, state.items]);

    useEffect(() => {
        if (!state.loading && created && state.items.some((item) => item.id === created.id)) setCreated(null);
    }, [created, state.items, state.loading]);

    useEffect(() => {
        if (more) dialog.current?.focus();
    }, [more]);

    useEffect(() => () => {
        if (blurTimer.current !== null) clearTimeout(blurTimer.current);
    }, []);

    const closeMore = (): void => {
        setMore(false);
        moreButton.current?.focus();
    };
    const remove = async (id: number): Promise<void> => {
        setDeleteError(null);
        try {
            await source.deleteSavedFilter(id);
            setCreated((current) => current?.id === id ? null : current);
            const current = routeRef.current;
            if (current.kind === "arcTasks" && current.savedFilterId === id) visit({ kind: "arcTasks" });
            notifySavedFilters(source);
        } catch (error) {
            setDeleteError(error instanceof Error ? error.message : String(error));
        }
    };
    const renderRow = (filter: SavedFilter) => {
        const active = route.kind === "arcTasks" && route.savedFilterId === filter.id;
        return <div className="arc-saved-filter-row" key={filter.id}>
            <button
                ref={created?.id === filter.id ? createdButton : undefined}
                type="button"
                className="nav-row"
                data-active={active}
                aria-current={active ? "page" : undefined}
                onClick={() => {
                    setMore(false);
                    visit({ kind: "arcTasks", savedFilterId: filter.id });
                }}
            >
                <BookmarkIcon className="nav-icon" />
                <span className="nav-title">{filter.name}</span>
            </button>
            <div className="arc-saved-filter-menu">
                <ArcCommandMenu
                    label={`Options for ${filter.name}`}
                    className="ghost-btn"
                    entries={[{ kind: "item", label: "Delete", command: "delete" }]}
                    onRun={(command) => { if (command === "delete") void remove(filter.id); }}
                >⋯</ArcCommandMenu>
            </div>
        </div>;
    };
    return <div className="arc-saved-filters" aria-label="Saved filters">
        {(created && !state.items.some((item) => item.id === created.id) ? [created, ...state.items] : state.items).map(renderRow)}
        {state.loading ? <span>Loading saved filters</span> : null}
        {state.error !== null ? <div role="alert">
            Saved filters could not be loaded: {state.error}
            <button type="button" className="ghost-btn" onClick={() => void list.load()}>Retry</button>
        </div> : null}
        {deleteError !== null ? <div role="alert">Saved filter could not be deleted: {deleteError}</div> : null}
        {state.nextCursor !== null ? <button ref={moreButton} type="button" className="ghost-btn" onClick={() => {
            setMore(true);
            setCursor(state.nextCursor);
            void extraList.load(state.nextCursor);
        }}>More</button> : null}
        {more ? <div
            ref={dialog}
            role="dialog"
            tabIndex={-1}
            aria-label="More saved filters"
            className="arc-saved-filter-dialog"
            onFocus={() => {
                if (blurTimer.current !== null) clearTimeout(blurTimer.current);
                blurTimer.current = null;
            }}
            onBlur={() => {
                if (blurTimer.current !== null) clearTimeout(blurTimer.current);
                blurTimer.current = setTimeout(() => {
                    blurTimer.current = null;
                    const active = document.activeElement;
                    if (active && active !== document.body && dialog.current && !dialog.current.contains(active)) {
                        setMore(false);
                    }
                }, 0);
            }}
            onKeyDown={(event) => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closeMore();
                }
            }}
        >
            <div className="arc-saved-filter-heading">
                <strong>More saved filters</strong>
                <button type="button" className="ghost-btn" onClick={closeMore}>Close</button>
            </div>
            {extra.items.map(renderRow)}
            {extra.loading ? <span>Loading saved filters</span> : null}
            {extra.error !== null ? <div role="alert">
                Saved filters could not be loaded: {extra.error}
                <button type="button" className="ghost-btn" onClick={() => void extraList.load(cursor)}>Retry</button>
            </div> : null}
            {extra.nextCursor !== null ? <button type="button" className="ghost-btn" disabled={extra.loading} onClick={() => {
                setCursor(extra.nextCursor);
                void extraList.load(extra.nextCursor);
            }}>Next page</button> : null}
        </div> : null}
    </div>;
}
