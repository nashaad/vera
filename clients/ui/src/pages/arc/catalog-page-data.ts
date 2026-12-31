import type { ArcEpicSummary, ArcProjectSummary, EpicListOptions, Page, Project } from "../../../../../packages/arc/src/types.ts";
import type { ArcSource } from "./arc-source.ts";
export type CatalogSort = "name" | "target_date" | "newest" | "oldest";
export const catalogSorts: readonly CatalogSort[] = ["name", "newest", "oldest", "target_date"];
export interface CatalogOptions extends Omit<EpicListOptions, "order"> {
    order?: CatalogSort;
    q?: string;
}

export function statusText(value: string) {
    if (value === "completed") return "Done";
    return value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}

// The status word a catalog row shows.
export function statusLabel(item: ArcProjectSummary) {
    return item.archivedAt ? "Archived" : statusText(item.status);
}

// Search takes the word on screen and the stored one.
function statusWords(item: ArcProjectSummary) {
    return [statusLabel(item), item.status.replaceAll("_", " ")];
}

const cursorPrefix = "catalog/";
interface Position { text: string; key: number }

// Client-side paging orders rows the same way the store does: by the sort text, then by key, both in the sort direction.
function compare(left: Position, right: Position, direction: 1 | -1) {
    if (left.text === right.text) return (left.key - right.key) * direction;
    return (left.text < right.text ? -1 : 1) * direction;
}

function sortPosition<T extends ArcProjectSummary>(order: CatalogSort, item: T): Position {
    switch (order) {
        case "target_date": return { text: item.targetDate ?? "\uffff", key: item.key };
        case "newest":
        case "oldest": return { text: item.createdAt, key: item.key };
        case "name": return { text: item.name.toLowerCase(), key: item.key };
    }
}

async function catalogPage<T extends ArcProjectSummary>(
    options: CatalogOptions, signal: AbortSignal,
    fetch: (options: EpicListOptions) => Promise<Page<T>>,
    full: (key: number) => Promise<Project | null>,
    extraText: (item: T) => string[],
): Promise<Page<T>> {
    const { cursor, order = "name", q, limit = 50, ...scope } = options;
    const localCursor = cursor?.startsWith(cursorPrefix);
    if (order !== "name" && !q?.trim() && !localCursor) {
        return fetch({ ...scope, order, cursor, limit });
    }
    const direction = order === "newest" ? -1 : 1;
    const after: Position | null = cursor && localCursor ? JSON.parse(cursor.slice(cursorPrefix.length)) : null;
    const term = q?.trim().toLowerCase();
    const position = (item: T) => sortPosition(order, item);
    const items: T[] = [];
    let nextCursor: string | null = null;
    do {
        signal.throwIfAborted();
        const page: Page<T> = await fetch({ ...scope, order: "oldest", cursor: nextCursor, limit: 100 });
        for (const item of page.items) {
            if (after && compare(position(item), after, direction) <= 0) continue;
            if (term && ![item.name, item.brief, ...extraText(item)].some(text => text.toLowerCase().includes(term))) {
                if (!item.briefTruncated || !(await full(item.key))?.brief.toLowerCase().includes(term)) continue;
            }
            items.push(item);
        }
        items.sort((left, right) => compare(position(left), position(right), direction));
        items.splice(limit + 1);
        nextCursor = page.nextCursor;
    } while (nextCursor);
    signal.throwIfAborted();
    const more = items.length > limit;
    if (more) items.pop();
    const last = items.at(-1);
    return { items, nextCursor: more && last ? cursorPrefix + JSON.stringify(position(last)) : null };
}

export function catalogEpics(source: ArcSource, options: CatalogOptions, signal: AbortSignal) {
    return catalogPage<ArcEpicSummary>(options, signal, page => source.listEpics(page, signal), key => source.getEpic(key),
        item => [...statusWords(item), item.projectName]);
}

export async function catalogProjects(source: ArcSource, options: CatalogOptions, signal: AbortSignal) {
    const page = await catalogPage<ArcProjectSummary & { epicCount?: number }>(options, signal, query => source.listProjects(query), key => source.getProject(key),
        item => [...statusWords(item), item.place]);
    const counts = new Map(page.items.filter(item => item.epicCount == null).map(item => [item.key, 0]));
    if (!counts.size) return page;
    let cursor: string | null = null;
    do {
        signal.throwIfAborted();
        const epics = await source.listEpics({ cursor, limit: 100 }, signal);
        for (const epic of epics.items) {
            const count = counts.get(epic.project);
            if (count !== undefined) counts.set(epic.project, count + 1);
        }
        cursor = epics.nextCursor;
    } while (cursor);
    return { ...page, items: page.items.map(item => ({ ...item, epicCount: item.epicCount ?? counts.get(item.key) ?? 0 })) };
}
