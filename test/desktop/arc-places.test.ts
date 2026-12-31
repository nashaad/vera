import { expect, test } from "bun:test";

import { defaultLayout, type CenterTabsPolicy, type PaneTab, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { parsePaneRoute, ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../../clients/ui/src/pages/pane-route.ts";
import { registerArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import { removedDirtyArcTabs } from "../../clients/ui/src/pages/arc/guard-navigation.ts";
import { currentRoute, isArcListRoute, sameRoute, type ArcListRoute, type Route } from "../../clients/ui/src/pages/routes.ts";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const kinds = ["core.chat", "core.files", ROUTE_PANE_KIND, SETTINGS_PANE_KIND];
function registryFor(centerTabs: CenterTabsPolicy): RegistrySnapshot {
    return {
        containers: kinds.map((id) => ({ id, title: id, icon: id, location: "rightPane" as const })),
        views: kinds.map((id) => ({ id, title: id, container: id })),
        centerTabs,
    };
}
const registry = registryFor({ max: 5, projectMax: 1, inProject: false });
const chat = (agentId: string): Route => ({ kind: "session", agentId, title: agentId });
const task = (taskId: string): Route => ({ kind: "arcTask", taskId });
const arcHome: ArcListRoute = { kind: "arcHome" };
const arcTasks: ArcListRoute = { kind: "arcTasks" };
const arcProjects: ArcListRoute = { kind: "arcProjects" };

function start(): WorkbenchState {
    return initialWorkbenchState(defaultLayout(), undefined, registry);
}

function navigate(state: WorkbenchState, route: Route): WorkbenchState {
    return reduceWorkbench(state, { type: "router", action: { type: "navigate", route } }, registry);
}

function visit(state: WorkbenchState, route?: ArcListRoute, tab?: string): WorkbenchState {
    return reduceWorkbench(state, { type: "arcVisit", ...(route === undefined ? {} : { route }), ...(tab === undefined ? {} : { tab }) }, registry);
}

function back(state: WorkbenchState): WorkbenchState {
    return reduceWorkbench(state, { type: "router", action: { type: "back" } }, registry);
}

function forward(state: WorkbenchState): WorkbenchState {
    return reduceWorkbench(state, { type: "router", action: { type: "forward" } }, registry);
}

function centerIds(state: WorkbenchState): string[] {
    return state.layout.panes.center.tabs.map((tab) => tab.id);
}

function activeCenter(state: WorkbenchState) {
    return state.layout.panes.center.tabs.find((tab) => tab.id === state.layout.panes.center.active);
}

// Opens a right-pane tab that holds the route, as a page there would.
function openRightWith(state: WorkbenchState, route: Route): WorkbenchState {
    const opened = reduceWorkbench(state, { type: "layout", action: { type: "openTab", area: "rightPane", container: ROUTE_PANE_KIND, automatic: true } }, registry);
    const pane = opened.layout.panes.rightPane;
    const tabs = pane.tabs.map((tab): PaneTab => ({ ...tab, route: route as PaneTab["route"] }));
    return { ...opened, layout: { ...opened.layout, panes: { ...opened.layout.panes, rightPane: { ...pane, tabs } } } };
}

function rightTabId(state: WorkbenchState): string {
    return state.layout.panes.rightPane.tabs[0]!.id;
}

test("an Arc list page from an Arc list tab takes that tab in place and adds a router entry", () => {
    const first = navigate(start(), arcHome);
    const tab = first.layout.panes.center.active;
    const next = visit(first, arcTasks);
    expect(centerIds(next)).toEqual(centerIds(first));
    expect(next.layout.panes.center.active).toBe(tab);
    expect(activeCenter(next)?.route).toEqual(arcTasks);
    expect(currentRoute(next.router)).toEqual(arcTasks);
    expect(next.router.history.length).toBe(first.router.history.length + 1);
});

test("the center keeps one Arc list tab, and another list takes it in place", () => {
    let state = navigate(start(), arcTasks);
    state = navigate(state, arcHome);
    expect(centerIds(state)).toHaveLength(2);
    const next = visit(state, arcTasks);
    expect(next.layout.panes.center.active).toBe(state.layout.panes.center.active);
    expect(centerIds(next)).toEqual(centerIds(state));
    expect(currentRoute(next.router)).toEqual(arcTasks);
});

test("an Arc list page from a tab that is not an Arc list opens as before", () => {
    const state = navigate(start(), chat("crow"));
    const next = visit(state, arcProjects);
    expect(centerIds(next)).toHaveLength(centerIds(state).length + 1);
    expect(activeCenter(next)?.route).toEqual(arcProjects);
    expect(currentRoute(next.router)).toEqual(arcProjects);
});

test("a right-pane Arc tab takes the route without moving the router or the center", () => {
    const state = openRightWith(navigate(start(), arcTasks), arcHome);
    const tab = rightTabId(state);
    const next = visit(state, arcProjects, tab);
    expect(next.layout.panes.rightPane.tabs[0]?.route).toEqual(arcProjects);
    expect(next.router).toBe(state.router);
    expect(centerIds(next)).toEqual(centerIds(state));
});

test("a right-pane Arc tab with no route given shows Arc home", () => {
    const state = openRightWith(navigate(start(), arcTasks), arcTasks);
    const next = visit(state, undefined, rightTabId(state));
    expect(next.layout.panes.rightPane.tabs[0]?.route).toEqual(arcHome);
});

test("a right-pane tab that holds no Arc list page is left alone", () => {
    const state = openRightWith(navigate(start(), arcTasks), task("mbp-1"));
    expect(visit(state, arcHome, rightTabId(state))).toBe(state);
});

test("the sidebar entry on an Arc list tab goes to Arc home in place", () => {
    const state = navigate(start(), arcTasks);
    const tab = state.layout.panes.center.active;
    const next = visit(state);
    expect(next.layout.panes.center.active).toBe(tab);
    expect(activeCenter(next)?.route).toEqual(arcHome);
    expect(currentRoute(next.router)).toEqual(arcHome);
});

test("the sidebar entry from another tab activates the Arc list tab used most recently", () => {
    let state = navigate(start(), arcTasks);
    const tasksTab = state.layout.panes.center.active!;
    state = navigate(state, chat("crow"));
    const next = visit(state);
    expect(next.layout.panes.center.active).toBe(tasksTab);
    expect(currentRoute(next.router)).toEqual(arcTasks);
    expect(centerIds(next)).toEqual(centerIds(state));
});

test("@core the sidebar entry under the Library returns to the Arc view that was shown", () => {
    const onTasks = navigate(start(), arcTasks);
    const library = navigate(onTasks, { kind: "library" });
    const next = visit(library);
    expect(currentRoute(next.router)).toEqual(arcTasks);
    expect(activeCenter(next)?.route).toEqual(arcTasks);
    expect(centerIds(next)).toEqual(centerIds(onTasks));
});

test("the sidebar entry with no Arc list tab opens Arc home as a navigation", () => {
    const state = navigate(start(), chat("crow"));
    const next = visit(state);
    expect(currentRoute(next.router)).toEqual(arcHome);
    expect(activeCenter(next)?.route).toEqual(arcHome);
    expect(centerIds(next)).toHaveLength(centerIds(state).length + 1);
});

test("@core the sidebar entry from another page returns to the open task", () => {
    let state = navigate(navigate(start(), arcTasks), task("mbp-1"));
    const taskTab = state.layout.panes.center.active;
    state = navigate(state, { kind: "work" });
    const next = visit(state);
    expect(next.layout.panes.center.active).toBe(taskTab);
    expect(currentRoute(next.router)).toEqual(task("mbp-1"));
    expect(centerIds(next)).toEqual(centerIds(state));
});

test("the sidebar entry from another page returns to an Arc list shown after the task", () => {
    let state = navigate(navigate(start(), arcTasks), task("mbp-1"));
    state = navigate(navigate(state, arcTasks), { kind: "work" });
    expect(currentRoute(visit(state).router)).toEqual(arcTasks);
});

test("the sidebar entry on an open task goes to the Arc list used last", () => {
    const onTasks = navigate(start(), arcTasks);
    const state = navigate(onTasks, task("mbp-1"));
    const next = visit(state);
    expect(next.layout.panes.center.active).toBe(onTasks.layout.panes.center.active);
    expect(currentRoute(next.router)).toEqual(arcTasks);
});

test("the sidebar entry on an open task with no Arc list opens Arc home", () => {
    const state = navigate(start(), task("mbp-1"));
    expect(currentRoute(visit(state).router)).toEqual(arcHome);
});

test("the sidebar entry under the Library returns to the open task", () => {
    const onTask = navigate(navigate(start(), arcTasks), task("mbp-1"));
    const next = visit(navigate(onTask, { kind: "library" }));
    expect(currentRoute(next.router)).toEqual(task("mbp-1"));
    expect(next.layout.panes.center.active).toBe(onTask.layout.panes.center.active);
});

test("Back after two in-place switches walks the routes in the same tab", () => {
    let state = navigate(start(), arcHome);
    const tab = state.layout.panes.center.active;
    state = visit(state, arcTasks);
    state = visit(state, arcProjects);
    expect(activeCenter(state)?.route).toEqual(arcProjects);
    state = back(state);
    expect(currentRoute(state.router)).toEqual(arcTasks);
    expect(state.layout.panes.center.active).toBe(tab);
    expect(activeCenter(state)?.route).toEqual(arcTasks);
    state = back(state);
    expect(currentRoute(state.router)).toEqual(arcHome);
    expect(centerIds(state)).toContain(tab!);
    expect(activeCenter(state)?.route).toEqual(arcHome);
    state = forward(state);
    expect(currentRoute(state.router)).toEqual(arcTasks);
    expect(activeCenter(state)?.route).toEqual(arcTasks);
});

test("Back from a chat to an Arc list page activates the tab that shows it", () => {
    let state = navigate(start(), arcTasks);
    const tasksTab = state.layout.panes.center.active;
    state = navigate(state, chat("crow"));
    const before = centerIds(state);
    state = back(state);
    expect(currentRoute(state.router)).toEqual(arcTasks);
    expect(state.layout.panes.center.active).toBe(tasksTab);
    expect(centerIds(state)).toEqual(before);
});

test("the same list open in the right pane does not stop the center tab from switching in place", () => {
    const state = openRightWith(navigate(start(), arcHome), arcTasks);
    const center = state.layout.panes.center.active;
    const next = visit(state, arcTasks);
    expect(next.layout.panes.center.active).toBe(center);
    expect(activeCenter(next)?.route).toEqual(arcTasks);
    expect(centerIds(next)).toEqual(centerIds(state));
    expect(next.layout.panes.rightPane.tabs[0]?.route).toEqual(arcTasks);
});

test("the Arc list routes compare by their new fields", () => {
    const savedHome = parsePaneRoute({ kind: "arcHome", view: "later" });
    expect(savedHome === undefined ? false : sameRoute({ kind: "arcHome" }, savedHome)).toBe(true);
    expect(sameRoute({ kind: "arcTasks" }, { kind: "arcTasks", queue: true })).toBe(false);
    expect(isArcListRoute({ kind: "arcTodos" })).toBe(true);
    expect(isArcListRoute(task("mbp-1"))).toBe(false);
});

test("a restored Arc route keeps its queue flag, refuses other values, and ignores a saved Later view", () => {
    expect(parsePaneRoute({ kind: "arcHome", view: "later" })).toBeDefined();
    expect(parsePaneRoute({ kind: "arcTasks", queue: true })).toEqual({ kind: "arcTasks", queue: true });
    expect(parsePaneRoute({ kind: "arcTasks", queue: false })).toBeUndefined();
    expect(parsePaneRoute({ kind: "arcTasks", queue: "yes" })).toBeUndefined();
});

test("an unsaved draft is guarded when its tab takes another Arc page, in the center and in the right pane", () => {
    const state = openRightWith(navigate(start(), arcTasks), arcHome);
    const center = state.layout.panes.center.active!;
    const right = rightTabId(state);
    const releases = [center, right].map((tab) => registerArcDraft({ tab, isDirty: () => true, isSaving: () => false, discard: () => {} }));
    try {
        const centerMoved = reduceWorkbench({ ...state, focus: { tab: center } }, { type: "arcVisit", route: arcProjects }, registry);
        expect([...removedDirtyArcTabs(state, centerMoved)]).toEqual([center]);
        expect([...removedDirtyArcTabs(state, visit(state, arcProjects, right))]).toEqual([right]);
        expect(removedDirtyArcTabs(state, visit(state, arcTasks)).size).toBe(0);
    } finally {
        for (const release of releases) release();
    }
});
