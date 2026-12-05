import { expect, test } from "bun:test";

import { canOpenContent, moveContentTab, SETTINGS_PANE_KIND } from "../../clients/ui/src/layout/content.ts";
import { defaultLayout, MAX_TABS, type ContentAreaId, type LayoutState, type PaneTab, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";

const CHAT = "core.chat";
const FILES = "core.files";
const registry: RegistrySnapshot = {
    containers: [
        { id: CHAT, title: "Chat", icon: "chat", location: "rightPane", maxTabs: 2 },
        { id: FILES, title: "Files", icon: "files", location: "rightPane" },
        { id: SETTINGS_PANE_KIND, title: "Settings", icon: "settings", location: "rightPane", maxTabs: 1 },
    ],
    views: [CHAT, FILES, SETTINGS_PANE_KIND].map((id) => ({ id, title: id, container: id })),
};

function tab(id: string, container = FILES): PaneTab {
    return { id, container };
}

function withPane(state: LayoutState, area: ContentAreaId, tabs: readonly PaneTab[], active?: string): LayoutState {
    return { ...state, panes: { ...state.panes, [area]: { tabs, ...(active === undefined ? {} : { active }) } } };
}

test("@core uniform pane opening uses a separate total limit per pane", () => {
    const full = Array.from({ length: MAX_TABS }, (_, index) => tab(`file.${index}`));
    const state = withPane(defaultLayout(), "rightPane", full, full[0]!.id);
    expect(canOpenContent(state, registry, "rightPane", FILES)).toBe(false);
    expect(canOpenContent(state, registry, "center", FILES)).toBe(true);
    expect(canOpenContent(state, registry, "center", "missing")).toBe(false);
});

test("@core uniform pane kind limits are shared without removing existing tabs", () => {
    let state = withPane(defaultLayout(), "center", [tab("first", CHAT)], "first");
    state = withPane(state, "rightPane", [tab("second", CHAT), tab("third", CHAT)], "second");
    expect(canOpenContent(state, registry, "center", CHAT)).toBe(false);
    expect(canOpenContent(state, registry, "rightPane", CHAT)).toBe(false);
    expect(state.panes.center.tabs.map((item) => item.id)).toEqual(["first"]);
    expect(state.panes.rightPane.tabs.map((item) => item.id)).toEqual(["second", "third"]);
});

test("@core uniform pane settings can only enter the center", () => {
    const state = withPane(defaultLayout(), "center", [tab("settings", SETTINGS_PANE_KIND)], "settings");
    expect(canOpenContent(defaultLayout(), registry, "center", SETTINGS_PANE_KIND)).toBe(true);
    expect(canOpenContent(defaultLayout(), registry, "rightPane", SETTINGS_PANE_KIND)).toBe(false);
    expect(moveContentTab(state, registry, "center", "rightPane", "settings")).toBe(state);
});

test("@core uniform pane move retains identity and picks a source neighbor", () => {
    let state = withPane(defaultLayout(), "center", [tab("before"), tab("source", CHAT), tab("after")], "source");
    state = withPane(state, "rightPane", [tab("kept")], "kept");
    const moved = moveContentTab(state, registry, "center", "rightPane", "source");
    expect(moved.panes.center).toEqual({ tabs: [tab("before"), tab("after")], active: "after" });
    expect(moved.panes.rightPane).toEqual({ tabs: [tab("kept"), tab("source", CHAT)], active: "source" });
});

test("@core uniform pane exchange works at capacity and preserves other tabs", () => {
    const full = Array.from({ length: MAX_TABS }, (_, index) => tab(`file.${index}`));
    let state = withPane(defaultLayout(), "center", [tab("source", CHAT), tab("other")], "source");
    state = withPane(state, "rightPane", full, "file.2");
    expect(moveContentTab(state, registry, "center", "rightPane", "source")).toBe(state);
    const moved = moveContentTab(state, registry, "center", "rightPane", "source", { exchange: "file.2" });
    expect(moved.panes.center).toEqual({ tabs: [tab("file.2"), tab("other")], active: "file.2" });
    expect(moved.panes.rightPane.tabs[2]).toEqual(tab("source", CHAT));
    expect(moved.panes.rightPane.active).toBe("source");
});

test("@core uniform pane move refuses stale sources and an exchange that displaces settings", () => {
    let state = withPane(defaultLayout(), "center", [tab("settings", SETTINGS_PANE_KIND)], "settings");
    state = withPane(state, "rightPane", [tab("source")], "source");
    expect(moveContentTab(state, registry, "rightPane", "center", "missing")).toBe(state);
    expect(moveContentTab(state, registry, "rightPane", "center", "source", { exchange: "settings" })).toBe(state);
    expect(moveContentTab(state, registry, "rightPane", "center", "source", { exchange: "missing" })).toBe(state);
});

test("@core uniform pane moving an over-limit kind does not increase its count", () => {
    let state = withPane(defaultLayout(), "center", [tab("first", CHAT)], "first");
    state = withPane(state, "rightPane", [tab("second", CHAT), tab("third", CHAT)], "third");
    const moved = moveContentTab(state, registry, "center", "rightPane", "first");
    expect(moved.panes.center.tabs).toEqual([]);
    expect(moved.panes.rightPane.tabs.map((item) => item.id)).toEqual(["second", "third", "first"]);
});
