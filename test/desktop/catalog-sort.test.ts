import { expect, test } from "bun:test";

import type { ArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { catalogOrderFrom } from "../../clients/ui/src/pages/arc/CatalogDisplay.tsx";
import { catalogEpics, type CatalogOptions } from "../../clients/ui/src/pages/arc/catalog-page-data.ts";
import type { ArcEpicSummary, EpicListOptions } from "../../packages/arc/src/types.ts";

// Five epics share each createdAt value, so paging has to break ties by key.
function epic(key: number, name: string, archived = false): ArcEpicSummary {
    const day = String(1 + Math.floor((key - 1) / 5)).padStart(2, "0");
    return {
        key, name, brief: "", status: "planned", project: 1, projectName: key % 2 === 0 ? "Tide" : "Reef",
        place: "ship", targetDate: key % 3 === 0 ? null : `2027-01-${String(1 + (key % 7)).padStart(2, "0")}`,
        createdAt: `2026-12-${day}T09:00:00.000Z`, updatedAt: "", archivedAt: archived ? "2026-12-20T00:00:00.000Z" : null,
    } as ArcEpicSummary;
}

// Store-like paging: rows ordered by createdAt then key, in the requested direction, cursor is an offset.
function sourceWith(epics: ArcEpicSummary[]): ArcSource {
    return {
        listEpics: async (options: EpicListOptions & { cursor?: string | null; limit?: number }) => {
            const newest = options.order === "newest";
            const rows = epics
                .filter((row) => options.includeArchived || row.archivedAt === null)
                .sort((left, right) => (left.createdAt.localeCompare(right.createdAt) || left.key - right.key) * (newest ? -1 : 1));
            const limit = options.limit ?? 100;
            const start = options.cursor ? Number(options.cursor) : 0;
            return { items: rows.slice(start, start + limit), nextCursor: start + limit < rows.length ? String(start + limit) : null };
        },
        getEpic: async () => null,
    } as unknown as ArcSource;
}

const signal = () => new AbortController().signal;

async function everyPage(source: ArcSource, options: CatalogOptions, limit: number) {
    const keys: number[] = [];
    let cursor: string | undefined;
    do {
        const page = await catalogEpics(source, { ...options, limit, cursor }, signal());
        expect(page.items.length).toBeLessThanOrEqual(limit);
        keys.push(...page.items.map((item) => item.key));
        cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return keys;
}

function expected(epics: ArcEpicSummary[], order: "newest" | "oldest", keep: (row: ArcEpicSummary) => boolean) {
    const direction = order === "newest" ? -1 : 1;
    return epics.filter(keep)
        .sort((left, right) => (left.createdAt.localeCompare(right.createdAt) || left.key - right.key) * direction)
        .map((row) => row.key);
}

const all = Array.from({ length: 60 }, (_, index) => epic(index + 1, `Epic ${index + 1}`, index % 9 === 4));
function byKey(key: number): ArcEpicSummary {
    const found = all.find((row) => row.key === key);
    if (!found) throw new Error(`no epic ${key}`);
    return found;
}

for (const order of ["newest", "oldest"] as const) {
    test(`${order} paging without search returns every epic once, in order, across pages`, async () => {
        const keys = await everyPage(sourceWith(all), { order, includeArchived: false }, 7);
        expect(keys).toEqual(expected(all, order, (row) => row.archivedAt === null));
        expect(new Set(keys).size).toBe(keys.length);
    });

    test(`${order} paging with search text keeps order, ties and the filter across pages`, async () => {
        const keys = await everyPage(sourceWith(all), { order, q: "tide", includeArchived: false }, 4);
        expect(keys).toEqual(expected(all, order, (row) => row.archivedAt === null && row.projectName === "Tide"));
    });

    test(`${order} paging with Show archived and search text includes archived rows`, async () => {
        const keys = await everyPage(sourceWith(all), { order, q: "reef", includeArchived: true }, 5);
        expect(keys).toEqual(expected(all, order, (row) => row.projectName === "Reef"));
        expect(keys.some((key) => byKey(key).archivedAt !== null)).toBe(true);
    });
}

test("name order is unchanged: ascending by name, then key", async () => {
    const keys = await everyPage(sourceWith(all), { order: "name", includeArchived: false }, 6);
    const names = keys.map((key) => byKey(key).name.toLowerCase());
    expect(names).toEqual([...names].sort());
    expect(new Set(keys).size).toBe(keys.length);
});

test("a page after the first keeps the same direction when the sort is newest", async () => {
    const source = sourceWith(all);
    const first = await catalogEpics(source, { order: "newest", q: "tide", limit: 3 }, signal());
    const second = await catalogEpics(source, { order: "newest", q: "tide", limit: 3, cursor: first.nextCursor ?? undefined }, signal());
    const last = byKey(first.items.at(-1)!.key);
    for (const item of second.items) {
        const later = byKey(item.key);
        expect(later.createdAt <= last.createdAt).toBe(true);
    }
});

test("a stored Order by value is kept when known and falls back to name otherwise", () => {
    expect(catalogOrderFrom("newest")).toBe("newest");
    expect(catalogOrderFrom("oldest")).toBe("oldest");
    expect(catalogOrderFrom("target_date")).toBe("target_date");
    expect(catalogOrderFrom("priority")).toBe("name");
    expect(catalogOrderFrom(undefined)).toBe("name");
});
