import { expect, test } from "bun:test";
import { defaultLayout, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { parseLayout } from "../../clients/ui/src/layout/saved.ts";
import { ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../../clients/ui/src/pages/pane-route.ts";
import { currentRoute, type Route } from "../../clients/ui/src/pages/routes.ts";
import { initialWorkbenchState, reduceWorkbench, rightPaneAllowed } from "../../clients/ui/src/workbench/state.ts";

const kinds = ["core.chat", "core.files", "core.review", ROUTE_PANE_KIND, SETTINGS_PANE_KIND, "page:/x/notes"];
const registry: RegistrySnapshot = {
    containers: kinds.map((id) => ({ id, title: id, icon: id, location: "rightPane" as const, ...(id === SETTINGS_PANE_KIND ? { maxTabs: 1 } : {}) })),
    views: kinds.map((id) => ({ id, title: id, container: id })),
};
const session = { kind: "session", agentId: "crow", title: "Crow" } as const;
const navigate = (state: ReturnType<typeof initialWorkbenchState>, route: Route) => reduceWorkbench(state, { type: "router", action: { type: "navigate", route } }, registry);

test("navigation retains center tabs and focuses existing pages", () => {
    let state = initialWorkbenchState(defaultLayout(), undefined, registry);
    state = navigate(state, session);
    const chat = state.layout.panes.center.active!;
    state = navigate(state, { kind: "arcTask", taskId: "mbp-82" });
    const task = state.layout.panes.center.active!;
    expect(state.layout.panes.center.tabs.find((tab) => tab.id === task)?.route).toEqual({ kind: "arcTask", taskId: "mbp-82" });
    state = navigate(state, session);
    expect(state.layout.panes.center.active).toBe(chat);
    expect(state.layout.panes.center.tabs.filter((tab) => tab.id === chat)).toHaveLength(1);
    state = navigate(state, { kind: "arcTask", taskId: "mbp-82" });
    expect(state.layout.panes.center.active).toBe(task);
});

test("v1 hydration retains both panes and restores legacy center session", () => {
    const layout = parseLayout({ version: 1, center: { id: "chat", container: "core.chat", restoreSession: true }, tabs: [{ id: "files", container: "core.files" }], locations: { rightPane: { visible: true, active: "files" } } })!;
    const state = initialWorkbenchState(layout, session, registry);
    expect(state.layout.panes.center.tabs.map((tab) => tab.id)).toEqual(["chat"]);
    expect(state.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["files"]);
    expect(currentRoute(state.router)).toEqual(session);
    expect(state.layout.panes.center.tabs[0]?.session?.agentId).toBe("crow");
});

test("saved route and session metadata hydrate the active center", () => {
    const base = defaultLayout();
    const task = { id: "task", container: ROUTE_PANE_KIND, route: { kind: "arcTask" as const, taskId: "mbp-82" } };
    const chat = { id: "chat", container: "core.chat", session: { kind: "session" as const, agentId: "crow", title: "Crow", chat: true } };
    const layout = { ...base, panes: { ...base.panes, center: { tabs: [chat, task], active: "task" } } };
    let state = initialWorkbenchState(layout, session, registry);
    expect(currentRoute(state.router)).toEqual(task.route);
    state = reduceWorkbench(state, { type: "layout", action: { type: "activateTab", tab: "chat" } }, registry);
    expect(currentRoute(state.router)).toEqual({ ...session, chat: true });
});

test("settings stays in center without hiding the right pane", () => {
    let state = initialWorkbenchState(defaultLayout(), undefined, registry);
    state = navigate(state, { kind: "settings" });
    const tab = state.layout.panes.center.active!;
    expect(rightPaneAllowed(state)).toBe(true);
    expect(reduceWorkbench(state, { type: "moveContent", from: "center", tab }, registry)).toBe(state);
    state = navigate(state, { kind: "settings" });
    expect(state.layout.panes.center.tabs.filter((entry) => entry.container === SETTINGS_PANE_KIND)).toHaveLength(1);
});

test("moving tools preserves placements and route history", () => {
    let state = initialWorkbenchState(defaultLayout(), undefined, registry);
    state = navigate(state, session);
    const chat = state.layout.panes.center.active!;
    state = reduceWorkbench(state, { type: "layout", action: { type: "openTab", area: "center", container: "core.review", tab: "review" } }, registry);
    const route = currentRoute(state.router);
    state = reduceWorkbench(state, { type: "moveContent", from: "center", tab: "review" }, registry);
    expect(state.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["review"]);
    expect(currentRoute(state.router)).toEqual(route);
    state = reduceWorkbench(state, { type: "moveContent", from: "rightPane", tab: "review", expectedCenter: state.layout.panes.center.active, expectedRoute: currentRoute(state.router) }, registry);
    expect(state.layout.panes.center.tabs.filter((tab) => tab.id === "review")).toHaveLength(1);
    expect(state.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual([chat]);
    expect(currentRoute(state.router)).toEqual(route);
});

test("@core activating an already active tab still requests focus but hidden tabs do not", () => {
    let state = initialWorkbenchState(defaultLayout(), undefined, registry);
    state = reduceWorkbench(state, { type: "layout", action: { type: "openTab", area: "center", container: "core.files", tab: "files" } }, registry);
    const layout = state.layout;
    state = reduceWorkbench(state, { type: "layout", action: { type: "activateTab", tab: "files" } }, registry);
    expect(state.layout).toBe(layout);
    expect(state.focus?.tab).toBe("files");
    const repeated = reduceWorkbench(state, { type: "layout", action: { type: "activateTab", tab: "files" } }, registry);
    expect(repeated.focus).not.toBe(state.focus);
    const hidden = reduceWorkbench(repeated, { type: "layout", action: { type: "setContainerHidden", container: "core.files", hidden: true } }, registry);
    expect(reduceWorkbench(hidden, { type: "layout", action: { type: "activateTab", tab: "files" } }, registry)).toBe(hidden);
});

test("navigation focuses an existing right session instead of opening another", () => {
    let state = initialWorkbenchState(defaultLayout(), undefined, registry);
    state = navigate(state, session);
    const tab = state.layout.panes.center.active!;
    state = reduceWorkbench(state, { type: "moveContent", from: "center", tab }, registry);
    state = navigate(state, session);
    expect(state.focus?.tab).toBe(tab);
    expect(state.layout.panes.center.tabs.some((entry) => entry.id === tab)).toBe(false);
    expect(state.layout.panes.rightPane.tabs.filter((entry) => entry.id === tab)).toHaveLength(1);
});
