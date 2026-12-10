import { afterEach, beforeEach, expect, test } from "bun:test";

import { openChatTab } from "../../clients/ui/src/chat/open.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { defaultLayout, type LayoutState, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { CORE_CONTAINERS } from "../../clients/ui/src/registry/core.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { currentRoute, type Route } from "../../clients/ui/src/pages/routes.ts";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { openProject, openProjectThread, syncProjectForRoute, type ProjectRouteResult } from "../../clients/ui/src/projects/open.ts";
import { clearProjectView, projectPanelState, projectSessionRole, projectViewState } from "../../clients/ui/src/projects/selection.ts";
import { followedProjectThread } from "../../clients/ui/src/projects/selection.ts";
import { threadTitleLookup } from "../../clients/ui/src/projects/threadRows.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import type { Turn } from "../../clients/ui/src/session/turns.ts";
import { threadRelayLabel } from "../../clients/ui/src/session/Transcript.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

function project(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
    return {
        id: "project-1",
        title: "Crow chart",
        created_at: 1,
        updated_at: 2,
        session_count: 2,
        coordinator_count: 1,
        sessions: [
            { id: "coordinator-1", role: "coordinator" },
            { id: "thread-abcdefgh", role: "thread" },
        ],
        ...overrides,
    };
}

function registry(inProject: boolean): RegistrySnapshot {
    const local = new ContributionRegistry();
    registerCoreContributions(local);
    local.setCenterTabs({ max: 4, projectMax: 1, inProject });
    return local.snapshot();
}

const HOME_ROUTER = { history: [{ kind: "home" as const }], cursor: 0 };
const HOME: WorkbenchState = { layout: defaultLayout(), router: HOME_ROUTER };

function route(agentId: string, title: string): Route {
    return { kind: "session", agentId, title };
}

function navigate(state: WorkbenchState, next: Route, snapshot: RegistrySnapshot): WorkbenchState {
    return reduceWorkbench(state, { type: "router", action: { type: "navigate", route: next } }, snapshot, chatTabs.snapshot());
}

function sessionLayout(): LayoutState {
    const base = defaultLayout();
    const tab = {
        id: "tab.saved-coordinator",
        container: CORE_CONTAINERS.chat,
        restoreSession: true as const,
        session: { kind: "session" as const, agentId: "coordinator-1", title: "Crow chart", chat: false },
    };
    return { ...base, panes: { ...base.panes, center: { tabs: [tab], active: tab.id } } };
}

// Applies layout actions to a WorkbenchState, which is what the workbench host does for the project code.
function hostFor(initial: WorkbenchState, snapshot: RegistrySnapshot) {
    let state = initial;
    return {
        get state(): WorkbenchState {
            return state;
        },
        host: {
            get layout() {
                return resolveLayout(state.layout, snapshot);
            },
            dispatch: (action: LayoutAction) => {
                state = { ...state, layout: reduceLayout(state.layout, action, snapshot) };
            },
        },
    };
}

function sync(held: { readonly host: Parameters<typeof syncProjectForRoute>[0]["host"] }, next: Route, view = projectViewState()): ProjectRouteResult {
    return syncProjectForRoute({
        host: held.host,
        route: next,
        projects: [project()],
        rows: new Map(),
        chats: chatTabs.snapshot(),
        view,
    });
}

beforeEach(() => {
    chatTabs.reset();
    clearProjectView();
});
afterEach(() => {
    chatTabs.reset();
    clearProjectView();
});

test("@core a coordinator route from the session list, search or recents opens its project", () => {
    const snapshot = registry(false);
    const routed = route("coordinator-1", "Crow chart");
    const earlier = navigate(HOME, route("other-session", "Elsewhere"), snapshot);
    const opened = navigate(earlier, routed, snapshot);
    expect(currentRoute(opened.router)).toEqual(routed);
    const tab = opened.layout.panes.center.tabs.find((candidate) => candidate.id === opened.layout.panes.center.active);
    expect(tab?.session?.agentId).toBe("coordinator-1");
    const held = hostFor(opened, snapshot);
    const result = sync(held, routed);
    expect(result.kind).toBe("coordinator");
    const layout = resolveLayout(held.state.layout, snapshot);
    expect(layout.panes.center.tabs).toHaveLength(1);
    expect(layout.panes.center.activeTab?.session?.agentId).toBe("coordinator-1");
    expect(layout.locations.rightPane.visible).toBe(true);
    expect(projectViewState()?.coordinatorId).toBe("coordinator-1");
    expect(projectPanelState()).toMatchObject({ coordinatorId: "coordinator-1", panel: "threads" });
});

test("@core a restored coordinator tab opens its project on the same route", () => {
    const snapshot = registry(false);
    const restored = initialWorkbenchState(sessionLayout(), undefined, snapshot, new Map());
    expect(currentRoute(restored.router)).toEqual(route("coordinator-1", "Crow chart"));
    const held = hostFor(restored, snapshot);
    const result = sync(held, currentRoute(restored.router));
    expect(result.kind).toBe("coordinator");
    const layout = resolveLayout(held.state.layout, snapshot);
    expect(layout.panes.center.tabs).toHaveLength(1);
    expect(layout.panes.center.activeTab?.session?.agentId).toBe("coordinator-1");
    expect(layout.locations.rightPane.visible).toBe(true);
    expect(projectViewState()?.coordinatorId).toBe("coordinator-1");
});

test("@core a thread route from those places opens its project with the thread in the right pane", () => {
    const snapshot = registry(false);
    const routed = route("thread-abcdefgh", "Lookout");
    const opened = navigate(HOME, routed, snapshot);
    expect(currentRoute(opened.router)).toEqual(routed);
    const held = hostFor(opened, snapshot);
    const result = sync(held, routed);
    expect(result).toMatchObject({ kind: "thread", coordinator: { id: "coordinator-1" } });
    const layout = resolveLayout(held.state.layout, snapshot);
    expect(layout.panes.center.tabs).toHaveLength(1);
    expect(chatTabs.snapshot().get(layout.panes.center.activeTab!.id)?.agentId).toBe("coordinator-1");
    const thread = layout.panes.rightPane.tabs.find((tab) => chatTabs.snapshot().get(tab.id)?.agentId === "thread-abcdefgh");
    expect(thread).toBeDefined();
    expect(layout.panes.rightPane.activeTab?.id).toBe(thread!.id);
    expect(followedProjectThread()).toMatchObject({ coordinatorId: "coordinator-1", threadId: "thread-abcdefgh" });
});

test("@core a thread link opens that thread's chat in the right pane", () => {
    const snapshot = registry(false);
    const held = hostFor(HOME, snapshot);
    const thread = project().sessions![1]!;
    openProjectThread(held.host, project(), thread, new Map());
    const layout = resolveLayout(held.state.layout, snapshot);
    expect(chatTabs.snapshot().get(layout.panes.center.activeTab!.id)?.agentId).toBe("coordinator-1");
    expect(layout.locations.rightPane.visible).toBe(true);
    const open = layout.panes.rightPane.tabs.find((tab) => chatTabs.snapshot().get(tab.id)?.agentId === thread.id);
    expect(open).toBeDefined();
    expect(layout.panes.rightPane.activeTab?.id).toBe(open!.id);
    expect(followedProjectThread()).toMatchObject({ coordinatorId: "coordinator-1", threadId: thread.id });
});

test("@core a thread opened from a project-session event before its row exists uses the event's title", () => {
    const snapshot = registry(true);
    const routed = route("coordinator-1", "Crow chart");
    const held = hostFor(HOME, snapshot);
    const base = project();
    expect(syncProjectForRoute({
        host: held.host,
        route: routed,
        projects: [base],
        rows: new Map(),
        chats: chatTabs.snapshot(),
        view: undefined,
    }).kind).toBe("coordinator");

    const added = project({
        session_count: 3,
        sessions: [...base.sessions!, { id: "thread-newthread", role: "thread" }],
    });
    syncProjectForRoute({
        host: held.host,
        route: routed,
        projects: [added],
        rows: new Map(),
        chats: chatTabs.snapshot(),
        view: projectViewState(),
        threadTitles: new Map([["thread-newthread", "Chores"]]),
    });
    const layout = resolveLayout(held.state.layout, snapshot);
    const tab = layout.panes.rightPane.tabs.find((candidate) =>
        chatTabs.snapshot().get(candidate.id)?.agentId === "thread-newthread");
    expect(tab).toBeDefined();
    expect(chatTabs.snapshot().get(tab!.id)?.title).toBe("Chores");
    expect(followedProjectThread()).toMatchObject({ threadId: "thread-newthread", title: "Chores" });
});

test("@core a chat outside the project takes the center and leaves the project", () => {
    const snapshot = registry(true);
    const held = hostFor(HOME, snapshot);
    expect(openProject(held.host, project(), new Map())).toBe(true);
    const open = held.state;
    const outsider = route("other-session", "Elsewhere");
    const next = navigate(open, outsider, snapshot);
    expect(currentRoute(next.router)).toEqual(outsider);
    const layout = resolveLayout(next.layout, snapshot);
    expect(layout.panes.center.activeTab?.session?.agentId).toBe("other-session");
    expect(layout.panes.center.tabs).toHaveLength(2);
    expect(chatTabs.snapshot().get(layout.panes.center.activeTab!.id)).toBeUndefined();

    const routed = hostFor(next, snapshot);
    const result = sync(routed, outsider);
    expect(result.kind).toBe("none");
    expect(projectViewState()).toBeUndefined();
    expect(projectPanelState()).toBeUndefined();
    expect(followedProjectThread()).toBeUndefined();
    expect(resolveLayout(routed.state.layout, snapshot).panes.center.activeTab?.session?.agentId).toBe("other-session");
});

test("@core a chat already in the right pane moves to the center when it takes the page", () => {
    const snapshot = registry(true);
    const held = hostFor(HOME, snapshot);
    expect(openProject(held.host, project(), new Map())).toBe(true);
    const outsider = route("other-session", "Elsewhere");
    const tab = openChatTab(held.host, {
        kind: "session", agentId: "other-session", title: "Elsewhere", folder: undefined, chat: false,
    }, "rightPane")!;
    const next = navigate(held.state, outsider, snapshot);
    expect(currentRoute(next.router)).toEqual(outsider);
    const layout = resolveLayout(next.layout, snapshot);
    expect(layout.panes.center.tabs.map((candidate) => candidate.id)).toEqual([tab]);
    expect(layout.panes.center.activeTab?.id).toBe(tab);
});

test("@core a project tab is owned by the open project and an outside chat is not", () => {
    const view = { project: project(), coordinatorId: "coordinator-1" };
    expect(projectSessionRole(view, "coordinator-1")).toBe("coordinator");
    expect(projectSessionRole(view, "thread-abcdefgh")).toBe("thread");
    expect(projectSessionRole(view, "other-session")).toBeUndefined();
});

function relayTurn(threadId: string): Turn {
    return {
        key: "turn-1",
        work: [{
            kind: "tools",
            key: "tools-1",
            active: false,
            calls: [{ tool: "message_thread", title: "Message Lookout", args: { thread_id: threadId }, state: "done" }],
        }],
        thoughtCharacters: 0,
    };
}

test("@core a relay label uses the thread title and falls back to its short id", () => {
    const view = { project: project(), coordinatorId: "coordinator-1" };
    expect(threadRelayLabel(relayTurn("thread-abcdefgh"), "coordinator-1", view, () => "Lookout")).toBe("Lookout");
    expect(threadRelayLabel(relayTurn("thread-abcdefgh"), "coordinator-1", view, () => undefined)).toBe("thread-a");
    expect(threadRelayLabel(relayTurn("thread-abcdefgh"), "coordinator-1", view, () => "")).toBe("thread-a");
    expect(threadRelayLabel(relayTurn("thread-abcdefgh"), "thread-abcdefgh", view, () => "Lookout")).toBeUndefined();
});

test("@core a thread title comes from the loaded row, then the one-shot read", () => {
    const rows = [{ id: "thread-abcdefgh", name: "Lookout", workspace: "", status: "idle" as const, live: false, chat: false }];
    const read = threadTitleLookup(rows, { "thread-outside": { name: " Chores " } });
    expect(read("thread-abcdefgh")).toBe("Lookout");
    expect(read("thread-outside")).toBe("Chores");
    expect(read("thread-missing")).toBeUndefined();
    expect(threadTitleLookup([], { "thread-outside": { name: "  " } })("thread-outside")).toBeUndefined();
});
