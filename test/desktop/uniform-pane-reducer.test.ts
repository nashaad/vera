import { describe, expect, test } from "bun:test";
import { defaultLayout, MAX_TABS, type LayoutState, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { SETTINGS_PANE_KIND } from "../../clients/ui/src/layout/content.ts";

const registry: RegistrySnapshot = {
    containers: [
        { id: "crow", title: "Crow", icon: "bird", location: "rightPane" },
        { id: "map", title: "Map", icon: "map", location: "rightPane", maxTabs: 1 },
        { id: SETTINGS_PANE_KIND, title: "Settings", icon: "gear", location: "rightPane", maxTabs: 1 },
    ],
    views: [
        { id: "crow.view", title: "Crow", container: "crow" },
        { id: "map.view", title: "Map", container: "map" },
        { id: "settings.view", title: "Settings", container: SETTINGS_PANE_KIND },
    ],
};

function apply(state: LayoutState, action: LayoutAction): LayoutState {
    return reduceLayout(state, action, registry);
}

function open(state: LayoutState, tab: string, area: "center" | "rightPane", container = "crow"): LayoutState {
    return apply(state, { type: "openTab", container, tab, area });
}

describe("uniform content panes", () => {
    test("opens, activates, reorders and closes in either pane", () => {
        let state = open(defaultLayout(), "a", "center");
        state = open(state, "b", "center");
        state = open(state, "c", "rightPane");
        state = open(state, "d", "rightPane");
        state = apply(state, { type: "moveTab", tab: "b", index: 0 });
        state = apply(state, { type: "moveTab", tab: "d", index: 0 });
        expect(state.panes.center.tabs.map((tab) => tab.id)).toEqual(["b", "a"]);
        expect(state.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["d", "c"]);
        state = apply(state, { type: "activateTab", tab: "b" });
        state = apply(state, { type: "closeActiveTab", area: "center" });
        expect(state.panes.center.active).toBe("a");
        state = apply(state, { type: "closeTab", tab: "d" });
        expect(state.panes.rightPane.active).toBe("c");
        expect(state.recentTabs).toEqual(["c", "a"]);
    });

    test("enforces per-pane capacity and shared kind limits without discarding legacy tabs", () => {
        let state = open(defaultLayout(), "map1", "center", "map");
        expect(open(state, "map2", "rightPane", "map")).toBe(state);
        state = { ...state, panes: { ...state.panes, rightPane: { tabs: [{ id: "legacy", container: "map" }], active: "legacy" } } };
        expect(resolveLayout(state, registry).containers.find((entry) => entry.id === "map")?.tabCount).toBe(2);
        state = apply(state, { type: "closeTab", tab: "map1" });
        expect(open(state, "map3", "center", "map")).toBe(state);
        for (let i = 0; i < MAX_TABS; i++) state = open(state, `crow${i}`, "center");
        expect(open(state, "overflow", "center")).toBe(state);
        expect(open(state, "other", "rightPane").panes.rightPane.tabs.length).toBe(2);
    });

    test("moves and exchanges tabs, preserving ids and restricting settings", () => {
        let state = open(defaultLayout(), "settings", "center", SETTINGS_PANE_KIND);
        state = open(state, "a", "center");
        state = open(state, "b", "rightPane");
        expect(apply(state, { type: "moveTabToPane", tab: "settings", area: "rightPane" })).toBe(state);
        expect(open(state, "settings2", "rightPane", SETTINGS_PANE_KIND)).toBe(state);
        state = apply(state, { type: "moveTabToPane", tab: "a", area: "rightPane", exchange: "b" });
        expect(state.panes.center.tabs.map((tab) => tab.id)).toEqual(["settings", "b"]);
        expect(state.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["a"]);
        state = apply(state, { type: "moveTabToPane", tab: "a", area: "center", index: 0 });
        expect(state.panes.center.tabs.map((tab) => tab.id)).toEqual(["a", "settings", "b"]);
        expect(state.panes.center.active).toBe("a");
    });

    test("bounds global recency and resolves the authoritative right active tab", () => {
        let state = defaultLayout();
        for (let i = 0; i < MAX_TABS * 2; i++) state = open(state, `t${i}`, i < MAX_TABS ? "center" : "rightPane");
        state = { ...state, locations: { ...state.locations, rightPane: { ...state.locations.rightPane, active: "t16" } } };
        expect(state.recentTabs.length).toBe(MAX_TABS * 2);
        expect(resolveLayout(state, registry).locations.rightPane.activeTab?.id).toBe("t31");
        state = apply(state, { type: "activateTab", tab: "t0" });
        expect(state.recentTabs[0]).toBe("t0");
        expect(state.recentTabs.length).toBe(MAX_TABS * 2);
    });
});
