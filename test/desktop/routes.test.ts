import { expect, test } from "bun:test";

import {
    canGoBack,
    canGoForward,
    currentRoute,
    HISTORY_LIMIT,
    INITIAL_ROUTER,
    initialRouterState,
    lastSession,
    parseSessionRoute,
    reduceRouter,
    routeTitle,
    sameRoute,
    serializeSessionRoute,
    sessionPlace,
    type PageKind,
    type RouterState,
} from "../../clients/ui/src/pages/routes.ts";

function go(state: RouterState, kind: PageKind): RouterState {
    return reduceRouter(state, { type: "navigate", route: { kind } });
}

test("@core back and forward walk the pages visited, and a new page drops the forward ones", () => {
    let state = go(go(INITIAL_ROUTER, "search"), "work");
    expect(currentRoute(state).kind).toBe("work");
    state = reduceRouter(state, { type: "back" });
    state = reduceRouter(state, { type: "back" });
    expect(currentRoute(state).kind).toBe("home");
    expect(canGoBack(state)).toBe(false);
    expect(reduceRouter(state, { type: "back" })).toBe(state);
    state = reduceRouter(state, { type: "forward" });
    expect(currentRoute(state).kind).toBe("search");
    state = go(state, "settings");
    expect(canGoForward(state)).toBe(false);
    expect(state.history.map((route) => route.kind)).toEqual(["home", "search", "settings"]);
});

test("opening the page already shown adds nothing, and history is capped", () => {
    expect(go(INITIAL_ROUTER, "home")).toBe(INITIAL_ROUTER);
    let state = INITIAL_ROUTER;
    for (let index = 0; index < HISTORY_LIMIT * 2; index += 1) state = go(state, index % 2 === 0 ? "work" : "search");
    expect(state.history.length).toBe(HISTORY_LIMIT);
    expect(state.cursor).toBe(HISTORY_LIMIT - 1);
});

test("Arc routes retain task identity in navigation and titles", () => {
    const first = { kind: "arcTask", taskId: "mbp-1" } as const;
    const second = { kind: "arcTask", taskId: "mbp-2" } as const;
    expect(sameRoute(first, first)).toBe(true);
    expect(sameRoute(first, second)).toBe(false);
    expect(routeTitle(first)).toBe("mbp-1");
    expect(routeTitle({ kind: "arcTasks" })).toBe("Tasks");
    expect(routeTitle({ kind: "arcTodos" })).toBe("Todos");
    expect(routeTitle({ kind: "arcHome" })).toBe("Arc");
    expect(routeTitle({ kind: "arcProjects" })).toBe("Arc projects");
    expect(routeTitle({ kind: "arcProjects", epics: true })).toBe("Arc epics");
    expect(routeTitle({ kind: "arcProjects", epics: true, project: 1, epic: 2 })).toBe("Arc epics");
    expect(routeTitle({ kind: "arcTasks", queue: true })).toBe("Queue");
    const savedHome = { kind: "arcHome", view: "later" } as const;
    expect(routeTitle(savedHome)).toBe("Arc");
    expect(sameRoute({ kind: "arcHome" }, savedHome)).toBe(true);
    let state = reduceRouter(INITIAL_ROUTER, { type: "navigate", route: first });
    state = reduceRouter(state, { type: "navigate", route: second });
    expect(currentRoute(reduceRouter(state, { type: "back" }))).toEqual(first);
});

test("a task's full id and its short id are the same page, and tasks of two accounts are not", () => {
    const task = (taskId: string) => ({ kind: "arcTask", taskId }) as const;
    expect(sameRoute(task("nash/mbp/1"), task("mbp-1"))).toBe(true);
    expect(sameRoute(task("mbp-1"), task("nash/mbp/1"))).toBe(true);
    expect(sameRoute(task("nash/mbp/1"), task("mbp-11"))).toBe(false);
    expect(sameRoute(task("nash/mbp/1"), task("ana/mbp/1"))).toBe(false);
});

test("workspace pages and New Chat in a folder are their own history entries", () => {
    let state = reduceRouter(INITIAL_ROUTER, { type: "navigate", route: { kind: "workspace", folder: "/work/nest" } });
    expect(reduceRouter(state, { type: "navigate", route: { kind: "workspace", folder: "/work/nest" } })).toBe(state);
    state = reduceRouter(state, { type: "navigate", route: { kind: "workspace", folder: "/work/roost" } });
    state = reduceRouter(state, { type: "navigate", route: { kind: "home", folder: "/work/roost" } });
    expect(state.history.length).toBe(4);
    expect(routeTitle(currentRoute(state))).toBe("New Chat");
    state = reduceRouter(state, { type: "back" });
    expect(routeTitle(currentRoute(state))).toBe("roost");
});

test("a session route shows the live title of its own session and keeps its opened title otherwise", () => {
    const route = { kind: "session", agentId: "a1", title: "swift-stone:d14d" } as const;
    expect(routeTitle(route)).toBe("swift-stone:d14d");
    expect(routeTitle(route, { agentId: "a1", title: "crow map" })).toBe("crow map");
    expect(routeTitle(route, { agentId: "a2", title: "other" })).toBe("swift-stone:d14d");
    expect(routeTitle({ kind: "workspace", folder: "/work/roost" }, { agentId: "a1", title: "crow map" })).toBe("roost");
});

test("the last session is the newest one at or before the page shown", () => {
    expect(lastSession(INITIAL_ROUTER)).toBeUndefined();
    let state = reduceRouter(INITIAL_ROUTER, { type: "navigate", route: { kind: "session", agentId: "a", title: "First" } });
    state = reduceRouter(state, { type: "navigate", route: { kind: "session", agentId: "b", title: "Second" } });
    state = go(state, "search");
    expect(lastSession(state)?.agentId).toBe("b");
    state = reduceRouter(reduceRouter(state, { type: "back" }), { type: "back" });
    expect(lastSession(state)?.agentId).toBe("a");
});

test("a session route names a folder or a chat, never a chat's internal folder", () => {
    expect(sessionPlace("/p/crow", false)).toEqual({ workspace: "/p/crow" });
    expect(sessionPlace("", false)).toEqual({});
    expect(sessionPlace("/h/runtime/sessions/c.jsonl.files", true)).toEqual({ chat: true });
});

test("@core only a valid session route is restored from window storage", () => {
    const route = { kind: "session", agentId: "a1", title: "Crow map", workspace: "/work/nest" } as const;
    const stored = serializeSessionRoute(route);
    expect(stored).toBe(JSON.stringify(route));
    expect(parseSessionRoute(stored ?? null)).toEqual(route);
    expect(initialRouterState(parseSessionRoute(stored ?? null))).toEqual({ history: [route], cursor: 0 });
    expect(canGoBack(initialRouterState(route))).toBe(false);
    expect(serializeSessionRoute({ kind: "work" })).toBeUndefined();
    expect(parseSessionRoute(JSON.stringify({ kind: "work" }))).toBeUndefined();
    expect(parseSessionRoute("{")).toBeUndefined();
    expect(reduceRouter(initialRouterState(route), { type: "reset" })).toBe(INITIAL_ROUTER);
});
