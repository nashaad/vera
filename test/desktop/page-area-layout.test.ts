import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { LayoutStore, layoutPath } from "../../clients/desktop/src/layout-store.ts";
import { defaultLayout, type LayoutState, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout } from "../../clients/ui/src/layout/reducer.ts";
import { forSave, parseLayout } from "../../clients/ui/src/layout/saved.ts";

const homes: string[] = [];
afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function storePath(): string {
    const home = mkdtempSync(join(tmpdir(), "vera-page-area-"));
    homes.push(home);
    const path = layoutPath(home);
    mkdirSync(dirname(path), { recursive: true });
    return path;
}

const notes = "page:/x/vera.notes/notes";
const generic = "page.generic";
const registry: RegistrySnapshot = {
    containers: [notes, generic, "core.files"].map((id) => ({ id, title: id, icon: "page", location: "rightPane" as const })),
    views: [notes, generic, "core.files"].map((id) => ({ id, title: id, container: id })),
};

function opening(state: LayoutState, id: string, kind: string, area: "center" | "rightPane", pagePath?: string): LayoutState {
    return reduceLayout(state, { type: "openTab", tab: id, container: kind, area, ...(pagePath === undefined ? {} : { pagePath }) }, registry);
}

function move(state: LayoutState, tab: string, area: "center" | "rightPane", exchange?: string): LayoutState {
    return reduceLayout(state, { type: "moveTabToPane", tab, area, ...(exchange === undefined ? {} : { exchange }) }, registry);
}

test("@core explicit page moves remember only canonical kinds and reordering does not", () => {
    let state = opening(defaultLayout(), "note", notes, "rightPane");
    state = opening(state, "generic", generic, "rightPane", "/x/vera.crow/board");
    expect(state.pageAreas).toEqual({});
    state = move(state, "note", "center");
    expect(state.pageAreas).toEqual({ "/x/vera.notes/notes": "center" });
    state = move(state, "generic", "center");
    expect(state.pageAreas).toEqual({ "/x/vera.notes/notes": "center", "/x/vera.crow/board": "center" });
    const reordered = reduceLayout(state, { type: "moveTab", tab: "note", index: 1 }, registry);
    expect(reordered.pageAreas).toEqual(state.pageAreas);
    state = move(reordered, "note", "rightPane");
    expect(state.pageAreas["/x/vera.notes/notes"]).toBe("rightPane");
    expect(Object.keys(state.pageAreas)).toEqual(["/x/vera.crow/board", "/x/vera.notes/notes"]);
    expect(reduceLayout(state, { type: "resetLayout" }, registry).pageAreas).toEqual({});
});

test("@core exchange records both moved pages and a refused move records nothing", () => {
    let state = opening(defaultLayout(), "a", notes, "rightPane");
    state = opening(state, "b", generic, "center", "/x/vera.crow/board");
    const exchanged = move(state, "a", "center", "b");
    expect(exchanged.pageAreas).toEqual({ "/x/vera.crow/board": "rightPane", "/x/vera.notes/notes": "center" });
    expect(move(exchanged, "missing", "rightPane")).toBe(exchanged);
    expect(move(exchanged, "a", "center")).toBe(exchanged);
});

test("@core layout store migrates v1, round-trips v2 overrides and reset, and drops transient tabs", () => {
    const path = storePath();
    writeFileSync(path, JSON.stringify({ version: 1, tabs: [], pageAreas: { "/x/vera.old/page": "center" } }));
    const store = new LayoutStore(path);
    let state = store.load()!;
    expect(state.pageAreas).toEqual({});
    state = opening(state, "generic", generic, "rightPane", "/x/vera.crow/board");
    state = move(state, "generic", "center");
    expect(store.save(forSave(state, (kind) => kind === generic))).toBe(true);
    const reopened = new LayoutStore(path).load()!;
    expect(reopened.pageAreas).toEqual({ "/x/vera.crow/board": "center" });
    expect(reopened.panes.center.tabs).toEqual([]);
    expect(new LayoutStore(path).save(reduceLayout(reopened, { type: "resetLayout" }, registry))).toBe(true);
    expect(new LayoutStore(path).load()!.pageAreas).toEqual({});
});

test("@core malformed and oversized saved overrides keep the latest valid 512", () => {
    const path = storePath();
    const entries: Record<string, unknown> = {
        bad: "center", "/x/vera.crow/page?query=1": "center", "/x/vera.crow/page": "left", "/x/VERA/page": "center",
    };
    for (let i = 0; i < 530; i++) entries[`/x/crow/p${i}`] = i % 2 === 0 ? "center" : "rightPane";
    writeFileSync(path, JSON.stringify({ version: 2, pageAreas: entries }));
    const loaded = new LayoutStore(path).load()!;
    expect(Object.keys(loaded.pageAreas)).toHaveLength(512);
    expect(Object.keys(loaded.pageAreas)[0]).toBe("/x/crow/p18");
    expect(loaded.pageAreas["/x/crow/p529"]).toBe("rightPane");
    for (const invalid of [null, [], "center", 1]) expect(parseLayout({ version: 2, pageAreas: invalid })!.pageAreas).toEqual({});
});

test("@core longest desktop page identities fit in the layout store and oversized files are refused", () => {
    const path = storePath();
    const areas: Record<string, "center"> = {};
    for (let i = 0; i < 512; i++) {
        const extension = `c${String(i).padStart(3, "0")}${"a".repeat(196)}`;
        areas[`/x/${extension}/${"p".repeat(32)}`] = "center";
    }
    const store = new LayoutStore(path);
    expect(store.save({ ...defaultLayout(), pageAreas: areas })).toBe(true);
    expect(Object.keys(new LayoutStore(path).load()!.pageAreas)).toHaveLength(512);
    writeFileSync(path, JSON.stringify({ version: 2, padding: "x".repeat(262_144) }));
    expect(new LayoutStore(path).load()).toBeUndefined();
    expect(parseLayout({ version: 2, pageAreas: { [`/x/${"a".repeat(201)}/page`]: "center" } })!.pageAreas).toEqual({});
});

test("@core moving more than the cap evicts the least recently set page kind", () => {
    let state = defaultLayout();
    for (let i = 0; i < 513; i++) {
        state = opening(state, `tab-${i}`, generic, "rightPane", `/x/crow/p${i}`);
        state = move(state, `tab-${i}`, "center");
        state = reduceLayout(state, { type: "closeTab", tab: `tab-${i}` }, registry);
    }
    expect(Object.keys(state.pageAreas)).toHaveLength(512);
    expect(state.pageAreas["/x/crow/p0"]).toBeUndefined();
    expect(state.pageAreas["/x/crow/p512"]).toBe("center");
});
