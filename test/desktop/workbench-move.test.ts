import { expect, test } from "bun:test";

import { defaultLayout, MAX_TABS, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { nextTabId } from "../../clients/ui/src/layout/tabs.ts";
import { registerArcDraft, discardArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import { arcNavigationNeedsWarning } from "../../clients/ui/src/pages/arc/guard-navigation.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { currentRoute, type ExtensionRoute, type SessionRoute } from "../../clients/ui/src/pages/routes.ts";
import {
    initialWorkbenchState,
    reduceWorkbench,
    storedWorkbenchSession,
    type MoveToCenter,
    type MoveToSide,
    type WorkbenchAction,
    type WorkbenchState,
} from "../../clients/ui/src/workbench/state.ts";

const CHAT = "core.chat";
const FILES = "core.files";
const USAGE = "page:/usage";
const NOTES = "page:/x/crow/notes";
const GENERIC = "page.generic";
const REGISTRY: RegistrySnapshot = {
    containers: [
        { id: CHAT, title: "Chat", icon: "chat", location: "rightPane", maxTabs: 6, transientTabs: true },
        { id: FILES, title: "Files", icon: "files", location: "rightPane" },
        { id: USAGE, title: "Usage", icon: "page", location: "rightPane", maxTabs: 3 },
        { id: NOTES, title: "Notes", icon: "page", location: "rightPane", maxTabs: 3 },
        { id: GENERIC, title: "Page", icon: "page", location: "rightPane", transientTabs: true },
        { id: "core.browser", title: "Browser", icon: "browser", location: "rightPane", transientTabs: true },
        { id: "core.subagents", title: "Subagents", icon: "subagents", location: "rightPane", transientTabs: true },
    ],
    views: [CHAT, FILES, USAGE, NOTES, GENERIC, "core.browser", "core.subagents"]
        .map((id) => ({ id, title: id, container: id })),
};

const session: SessionRoute = { kind: "session", agentId: "crow", title: "Crow map" };
const help: SessionRoute = { kind: "session", agentId: "help", title: "Help" };
const usage: ExtensionRoute = { kind: "extension", path: "/usage", title: "Usage" };
const notes: ExtensionRoute = { kind: "extension", path: "/x/crow/notes?file=map", title: "Notes" };

function apply(state: WorkbenchState, ...actions: WorkbenchAction[]): WorkbenchState {
    let next = state;
    for (const action of actions) {
        next = reduceWorkbench(next, action, REGISTRY);
        const ids = [...next.layout.tabs.map((tab) => tab.id), ...(next.layout.center === undefined ? [] : [next.layout.center.id])];
        expect(new Set(ids).size).toBe(ids.length);
    }
    return next;
}

function open(container: string, tab: string): WorkbenchAction {
    return { type: "layout", action: { type: "openTab", container, tab } };
}

function navigate(route: SessionRoute | ExtensionRoute | { readonly kind: "home" | "search" | "work" }): WorkbenchAction {
    return { type: "router", action: { type: "navigate", route } };
}

function toCenter(state: WorkbenchState, tab: string, route: SessionRoute | ExtensionRoute): MoveToCenter {
    return {
        type: "moveContent",
        from: "rightPane",
        tab,
        route,
        expectedRoute: currentRoute(state.router),
        ...(state.layout.center === undefined ? {} : { expectedCenter: state.layout.center.id }),
    };
}

function toSide(state: WorkbenchState, shown?: MoveToSide["shown"]): MoveToSide {
    return {
        type: "moveContent",
        from: "center",
        tab: state.layout.center!.id,
        ...(shown === undefined ? {} : { shown }),
    };
}

function sessionWithUsage(): WorkbenchState {
    return apply(initialWorkbenchState(), navigate(session), open(USAGE, "usage"));
}

test("@core moving both ways swaps the same instances and replaces history", () => {
    const start = apply(sessionWithUsage(), open(FILES, "files"), { type: "layout", action: { type: "activateTab", tab: "usage" } });
    const center = start.layout.center!;
    const first = apply(start, toSide(start, { tab: "usage", route: usage }));
    expect(first.layout.center).toEqual({ id: "usage", container: USAGE });
    expect(first.layout.tabs).toEqual([center, { id: "files", container: FILES }]);
    expect(first.layout.locations.rightPane.active).toBe(center.id);
    expect(first.focus).toEqual({ tab: center.id });
    expect(first.router.history).toEqual([{ kind: "home" }, usage]);
    expect(first.router.cursor).toBe(start.router.cursor);
    const back = apply(first, toCenter(first, center.id, session));
    expect(back.layout.center).toEqual(center);
    expect(back.layout.tabs).toEqual(start.layout.tabs);
    expect(back.layout.locations.rightPane.active).toBe("usage");
    expect(back.focus).toEqual({ tab: center.id });
    expect(back.router.history).toEqual(start.router.history);
});

test("@core moving an inactive right tab swaps it at its index and preserves background order", () => {
    const start = apply(sessionWithUsage(), open(NOTES, "notes"), open(FILES, "files"));
    const center = start.layout.center!;
    const moved = apply(start, toCenter(start, "usage", usage));
    expect(moved.layout.center).toEqual({ id: "usage", container: USAGE });
    expect(moved.layout.tabs).toEqual([center, { id: "notes", container: NOTES }, { id: "files", container: FILES }]);
    expect(moved.layout.locations.rightPane.active).toBe(center.id);
    expect(moved.layout.recentTabs).not.toContain("usage");
    const returned = apply(moved, toCenter(moved, center.id, session));
    expect(returned.layout.center).toEqual(center);
    expect(returned.layout.tabs).toEqual(start.layout.tabs);
});

test("@core a hidden pane is revealed without swapping its retained active tab", () => {
    const start = apply(sessionWithUsage(), { type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: false } });
    const center = start.layout.center!;
    const moved = apply(start, toSide(start));
    expect(moved.layout.center).toBeUndefined();
    expect(moved.layout.tabs).toEqual([{ id: "usage", container: USAGE }, center]);
    expect(moved.layout.locations.rightPane).toMatchObject({ visible: true, active: center.id });
    expect(currentRoute(moved.router)).toEqual({ kind: "home" });
    const returned = apply(moved, toCenter(moved, center.id, session));
    expect(returned.layout.center).toEqual(center);
    expect(returned.layout.tabs).toEqual([{ id: "usage", container: USAGE }]);
    expect(returned.layout.locations.rightPane.active).toBe("usage");
});

test("a visible empty right pane accepts the center item and leaves Home in the center", () => {
    const start = apply(initialWorkbenchState(), navigate(usage),
        { type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: true } });
    const center = start.layout.center!;
    const moved = apply(start, toSide(start));
    expect(moved.layout.center).toBeUndefined();
    expect(moved.layout.tabs).toEqual([center]);
    expect(moved.layout.locations.rightPane.active).toBe(center.id);
    expect(currentRoute(moved.router)).toEqual({ kind: "home" });
});

test("@core a nonmovable shown tool stays in the background instead of swapping", () => {
    for (const tool of [FILES, "core.browser", "core.subagents"]) {
        const start = apply(initialWorkbenchState(), navigate(session), open(tool, "tool"));
        const center = start.layout.center!;
        const moved = apply(start, toSide(start, { tab: "tool" }));
        expect(moved.layout.tabs).toEqual([{ id: "tool", container: tool }, center]);
        expect(moved.layout.center).toBeUndefined();
        expect(currentRoute(moved.router)).toEqual({ kind: "home" });
        expect(moved.layout.locations.rightPane.active).toBe(center.id);
        expect(apply(start, toCenter(start, "tool", usage))).toBe(start);
    }
});

test("moving the last tab from the right shows tiles; otherwise it uses the next then previous tab", () => {
    const first = apply(initialWorkbenchState(), open(USAGE, "a"), open(NOTES, "b"), open(GENERIC, "c"),
        { type: "layout", action: { type: "activateTab", tab: "b" } });
    const middle = apply(first, toCenter(first, "b", notes));
    expect(middle.layout.locations.rightPane.active).toBe("c");
    const lastBase = apply(initialWorkbenchState(), open(USAGE, "a"), open(NOTES, "b"));
    const last = apply(lastBase, toCenter(lastBase, "b", notes));
    expect(last.layout.locations.rightPane.active).toBe("a");
    const soleBase = apply(initialWorkbenchState(), open(USAGE, "a"));
    const sole = apply(soleBase, toCenter(soleBase, "a", usage));
    expect(sole.layout.tabs).toEqual([]);
    expect(sole.layout.locations.rightPane).toMatchObject({ visible: true });
    expect(sole.layout.locations.rightPane.active).toBeUndefined();
    const inactiveBase = apply(initialWorkbenchState(), open(USAGE, "a"), open(NOTES, "b"));
    expect(apply(inactiveBase, toCenter(inactiveBase, "a", usage)).layout.locations.rightPane.active).toBe("b");
});

test("@core capacity is checked on insertions and swaps without evictions", () => {
    let full = apply(initialWorkbenchState(), navigate(session));
    for (let index = 0; index < MAX_TABS; index += 1) full = apply(full, open(FILES, `file.${index}`));
    expect(full.layout.tabs).toHaveLength(MAX_TABS);
    expect(apply(full, toSide(full, { tab: `file.${MAX_TABS - 1}` }))).toBe(full);
    full = apply(full, { type: "layout", action: { type: "closeTab", tab: `file.${MAX_TABS - 1}` } }, open(USAGE, "usage"));
    const fullSwap = apply(full, toSide(full, { tab: "usage", route: usage }));
    expect(fullSwap.layout.tabs).toHaveLength(MAX_TABS);
    expect(fullSwap.layout.center?.id).toBe("usage");

    let limited = apply(initialWorkbenchState(), navigate(session));
    for (let index = 0; index < 6; index += 1) limited = apply(limited, open(CHAT, `chat.${index}`));
    limited = apply(limited, open(USAGE, "usage"));
    expect(apply(limited, toSide(limited, { tab: "usage", route: usage }))).toBe(limited);
    expect(apply(limited, toCenter(limited, "usage", usage))).toBe(limited);
    limited = apply(limited, { type: "layout", action: { type: "activateTab", tab: "chat.5" } });
    const swapped = apply(limited, toSide(limited, { tab: "chat.5", route: help }));
    expect(swapped.layout.center?.id).toBe("chat.5");
    expect(swapped.layout.tabs.filter((tab) => tab.container === CHAT)).toHaveLength(6);

    let pageLimit = apply(initialWorkbenchState(), navigate(usage));
    for (let index = 0; index < 3; index += 1) {
        pageTabs.show(`page.${index}`, `/usage?range=${index}`);
        pageLimit = apply(pageLimit, open(USAGE, `page.${index}`));
    }
    expect(pageLimit.layout.tabs).toHaveLength(3);
    pageLimit = apply(pageLimit, open(CHAT, "chat"));
    expect(apply(pageLimit, toSide(pageLimit, { tab: "chat", route: help }))).toBe(pageLimit);
    pageTabs.reset();
});

test("@core a page shows in one place: the center or one right pane tab", () => {
    let state = apply(initialWorkbenchState(), navigate(session), open(USAGE, "usage"));
    const before = state.layout;
    state = apply(state, navigate(usage));
    expect(state.layout.center?.container).toBe(CHAT);
    expect(state.layout.tabs.map((tab) => tab.id)).toEqual(before.tabs.map((tab) => tab.id));
    expect(state.layout.locations.rightPane.active).toBe("usage");
    expect(state.focus).toEqual({ tab: "usage" });

    let centered = apply(initialWorkbenchState(), navigate(usage));
    expect(centered.layout.center?.container).toBe(USAGE);
    expect(apply(centered, open(USAGE, "again"))).toBe(centered);
    pageTabs.show("other", "/usage?range=week");
    centered = apply(centered, open(USAGE, "other"));
    expect(centered.layout.tabs.map((tab) => tab.id)).toEqual(["other"]);
    centered = apply(centered, navigate(session), navigate(usage));
    expect(centered.layout.center?.container).toBe(CHAT);
    expect(centered.layout.locations.rightPane.active).toBe("other");
    pageTabs.reset();
});

test("@core stale identities, unsupported kinds and duplicate ids never change placement", () => {
    const state = sessionWithUsage();
    expect(apply(state, toCenter(state, "missing", usage))).toBe(state);
    expect(apply(state, { ...toCenter(state, "usage", usage), expectedCenter: "stale" })).toBe(state);
    expect(apply(state, { ...toCenter(state, "usage", usage), expectedRoute: { kind: "work" } })).toBe(state);
    expect(apply(state, toCenter(state, "usage", session))).toBe(state);
    expect(apply(state, { ...toSide(state, { tab: "usage", route: usage }), tab: "stale" })).toBe(state);
    expect(apply(state, toSide(state))).toBe(state);
    expect(apply(state, toSide(state, { tab: "stale", route: usage }))).toBe(state);
    expect(apply(state, toSide(state, { tab: "usage", route: session }))).toBe(state);
    const duplicate: WorkbenchState = { ...state, layout: { ...state.layout, center: state.layout.tabs[0]! } };
    expect(reduceWorkbench(duplicate, toCenter(duplicate, "usage", usage), REGISTRY)).toBe(duplicate);
    expect(apply(state, open(CHAT, state.layout.center!.id))).toBe(state);
});

test("@core duplicate placements can be repaired but actions cannot retain duplicates", () => {
    const start = sessionWithUsage();
    const duplicate: WorkbenchState = {
        ...start,
        layout: { ...start.layout, center: { ...start.layout.center!, id: "usage" } },
    };
    const move = toCenter(duplicate, "usage", usage);
    expect(reduceWorkbench(duplicate, move, REGISTRY)).toBe(duplicate);
    expect(reduceWorkbench(duplicate, { type: "layout", action: { type: "resizeLocation", location: "rightPane", size: 500 } }, REGISTRY)).toBe(duplicate);

    const closed = reduceWorkbench(duplicate, { type: "layout", action: { type: "closeTab", tab: "usage" } }, REGISTRY);
    expect(closed.layout.center?.id).toBe("usage");
    expect(closed.layout.tabs).toEqual([]);
    expect(apply(closed, open(USAGE, "new-page")).layout.tabs).toEqual([{ id: "new-page", container: USAGE }]);

    const navigated = reduceWorkbench(duplicate, navigate({ kind: "home" }), REGISTRY);
    expect(navigated.layout.center).toBeUndefined();
    expect(navigated.layout.tabs).toEqual([{ id: "usage", container: USAGE }]);
    expect(currentRoute(navigated.router)).toEqual({ kind: "home" });
});

test("generic pages and Chat tabs can each move without changing their identity", () => {
    const generic: ExtensionRoute = { kind: "extension", path: "/x/crow/map?view=1", title: "Map" };
    const start = apply(initialWorkbenchState(), open(GENERIC, "map"), open(CHAT, "help"));
    const page = apply(start, toCenter(start, "map", generic));
    expect(page.layout.center).toEqual({ id: "map", container: GENERIC });
    const swapped = apply(page, toSide(page, { tab: "help", route: help }));
    expect(swapped.layout.center).toEqual({ id: "help", container: CHAT });
    expect(swapped.layout.tabs).toEqual([{ id: "map", container: GENERIC }]);
    const returned = apply(swapped, toCenter(swapped, "map", generic));
    expect(returned.layout.center).toEqual({ id: "map", container: GENERIC });
    expect(returned.layout.tabs).toEqual([{ id: "help", container: CHAT }]);
});

test("navigation does not retain old center instances or resurrect them from history", () => {
    const start = apply(initialWorkbenchState(), navigate(session));
    const original = start.layout.center!;
    const away = apply(start, navigate({ kind: "search" }));
    expect(away.layout.center).toBeUndefined();
    const back = apply(away, { type: "router", action: { type: "back" } });
    expect(back.layout.center?.id).not.toBe(original.id);
    expect(currentRoute(back.router)).toEqual(session);
    const forward = apply(back, { type: "router", action: { type: "forward" } });
    expect(forward.layout.center).toBeUndefined();
});

test("a move replaces only the current history entry, including when forward history exists", () => {
    let state = apply(initialWorkbenchState(), navigate({ kind: "work" }), navigate({ kind: "search" }));
    state = apply(state, { type: "router", action: { type: "back" } }, open(USAGE, "usage"));
    const moved = apply(state, toCenter(state, "usage", usage));
    expect(moved.router.history).toEqual([{ kind: "home" }, usage, { kind: "search" }]);
    expect(moved.router.cursor).toBe(1);
    const forward = apply(moved, { type: "router", action: { type: "forward" } });
    expect(forward.layout.center).toBeUndefined();
    expect(currentRoute(forward.router)).toEqual({ kind: "search" });
});

test("a dirty Arc draft can reject the proposed move before the snapshot changes", () => {
    let dirty = true;
    const release = registerArcDraft({ isDirty: () => dirty, isSaving: () => false, discard: () => { dirty = false; } });
    try {
        const task = { kind: "arcTask", taskId: "crow-1" } as const;
        const start = apply(initialWorkbenchState(), { type: "router", action: { type: "navigate", route: task } }, open(USAGE, "usage"));
        const action = toCenter(start, "usage", usage);
        const proposed = apply(start, action);
        expect(arcNavigationNeedsWarning(start.router, proposed.router)).toBe(true);
        expect(start.layout.center).toBeUndefined();
        expect(start.layout.tabs.map((tab) => tab.id)).toEqual(["usage"]);
        expect(currentRoute(start.router)).toEqual(task);
        expect(discardArcDraft()).toBe(true);
        expect(arcNavigationNeedsWarning(start.router, proposed.router)).toBe(false);
        expect(apply(start, action)).toEqual(proposed);
    } finally {
        release();
    }
});

test("session route restoration applies to ordinary center sessions, not promoted Chat tabs", () => {
    const initial = initialWorkbenchState(defaultLayout(), session, REGISTRY);
    expect(storedWorkbenchSession(initial)).toBe(JSON.stringify(session));
    const withPage = apply(initial, open(USAGE, "usage"));
    const moved = apply(withPage, toSide(withPage, { tab: "usage", route: usage }));
    expect(storedWorkbenchSession(moved)).toBeUndefined();
    const restored = apply(moved, toCenter(moved, initial.layout.center!.id, session));
    expect(storedWorkbenchSession(restored)).toBe(JSON.stringify(session));
    const side = apply(initialWorkbenchState(), open(CHAT, "help"));
    const promoted = apply(side, toCenter(side, "help", help));
    expect(storedWorkbenchSession(promoted)).toBeUndefined();
});

test("new ids and reset cannot collide with a center instance", () => {
    const center = { id: "tab.1", container: USAGE };
    const layout = { ...defaultLayout(), center };
    expect(nextTabId(layout)).toEqual({ id: "tab.2", seq: 2 });
    const wrap = { ...layout, tabSeq: Number.MAX_SAFE_INTEGER };
    expect(nextTabId(wrap)).toEqual({ id: "tab.2", seq: 2 });
    const state = initialWorkbenchState(layout, session, REGISTRY);
    const reset = apply(state, { type: "layout", action: { type: "resetLayout" } });
    expect(reset.layout.center).toEqual(center);
    expect(apply(reset, open(CHAT, "tab.1"))).toBe(reset);
});
