import { expect, test } from "bun:test";

import { defaultLayout, MAX_TABS, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { nextTabId } from "../../clients/ui/src/layout/tabs.ts";
import { registerArcDraft, discardArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import { arcNavigationNeedsWarning } from "../../clients/ui/src/pages/arc/guard-navigation.ts";
import { currentRoute, type Route, type SessionRoute } from "../../clients/ui/src/pages/routes.ts";
import {
    initialWorkbenchState, reduceWorkbench, storedWorkbenchSession,
    type MoveToCenter, type MoveToSide, type WorkbenchAction, type WorkbenchState,
} from "../../clients/ui/src/workbench/state.ts";

const CHAT = "core.chat";
const FILES = "core.files";
const USAGE = "page:/usage";
const NOTES = "page:/x/crow/notes";
const GENERIC = "page.generic";
const kinds = [CHAT, FILES, USAGE, NOTES, GENERIC, "core.browser", "core.subagents", "core.route", "core.settings", "core.review", "core.changes", "core.plan"];
const REGISTRY: RegistrySnapshot = {
    containers: kinds.map((id) => ({
        id, title: id, icon: id, location: "rightPane" as const,
        ...(id === CHAT ? { maxTabs: 6 } : {}),
        ...(id === USAGE || id === NOTES ? { maxTabs: 3 } : {}),
    })),
    views: kinds.map((id) => ({ id, title: id, container: id })),
};
const session: SessionRoute = { kind: "session", agentId: "crow", title: "Crow map" };
const usage = { kind: "extension", path: "/usage", title: USAGE } as const;

function apply(state: WorkbenchState, ...actions: WorkbenchAction[]): WorkbenchState {
    let next = state;
    for (const action of actions) {
        next = reduceWorkbench(next, action, REGISTRY);
        const ids = [...next.layout.panes.center.tabs, ...next.layout.panes.rightPane.tabs].map((tab) => tab.id);
        expect(new Set(ids).size).toBe(ids.length);
    }
    return next;
}
function open(container: string, tab: string): WorkbenchAction {
    return { type: "layout", action: { type: "openTab", container, tab } };
}
function navigate(route: Route): WorkbenchAction {
    return { type: "router", action: { type: "navigate", route } };
}
function toCenter(state: WorkbenchState, tab: string, route?: Route): MoveToCenter {
    return { type: "moveContent", from: "rightPane", tab, route, expectedRoute: currentRoute(state.router), expectedCenter: state.layout.panes.center.active };
}
function toSide(state: WorkbenchState, shown?: MoveToSide["shown"]): MoveToSide {
    return { type: "moveContent", from: "center", tab: state.layout.panes.center.active!, ...(shown === undefined ? {} : { shown }) };
}

test("@core moves exchange active instances and preserve background tabs", () => {
    const start = apply(initialWorkbenchState(), navigate(session), open(USAGE, "usage"), open(FILES, "files"));
    const center = start.layout.panes.center.tabs.find((tab) => tab.id === start.layout.panes.center.active)!;
    const moved = apply(start, toSide(start, { tab: "files" }));
    expect(moved.layout.panes.center.tabs).toContainEqual({ id: "files", container: FILES });
    expect(moved.layout.panes.rightPane.tabs).toEqual([{ id: "usage", container: USAGE }, center]);
    expect(moved.layout.panes.rightPane.active).toBe(center.id);
    expect(moved.focus).toEqual({ tab: center.id });
    const returned = apply(moved, toCenter(moved, center.id, session));
    expect(returned.layout.panes.center.tabs).toContainEqual(center);
    expect(returned.layout.panes.rightPane.tabs).toEqual(start.layout.panes.rightPane.tabs);
});

test("@core inactive right tab exchanges at its index", () => {
    const start = apply(initialWorkbenchState(), navigate(session), open(USAGE, "usage"), open(NOTES, "notes"), open(FILES, "files"));
    const center = start.layout.panes.center.tabs.find((tab) => tab.id === start.layout.panes.center.active)!;
    const moved = apply(start, toCenter(start, "usage", usage));
    expect(moved.layout.panes.center.active).toBe("usage");
    expect(moved.layout.panes.rightPane.tabs).toEqual([center, { id: "notes", container: NOTES }, { id: "files", container: FILES }]);
    expect(moved.layout.panes.rightPane.active).toBe(center.id);
    expect(currentRoute(moved.router)).toEqual(usage);
});

test("@core hidden right pane reveals without exchanging its retained tab", () => {
    const start = apply(initialWorkbenchState(), navigate(session), open(USAGE, "usage"),
        { type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: false } });
    const id = start.layout.panes.center.active!;
    const moved = apply(start, toSide(start));
    expect(moved.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["usage", id]);
    expect(moved.layout.panes.rightPane.active).toBe(id);
    expect(moved.layout.locations.rightPane.visible).toBe(true);
    expect(moved.layout.panes.center.tabs.some((tab) => tab.id === id)).toBe(false);
});

test("@core tools move in either direction and Settings cannot move right", () => {
    for (const kind of [FILES, "core.browser", "core.review", "core.changes", "core.plan", "core.subagents"]) {
        const start = apply(initialWorkbenchState(), navigate(session), open(kind, "tool"));
        const sessionId = start.layout.panes.center.active!;
        const moved = apply(start, toCenter(start, "tool"));
        expect(moved.layout.panes.center.active).toBe("tool");
        expect(moved.layout.panes.rightPane.active).toBe(sessionId);
        const returned = apply(moved, toSide(moved, { tab: sessionId }));
        expect(returned.layout.panes.rightPane.active).toBe("tool");
        expect(returned.layout.panes.center.active).toBe(sessionId);
    }
    const settings = apply(initialWorkbenchState(), navigate({ kind: "settings" }));
    expect(apply(settings, toSide(settings))).toBe(settings);
});

test("back and forward skip history entries whose tabs moved to the right", () => {
    let state = apply(initialWorkbenchState(), navigate({ kind: "home" }), navigate({ kind: "search" }), navigate({ kind: "coverage" }));
    const search = state.layout.panes.center.tabs.find((tab) => tab.route?.kind === "search")!;
    state = apply(state, { type: "openItem", itemType: "pane.tab", id: search.id, area: "rightPane", index: 0 });
    const back = apply(state, { type: "router", action: { type: "back" } });
    expect(currentRoute(back.router)).toEqual({ kind: "home" });
    expect(back.layout.panes.rightPane.active).toBe(search.id);
    const forward = apply(back, { type: "router", action: { type: "forward" } });
    expect(currentRoute(forward.router)).toEqual({ kind: "coverage" });
});

test("moving the last center tab clears its current route", () => {
    const state = apply(initialWorkbenchState(), navigate(session));
    const moved = apply(state, { type: "openItem", itemType: "pane.tab", id: state.layout.panes.center.active!, area: "rightPane", index: 0 });
    expect(moved.layout.panes.center.tabs).toEqual([]);
    expect(currentRoute(moved.router)).toEqual({ kind: "home" });
    expect(storedWorkbenchSession(moved)).toBeUndefined();
});

test("moving an active right tab selects the next then previous remaining tab", () => {
    const base = apply(initialWorkbenchState(), open(USAGE, "a"), open(NOTES, "b"), open(GENERIC, "c"),
        { type: "layout", action: { type: "activateTab", tab: "b" } });
    const moved = apply(base, { type: "layout", action: { type: "moveTabToPane", tab: "b", area: "center" } });
    expect(moved.layout.panes.rightPane.active).toBe("c");
    const last = apply(moved, { type: "layout", action: { type: "moveTabToPane", tab: "c", area: "center" } });
    expect(last.layout.panes.rightPane.active).toBe("a");
    const sole = apply(last, { type: "layout", action: { type: "moveTabToPane", tab: "a", area: "center" } });
    expect(sole.layout.panes.rightPane.tabs).toEqual([]);
    expect(sole.layout.panes.rightPane.active).toBeUndefined();
});

test("@core pane capacity blocks insertion but permits exchange, shared kind caps permit relocation", () => {
    let full = apply(initialWorkbenchState(), navigate(session));
    for (let i = 0; i < MAX_TABS; i += 1) full = apply(full, open(FILES, `file.${i}`));
    const withFile = apply(full, { type: "layout", action: { type: "openTab", container: FILES, tab: "center.file", area: "center" } });
    expect(apply(withFile, { type: "layout", action: { type: "moveTabToPane", tab: "center.file", area: "rightPane" } })).toBe(withFile);
    const center = full.layout.panes.center.active!;
    const inserted = apply(full, { type: "layout", action: { type: "moveTabToPane", tab: center, area: "rightPane" } });
    expect(inserted.layout.panes.rightPane.tabs).toHaveLength(MAX_TABS + 1);
    const swapped = apply(full, toSide(full, { tab: `file.${MAX_TABS - 1}` }));
    expect(swapped.layout.panes.rightPane.tabs).toHaveLength(MAX_TABS);
    expect(swapped.layout.panes.center.active).toBe(`file.${MAX_TABS - 1}`);

    let limited = apply(initialWorkbenchState(), navigate(session));
    for (let i = 0; i < 5; i += 1) limited = apply(limited, open(CHAT, `chat.${i}`));
    expect(apply(limited, open(CHAT, "extra"))).toBe(limited);
    const id = limited.layout.panes.center.active!;
    limited = apply(limited, toSide(limited, { tab: "chat.4" }));
    expect(limited.layout.panes.rightPane.active).toBe(id);
    expect([...limited.layout.panes.center.tabs, ...limited.layout.panes.rightPane.tabs].filter((tab) => tab.container === CHAT)).toHaveLength(6);
    const back = apply(limited, toCenter(limited, id, session));
    expect(back.layout.panes.center.active).toBe(id);
});

test("@core navigating to an existing session focuses it and retains other center tabs", () => {
    const start = apply(initialWorkbenchState(), navigate(session));
    const id = start.layout.panes.center.active!;
    const away = apply(start, navigate({ kind: "search" }));
    expect(away.layout.panes.center.tabs.some((tab) => tab.id === id)).toBe(true);
    const back = apply(away, navigate(session));
    expect(back.layout.panes.center.active).toBe(id);
    expect(back.focus).toEqual({ tab: id });
    expect(back.layout.panes.center.tabs).toHaveLength(away.layout.panes.center.tabs.length);
});

test("@core migrated duplicate sessions remain when navigation focuses an existing one", () => {
    const saved = { kind: "session" as const, agentId: session.agentId, title: session.title, chat: false };
    const layout = { ...defaultLayout(), panes: {
        center: { tabs: [{ id: "first", container: CHAT, session: saved }, { id: "second", container: CHAT, session: saved }], active: "second" },
        rightPane: { tabs: [{ id: "third", container: CHAT, session: saved }], active: "third" },
    } };
    const start = initialWorkbenchState(layout, undefined, REGISTRY);
    const navigated = apply(start, navigate(session));
    expect(navigated.focus).toEqual({ tab: "first" });
    expect(navigated.layout.panes.center.tabs.map((tab) => tab.id)).toEqual(["first", "second"]);
    expect(navigated.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["third"]);
});

test("@core stale move identities leave placement unchanged", () => {
    const state = apply(initialWorkbenchState(), navigate(session), open(USAGE, "usage"));
    expect(apply(state, toCenter(state, "missing", usage))).toBe(state);
    expect(apply(state, { ...toCenter(state, "usage", usage), expectedCenter: "stale" })).toBe(state);
    expect(apply(state, { ...toCenter(state, "usage", usage), expectedRoute: { kind: "work" } })).toBe(state);
    expect(apply(state, { ...toSide(state, { tab: "usage" }), tab: "stale" })).toBe(state);
    expect(apply(state, toSide(state, { tab: "stale" }))).toBe(state);
    expect(apply(state, open(CHAT, state.layout.panes.center.active!))).toBe(state);
});

test("a dirty Arc draft can reject the proposed move before the snapshot changes", () => {
    let dirty = true;
    const release = registerArcDraft({ isDirty: () => dirty, isSaving: () => false, discard: () => { dirty = false; } });
    try {
        const task = { kind: "arcTask", taskId: "crow-1" } as const;
        const start = apply(initialWorkbenchState(), open(USAGE, "usage"), navigate(task));
        const action = toCenter(start, "usage", usage);
        const proposed = apply(start, action);
        expect(arcNavigationNeedsWarning(start.router, proposed.router)).toBe(true);
        expect(currentRoute(start.router)).toEqual(task);
        expect(start.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["usage"]);
        expect(discardArcDraft()).toBe(true);
        expect(arcNavigationNeedsWarning(start.router, proposed.router)).toBe(false);
        expect(apply(start, action)).toEqual(proposed);
    } finally {
        release();
    }
});

test("session restoration follows the active center session", () => {
    const initial = initialWorkbenchState(defaultLayout(), session, REGISTRY);
    expect(storedWorkbenchSession(initial)).toBe(JSON.stringify(session));
    const withPage = apply(initial, open(USAGE, "usage"));
    const moved = apply(withPage, toSide(withPage, { tab: "usage", route: usage }));
    expect(storedWorkbenchSession(moved)).toBeUndefined();
    const restored = apply(moved, toCenter(moved, initial.layout.panes.center.active!, session));
    expect(storedWorkbenchSession(restored)).toBe(JSON.stringify(session));
});

test("new ids and reset retain center instances", () => {
    const center = { id: "tab.1", container: USAGE };
    const base = defaultLayout();
    const layout = { ...base, panes: { ...base.panes, center: { tabs: [center], active: center.id } } };
    expect(nextTabId(layout)).toEqual({ id: "tab.2", seq: 2 });
    expect(nextTabId({ ...layout, tabSeq: Number.MAX_SAFE_INTEGER })).toEqual({ id: "tab.2", seq: 2 });
    const state = initialWorkbenchState(layout, session, REGISTRY);
    const reset = apply(state, { type: "layout", action: { type: "resetLayout" } });
    expect(reset.layout.panes.center.tabs).toEqual([center]);
    expect(apply(reset, open(CHAT, "tab.1"))).toBe(reset);
});
