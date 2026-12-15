export interface Filters {
    include?: string[];
    exclude?: string[];
    modifiedFrom?: number;
    modifiedBefore?: number;
    minBytes?: number;
    maxBytes?: number;
}

export type EntryKind = "folder" | "note";

export interface Entry {
    readonly id: string;
    readonly title: string;
    readonly kind: EntryKind;
    readonly hasChildren?: boolean;
    readonly pinned?: boolean;
}

export interface FolderRecord {
    readonly id: string;
    readonly title: string;
    readonly parent: string | null;
    readonly introduction: string;
}

export interface FolderStep {
    readonly id: string;
    readonly title: string;
}

export interface TagCount {
    readonly title: string;
    readonly total: number;
}

export interface Pin {
    readonly id: string;
    readonly title: string;
    readonly kind: "note" | "folder" | "search";
    readonly value: string;
    readonly snippet: string;
}

export type FilterKind = "include" | "exclude" | "after" | "through" | "min" | "max";

// Dates stay as typed (YYYY-MM-DD) and sizes as digits, so chips show what was entered.
export interface FilterSet {
    readonly include?: readonly string[];
    readonly exclude?: readonly string[];
    readonly after?: string;
    readonly through?: string;
    readonly min?: string;
    readonly max?: string;
}

export type SearchMethod = "keyword" | "semantic";

export interface SavedSearch {
    readonly folder: string;
    readonly query: string;
    readonly filters: FilterSet;
    readonly method: SearchMethod;
    readonly sort?: string;
}

export interface Row {
    readonly id: string;
    readonly title: string;
    readonly kind: EntryKind;
    readonly parent: string;
    readonly hasChildren?: boolean;
    readonly pinned?: boolean;
    readonly snippet?: string;
    readonly path?: string;
}

export const ROOT_TITLE = "Notes";
export const PAGE_SIZE = 50;
export const CONNECTION_MESSAGE = "Could not load notes. Check your connection and try again.";

export function hasFilters(filters: FilterSet): boolean {
    return Object.keys(filters).length > 0;
}

export function queryFilters(filters: FilterSet): Filters {
    const day = (value: string, shift: number): number => {
        const date = new Date(`${value}T00:00:00`);
        date.setDate(date.getDate() + shift);
        return date.getTime();
    };
    const result: Filters = {};
    if (filters.include) result.include = [...filters.include];
    if (filters.exclude) result.exclude = [...filters.exclude];
    if (filters.after) result.modifiedFrom = day(filters.after, 0);
    if (filters.through) result.modifiedBefore = day(filters.through, 1);
    if (filters.min) result.minBytes = Number(filters.min);
    if (filters.max) result.maxBytes = Number(filters.max);
    return result;
}

export function connectionError(error: unknown): unknown {
    return error instanceof TypeError ? new Error(CONNECTION_MESSAGE) : error;
}
