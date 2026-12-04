import type { SearchKind } from "./search-kinds.ts";
import { openOverlay } from "./store.ts";

export type SearchOptions = Readonly<Record<string, string>>;

export interface SearchStart {
    readonly kind: SearchKind;
    readonly query: string;
    readonly options: SearchOptions;
}

let next: SearchStart | undefined;

// Opens Cmd+K on a tab, with words already typed and the tab's settings chosen.
export function openSearchOn(kind: SearchKind, query = "", options: SearchOptions = {}): void {
    next = { kind, query, options };
    openOverlay("palette");
}

export function takeSearchStart(): SearchStart | undefined {
    const start = next;
    next = undefined;
    return start;
}

const MAX_OPTIONS = 8;
const MAX_OPTION_CHARS = 200;

// Options arrive from a page frame, so only a small record of short strings is kept.
export function searchOptionsOf(value: unknown): SearchOptions | undefined {
    if (value === undefined) return {};
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > MAX_OPTIONS) return undefined;
    const options: Record<string, string> = {};
    for (const [key, entry] of entries) {
        if (key.length === 0 || key.length > 64 || typeof entry !== "string" || entry.length > MAX_OPTION_CHARS) return undefined;
        options[key] = entry;
    }
    return options;
}
