import { expect, test } from "bun:test";

import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { MAX_TABS, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { currentRoute } from "../../clients/ui/src/pages/routes.ts";
import { contentDropIntent, type ContentDropDestination, type ContentMove } from "../../clients/ui/src/workbench/content-drop.ts";
import { moveToCenter, moveToSide } from "../../clients/ui/src/workbench/content-moves.ts";
import { canDropInLocation, draggedContainer, type DragPayload } from "../../clients/ui/src/workbench/drag.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const CHAT = "core.chat";
const FILES = "core.files";
const BROWSER = "core.browser";
const USAGE = "page:/usage";
const GENERIC = "page.generic";
const ids = [CHAT, FILES, BROWSER, USAGE, GENERIC];
const registry: RegistrySnapshot = {
    containers: ids.map((id) => ({ id, title: id, icon: "page", location: "rightPane" as const, ...(id === CHAT ? { maxTabs: 2 } : {}) })),
    views: ids.map((id) => ({ id, title: id, container: id })),
};
const session = { kind: "session", agentId: "crow", title: "Crow" } as const;

function apply(state: WorkbenchState, action: WorkbenchAction): WorkbenchState {
    return reduceWorkbench(state, action, registry);
}
function open(state: WorkbenchState, container: string, tab: string): WorkbenchState {
    return apply(state, { type: "layout", action: { type: "openTab", container, tab } });
}
function start(): WorkbenchState {
    return apply(initialWorkbenchState(), { type: "router", action: { type: "navigate", route: session } });
}
function decide(state: WorkbenchState, payload: DragPayload, destination: ContentDropDestination, visible = true, browserShown = false): ContentMove | undefined {
    const layout = resolveLayout(state.layout, registry);
    const candidate = payload.kind === "center" ? moveToSide(state, layout)
        : payload.kind === "tab" ? moveToCenter(state, layout, payload.id) : undefined;
    return contentDropIntent(payload, { destination, visible, browserShown, candidate, accepted: candidate !== undefined && apply(state, candidate) !== state });
}

test("@core content drop source destination matrix returns exact guarded action", () => {
    const state = open(start(), USAGE, "usage");
    const center: DragPayload = { kind: "center", id: state.layout.center!.id };
    const tab: DragPayload = { kind: "tab", id: "usage", container: USAGE };
    const side = moveToSide(state, resolveLayout(state.layout, registry))!;
    const middle = moveToCenter(state, resolveLayout(state.layout, registry), "usage")!;
    for (const destination of ["rightBody", "rightHeader"] as const) {
        expect(contentDropIntent(center, { destination, visible: true, browserShown: false, candidate: side, accepted: true })).toBe(side);
        expect(decide(state, tab, destination)).toBeUndefined();
    }
    expect(contentDropIntent(tab, { destination: "center", visible: true, browserShown: false, candidate: middle, accepted: true })).toBe(middle);
    expect(decide(state, center, "center")).toBeUndefined();
    expect(decide(state, tab, "center")).toEqual(middle);
    const hidden = apply(state, { type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: false } });
    expect(decide(hidden, center, "rightHeader", false)).toBeUndefined();
    expect(decide(hidden, tab, "center")).toBeUndefined();
});

test("content drop rejects invisible refused stale and unsupported sources", () => {
    const state = open(start(), USAGE, "usage");
    const center: DragPayload = { kind: "center", id: state.layout.center!.id };
    const candidate = moveToSide(state, resolveLayout(state.layout, registry))!;
    const context = { destination: "rightHeader" as const, visible: true, browserShown: false, candidate, accepted: true };
    expect(contentDropIntent(center, { ...context, visible: false })).toBeUndefined();
    expect(contentDropIntent(center, { ...context, accepted: false })).toBeUndefined();
    expect(contentDropIntent(center, { ...context, candidate: undefined })).toBeUndefined();
    expect(contentDropIntent({ kind: "center", id: "stale" }, context)).toBeUndefined();
    expect(decide(state, { kind: "tab", id: "missing", container: USAGE }, "center")).toBeUndefined();
    for (const payload of [{ kind: "view", id: center.id }, { kind: "container", id: center.id }] as const) {
        expect(contentDropIntent(payload, context)).toBeUndefined();
    }
    const stale = apply(state, { type: "layout", action: { type: "closeTab", tab: "usage" } });
    expect(apply(stale, candidate)).toBe(stale);
    expect(contentDropIntent(center, { ...context, accepted: apply(stale, candidate) !== stale })).toBeUndefined();
    expect(draggedContainer(center)).toBeUndefined();
    for (const location of ["sidebar", "panel", "rightPane"] as const) expect(canDropInLocation(center, location)).toBe(false);
});

test("@core content drop excludes Browser body but accepts its header", () => {
    const state = open(start(), BROWSER, "browser");
    const payload: DragPayload = { kind: "center", id: state.layout.center!.id };
    expect(decide(state, payload, "rightBody", true, true)).toBeUndefined();
    expect(decide(state, payload, "rightHeader", true, true)).toEqual({ type: "moveContent", from: "center", tab: payload.id, shown: { tab: "browser" } });
    const action = decide(state, payload, "rightHeader", true, true)!;
    const moved = apply(state, action);
    expect(moved.layout.tabs.map((tab) => tab.id)).toEqual(["browser", payload.id]);
    expect(moved.layout.center).toBeUndefined();
});

test("content drop rejects nonmovable tab and generic tab without its distinct path", () => {
    let state = open(start(), FILES, "files");
    state = open(state, GENERIC, "map");
    expect(decide(state, { kind: "tab", id: "files", container: FILES }, "center")).toBeUndefined();
    const payload: DragPayload = { kind: "tab", id: "map", container: GENERIC };
    expect(decide(state, payload, "center")).toBeUndefined();
    pageTabs.show("map", "/x/crow/map?view=1");
    try {
        const action = decide(state, payload, "center");
        expect(action).toMatchObject({ route: { kind: "extension", path: "/x/crow/map?view=1" } });
        pageTabs.drop(["map"]);
        expect(decide(state, payload, "center")).toBeUndefined();
    } finally {
        pageTabs.drop(["map"]);
    }
    expect(canDropInLocation(payload, "sidebar")).toBe(false);
    expect(canDropInLocation(payload, "panel")).toBe(false);
});

test("@core content drop reducer swaps inactive tab and preserves focus and history", () => {
    let state = open(start(), USAGE, "usage");
    state = open(state, FILES, "files");
    const original = state.layout.center!;
    const payload: DragPayload = { kind: "tab", id: "usage", container: USAGE };
    const action = decide(state, payload, "center")!;
    const moved = apply(state, action);
    expect(moved.layout.center).toEqual({ id: "usage", container: USAGE });
    expect(moved.layout.tabs).toEqual([original, { id: "files", container: FILES }]);
    expect(moved.layout.locations.rightPane.active).toBe(original.id);
    expect(moved.focus).toEqual({ tab: "usage" });
    expect(moved.router.cursor).toBe(state.router.cursor);
    expect(moved.router.history).toEqual([{ kind: "home" }, { kind: "extension", path: "/usage", title: USAGE }]);
});

test("@core content drop cannot place a session in center while another right tab has it", () => {
    let state = open(start(), CHAT, "first");
    state = open(state, CHAT, "second");
    state = apply(state, { type: "router", action: { type: "navigate", route: { kind: "home" } } });
    const seed = { kind: "session" as const, agentId: "same-session", title: "Same", folder: undefined, chat: false };
    chatTabs.add("first", seed);
    chatTabs.add("second", seed);
    try {
        const action = moveToCenter(state, resolveLayout(state.layout, registry), "first");
        expect(action).toBeDefined();
        expect(reduceWorkbench(state, action!, registry, chatTabs.snapshot())).toBe(state);
        const closed = reduceWorkbench(state, { type: "layout", action: { type: "closeTab", tab: "second" } }, registry, chatTabs.snapshot());
        const repaired = moveToCenter(closed, resolveLayout(closed.layout, registry), "first");
        const moved = reduceWorkbench(closed, repaired!, registry, chatTabs.snapshot());
        expect(moved.layout.center?.id).toBe("first");
        expect(currentRoute(moved.router)).toMatchObject({ kind: "session", agentId: "same-session" });
    } finally {
        chatTabs.drop(["first", "second"]);
    }
});

test("@core move to side reveals hidden pane and enforces capacity", () => {
    let state = open(start(), USAGE, "usage");
    state = apply(state, { type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: false } });
    const center = state.layout.center!;
    const moved = apply(state, moveToSide(state, resolveLayout(state.layout, registry))!);
    expect(moved.layout.tabs).toEqual([{ id: "usage", container: USAGE }, center]);
    expect(moved.layout.locations.rightPane).toMatchObject({ visible: true, active: center.id });
    expect(moved.focus).toEqual({ tab: center.id });
    expect(currentRoute(moved.router)).toEqual({ kind: "home" });
    let full = start();
    for (let index = 0; index < MAX_TABS; index++) full = open(full, FILES, `file.${index}`);
    expect(decide(full, { kind: "center", id: full.layout.center!.id }, "rightHeader")).toBeUndefined();
    let limited = open(start(), CHAT, "chat.1");
    limited = open(limited, CHAT, "chat.2");
    limited = open(limited, USAGE, "usage");
    expect(decide(limited, { kind: "center", id: limited.layout.center!.id }, "rightHeader")).toBeUndefined();
});
