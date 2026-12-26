import { BookmarkIcon } from "../../components/Icons.tsx";
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from "react";

import { ArcPicker } from "./ArcPicker.tsx";
import { notifySavedFilters, SavedFilterList, subscribeSavedFilters, type ArcSavedFilterSource } from "./saved-filters.ts";
import { useArcSources } from "./sources.tsx";

import type { TaskScope } from "../routes.ts";

interface TaskViewNavigation {
    readonly recent?: boolean;
    readonly showSaved?: boolean;
    readonly savedName?: string;
    readonly scope?: TaskScope;
    readonly savedId?: number;
    // The route names a saved search that no longer exists, so the plain list is shown.
    readonly savedMissing?: boolean;
    readonly savedFocus?: RefObject<boolean>;
    readonly open: (id?: number, criteria?: import("./TaskFilters.tsx").ArcTaskListOptions, showSaved?: boolean, recent?: boolean) => void;
}

export const TaskViewNavigationContext = createContext<TaskViewNavigation | undefined>(undefined);

// A search another window already deleted counts as deleted.
async function deleteSearch(source: ArcSavedFilterSource, id: number): Promise<void> {
    try {
        await source.deleteSavedFilter(id);
    } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== "not_found") throw error;
    }
}

function SavedSearchPicker({ source, navigation, removed }: { removed?: () => void; source: ArcSavedFilterSource; navigation: TaskViewNavigation }) {
    const [open, setOpen] = useState(navigation.showSaved ?? false);
    const [problem, setProblem] = useState("");
    const [cursor, setCursor] = useState<string | null>(null);
    const list = useMemo(() => new SavedFilterList(source), [source, open]);
    const page = useSyncExternalStore(list.subscribe, list.snapshot, list.snapshot);
    useEffect(() => {
        if (!open) return;
        void list.load(cursor);
        return subscribeSavedFilters(source, () => {
            if (cursor === null) void list.load();
            else setCursor(null);
        });
    }, [list, source, open, cursor]);

    function changePage(button: HTMLButtonElement, next: string | null) {
        button.closest<HTMLElement>('[role="menu"]')?.focus();
        setCursor(next);
    }

    return <ArcPicker initiallyOpen={navigation.showSaved} icon={<BookmarkIcon />} label="Saved searches" display="Saved searches"
        value={navigation.savedId?.toString() ?? ""}
        choices={page.items.map((item) => ({ value: String(item.id), label: item.name, title: item.name }))}
        onChange={(value) => navigation.open(Number(value))}
        onOpenChange={(next) => {
            setOpen(next);
            if (!next) setCursor(null);
        }}
        placementKey={page.items.length}
        focusHandover={navigation.savedFocus}
        choiceAction={(choice) => <button type="button" role="menuitem" tabIndex={-1} className="ghost-btn" aria-label={"Delete " + choice.label}
            onClick={async (event) => {
                event.currentTarget.closest<HTMLElement>('[role="menu"]')?.focus();
                const id = Number(choice.value);
                setProblem("");
                try {
                    await deleteSearch(source, id);
                    notifySavedFilters(source, id);
                    if (navigation.savedId === id) removed?.();
                } catch (error) { setProblem(error instanceof Error ? error.message : String(error)); }
            }}>×</button>}
        footer={<>
            {problem && <span role="alert">{problem}</span>}
            {page.loading ? <span className="arc-meta" role="status">Loading saved searches...</span> : null}
            {page.error ? <div role="alert">{page.error} <button type="button" role="menuitem" className="ghost-btn"
                onClick={() => void list.load(cursor)}>Retry</button></div> : null}
            {!page.loading && !page.error && !page.items.length ? <span className="arc-meta">No saved searches yet.</span> : null}
            {cursor !== null ? <button type="button" role="menuitem" className="ghost-btn" onClick={(event) => changePage(event.currentTarget, null)}>First page</button> : null}
            {page.nextCursor !== null ? <button type="button" role="menuitem" className="ghost-btn" onClick={(event) => changePage(event.currentTarget, page.nextCursor)}>Next page</button> : null}
        </>}
    />;
}

export function TaskViewNavigation({ clearFilters, modified, removed, filter }: { filter?: import("./TaskFilters.tsx").ArcTaskListOptions; removed?: () => void; clearFilters?: () => void; modified?: boolean }) {
    const navigation = useContext(TaskViewNavigationContext);
    const { savedFilters } = useArcSources();
    if (!navigation) return null;
    const savedShown = navigation.savedId !== undefined && !navigation.savedMissing && !modified;
    const allShown = !navigation.recent && !savedShown;
    return <nav className="arc-toolbar" aria-label="Task views">
        <button className="ghost-btn arc-picker-trigger" type="button"
            data-selected={allShown} aria-pressed={allShown}
            onClick={() => {
                if (!navigation.recent && navigation.savedId === undefined && !navigation.scope) clearFilters?.();
                else navigation.open(undefined, undefined, false, false);
            }}>All tasks</button>
        {savedFilters ? <SavedSearchPicker removed={removed} source={savedFilters} navigation={modified || navigation.savedMissing ? { ...navigation, savedId: undefined, showSaved: false } : navigation} />
            : <button type="button" className="ghost-btn" disabled>Saved searches</button>}
        <button className="ghost-btn arc-picker-trigger" type="button" aria-pressed={!!navigation.recent}
            onClick={() => { if (!navigation.recent) navigation.open(undefined, filter, false, true); }}>Recent</button>
        {navigation.savedName && !modified && <span className="arc-meta arc-saved-name" title={navigation.savedName}>{navigation.savedName}</span>}
        {navigation.savedMissing && <span className="arc-meta arc-saved-name" role="alert">Saved search not found.</span>}
    </nav>;
}
