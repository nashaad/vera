import { beforeEach, expect, test } from "bun:test";

import { registerArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import { arcWorkbenchNeedsWarning } from "../../clients/ui/src/pages/arc/guard-navigation.ts";
import { ROUTE_PANE_KIND } from "../../clients/ui/src/pages/pane-route.ts";
import { currentRoute, type Route } from "../../clients/ui/src/pages/routes.ts";
import { countedTabs } from "../../clients/ui/src/layout/content.ts";
import { defaultLayout, type LayoutState, type PaneTab, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import type { LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { isPreviewTab, previewedTaskId } from "../../clients/ui/src/layout/preview.ts";
import { canOpenTab, resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { forSave, parseLayout } from "../../clients/ui/src/layout/saved.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { ClosedTabs } from "../../clients/ui/src/workbench/closed-tabs.ts";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const FILES = "core.files";
const WIDTH = 440;
const registry: RegistrySnapshot = {
    containers: [
        { id: FILES, title: "Files", icon: "files", location: "rightPane" },
        { id: ROUTE_PANE_KIND, title: "Page", icon: "files", location: "rightPane" },
    ],
    views: [
        { id: FILES, title: "Files", container: FILES },
        { id: ROUTE_PANE_KIND, title: "Page", container: ROUTE_PANE_KIND },
    ],
};

interface StartOptions {
    readonly center?: readonly PaneTab[];
    readonly right?: readonly PaneTab[];
    readonly rightVisible?: boolean;
    readonly reg?: RegistrySnapshot;
}

function fileTab(id: string): PaneTab {
    return { id, container: FILES };
}

function routeTab(id: string, taskId: string): PaneTab {
    return { id, container: ROUTE_PANE_KIND, route: { kind: "arcTask", taskId } };
}

function searchTab(id: string): PaneTab {
    return { id, container: ROUTE_PANE_KIND, route: { kind: "search" } };
}

// A center and a right pane of two file tabs, the right pane's last tab selected and the pane open unless asked.
function start(options: StartOptions = {}): WorkbenchState {
    const base = defaultLayout();
    const center = options.center ?? [fileTab("center")];
    const right = options.right ?? [fileTab("r1"), fileTab("r2")];
    const layout: LayoutState = {
        ...base,
        locations: { ...base.locations, rightPane: { visible: options.rightVisible ?? true, size: WIDTH } },
        panes: {
            center: { tabs: center, active: center[0]?.id },
            rightPane: { tabs: right, active: right.at(-1)?.id },
        },
    };
    return initialWorkbenchState(layout, undefined, options.reg ?? registry);
}

function run(state: WorkbenchState, action: WorkbenchAction, reg: RegistrySnapshot = registry): WorkbenchState {
    return reduceWorkbench(state, action, reg);
}

function act(state: WorkbenchState, action: LayoutAction, reg: RegistrySnapshot = registry): WorkbenchState {
    return run(state, { type: "layout", action }, reg);
}

function preview(state: WorkbenchState, taskId: string, reg: RegistrySnapshot = registry): WorkbenchState {
    return act(state, { type: "previewTask", taskId }, reg);
}

function resize(state: WorkbenchState, size: number): WorkbenchState {
    return act(state, { type: "resizeLocation", location: "rightPane", size });
}

function previewId(state: WorkbenchState): string {
    const id = state.layout.preview?.tab;
    if (id === undefined) throw new Error("no preview is open");
    return id;
}

function rightIds(state: WorkbenchState): string[] {
    return state.layout.panes.rightPane.tabs.map((tab) => tab.id);
}

function centerIds(state: WorkbenchState): string[] {
    return state.layout.panes.center.tabs.map((tab) => tab.id);
}

function rightActive(state: WorkbenchState): string | undefined {
    return state.layout.panes.rightPane.active;
}

function rightVisible(state: WorkbenchState): boolean {
    return state.layout.locations.rightPane.visible;
}

function rightWidth(state: WorkbenchState): number {
    return state.layout.locations.rightPane.size;
}

function expectRightRestored(state: WorkbenchState, tabs: readonly string[], active: string): void {
    expect(state.layout.preview).toBeUndefined();
    expect(rightIds(state)).toEqual([...tabs]);
    expect(rightActive(state)).toBe(active);
    expect(rightWidth(state)).toBe(WIDTH);
}

beforeEach(() => {
    pageTabs.reset();
});

test("@core three previews in a row, then end: tabs, selection, width and visibility come back as they were", () => {
    let state = start();
    state = preview(state, "T1");
    const first = previewId(state);
    state = resize(state, 300);
    state = preview(state, "T2");
    state = resize(state, 620);
    state = preview(state, "T3");
    state = resize(state, 500);
    expect(previewId(state)).toBe(first);
    expect(rightIds(state)).toEqual(["r1", "r2", first]);
    expect(state.layout.preview).toEqual({
        tab: previewId(state),
        previousActive: "r2",
        previousVisible: true,
        previousSize: WIDTH,
    });
    state = act(state, { type: "endPreview" });
    expectRightRestored(state, ["r1", "r2"], "r2");
    expect(rightVisible(state)).toBe(true);
    expect(centerIds(state)).toEqual(["center"]);
});

test("@core a task link elsewhere opens in the center while the same task is previewed", () => {
    let state = start({ center: [searchTab("c1")] });
    state = preview(state, "T1");
    const tab = previewId(state);
    state = run(state, { type: "router", action: { type: "navigate", route: { kind: "arcTask", taskId: "T1" } } });
    const opened = centerIds(state).find((id) => id !== "c1");
    expect(opened).toBeDefined();
    expect(centerIds(state)).toEqual(["c1", opened!]);
    expect(state.layout.panes.center.active).toBe(opened);
    expect(state.layout.panes.center.tabs.at(-1)?.route).toEqual({ kind: "arcTask", taskId: "T1" });
    expect(state.layout.preview?.tab).toBe(tab);
    expect(rightIds(state)).toContain(tab);
    expect(currentRoute(state.router)).toEqual({ kind: "arcTask", taskId: "T1" });
});

test("moving the preview to the center by moveContent keeps its id and Back returns to the page before", () => {
    let state = start({ center: [searchTab("c1")] });
    state = preview(state, "T1");
    const tab = previewId(state);
    state = run(state, {
        type: "moveContent",
        from: "rightPane",
        tab,
        expectedCenter: "c1",
        expectedRoute: currentRoute(state.router),
    });
    expect(state.layout.preview).toBeUndefined();
    expect(centerIds(state)).toEqual(["c1", tab]);
    expect(state.layout.panes.center.active).toBe(tab);
    expect(rightIds(state)).toEqual(["r1", "r2"]);
    expect(rightActive(state)).toBe("r2");
    expect(currentRoute(state.router)).toEqual({ kind: "arcTask", taskId: "T1" });
    state = run(state, { type: "router", action: { type: "back" } });
    expect(currentRoute(state.router)).toEqual({ kind: "search" });
    expect(state.layout.panes.center.active).toBe("c1");
    expect(centerIds(state)).toEqual(["c1", tab]);
});

test("moving the preview to the center by openItem keeps its id and Back returns to the page before", () => {
    let state = start({ center: [searchTab("c1")] });
    state = preview(state, "T1");
    const tab = previewId(state);
    state = run(state, { type: "openItem", itemType: "pane.tab", id: tab, area: "center" });
    expect(state.layout.preview).toBeUndefined();
    expect(centerIds(state)).toEqual(["c1", tab]);
    expect(state.layout.panes.center.active).toBe(tab);
    expect(currentRoute(state.router)).toEqual({ kind: "arcTask", taskId: "T1" });
    state = run(state, { type: "router", action: { type: "back" } });
    expect(currentRoute(state.router)).toEqual({ kind: "search" });
    expect(state.layout.panes.center.active).toBe("c1");
});

test("a full center takes a previewed task page without giving up a tab", () => {
    const reg: RegistrySnapshot = { ...registry, centerTabs: { max: 2, projectMax: 1, inProject: false } };
    let state = start({ center: [fileTab("c1"), fileTab("c2")], reg });
    state = preview(state, "T1", reg);
    const tab = previewId(state);
    state = run(state, {
        type: "moveContent",
        from: "rightPane",
        tab,
        expectedCenter: "c1",
        expectedRoute: currentRoute(state.router),
    }, reg);
    expect(centerIds(state)).toEqual(["c1", "c2", tab]);
    expect(state.layout.panes.center.active).toBe(tab);
    expect(rightIds(state)).toEqual(["r1", "r2"]);
    expect(rightActive(state)).toBe("r2");
    expect(state.layout.preview).toBeUndefined();
});

test("a project whose center is full still takes a previewed tab", () => {
    const reg: RegistrySnapshot = { ...registry, centerTabs: { max: 4, projectMax: 1, inProject: true } };
    let state = start({ center: [fileTab("c1")], reg });
    state = preview(state, "T1", reg);
    const tab = previewId(state);
    state = run(state, {
        type: "moveContent",
        from: "rightPane",
        tab,
        expectedCenter: "c1",
        expectedRoute: currentRoute(state.router),
    }, reg);
    expect(centerIds(state)).toEqual(["c1", tab]);
    expect(state.layout.preview).toBeUndefined();
});

test("closing the preview tab puts the pane back", () => {
    let state = start();
    state = preview(state, "T1");
    state = resize(state, 300);
    state = act(state, { type: "closeTab", tab: previewId(state) });
    expectRightRestored(state, ["r1", "r2"], "r2");
    expect(rightVisible(state)).toBe(true);
});

test("hiding the right pane during a preview keeps it hidden and restores the selection", () => {
    let state = start();
    state = preview(state, "T1");
    state = act(state, { type: "setLocationVisible", location: "rightPane", visible: false });
    expect(state.layout.preview).toBeUndefined();
    expect(rightIds(state)).toEqual(["r1", "r2"]);
    expect(rightActive(state)).toBe("r2");
    expect(rightVisible(state)).toBe(false);
    expect(rightWidth(state)).toBe(WIDTH);
});

test("choosing another right-pane tab ends the preview, keeps that tab selected and restores the width", () => {
    let state = start();
    state = preview(state, "T1");
    state = resize(state, 300);
    state = act(state, { type: "activateTab", tab: "r1" });
    expect(state.layout.preview).toBeUndefined();
    expect(rightIds(state)).toEqual(["r1", "r2"]);
    expect(rightActive(state)).toBe("r1");
    expect(rightVisible(state)).toBe(true);
    expect(rightWidth(state)).toBe(WIDTH);
});

test("a change that leaves the preview selected keeps the preview", () => {
    let state = start();
    state = preview(state, "T1");
    const tab = previewId(state);
    state = resize(state, 500);
    expect(previewId(state)).toBe(tab);
    expect(rightActive(state)).toBe(tab);
});

test("a pane that was closed before a preview is closed again after it", () => {
    let state = start({ rightVisible: false });
    state = preview(state, "T1");
    expect(rightVisible(state)).toBe(true);
    state = act(state, { type: "endPreview" });
    expectRightRestored(state, ["r1", "r2"], "r2");
    expect(rightVisible(state)).toBe(false);
});

test("previewing the task that is already previewed returns the same state", () => {
    const once = preview(start(), "T1");
    expect(preview(once, "T1")).toBe(once);
});

test("a task previewed by its full id is not previewed again by its short one", () => {
    const once = preview(start(), "nash/mbp/1");
    expect(preview(once, "mbp-1")).toBe(once);
});

test("a task open in the center by its full id is shown again when it is opened by its short one", () => {
    const state = start({ center: [routeTab("c1", "nash/mbp/1"), fileTab("c2")] });
    const other = act(state, { type: "activateTab", tab: "c2" });
    const opened = run(other, { type: "router", action: { type: "navigate", route: { kind: "arcTask", taskId: "mbp-1" } } });
    expect(centerIds(opened)).toEqual(["c1", "c2"]);
    expect(opened.layout.panes.center.active).toBe("c1");
    expect(currentRoute(opened.router)).toEqual({ kind: "arcTask", taskId: "nash/mbp/1" });
});

test("a full pane of 16 tabs takes a preview and gives it back", () => {
    const right = Array.from({ length: 16 }, (_, index) => fileTab(`r${index + 1}`));
    let state = start({ right });
    state = preview(state, "T1");
    expect(rightIds(state)).toHaveLength(17);
    expect(rightActive(state)).toBe(previewId(state));
    state = act(state, { type: "endPreview" });
    expect(rightIds(state)).toEqual(right.map((tab) => tab.id));
    expect(rightActive(state)).toBe("r16");
    expect(rightWidth(state)).toBe(WIDTH);
});

test("a preview is refused when the page container is hidden or not registered", () => {
    const hidden = act(start(), { type: "setContainerHidden", container: ROUTE_PANE_KIND, hidden: true });
    expect(preview(hidden, "T1")).toBe(hidden);
    const base = start();
    const withoutPage: RegistrySnapshot = {
        containers: registry.containers.filter((container) => container.id !== ROUTE_PANE_KIND),
        views: registry.views.filter((view) => view.id !== ROUTE_PANE_KIND),
    };
    expect(preview(base, "T1", withoutPage)).toBe(base);
});

test("a draft in a previewed task triggers the unsaved-draft warning when another task is previewed", () => {
    const state = preview(start(), "T1");
    const draftTab = previewId(state);
    const unregister = registerArcDraft({
        tab: draftTab,
        isDirty: () => true,
        isSaving: () => false,
        discard: () => {},
    });
    try {
        const next = preview(state, "T2");
        expect(arcWorkbenchNeedsWarning(state, next)).toBe(true);
        expect(arcWorkbenchNeedsWarning(state, preview(state, "T1"))).toBe(false);
    } finally {
        unregister();
    }
    expect(arcWorkbenchNeedsWarning(state, preview(state, "T2"))).toBe(false);
});

test("saving ends the preview: the saved pane is the pane as it was", () => {
    let state = start({ rightVisible: false });
    state = preview(state, "T1");
    const saved = forSave(state.layout, () => false);
    expect(saved.preview).toBeUndefined();
    expect(saved.locations.rightPane.visible).toBe(false);
    expect(saved.locations.rightPane.size).toBe(WIDTH);
    expect(saved.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["r1", "r2"]);
    expect(saved.panes.rightPane.active).toBe("r2");
});

test("parsing a saved layout never reads a preview", () => {
    const state = preview(start(), "T1");
    const written = JSON.parse(JSON.stringify(state.layout)) as unknown;
    expect(written).toHaveProperty("preview");
    expect(parseLayout(written)?.preview).toBeUndefined();
});

test("reopen closed tab never brings a preview back, but a closed right-pane tab is still offered", () => {
    const before = preview(start(), "T1");
    const previewClosed = new ClosedTabs();
    previewClosed.record(before, act(before, { type: "closeTab", tab: previewId(before) }));
    expect(previewClosed.peek(undefined)).toBeUndefined();

    const tabClosed = new ClosedTabs();
    tabClosed.record(before, act(before, { type: "closeTab", tab: "r2" }));
    expect(tabClosed.peek(undefined)?.entry.tab.id).toBe("r2");
});

test("a pane that only a preview opened stays closed after a room is left", () => {
    let state = start({ rightVisible: false });
    state = preview(state, "T1");
    state = act(state, { type: "openWithRoom", container: FILES, tab: "room", hideSidebar: true });
    expect(state.layout.preview).toBeUndefined();
    expect(state.layout.room?.tab).toBe("room");
    expect(state.layout.room?.rightPane).toBe(false);
    expect(rightVisible(state)).toBe(false);
    state = act(state, { type: "activateTab", tab: "center" });
    expect(state.layout.room).toBeUndefined();
    expect(rightVisible(state)).toBe(false);
});

test("closing the tab that was selected before the preview leaves another right-pane tab selected", () => {
    let state = start();
    state = preview(state, "T1");
    state = act(state, { type: "closeTab", tab: "r2" });
    expect(rightIds(state)).toEqual(["r1", previewId(state)]);
    state = act(state, { type: "endPreview" });
    expect(state.layout.preview).toBeUndefined();
    expect(rightIds(state)).toEqual(["r1"]);
    expect(rightActive(state)).toBe("r1");
    expect(rightWidth(state)).toBe(WIDTH);
});

test("the previewed tab's route is an arc task route", () => {
    const route: Route | undefined = previewTabRoute(preview(start(), "T1"));
    expect(route).toEqual({ kind: "arcTask", taskId: "T1" });
});

test("a preview from Home after a page shown alone records the pane as it is, not as the room hid it", () => {
    const inRoom = act(start({ center: [fileTab("center"), fileTab("note")] }), {
        type: "openWithRoom", container: FILES, tab: "note", hideSidebar: false,
    });
    const onHome = run(inRoom, { type: "router", action: { type: "navigate", route: { kind: "arcHome" } } });
    const previewed = preview(onHome, "T1");
    expect(previewed.layout.preview?.previousVisible).toBe(true);
    const ended = act(previewed, { type: "endPreview" });
    expect(ended.layout.locations.rightPane).toEqual({ visible: true, size: WIDTH });
});

function previewTabRoute(state: WorkbenchState): Route | undefined {
    return state.layout.panes.rightPane.tabs.find((tab) => tab.id === previewId(state))?.route;
}

test("a page shown after a room brings the right pane back before its preview opens", () => {
    const inRoom = act(start({ center: [fileTab("center"), fileTab("note")] }), {
        type: "openWithRoom", container: FILES, tab: "note", hideSidebar: false,
    });
    expect(inRoom.layout.room?.rightPane).toBe(true);
    expect(inRoom.layout.locations.rightPane.visible).toBe(false);

    const onPage = run(inRoom, { type: "router", action: { type: "navigate", route: { kind: "arcTasks" } } });
    expect(onPage.layout.room).toBeUndefined();
    expect(onPage.layout.locations.rightPane.visible).toBe(true);

    const ended = act(preview(onPage, "mbp-1"), { type: "endPreview" });
    expect(ended.layout.locations.rightPane).toEqual({ visible: true, size: WIDTH });
    expect(ended.layout.panes.rightPane.active).toBe("r2");
});

test("hiding the right pane during a preview selects the tab that was selected before it", () => {
    let state = act(start({ right: [fileTab("r1"), fileTab("r2"), fileTab("r3")] }), { type: "activateTab", tab: "r1" });
    state = preview(state, "T1");
    state = act(state, { type: "setLocationVisible", location: "rightPane", visible: false });
    expect(rightIds(state)).toEqual(["r1", "r2", "r3"]);
    expect(rightActive(state)).toBe("r1");
});

for (const rightWasVisible of [true, false]) {
    const pane = rightWasVisible ? "an open pane" : "a pane that was closed";
    const begin = (): WorkbenchState => preview(start({ center: [fileTab("c1"), fileTab("c2")], rightVisible: rightWasVisible }), "T1");

    function expectMovedBesideTheOthers(state: WorkbenchState): void {
        expectRightRestored(state, ["r1", "r2", "c1"], "c1");
        expect(rightVisible(state)).toBe(true);
        expect(centerIds(state)).toEqual(["c2"]);
    }

    test(`moving a center tab to the right pane by moveContent ends the preview and shows that tab, with ${pane}`, () => {
        const state = begin();
        const shown = { tab: previewId(state), route: { kind: "arcTask" as const, taskId: "T1" } };
        expectMovedBesideTheOthers(run(state, { type: "moveContent", from: "center", tab: "c1", shown }));
    });

    test(`moving a center tab to the right pane by openItem ends the preview and shows that tab, with ${pane}`, () => {
        expectMovedBesideTheOthers(run(begin(), { type: "openItem", area: "rightPane", itemType: "pane.tab", id: "c1" }));
    });
}

test("a preview takes none of the pane's 16 places", () => {
    const right = Array.from({ length: 15 }, (_, index) => fileTab(`r${index + 1}`));
    const previewing = preview(start({ right }), "T1");
    expect(canOpenTab(resolveLayout(previewing.layout, registry), FILES)).toBe(true);

    const opened = act(previewing, { type: "openTab", area: "rightPane", container: FILES });
    expect(opened.layout.preview).toBeUndefined();
    expect(rightIds(opened)).toHaveLength(16);
    expect(canOpenTab(resolveLayout(opened.layout, registry), FILES)).toBe(false);

    const moved = act(previewing, { type: "moveTabToPane", tab: "center", area: "rightPane" });
    expect(rightIds(moved)).toEqual([...right.map((tab) => tab.id), "center"]);
    expect(act(preview(opened, "T1"), { type: "openTab", area: "rightPane", container: FILES }).layout.panes.rightPane.tabs).toHaveLength(17);
});

test("switching between three tasks keeps one tab with one id and one position", () => {
    let state = start({ right: [fileTab("r1"), fileTab("r2"), fileTab("r3")] });
    state = act(state, { type: "activateTab", tab: "r1" });
    state = preview(state, "T1");
    const tab = previewId(state);
    const seq = state.layout.tabSeq;
    state = preview(state, "T2");
    state = preview(state, "T3");
    expect(previewId(state)).toBe(tab);
    expect(rightIds(state)).toEqual(["r1", "r2", "r3", tab]);
    expect(previewedTaskId(state.layout)).toBe("T3");
    expect(state.layout.tabSeq).toBe(seq);
    expect(state.layout.preview?.previousActive).toBe("r1");
});

test("a kept tab is selected instead of a duplicate, and ending the preview restores the pane as it was", () => {
    let state = start({ right: [fileTab("r1"), routeTab("k1", "T1")], rightVisible: false });
    state = resize(state, 300);
    state = preview(state, "T1");
    expect(rightIds(state)).toEqual(["r1", "k1"]);
    expect(state.layout.preview).toEqual({
        tab: "k1",
        kept: true,
        previousActive: "k1",
        previousVisible: false,
        previousSize: 300,
    });
    expect(rightVisible(state)).toBe(true);
    expect(rightActive(state)).toBe("k1");
    state = act(state, { type: "endPreview" });
    expect(state.layout.preview).toBeUndefined();
    expect(rightIds(state)).toEqual(["r1", "k1"]);
    expect(rightActive(state)).toBe("k1");
    expect(rightVisible(state)).toBe(false);
    expect(rightWidth(state)).toBe(300);
});

test("a kept tab counts toward the pane limit and a temporary one does not", () => {
    const state = start({ right: [fileTab("r1"), routeTab("k1", "T1")] });
    expect(countedTabs(preview(state, "T1").layout, "rightPane")).toBe(2);
    expect(countedTabs(preview(state, "T2").layout, "rightPane")).toBe(2);
});

test("a kept tab stays when another task is previewed, and the new preview is added at the end with the same origin", () => {
    let state = start({ right: [fileTab("r1"), routeTab("k1", "T1")] });
    state = act(state, { type: "activateTab", tab: "r1" });
    state = resize(state, 300);
    state = preview(state, "T1");
    expect(state.layout.preview?.kept).toBe(true);
    state = preview(state, "T2");
    const added = previewId(state);
    expect(rightIds(state)).toEqual(["r1", "k1", added]);
    expect(state.layout.preview).toEqual({
        tab: added,
        previousActive: "r1",
        previousVisible: true,
        previousSize: 300,
    });
    expect(isPreviewTab(state.layout, "k1")).toBe(false);
    expect(isPreviewTab(state.layout, added)).toBe(true);
    state = act(state, { type: "endPreview" });
    expect(rightIds(state)).toEqual(["r1", "k1"]);
    expect(rightActive(state)).toBe("r1");
    expect(rightWidth(state)).toBe(300);
});

test("a kept tab, then another task, then end leaves only the kept tab", () => {
    let state = start({ right: [fileTab("r1"), routeTab("k1", "T1")] });
    state = act(state, { type: "activateTab", tab: "r1" });
    state = preview(state, "T1");
    state = preview(state, "T2");
    state = act(state, { type: "endPreview" });
    expect(state.layout.preview).toBeUndefined();
    expect(rightIds(state)).toEqual(["r1", "k1"]);
    expect(rightActive(state)).toBe("r1");
    expect(rightWidth(state)).toBe(WIDTH);
});

test("closing a kept tab brings the pane back as it was", () => {
    let state = start({ right: [fileTab("r1"), routeTab("k1", "T1")] });
    state = preview(state, "T1");
    state = resize(state, 300);
    state = act(state, { type: "closeTab", tab: "k1" });
    expect(state.layout.preview).toBeUndefined();
    expect(rightIds(state)).toEqual(["r1"]);
    expect(rightActive(state)).toBe("r1");
    expect(rightWidth(state)).toBe(WIDTH);
});

test("saving during a kept preview keeps the tab", () => {
    let state = start({ right: [fileTab("r1"), routeTab("k1", "T1")] });
    state = preview(state, "T1");
    const saved = forSave(state.layout, () => false);
    expect(saved.preview).toBeUndefined();
    expect(saved.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["r1", "k1"]);
    expect(saved.panes.rightPane.active).toBe("k1");
});

test("a short task id and its full id select the same permanent tab", () => {
    let state = start({ right: [fileTab("r1"), routeTab("k1", "nash/mbp/1")] });
    state = act(state, { type: "activateTab", tab: "r1" });
    state = preview(state, "mbp-1");
    expect(rightIds(state)).toEqual(["r1", "k1"]);
    expect(state.layout.preview?.tab).toBe("k1");
    expect(rightActive(state)).toBe("k1");
});

test("a draft in a kept tab is not lost when another task is previewed", () => {
    const state = preview(start({ right: [fileTab("r1"), routeTab("k1", "T1")] }), "T1");
    const unregister = registerArcDraft({
        tab: "k1",
        isDirty: () => true,
        isSaving: () => false,
        discard: () => {},
    });
    try {
        expect(arcWorkbenchNeedsWarning(state, preview(state, "T2"))).toBe(false);
    } finally {
        unregister();
    }
});
