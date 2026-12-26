import { expect, test } from "bun:test";

import { NOTES_PAGE_PATH } from "../../extensions/notes/desktop-placement.ts";
import { leastRecentCenterTab } from "../../clients/ui/src/layout/center-tabs.ts";
import { defaultLayout, type PaneTab, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { isPageTab } from "../../clients/ui/src/layout/full-page.ts";
import type { LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { pageKindId } from "../../clients/ui/src/pagepane/kinds.ts";
import { ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../../clients/ui/src/pages/pane-route.ts";
import { currentRoute, type Route } from "../../clients/ui/src/pages/routes.ts";
import { fullPageShown, initialWorkbenchState, reduceWorkbench, rightPaneAllowed, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const NOTES_KIND = pageKindId(NOTES_PAGE_PATH);
const BOARD_KIND = pageKindId("/whiteboard/");
const kinds = ["core.chat", "core.files", ROUTE_PANE_KIND, SETTINGS_PANE_KIND, NOTES_KIND, BOARD_KIND];

function registryWith(max: number, inProject = false): RegistrySnapshot {
    return {
        containers: kinds.map((id) => ({ id, title: id, icon: id, location: "rightPane" as const })),
        views: kinds.map((id) => ({ id, title: id, container: id })),
        centerTabs: { max, projectMax: 1, inProject },
    };
}

const registry = registryWith(4);
const work: Route = { kind: "work" };
const plugins: Route = { kind: "customize" };
const arc: Route = { kind: "arcTasks" };
const notes: Route = { kind: "extension", path: NOTES_PAGE_PATH, title: "Notes" };
const board: Route = { kind: "extension", path: "/whiteboard/", title: "Whiteboard" };
const chat = (agentId: string): Route => ({ kind: "session", agentId, title: agentId });

function go(state: WorkbenchState, route: Route, using = registry): WorkbenchState {
    return reduceWorkbench(state, { type: "router", action: { type: "navigate", route } }, using);
}
function change(state: WorkbenchState, action: LayoutAction, using = registry): WorkbenchState {
    return reduceWorkbench(state, { type: "layout", action }, using);
}
function start(using = registry): WorkbenchState {
    return go(initialWorkbenchState(defaultLayout(), undefined, using), chat("crow"), using);
}
const center = (state: WorkbenchState): readonly PaneTab[] => state.layout.panes.center.tabs;
const shown = (state: WorkbenchState) => center(state).find((tab) => tab.id === state.layout.panes.center.active);
const chats = (state: WorkbenchState) => center(state).filter((tab) => !isPageTab(tab));
const rightShown = (state: WorkbenchState) => state.layout.locations.rightPane.visible && rightPaneAllowed(state);
const withRightPane = (state: WorkbenchState) =>
    change(state, { type: "openTab", container: "core.files", tab: "files", area: "rightPane" });

test("@core each sidebar page and Notes is a full page; chats, settings and other extension pages are not", () => {
    for (const route of [work, plugins, arc, { kind: "arcHome" } as Route, notes, { kind: "library" } as Route]) {
        const state = go(start(), route);
        expect([route.kind, fullPageShown(state), rightPaneAllowed(state)]).toEqual([route.kind, true, false]);
    }
    for (const route of [board, { kind: "search" } as Route, { kind: "settings" } as Route, { kind: "home" } as Route]) {
        expect([route.kind, fullPageShown(go(start(), route))]).toEqual([route.kind, false]);
    }
});

test("@core a note dragged into a pane is not a full page", () => {
    expect(isPageTab({ container: NOTES_KIND, item: { type: "note", id: "one" } })).toBe(false);
    expect(isPageTab({ container: NOTES_KIND })).toBe(true);
});

test("@core a page hides the right pane without changing what is saved", () => {
    const beside = withRightPane(start());
    const page = go(beside, work);
    expect(page.layout.locations.rightPane.visible).toBe(true);
    expect(rightShown(page)).toBe(false);
    expect(change(page, { type: "toggleLocation", location: "rightPane" })).toBe(page);
    expect(rightShown(go(page, chat("crow")))).toBe(true);
});

test("@core something asked for in the right pane from a page leaves the page", () => {
    const page = go(start(), work);
    const opened = withRightPane(page);
    expect(currentRoute(opened.router)).toMatchObject({ kind: "session", agentId: "crow" });
    expect(rightShown(opened)).toBe(true);
    expect(opened.layout.panes.rightPane.active).toBe("files");

    const alone = go(initialWorkbenchState(defaultLayout(), undefined, registry), work);
    expect(shown(withRightPane(alone))?.route).toEqual({ kind: "home" });
    expect(fullPageShown(withRightPane(alone))).toBe(false);
});

test("@core background and automatic changes leave the person on the page", () => {
    const page = go(start(), work);
    const background = change(page, { type: "openTab", container: "core.files", area: "rightPane", background: true });
    expect(fullPageShown(background)).toBe(true);
    const automatic = change(page, { type: "openTab", container: "core.files", tab: "popup", area: "rightPane", automatic: true });
    expect(fullPageShown(automatic)).toBe(true);
    expect(fullPageShown(change(automatic, { type: "activateTab", tab: "popup", automatic: true }))).toBe(true);
    expect(fullPageShown(change(automatic, { type: "activateTab", tab: "popup" }))).toBe(false);
});

test("@core an Arc preview opens beside the Arc page and hides again when it ends", () => {
    const page = go(withRightPane(start()), arc);
    const previewing = change(page, { type: "previewTask", taskId: "mbp-1" });
    expect(fullPageShown(previewing)).toBe(true);
    expect(rightShown(previewing)).toBe(true);
    const ended = change(previewing, { type: "endPreview" });
    expect(rightShown(ended)).toBe(false);
    expect(ended.layout.locations.rightPane.visible).toBe(true);
});

test("@core cycling tabs skips pages, and from a page it enters the strip", () => {
    const state = go(go(go(start(), work), chat("lark")), chat("crow"));
    const open = chats(state).map((tab) => tab.id);
    const step = (from: WorkbenchState, direction: -1 | 1) => change(from, { type: "cycleTab", direction });
    let walked = state;
    const visited = open.map(() => (walked = step(walked, 1)).layout.panes.center.active!);
    expect([...visited].sort()).toEqual([...open].sort());
    const page = go(state, work);
    expect(step(page, 1).layout.panes.center.active).toBe(open[0]!);
    expect(step(page, -1).layout.panes.center.active).toBe(open.at(-1)!);
});

test("@core closing a chat never lands on a page, and closing the last one shows New Chat", () => {
    let state = go(go(go(start(), chat("lark")), work), chat("crow"));
    state = change(state, { type: "closeActiveTab", area: "center" });
    expect(shown(state)?.session?.agentId).toBe("lark");
    while (chats(state).length > 0) {
        state = change(state, { type: "closeActiveTab", area: "center" });
        expect(fullPageShown(state)).toBe(false);
    }
    expect(center(state)).toEqual([]);
    expect(currentRoute(state.router)).toEqual({ kind: "home" });
});

test("@core Close Tab on a page closes it and returns to the last chat", () => {
    const base = go(go(start(), chat("lark")), chat("crow"));
    const closed = change(go(base, work), { type: "closeActiveTab" });
    expect(shown(closed)?.session?.agentId).toBe("crow");
    expect(center(closed).some(isPageTab)).toBe(false);
});

test("@core Close Tab on the Library leaves it and closes nothing", () => {
    const base = go(start(), chat("lark"));
    const left = change(go(base, { kind: "library" }), { type: "closeActiveTab" });
    expect(fullPageShown(left)).toBe(false);
    expect(center(left)).toEqual(center(base));
});

test("@core pages are outside the center limit, displace nothing and are never displaced", () => {
    const limited = registryWith(2);
    let state = go(start(limited), chat("lark"), limited);
    for (const route of [work, plugins, arc, notes]) state = go(state, route, limited);
    expect(chats(state)).toHaveLength(2);
    expect(center(state)).toHaveLength(6);
    expect(resolveLayout(state.layout, limited).centerLimit).toBe(2);
    expect(isPageTab(leastRecentCenterTab(state.layout)!)).toBe(false);
    state = go(state, chat("wren"), limited);
    expect(chats(state)).toHaveLength(2);
    expect(center(state).filter(isPageTab)).toHaveLength(4);
});

test("@core a project takes a page over its chat and returns as it was", () => {
    const project = registryWith(4, true);
    const before = withRightPane(start(registry));
    const page = go(before, work, project);
    expect(fullPageShown(page)).toBe(true);
    expect(shown(page)?.route).toEqual(work);
    const back = go(page, chat("crow"), project);
    expect(shown(back)?.id).toBe(before.layout.panes.center.active!);
    expect(back.layout.panes.rightPane).toEqual(before.layout.panes.rightPane);
    expect(rightShown(back)).toBe(true);
});

test("@core a page left in the right pane moves to the center when opened by name", () => {
    const state = change(start(), { type: "openTab", container: NOTES_KIND, tab: "notes", area: "rightPane" });
    expect(fullPageShown(state)).toBe(false);
    const page = go(state, notes);
    expect(shown(page)?.id).toBe("notes");
    expect(page.layout.panes.rightPane.tabs).toHaveLength(0);
});

test("@core a reopened page shows full, and so does a saved one", () => {
    const page = go(start(), work);
    const tab = shown(page)!;
    const closed = change(page, { type: "closeTab", tab: tab.id });
    const reopened = change(closed, { type: "restoreTab", area: "center", tab, index: 1 });
    expect(fullPageShown(reopened)).toBe(true);
    const restored = initialWorkbenchState(reopened.layout, undefined, registry);
    expect(fullPageShown(restored)).toBe(true);
});

const withFiles = (state: WorkbenchState) => change(state, { type: "openTab", container: "core.files", tab: "files-tab", area: "center" });
const step = (state: WorkbenchState, type: "back" | "forward", using = registry) =>
    reduceWorkbench(state, { type: "router", action: { type } }, using);

test("@core closing a page or the Library returns to Files with the route it had", () => {
    const files = withFiles(start());
    for (const page of [work, plugins, { kind: "library" } as Route]) {
        const closed = change(go(files, page), { type: "closeActiveTab" });
        expect(shown(closed)?.id).toBe("files-tab");
        expect(currentRoute(closed.router)).toMatchObject({ kind: "session", agentId: "crow" });
        const picked = change(go(files, page), { type: "activateTab", tab: "files-tab" });
        expect(currentRoute(picked.router)).toMatchObject({ kind: "session", agentId: "crow" });
    }
});

test("@core Back from a page returns to the Files tab it was opened from", () => {
    const files = withFiles(start());
    for (const page of [work, { kind: "library" } as Route]) {
        const back = step(go(files, page), "back");
        expect(shown(back)?.id).toBe("files-tab");
        expect(currentRoute(back.router)).toMatchObject({ kind: "session", agentId: "crow" });
    }
    const twice = step(step(go(go(files, work), plugins), "back"), "back");
    expect(shown(twice)?.id).toBe("files-tab");
    const chatAgain = step(go(go(files, chat("crow")), work), "back");
    expect(shown(chatAgain)?.session?.agentId).toBe("crow");
});

test("@core closing a tab never picks a tab whose pane is turned off", () => {
    const noFiles = { ...registry, containers: registry.containers.filter((entry) => entry.id !== "core.files") };
    let state = change(initialWorkbenchState(defaultLayout(), undefined, registry), { type: "openTab", container: "core.files", tab: "files-tab", area: "center" });
    state = go(state, chat("crow"));
    const home = center(state)[0]!.id;
    state = change(state, { type: "closeActiveTab" }, noFiles);
    expect(shown(state)?.id).toBe(home);
    expect(currentRoute(state.router)).toEqual({ kind: "home" });
});

test("@core closing the chat beside a route-less tab leaves the closed chat's route", () => {
    const onWren = go(withFiles(go(start(), chat("wren"))), chat("wren"));
    const moved = change(onWren, { type: "closeTab", tab: shown(onWren)!.id });
    expect(shown(moved)?.id).toBe("files-tab");
    expect(currentRoute(moved.router)).toEqual(chat("crow"));
});
