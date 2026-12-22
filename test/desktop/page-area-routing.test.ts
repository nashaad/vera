import { afterEach, expect, test } from "bun:test";

import { defaultLayout, MAX_TABS, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout, type ResolvedLayout } from "../../clients/ui/src/layout/resolve.ts";
import { GENERIC_PAGE_KIND, pageKindId, pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { openPageServerPath, openListedPage, type PageHost } from "../../clients/ui/src/pagepane/open.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import type { ServedPage } from "../../clients/ui/src/protocol/bridge.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { CORE_CONTAINERS, registerCoreContributions, registerPaneKind } from "../../clients/ui/src/registry/core.ts";

const board: ServedPage = { label: "Board", path: "/x/vera.crow/board", extensionId: "vera.crow", pageId: "board", pane: true, preferredArea: "center" };
const inspector: ServedPage = { label: "Inspector", path: "/x/vera.crow/inspector", extensionId: "vera.crow", pageId: "inspector", preferredArea: "rightPane" };
const notes: ServedPage = { label: "Notes", path: "/x/vera.notes/notes", extensionId: "vera.notes", pageId: "notes", pane: true };
const usage: ServedPage = { label: "Usage", path: "/usage", pane: true, preferredArea: "rightPane" };

afterEach(() => pageTabs.reset());

function harness(initial: LayoutState = defaultLayout()) {
    const registry = new ContributionRegistry();
    registerCoreContributions(registry);
    for (const kind of pageKinds([board, inspector, notes, usage])) registerPaneKind(registry, kind);
    let state = initial;
    const host: PageHost & { layout: ResolvedLayout; state(): LayoutState } = {
        layout: resolveLayout(state, registry.snapshot()),
        dispatch: (action: LayoutAction) => {
            state = reduceLayout(state, action, registry.snapshot());
            host.layout = resolveLayout(state, registry.snapshot());
        },
        state: () => state,
    };
    return host;
}

function areaOf(host: ReturnType<typeof harness>, id: string): "center" | "rightPane" | undefined {
    return (["center", "rightPane"] as const).find((area) => host.state().panes[area].tabs.some((tab) => tab.id === id));
}

test("@core page placement follows saved, call, manifest and default precedence", () => {
    const manifest = harness();
    expect(areaOf(manifest, openPageServerPath(manifest, board, board.path)!)).toBe("center");
    const call = harness();
    expect(openListedPage(call, board, board.path, undefined, "rightPane")).toBe(true);
    expect(call.state().panes.rightPane.tabs).toHaveLength(1);
    const saved = harness({ ...defaultLayout(), pageAreas: { [board.path]: "center" } });
    expect(openListedPage(saved, board, board.path, undefined, "rightPane")).toBe(true);
    expect(saved.state().panes.center.tabs).toHaveLength(1);
    const fallback = harness();
    expect(areaOf(fallback, openPageServerPath(fallback, notes, notes.path)!)).toBe("rightPane");
    expect(fallback.state().pageAreas).toEqual({});
});

test("@core generic extension page overrides are independent and survive a move back to the default", () => {
    const host = harness();
    const id = openPageServerPath(host, inspector, `${inspector.path}?item=1`)!;
    expect(areaOf(host, id)).toBe("rightPane");
    host.dispatch({ type: "moveTabToPane", tab: id, area: "center" });
    expect(host.state().pageAreas).toEqual({ [inspector.path]: "center" });
    host.dispatch({ type: "closeTab", tab: id });
    const other = openPageServerPath(host, board, board.path)!;
    expect(areaOf(host, other)).toBe("center");
    const reopened = openPageServerPath(host, inspector, inspector.path)!;
    expect(areaOf(host, reopened)).toBe("center");
    host.dispatch({ type: "moveTabToPane", tab: reopened, area: "rightPane" });
    expect(host.state().pageAreas[inspector.path]).toBe("rightPane");
});

test("@core an existing tab wins over placement preferences and takes a new query", () => {
    const host = harness();
    expect(openListedPage(host, board, `${board.path}?id=one`, undefined, "rightPane")).toBe(true);
    const tab = host.state().panes.rightPane.tabs[0]!;
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files, area: "rightPane" });
    expect(openListedPage(host, board, `${board.path}?id=two`, undefined, "center")).toBe(true);
    expect(host.state().panes.rightPane.active).toBe(tab.id);
    expect(pageTabs.get(tab.id)).toBe(`${board.path}?id=two`);
    expect(host.state().panes.center.tabs).toHaveLength(0);
});

test("@core every preference falls back to the other available pane and fails only when both are full", () => {
    for (const source of ["saved", "call", "manifest", "default"] as const) {
        const page = source === "default" ? notes : board;
        const preferred = source === "default" ? "rightPane" : "center";
        const initial: LayoutState = source === "saved" ? { ...defaultLayout(), pageAreas: { [page.path]: preferred } } : defaultLayout();
        const host = harness(initial);
        for (let i = 0; i < MAX_TABS; i++) host.dispatch({ type: "openTab", area: preferred, container: CORE_CONTAINERS.files });
        const call = source === "call" ? preferred : undefined;
        expect(openListedPage(host, page, page.path, undefined, call)).toBe(true);
        const other = preferred === "center" ? "rightPane" : "center";
        expect(host.state().panes[other].tabs.some((tab) => tab.container === pageKindId(page.path))).toBe(true);
        host.dispatch({ type: "closeTab", tab: host.state().panes[other].active! });
        for (let i = 0; i < MAX_TABS; i++) host.dispatch({ type: "openTab", area: other, container: CORE_CONTAINERS.files });
        expect(openListedPage(host, page, `${page.path}?new=1`, undefined, call)).toBe(false);
    }
});

test("@core exact requests reuse individual item tabs in their current area", () => {
    const base = defaultLayout();
    const host = harness({ ...base, panes: { ...base.panes, center: { tabs: [{ id: "note-one", container: pageKindId(notes.path), item: { type: "notes.note", id: "one" } }], active: "note-one" } } });
    expect(openListedPage(host, notes, `${notes.path}?note=one`, undefined, "rightPane")).toBe(true);
    expect(host.state().panes.center.tabs.map((tab) => tab.id)).toEqual(["note-one"]);
    expect(host.state().panes.rightPane.tabs).toEqual([]);
});

test("@core an already visible center page is activated when opened again", () => {
    const host = Object.assign(harness(), { centerPage: board.path });
    const id = openPageServerPath(host, board, board.path)!;
    const dispatched: LayoutAction[] = [];
    const observed: PageHost = { ...host, dispatch: (action) => { dispatched.push(action); host.dispatch(action); } };
    expect(openPageServerPath(observed, board, board.path)).toBe(id);
    expect(openListedPage(observed, board, board.path)).toBe(true);
    expect(dispatched).toEqual([{ type: "activateTab", tab: id }, { type: "activateTab", tab: id }]);
});

test("@core opening and reusing a page reveals a hidden right pane", () => {
    const fresh = harness();
    expect(fresh.state().locations.rightPane.visible).toBe(false);
    const opened = openPageServerPath(fresh, notes, notes.path)!;
    expect(areaOf(fresh, opened)).toBe("rightPane");
    expect(fresh.state().locations.rightPane.visible).toBe(true);
    fresh.dispatch({ type: "setLocationVisible", location: "rightPane", visible: false });
    expect(fresh.state().locations.rightPane.visible).toBe(false);
    expect(openPageServerPath(fresh, notes, notes.path)).toBe(opened);
    expect(fresh.state().locations.rightPane.visible).toBe(true);
    expect(fresh.state().panes.rightPane.tabs).toHaveLength(1);
});

test("@core unavailable page kinds use an available generic tab or fail without changing the layout", () => {
    const hiddenKind = pageKindId(board.path);
    const initial = { ...defaultLayout(), hiddenContainers: [hiddenKind] };
    const host = harness(initial);
    expect(openListedPage(host, board, board.path)).toBe(true);
    const tab = host.state().panes.center.tabs[0]!;
    expect(tab.container).toBe(GENERIC_PAGE_KIND);
    expect(tab.pagePath).toBe(board.path);
    const unavailable = harness({ ...initial, hiddenContainers: [hiddenKind, GENERIC_PAGE_KIND] });
    const before = unavailable.state();
    expect(openListedPage(unavailable, board, board.path)).toBe(false);
    expect(unavailable.state()).toBe(before);
    expect(unavailable.state().pageAreas).toEqual({});
});

test("@core the shared page-kind limit spans both panes and still permits reuse", () => {
    const base = defaultLayout();
    const kind = pageKindId(notes.path);
    const note = (id: string) => ({ id, container: kind, item: { type: "notes.note", id } });
    const host = harness({ ...base, panes: {
        center: { tabs: [note("one"), note("two")], active: "one" },
        rightPane: { tabs: [note("three")], active: "three" },
    } });
    const before = host.state();
    expect(openListedPage(host, notes, `${notes.path}?note=new`)).toBe(false);
    expect(host.state()).toBe(before);
    expect(openListedPage(host, notes, `${notes.path}?note=two`, undefined, "rightPane")).toBe(true);
    expect(host.state().panes.center.active).toBe("two");
    expect(host.state().panes.center.tabs).toHaveLength(2);
    expect(host.state().panes.rightPane.tabs).toHaveLength(1);
});

test("@core reloading a page restores its exact address in the same tab", () => {
    const host = harness();
    const exact = `${usage.path}?session=s&window=all`;
    const id = openPageServerPath(host, usage, exact)!;
    expect(areaOf(host, id)).toBe("rightPane");
    const before = pageTabs.reloadCount(id);

    // The page changed its own window while the tab kept the old address.
    expect(openPageServerPath(host, usage, exact, undefined, undefined, true)).toBe(id);
    expect(pageTabs.reloadCount(id)).toBe(before + 1);
    expect(host.state().panes.rightPane.tabs).toHaveLength(1);

    pageTabs.show(id, `${usage.path}?window=7d`);
    expect(openPageServerPath(host, usage, exact, undefined, undefined, true)).toBe(id);
    expect(pageTabs.get(id)).toBe(exact);
    expect(pageTabs.reloadCount(id)).toBe(before + 2);
    expect(host.state().panes.rightPane.tabs).toHaveLength(1);
});

test("@core a transient generic tab records its page identity without its query", () => {
    const host = harness();
    const id = openPageServerPath(host, inspector, `${inspector.path}?item=1`)!;
    expect(host.state().panes.rightPane.tabs[0]?.container).toBe(GENERIC_PAGE_KIND);
    host.dispatch({ type: "moveTabToPane", tab: id, area: "center" });
    expect(host.state().pageAreas).toEqual({ [inspector.path]: "center" });
});

test("@core a page address open in either area is focused, whatever its query order", () => {
    const host = harness();
    const first = openPageServerPath(host, board, `${board.path}?board=a&view=1`)!;
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files, area: "center" });
    expect(openPageServerPath(host, board, `${board.path}?view=1&board=a`)).toBe(first);
    expect(host.state().panes.center.tabs.filter((tab) => tab.container === pageKindId(board.path))).toHaveLength(1);
    expect(host.state().panes.center.active).toBe(first);
    const other = openPageServerPath(host, board, `${board.path}?board=b`)!;
    expect(other).not.toBe(first);
});

test("@core page addresses compare repeated keys, an empty query and the fragment", () => {
    const host = harness();
    const repeated = openPageServerPath(host, board, `${board.path}?tag=a&tag=b`)!;
    expect(openPageServerPath(host, board, `${board.path}?tag=a&tag=b`)).toBe(repeated);
    expect(openPageServerPath(host, board, `${board.path}?tag=b&tag=a`)).not.toBe(repeated);
    const second = harness();
    const fragment = openPageServerPath(second, board, `${board.path}?x=1#top`)!;
    expect(openPageServerPath(second, board, `${board.path}?x=1#top`)).toBe(fragment);
    expect(openPageServerPath(second, board, `${board.path}?x=1#end`)).not.toBe(fragment);
    const third = harness();
    const bare = openPageServerPath(third, board, `${board.path}?`)!;
    expect(openPageServerPath(third, board, `${board.path}?`)).toBe(bare);
    expect(openPageServerPath(third, board, board.path)).toBe(bare);
});
