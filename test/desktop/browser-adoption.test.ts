import { expect, test } from "bun:test";
import { placeBrowserPages } from "../../clients/ui/src/browser/adoption.ts";
import type { BrowserTab } from "../../clients/ui/src/browser/native-types.ts";

function tab(id: number, opener?: number): BrowserTab {
    return { id, ...(opener === undefined ? {} : { opener }), title: "", url: "", back: false, forward: false };
}

test("browser adoption follows opener and falls back without evicting", () => {
    const native = [tab(1), tab(2, 1), tab(3, 1), tab(4)];
    expect(placeBrowserPages([2, 3, 4], native, { source: 1 }, { source: "center" }, { center: 1, rightPane: 2 })).toEqual([
        { page: 2, area: "center" },
        { page: 3, area: "rightPane" },
        { page: 4, area: "rightPane" },
    ]);
});

test("browser adoption prefers right without a known origin and respects capacity", () => {
    expect(placeBrowserPages([2, 3, 4], [tab(2, 99), tab(3), tab(4)], {}, {}, { center: 1, rightPane: 1 })).toEqual([
        { page: 2, area: "rightPane" },
        { page: 3, area: "center" },
    ]);
});

test("browser adoption resolves an opener appearing later without changing activation order", () => {
    expect(placeBrowserPages([3, 2], [tab(1), tab(2, 1), tab(3, 2)], { source: 1 }, { source: "center" }, { center: 2, rightPane: 2 })).toEqual([
        { page: 3, area: "center" },
        { page: 2, area: "center" },
    ]);
});

test("browser adoption terminates on cyclic opener data", () => {
    expect(placeBrowserPages([2, 3], [tab(2, 3), tab(3, 2)], {}, {}, { center: 1, rightPane: 1 })).toEqual([
        { page: 2, area: "center" },
        { page: 3, area: "rightPane" },
    ]);
});
