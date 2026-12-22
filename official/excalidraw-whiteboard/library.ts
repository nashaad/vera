import type { BoardList, BoardSummary } from "./store";

export const LIBRARY_DEFAULT_LIMIT = 48;
export const LIBRARY_MAX_LIMIT = 200;
const UNTITLED_TITLE = "Untitled drawing";

export interface LibraryItem {
    id: string;
    title: string;
    updatedAt: string;
    query: { board: string };
    preview?: string;
    starred: boolean;
}

export interface LibraryAnswer {
    items: LibraryItem[];
    total: number;
}

export function toLibraryAnswer(list: BoardList): LibraryAnswer {
    return { items: list.boards.map(toLibraryItem), total: list.total };
}

// A drawing with no shapes has no preview. The preview address carries the revision, so a saved drawing gets a new address and the cache stays correct.
function toLibraryItem(row: BoardSummary): LibraryItem {
    return {
        id: row.id,
        title: row.title.trim() === "" ? UNTITLED_TITLE : row.title,
        updatedAt: new Date(row.updated_at).toISOString(),
        query: { board: row.id },
        ...(row.blank === 1 ? {} : { preview: `preview?id=${encodeURIComponent(row.id)}&rev=${row.rev}` }),
        starred: row.starred === 1,
    };
}

// A missing or non-numeric limit gets the default; a number outside the range is clamped to it.
export function readLibraryLimit(url: URL): number {
    const raw = url.searchParams.get("limit");
    const value = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
    if (!Number.isFinite(value)) {
        return LIBRARY_DEFAULT_LIMIT;
    }
    return Math.min(Math.max(Math.trunc(value), 1), LIBRARY_MAX_LIMIT);
}
