import { expect, test } from "bun:test";

import { defaultLayout, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import type { LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../../clients/ui/src/pages/pane-route.ts";
import { currentRoute, type Route } from "../../clients/ui/src/pages/routes.ts";
import { initialWorkbenchState, libraryShown, newTabButtonShown, reduceWorkbench, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const kinds = ["core.chat", "core.files", ROUTE_PANE_KIND, SETTINGS_PANE_KIND];
const registry: RegistrySnapshot = {
    containers: kinds.map((id) => ({ id, title: id, icon: id, location: "rightPane" as const })),
    views: kinds.map((id) => ({ id, title: id, container: id })),
    centerTabs: { max: 4, projectMax: 1, inProject: false },
};
const library: Route = { kind: "library" };
const chat = (agentId: string): Route => ({ kind: "session", agentId, title: agentId });

function go(state: WorkbenchState, route: Route): WorkbenchState {
    return reduceWorkbench(state, { type: "router", action: { type: "navigate", route } }, registry);
}
function step(state: WorkbenchState, type: "back" | "forward"): WorkbenchState {
    return reduceWorkbench(state, { type: "router", action: { type } }, registry);
}
function start(): WorkbenchState {
    return go(initialWorkbenchState(defaultLayout(), undefined, registry), chat("crow"));
}
const tabIds = (state: WorkbenchState) => state.layout.panes.center.tabs.map((tab) => tab.id);

test("@core the Library route is shown over the center and opens, matches and replaces no tab", () => {
    const before = start();
    const after = go(before, library);
    expect(libraryShown(after)).toBe(true);
    expect(after.layout).toBe(before.layout);
    expect(tabIds(after)).toEqual(tabIds(before));
});

test("@core leaving the Library: a tab click, a page or chat opened in the center, or another route hides it", () => {
    const base = go(start(), library);
    const active = base.layout.panes.center.active!;
    const clicked = reduceWorkbench(base, { type: "layout", action: { type: "activateTab", tab: active } }, registry);
    expect(libraryShown(clicked)).toBe(false);
    expect(currentRoute(clicked.router)).toMatchObject({ kind: "session", agentId: "crow" });
    const opened = go(base, chat("lark"));
    expect(libraryShown(opened)).toBe(false);
    expect(tabIds(opened)).toHaveLength(tabIds(base).length + 1);
    const elsewhere = go(base, { kind: "search" });
    expect(libraryShown(elsewhere)).toBe(false);
});

test("@core Back from the Library returns to the previous route and tab, and Forward returns to the Library", () => {
    const state = start();
    const shown = go(state, library);
    const back = step(shown, "back");
    expect(currentRoute(back.router)).toMatchObject({ kind: "session", agentId: "crow" });
    expect(back.layout.panes.center.active).toBe(state.layout.panes.center.active);
    expect(tabIds(back)).toEqual(tabIds(state));
    const forward = step(back, "forward");
    expect(libraryShown(forward)).toBe(true);
    expect(forward.layout).toBe(back.layout);
});

test("@core Back from a page opened from the Library returns to the Library", () => {
    const opened = go(go(start(), library), chat("lark"));
    const back = step(opened, "back");
    expect(libraryShown(back)).toBe(true);
    expect(tabIds(back)).toEqual(tabIds(opened));
});

test("@core something opened in the right pane leaves the Library showing", () => {
    const base = go(start(), library);
    const layout = reduceWorkbench(base, { type: "layout", action: { type: "openTab", container: "core.files", area: "rightPane" } }, registry);
    expect(libraryShown(layout)).toBe(true);
    expect(layout.layout.panes.rightPane.tabs.length).toBeGreaterThan(base.layout.panes.rightPane.tabs.length);
});

test("@core with no center tab the Library still shows, and without it the empty center shows", () => {
    let state = go(start(), library);
    for (const tab of tabIds(state)) state = reduceWorkbench(state, { type: "layout", action: { type: "closeTab", tab } }, registry);
    expect(tabIds(state)).toEqual([]);
    expect(libraryShown(state)).toBe(true);
    expect(tabIds(go(state, library))).toEqual(tabIds(state));
    const back = step(state, "back");
    expect(libraryShown(back)).toBe(false);
});

test("@core the center has no new-tab button while the Library shows, and it returns after leaving", () => {
    const before = start();
    expect(newTabButtonShown(before, "center")).toBe(true);
    const shown = go(before, library);
    expect(newTabButtonShown(shown, "center")).toBe(false);
    expect(newTabButtonShown(shown, "rightPane")).toBe(true);
    expect(newTabButtonShown(go(shown, chat("crow")), "center")).toBe(true);
});

test("@core opening a page with the right pane closed leaves the Library, even when its tab is already the active one", () => {
    const base = reduceWorkbench(go(start(), library), { type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: true } }, registry);
    const tab = base.layout.panes.center.active!;
    expect(libraryShown(base)).toBe(true);
    const opened = reduceWorkbench(base, { type: "layout", action: { type: "openWithRoom", container: "core.chat", tab } }, registry);
    expect(libraryShown(opened)).toBe(false);
    expect(opened.layout.panes.center.active).toBe(tab);
    expect(opened.layout.locations.rightPane.visible).toBe(false);
});

test("@core leaving the Library for Home over an empty center ignores a New Chat in the right pane", () => {
    let state = start();
    const chatTab = state.layout.panes.center.active!;
    const layout = (action: LayoutAction) => { state = reduceWorkbench(state, { type: "layout", action }, registry); };
    state = go(state, { kind: "home" });
    layout({ type: "moveTabToPane", tab: state.layout.panes.center.active!, area: "rightPane" });
    layout({ type: "closeTab", tab: chatTab });
    expect(tabIds(state)).toEqual([]);
    expect(state.layout.panes.rightPane.tabs.map((tab) => tab.route?.kind)).toEqual(["home"]);
    expect(currentRoute(state.router)).toEqual({ kind: "home" });

    const shown = go(state, library);
    for (const left of [step(shown, "back"), go(shown, { kind: "home" })]) {
        expect(currentRoute(left.router)).toEqual({ kind: "home" });
        expect(left.layout).toBe(state.layout);
    }
});
