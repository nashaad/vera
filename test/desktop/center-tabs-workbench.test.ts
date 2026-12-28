import { afterEach, expect, test } from "bun:test";

import { defaultLayout, type CenterTabsPolicy, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../../clients/ui/src/pages/pane-route.ts";
import { currentRoute, type Route } from "../../clients/ui/src/pages/routes.ts";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { CORE_CONTAINERS } from "../../clients/ui/src/registry/core.ts";
import { clearProjectView, selectProjectView } from "../../clients/ui/src/projects/selection.ts";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const coordinatorProject: ProjectSummary = {
    id: "project-1",
    title: "Crow chart",
    created_at: 1,
    updated_at: 2,
    session_count: 1,
    coordinator_count: 1,
    sessions: [{ id: "coordinator", role: "coordinator" }],
};

afterEach(() => {
    clearProjectView();
});

function projectChatState(registry: RegistrySnapshot): WorkbenchState {
    const tab = {
        id: "coordinator-tab",
        container: CORE_CONTAINERS.chat,
        restoreSession: true as const,
        session: { kind: "session" as const, agentId: "coordinator", title: "Crow chart", chat: false },
    };
    const base = defaultLayout();
    const layout = { ...base, panes: { ...base.panes, center: { tabs: [tab], active: tab.id } } };
    return initialWorkbenchState(layout, undefined, registry);
}

const kinds = ["core.chat", "core.files", ROUTE_PANE_KIND, SETTINGS_PANE_KIND];
function registryFor(centerTabs: CenterTabsPolicy): RegistrySnapshot {
    return {
        containers: kinds.map((id) => ({ id, title: id, icon: id, location: "rightPane" as const })),
        views: kinds.map((id) => ({ id, title: id, container: id })),
        centerTabs,
    };
}
const chat = (agentId: string): Route => ({ kind: "session", agentId, title: agentId });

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
    state = navigate(state, { kind: "search" }, registry);
    expect(centerIds(state)).toContain(crow);
    state = navigate(state, chat("lark"), registry);
    expect(centerIds(state)).toHaveLength(2);
    expect(centerIds(state)).not.toContain(crow);
    expect(currentRoute(state.router)).toMatchObject({ kind: "session", agentId: "lark" });
    expect(state.layout.panes.center.tabs.find((tab) => tab.id === state.layout.panes.center.active)?.session?.agentId).toBe("lark");
});

test("@core navigating to a chat at a full center names the session on the tab that took the place", () => {
    const registry = registryFor({ max: 1, projectMax: 1, inProject: false });
    let state = initialWorkbenchState(defaultLayout(), undefined, registry);
    state = navigate(state, { kind: "search" }, registry);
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

test("@core New Chat from a project chat opens Home in the center and changes the route", () => {
    const registry = registryFor({ max: 4, projectMax: 1, inProject: true });
    let state = projectChatState(registry);
    expect(currentRoute(state.router)).toMatchObject({ kind: "session", agentId: "coordinator" });
    selectProjectView(coordinatorProject, "coordinator");
    state = navigate(state, { kind: "home" }, registry);
    expect(currentRoute(state.router)).toEqual({ kind: "home" });
    const active = state.layout.panes.center.tabs.find((tab) => tab.id === state.layout.panes.center.active);
    expect(active?.route).toEqual({ kind: "home" });
    expect(state.layout.panes.center.tabs).toHaveLength(2);
    expect(state.layout.panes.rightPane.tabs).toHaveLength(0);
});

test("@core New Chat brings a Home tab from the right pane to the center", () => {
    const registry = registryFor({ max: 4, projectMax: 1, inProject: true });
    let state = projectChatState(registry);
    selectProjectView(coordinatorProject, "coordinator");
    state = reduceWorkbench(state, { type: "layout", action: {
        type: "openTab", container: ROUTE_PANE_KIND, tab: "home-tab", area: "rightPane", route: { kind: "home" },
    } }, registry);
    state = navigate(state, { kind: "home" }, registry);
    expect(currentRoute(state.router)).toEqual({ kind: "home" });
    expect(state.layout.panes.center.tabs.map((tab) => tab.id)).toEqual(["home-tab"]);
    expect(state.layout.panes.center.active).toBe("home-tab");
    expect(state.layout.panes.rightPane.tabs).toHaveLength(0);
});
