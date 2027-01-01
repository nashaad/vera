import { expect, test } from "bun:test";

import type { ArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { catalogEpics, catalogProjects } from "../../clients/ui/src/pages/arc/catalog-page-data.ts";
import type { ArcEpicSummary } from "../../packages/arc/src/types.ts";

function epic(key: number, name: string, projectName: string): ArcEpicSummary {
    return { key, name, brief: "", status: "planned", project: key, projectName, place: "ship", targetDate: null, createdAt: "", updatedAt: "", archivedAt: null };
}

// Pages by offset cursor, the way the store pages epics.
function sourceWith(epics: ArcEpicSummary[]): ArcSource {
    return {
        listEpics: async ({ cursor, limit = 100 }: { cursor?: string | null; limit?: number }) => {
            const start = cursor ? Number(cursor) : 0;
            return { items: epics.slice(start, start + limit), nextCursor: start + limit < epics.length ? String(start + limit) : null };
        },
        getEpic: async () => null,
    } as unknown as ArcSource;
}

const signal = () => new AbortController().signal;

test("an epic matches when its project's name contains the search text", async () => {
    const source = sourceWith([
        epic(1, "Chart waters", "North voyage"),
        epic(2, "Survey", "South voyage"),
        epic(3, "Harbor", "Sail"),
    ]);
    const page = await catalogEpics(source, { q: "north", order: "name" }, signal());
    expect(page.items.map((item) => item.key)).toEqual([1]);
});

test("paging keeps the search text for every page", async () => {
    const epics = Array.from({ length: 120 }, (_, index) =>
        epic(index + 1, `Epic ${String(index + 1).padStart(3, "0")}`, index % 2 === 0 ? "Tide" : "Reef"));
    const source = sourceWith(epics);
    const seen: number[] = [];
    let cursor: string | undefined;
    do {
        const page = await catalogEpics(source, { q: "tide", order: "name", limit: 25, cursor }, signal());
        expect(page.items.length).toBeLessThanOrEqual(25);
        seen.push(...page.items.map((item) => item.key));
        cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen.length).toBe(60);
    expect(new Set(seen).size).toBe(60);
    expect(seen.every((key) => key % 2 === 1)).toBe(true);
});

test("an epic matches the status word on screen and the stored one", async () => {
    const source = sourceWith([
        { ...epic(1, "Chart waters", "Sail"), status: "completed" },
        { ...epic(2, "Survey", "Sail"), status: "in_progress" },
        { ...epic(3, "Harbor", "Sail"), archivedAt: "2026-01-01" },
    ]);
    const keys = async (q: string) => (await catalogEpics(source, { q, order: "name" }, signal())).items.map((item) => item.key);
    expect(await keys("done")).toEqual([1]);
    expect(await keys("completed")).toEqual([1]);
    expect(await keys("in progress")).toEqual([2]);
    expect(await keys("archived")).toEqual([3]);
});

test("a project matches the status word on screen and the stored one", async () => {
    const project = { key: 1, name: "Port", brief: "", status: "completed", place: "ship", targetDate: null, createdAt: "", updatedAt: "", archivedAt: null, epicCount: 0 };
    const source = { listProjects: async () => ({ items: [project], nextCursor: null }), getProject: async () => null } as unknown as ArcSource;
    const count = async (q: string) => (await catalogProjects(source, { q, order: "name" }, signal())).items.length;
    expect(await count("done")).toBe(1);
    expect(await count("completed")).toBe(1);
    expect(await count("planned")).toBe(0);
});
