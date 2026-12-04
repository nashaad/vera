import type { CursorPageOptions, Page, SavedFilter, SavedFilterInput } from "../../../../../packages/arc/src/types.ts";

export interface ArcSavedFilterSource {
    listSavedFilters(options: CursorPageOptions): Promise<Page<SavedFilter>>;
    getSavedFilter(id: number): Promise<SavedFilter | null>;
    createSavedFilter(input: SavedFilterInput, uniqueName?: boolean): Promise<SavedFilter>;
    deleteSavedFilter(id: number): Promise<void>;
}

const listeners = new WeakMap<ArcSavedFilterSource, Set<(removedId?: number) => void>>();

export function subscribeSavedFilters(source: ArcSavedFilterSource, listener: (removedId?: number) => void): () => void {
    let set = listeners.get(source);
    if (set === undefined) {
        set = new Set();
        listeners.set(source, set);
    }
    set.add(listener);
    return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(source);
    };
}

export function notifySavedFilters(source: ArcSavedFilterSource, removedId?: number): void {
    for (const listener of listeners.get(source) ?? []) listener(removedId);
}

export const SAVED_FILTER_PAGE_SIZE = 50;

export interface SavedFilterListState {
    readonly items: readonly SavedFilter[];
    readonly nextCursor: string | null;
    readonly loading: boolean;
    readonly error: string | null;
}

export class SavedFilterList {
    private state: SavedFilterListState = { items: [], nextCursor: null, loading: false, error: null };
    private generation = 0;
    private readonly listeners = new Set<() => void>();

    constructor(private readonly source: ArcSavedFilterSource) {}

    snapshot = (): SavedFilterListState => this.state;

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };

    async load(cursor: string | null = null): Promise<void> {
        const generation = ++this.generation;
        this.update({ items: [], nextCursor: null, loading: true, error: null });
        try {
            const page = await this.source.listSavedFilters({ limit: SAVED_FILTER_PAGE_SIZE, cursor });
            if (generation !== this.generation) return;
            this.update({ items: page.items.slice(0, SAVED_FILTER_PAGE_SIZE), nextCursor: page.nextCursor, loading: false, error: null });
        } catch (error) {
            if (generation !== this.generation) return;
            this.update({ ...this.state, loading: false, error: error instanceof Error ? error.message : String(error) });
        }
    }

    private update(state: SavedFilterListState): void {
        this.state = state;
        for (const listener of this.listeners) listener();
    }
}
