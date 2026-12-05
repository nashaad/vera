import { expect, test } from "bun:test";

import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { MAX_TABS, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { currentRoute } from "../../clients/ui/src/pages/routes.ts";
import { contentDropIntent, type ContentDropDestination, type ContentMove } from "../../clients/ui/src/workbench/content-drop.ts";
import { canDropInLocation, draggedContainer, type DragPayload } from "../../clients/ui/src/workbench/drag.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const CHAT = "core.chat";
const FILES = "core.files";
const BROWSER = "core.browser";
const USAGE = "page:/usage";
const GENERIC = "page.generic";
const SETTINGS = "core.settings";
const ids = [CHAT, FILES, BROWSER, USAGE, GENERIC, SETTINGS, "core.route", "core.review", "core.changes", "core.plan", "core.subagents"];
const registry: RegistrySnapshot = {
    containers: ids.map((id) => ({ id, title: id, icon: "page", location: "rightPane" as const, ...(id === CHAT ? { maxTabs: 2 } : {}) })),
    views: ids.map((id) => ({ id, title: id, container: id })),
};
const session = { kind: "session", agentId: "crow", title: "Crow" } as const;

function apply(state: WorkbenchState, action: WorkbenchAction): WorkbenchState {
    return reduceWorkbench(state, action, registry);
}
function open(state: WorkbenchState, container: string, tab: string, area: "center" | "rightPane" = "rightPane"): WorkbenchState {
    return apply(state, { type: "layout", action: { type: "openTab", container, tab, area } });
}
function start(): WorkbenchState {
    return apply(initialWorkbenchState(), { type: "router", action: { type: "navigate", route: session } });
}
function item(id: string): DragPayload {
    return { kind: "item", type: "pane.tab", id };
}
function decide(state: WorkbenchState, payload: DragPayload, destination: ContentDropDestination, visible = true): ContentMove | undefined {
    const area = destination === "center" ? "center" : "rightPane";
    const candidate = payload.kind === "item" ? { type: "openItem" as const, itemType: payload.type, id: payload.id, area: area as "center" | "rightPane" } : undefined;
    return contentDropIntent(payload, { destination, visible, accepted: candidate !== undefined && apply(state, candidate) !== state });
}

test("@core content drop source destination matrix returns exact guarded action", () => {
    const state = open(start(), USAGE, "usage");
    const center = item(state.layout.panes.center.active!);
    const tab = item("usage");
    for (const destination of ["rightBody", "rightHeader"] as const) {
        expect(decide(state, center, destination)).toEqual({ type: "openItem", itemType: "pane.tab", id: state.layout.panes.center.active!, area: "rightPane" });
        expect(decide(state, tab, destination)).toBeUndefined();
    }
    expect(decide(state, tab, "center")).toEqual({ type: "openItem", itemType: "pane.tab", id: "usage", area: "center" });
    expect(decide(state, center, "center")).toBeUndefined();
    expect(decide(state, center, "rightHeader", false)).toBeUndefined();
});

test("content drop rejects invisible refused stale and unsupported sources", () => {
    const state = open(start(), USAGE, "usage");
    const payload = item(state.layout.panes.center.active!);
    const context = { destination: "rightHeader" as const, visible: true, accepted: true };
    expect(contentDropIntent(payload, { ...context, visible: false })).toBeUndefined();
    expect(contentDropIntent(payload, { ...context, accepted: false })).toBeUndefined();
    expect(decide(state, item("stale"), "rightHeader")).toBeUndefined();
    expect(decide(state, item("missing"), "center")).toBeUndefined();
    for (const source of [{ kind: "view", id: "usage" }, { kind: "container", id: USAGE }] as const) {
        expect(contentDropIntent(source, context)).toBeUndefined();
    }
    const stale = apply(state, { type: "layout", action: { type: "closeTab", tab: state.layout.panes.center.active! } });
    expect(decide(stale, payload, "rightHeader")).toBeUndefined();
    expect(draggedContainer(payload)).toBeUndefined();
    for (const location of ["sidebar", "panel", "rightPane"] as const) expect(canDropInLocation(payload, location)).toBe(false);
});

test("@core Browser body and header drops exchange visible content", () => {
    const state = open(start(), BROWSER, "browser");
    const center = state.layout.panes.center.tabs[0]!;
    for (const destination of ["rightBody", "rightHeader"] as const) {
        const action = decide(state, item(center.id), destination)!;
        expect(action).toEqual({ type: "openItem", itemType: "pane.tab", id: center.id, area: "rightPane" });
        const moved = apply(state, action);
        expect(moved.layout.panes.rightPane.tabs).toEqual([center]);
        expect(moved.layout.panes.center.tabs).toEqual([{ id: "browser", container: BROWSER }]);
    }
});

test("content drop moves Files and generic tabs without requiring a page path", () => {
    let state = open(start(), FILES, "files");
    state = open(state, GENERIC, "map");
    for (const id of ["files", "map"]) expect(decide(state, item(id), "center")).toBeDefined();
    pageTabs.show("map", "/x/crow/map?view=1");
    try {
        const moved = apply(state, decide(state, item("map"), "center")!);
        expect(currentRoute(moved.router)).toMatchObject({ kind: "extension", path: "/x/crow/map?view=1" });
        pageTabs.drop(["map"]);
        expect(decide(state, item("map"), "center")).toBeDefined();
    } finally {
        pageTabs.drop(["map"]);
    }
    expect(canDropInLocation(item("map"), "sidebar")).toBe(false);
    expect(canDropInLocation(item("map"), "panel")).toBe(false);
});

test("@core content drop reducer swaps inactive tab and preserves focus and history", () => {
    let state = open(start(), USAGE, "usage");
    state = open(state, FILES, "files");
    const original = state.layout.panes.center.tabs[0]!;
    const moved = apply(state, decide(state, item("usage"), "center")!);
    expect(moved.layout.panes.center.tabs).toEqual([{ id: "usage", container: USAGE }]);
    expect(moved.layout.panes.rightPane.tabs).toEqual([original, { id: "files", container: FILES }]);
    expect(moved.layout.panes.rightPane.active).toBe(original.id);
    expect(moved.focus).toEqual({ tab: "usage" });
    expect(moved.router.history.slice(0, -1)).toEqual(state.router.history.slice(0, -1));
    expect(moved.router.history).toHaveLength(state.router.history.length);
    expect(currentRoute(moved.router)).toEqual({ kind: "extension", path: "/usage", title: USAGE, tab: "usage" });
});

test("@core content drop moves an existing session without discarding a migrated duplicate", () => {
    let state = open(initialWorkbenchState(), CHAT, "first");
    state = open(state, CHAT, "second");
    state = apply(state, { type: "router", action: { type: "navigate", route: { kind: "home" } } });
    const seed = { kind: "session" as const, agentId: "same-session", title: "Same", folder: undefined, chat: false };
    chatTabs.add("first", seed);
    chatTabs.add("second", seed);
    try {
        const action = { type: "openItem" as const, itemType: "pane.tab", id: "first", area: "center" as const };
        const moved = reduceWorkbench(state, action, registry, chatTabs.snapshot());
        expect(moved.layout.panes.center.active).toBe("first");
        expect(moved.layout.panes.rightPane.tabs.some((tab) => tab.id === "second")).toBe(true);
        expect(currentRoute(moved.router)).toMatchObject({ kind: "session", agentId: "same-session" });
    } finally {
        chatTabs.drop(["first", "second"]);
    }
});

test("@core move to side reveals hidden pane and allows chat past non-chat pane capacity", () => {
    let state = open(start(), USAGE, "usage");
    state = apply(state, { type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: false } });
    const center = state.layout.panes.center.tabs[0]!;
    const moved = apply(state, decide(state, item(center.id), "rightHeader")!);
    expect(moved.layout.panes.rightPane.tabs).toEqual([{ id: "usage", container: USAGE }, center]);
    expect(moved.layout.locations.rightPane.visible).toBe(true);
    expect(moved.layout.panes.rightPane.active).toBe(center.id);
    expect(moved.focus).toEqual({ tab: center.id });
    let full = start();
    for (let index = 0; index < MAX_TABS; index++) full = open(full, FILES, `file.${index}`);
    full = apply(full, { type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: false } });
    const chat = full.layout.panes.center.active!;
    const chatMove = decide(full, item(chat), "rightHeader");
    expect(chatMove).toBeDefined();
    expect(apply(full, chatMove!).layout.panes.rightPane.tabs.some((tab) => tab.id === chat)).toBe(true);
    const nonChat = open(full, USAGE, "center-usage", "center");
    expect(decide(nonChat, item("center-usage"), "rightHeader")).toBeUndefined();
    let limited = open(start(), CHAT, "chat.1");
    limited = open(limited, USAGE, "usage");
    expect(decide(limited, item(limited.layout.panes.center.active!), "rightHeader")).toBeDefined();
    const relocated = apply(limited, decide(limited, item(limited.layout.panes.center.active!), "rightHeader")!);
    expect(relocated.layout.panes.rightPane.tabs.some((tab) => tab.id === limited.layout.panes.center.active)).toBe(true);
});

test("@core generic item drops name their destination and respect acceptance", () => {
    const payload: DragPayload = { kind: "item", type: "pane.tab", id: "crow-map" };
    for (const [destination, area] of [["center", "center"], ["rightBody", "rightPane"], ["rightHeader", "rightPane"]] as const) {
        expect(contentDropIntent(payload, { destination, visible: true, accepted: true })).toEqual({ type: "openItem", itemType: "pane.tab", id: "crow-map", area });
        expect(contentDropIntent(payload, { destination, visible: false, accepted: true })).toBeUndefined();
        expect(contentDropIntent(payload, { destination, visible: true, accepted: false })).toBeUndefined();
    }
    expect(contentDropIntent({ kind: "item", type: "arc.task", id: "crow-1" }, { destination: "center", visible: true, accepted: true }))
        .toEqual({ type: "openItem", itemType: "arc.task", id: "crow-1", area: "center" });
});

test("@core every pane kind except Settings moves between center and right", () => {
    for (const kind of [FILES, BROWSER, "core.review", "core.changes", "core.plan", "core.subagents", GENERIC, CHAT]) {
        const initial = open(initialWorkbenchState(), kind, "tool");
        const centered = apply(initial, { type: "openItem", itemType: "pane.tab", id: "tool", area: "center", index: 0 });
        expect(centered.layout.panes.center.tabs).toEqual([{ id: "tool", container: kind }]);
        expect(centered.layout.panes.rightPane.tabs).toEqual([]);
        const returned = apply(centered, { type: "openItem", itemType: "pane.tab", id: "tool", area: "rightPane", index: 0 });
        expect(returned.layout.panes.rightPane.tabs).toEqual([{ id: "tool", container: kind }]);
        expect(returned.layout.panes.center.tabs).toEqual([]);
    }
    const settings = open(initialWorkbenchState(), SETTINGS, "settings", "center");
    expect(apply(settings, { type: "openItem", itemType: "pane.tab", id: "settings", area: "rightPane" })).toBe(settings);
    expect(open(initialWorkbenchState(), SETTINGS, "settings").layout.panes.rightPane.tabs).toEqual([]);
});

test("@core tab-strip insertion and reordering do not exchange pane instances", () => {
    let state = open(start(), USAGE, "usage");
    state = open(state, FILES, "files");
    const center = state.layout.panes.center.tabs[0]!;
    const moved = apply(state, { type: "openItem", itemType: "pane.tab", id: "usage", area: "center", index: 0 });
    expect(moved.layout.panes.center.tabs).toEqual([{ id: "usage", container: USAGE }, center]);
    expect(moved.layout.panes.center.active).toBe("usage");
    expect(moved.layout.panes.rightPane.tabs).toEqual([{ id: "files", container: FILES }]);
    expect(moved.layout.panes.rightPane.active).toBe("files");
    const reordered = apply(moved, { type: "openItem", itemType: "pane.tab", id: center.id, area: "center", index: 0 });
    expect(reordered.layout.panes.center.tabs).toEqual([center, { id: "usage", container: USAGE }]);
    expect(reordered.layout.panes.rightPane.tabs).toEqual([{ id: "files", container: FILES }]);
});
