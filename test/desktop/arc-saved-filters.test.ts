import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { SavedFilter } from "../../packages/arc/src/types.ts";
import { notifySavedFilters, SavedFilterList, subscribeSavedFilters, type ArcSavedFilterSource } from "../../clients/ui/src/pages/arc/saved-filters.ts";
import { reduceRouter, sameRoute, INITIAL_ROUTER } from "../../clients/ui/src/pages/routes.ts";
import { SavedFilterNav } from "../../clients/ui/src/workbench/SavedFilterNav.tsx";

function filter(id: number): SavedFilter {
    return { id, name: `Crow ${id}`, filter: {}, view: { layout: "list", groupBy: null, order: "priority", properties: [] }, createdAt: "", updatedAt: "" };
}

function fakeSource(): ArcSavedFilterSource {
    const items = Array.from({ length: 120 }, (_, index) => filter(index + 1));
    return {
        async listSavedFilters(options) {
            const start = Number(options.cursor ?? 0);
            const end = start + (options.limit ?? 50);
            return { items: items.slice(start, end), nextCursor: end < items.length ? String(end) : null };
        },
        async getSavedFilter(id) { return items.find((item) => item.id === id) ?? null; },
        async createSavedFilter(input) {
            const item = { ...filter(items.length + 1), ...input };
            items.push(item);
            return item;
        },
        async deleteSavedFilter(id) {
            const index = items.findIndex((item) => item.id === id);
            if (index >= 0) items.splice(index, 1);
        },
    };
}

test("saved filters replace each cursor page and refresh after notification", async () => {
    const source = fakeSource();
    const list = new SavedFilterList(source);
    const unsubscribe = subscribeSavedFilters(source, () => { void list.load(); });
    await list.load();
    expect(list.snapshot().items).toHaveLength(50);
    expect(list.snapshot().nextCursor).toBe("50");
    await list.load(list.snapshot().nextCursor);
    expect(list.snapshot().items).toHaveLength(50);
    expect(list.snapshot().items[0]?.id).toBe(51);
    await list.load(list.snapshot().nextCursor);
    expect(list.snapshot().items).toHaveLength(20);
    expect(list.snapshot().nextCursor).toBeNull();
    await source.deleteSavedFilter(1);
    notifySavedFilters(source);
    await Promise.resolve();
    expect(list.snapshot().items[0]?.id).toBe(2);
    await source.createSavedFilter({ name: "New crow", filter: {}, view: { layout: "list", groupBy: null, order: "priority", properties: [] } });
    notifySavedFilters(source);
    await Promise.resolve();
    expect(list.snapshot().items).toHaveLength(50);
    unsubscribe();
});

test("saved filter routes distinguish filters and the unfiltered tasks page", () => {
    const plain = { kind: "arcTasks" } as const;
    const first = { kind: "arcTasks", savedFilterId: 1 } as const;
    const second = { kind: "arcTasks", savedFilterId: 2 } as const;
    expect(sameRoute(plain, first)).toBe(false);
    expect(sameRoute(first, second)).toBe(false);
    expect(sameRoute(first, { ...first })).toBe(true);
    let state = reduceRouter(INITIAL_ROUTER, { type: "navigate", route: first });
    state = reduceRouter(state, { type: "navigate", route: second });
    expect(state.history.slice(-2)).toEqual([first, second]);
});

test("saved filter navigation can be rendered with an injected source", () => {
    const html = renderToStaticMarkup(createElement(SavedFilterNav, {
        source: fakeSource(), route: { kind: "arcTasks" }, navigate: () => {},
    }));
    expect(html).toContain('aria-label="Saved filters"');
});
