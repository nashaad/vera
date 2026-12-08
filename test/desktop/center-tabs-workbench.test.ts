import { expect, test } from "bun:test";

import { defaultLayout, type CenterTabsPolicy, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../../clients/ui/src/pages/pane-route.ts";
import { currentRoute, type Route } from "../../clients/ui/src/pages/routes.ts";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const kinds = ["core.chat", "core.files", ROUTE_PANE_KIND, SETTINGS_PANE_KIND];
function registryFor(centerTabs: CenterTabsPolicy): RegistrySnapshot {
    return {
        containers: kinds.map((id) => ({ id, title: id, icon: id, location: "rightPane" as const })),
        views: kinds.map((id) => ({ id, title: id, container: id })),
        centerTabs,
    };
}
const chat = (agentId: string): Route => ({ kind: "session", agentId, title: agentId });
const task = (taskId: string) => ({ kind: "arcTask" as const, taskId });

function navigate(state: WorkbenchState, route: Route, registry: RegistrySnapshot): WorkbenchState {
    return reduceWorkbench(state, { type: "router", action: { type: "navigate", route } }, registry);
}

function centerIds(state: WorkbenchState): string[] {
    return state.layout.panes.center.tabs.map((tab) => tab.id);
}

test("@core navigating at a full center reuses the least recently used tab and follows the new route", () => {
    const registry = registryFor({ max: 2, projectMax: 1, inProject: false });
    let state = initialWorkbenchState(defaultLayout(), undefined, registry);
    state = navigate(state, chat("crow"), registry);
    const crow = state.layout.panes.center.active!;
    state = navigate(state, task("mbp-1"), registry);
    expect(centerIds(state)).toContain(crow);
    state = navigate(state, task("mbp-2"), registry);
    expect(centerIds(state)).toHaveLength(2);
    expect(centerIds(state)).not.toContain(crow);
    expect(currentRoute(state.router)).toEqual(task("mbp-2"));
    expect(state.layout.panes.center.tabs.find((tab) => tab.id === state.layout.panes.center.active)?.route).toEqual(task("mbp-2"));
});

test("@core navigating to a chat at a full center names the session on the tab that took the place", () => {
    const registry = registryFor({ max: 1, projectMax: 1, inProject: false });
    let state = initialWorkbenchState(defaultLayout(), undefined, registry);
    state = navigate(state, task("mbp-1"), registry);
    state = navigate(state, chat("crow"), registry);
    expect(state.layout.panes.center.tabs).toHaveLength(1);
    expect(state.layout.panes.center.tabs[0]?.session?.agentId).toBe("crow");
    expect(currentRoute(state.router)).toMatchObject({ kind: "session", agentId: "crow" });
});

test("@core in a project a navigation at the full center opens in the right pane and leaves the center route alone", () => {
    const registry = registryFor({ max: 4, projectMax: 1, inProject: true });
    let state = initialWorkbenchState(defaultLayout(), undefined, registry);
    state = navigate(state, chat("coordinator"), registry);
    const route = currentRoute(state.router);
    const before = state.layout.panes.rightPane.tabs.length;
    state = navigate(state, chat("thread"), registry);
    expect(centerIds(state)).toHaveLength(1);
    expect(currentRoute(state.router)).toEqual(route);
    expect(state.layout.panes.rightPane.tabs).toHaveLength(before + 1);
    expect(state.layout.panes.rightPane.tabs.at(-1)?.session?.agentId).toBe("thread");
    expect(state.layout.panes.rightPane.active).toBe(state.layout.panes.rightPane.tabs.at(-1)?.id);
    expect(state.layout.locations.rightPane.visible).toBe(true);
});

test("@core in a project Settings still opens in the center", () => {
    const registry = registryFor({ max: 4, projectMax: 1, inProject: true });
    let state = initialWorkbenchState(defaultLayout(), undefined, registry);
    state = navigate(state, chat("coordinator"), registry);
    const before = state.layout.panes.rightPane.tabs.length;
    state = navigate(state, { kind: "settings" }, registry);
    expect(state.layout.panes.center.tabs.map((tab) => tab.container)).toEqual([SETTINGS_PANE_KIND]);
    expect(state.layout.panes.rightPane.tabs).toHaveLength(before);
});
