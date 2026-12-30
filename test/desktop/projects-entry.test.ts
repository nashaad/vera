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
import { threadTitleLookup, threadChipStateFor, threadReportRevision } from "../../clients/ui/src/projects/threadRows.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import type { Block } from "../../clients/ui/src/session/model.ts";
import type { Turn } from "../../clients/ui/src/session/turns.ts";
import { threadChipIds, threadChipKnown, threadChipLabel, threadChipTarget, threadChips } from "../../clients/ui/src/session/threadChips.ts";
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

test("@core a project without a coordinator opens its panel and a thread", () => {
    const snapshot = registry(true);
    const held = hostFor(HOME, snapshot);
    const orphan = project({
        coordinator_count: 0,
        session_count: 2,
        sessions: [
            { id: "thread-1", role: "thread" },
            { id: "thread-2", role: "thread" },
        ],
    });
    expect(openProject(held.host, orphan, new Map())).toBe(true);
    expect(projectViewState()?.project.id).toBe("project-1");
    expect(projectPanelState()).toMatchObject({ coordinatorId: "project-1", panel: "threads" });
    const opened = resolveLayout(held.state.layout, snapshot);
    expect(opened.locations.rightPane.visible).toBe(true);
    expect(opened.panes.center.tabs).toHaveLength(0);

    openProjectThread(held.host, orphan, orphan.sessions![0]!, new Map());
    const layout = resolveLayout(held.state.layout, snapshot);
    const open = layout.panes.rightPane.tabs.find((tab) => chatTabs.snapshot().get(tab.id)?.agentId === "thread-1");
    expect(open).toBeDefined();
    expect(layout.panes.rightPane.activeTab?.id).toBe(open!.id);
    expect(followedProjectThread()).toMatchObject({ coordinatorId: "project-1", threadId: "thread-1" });
    expect(projectPanelState()).toBeUndefined();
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

// The sync runs again on every layout change, including the one that closes the pane.
test("@core closing the right pane on the project's page keeps it closed", () => {
    const snapshot = registry(true);
    const routed = route("coordinator-1", "Crow chart");
    const held = hostFor(HOME, snapshot);
    const sync = (view: ReturnType<typeof projectViewState> | undefined) => syncProjectForRoute({
        host: held.host,
        route: routed,
        projects: [project()],
        rows: new Map(),
        chats: chatTabs.snapshot(),
        view,
    });
    sync(undefined);
    held.host.dispatch({ type: "toggleLocation", location: "rightPane" });
    sync(projectViewState());
    expect(held.state.layout.locations.rightPane.visible).toBe(false);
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

test("@core a thread opens by id before the project summary lists it", () => {
    const snapshot = registry(false);
    const held = hostFor(HOME, snapshot);
    openProjectThread(held.host, project(), { id: "thread-newthread", role: "thread" }, new Map(), undefined,
        new Map([["thread-newthread", "Chores"]]));
    const layout = resolveLayout(held.state.layout, snapshot);
    const open = layout.panes.rightPane.tabs.find((tab) => chatTabs.snapshot().get(tab.id)?.agentId === "thread-newthread");
    expect(open).toBeDefined();
    expect(chatTabs.snapshot().get(open!.id)?.title).toBe("Chores");
    expect(followedProjectThread()).toMatchObject({ threadId: "thread-newthread", title: "Chores" });
});

function messageThreadTurn(threadId: string): Turn {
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

test("@core a turn's chips use the thread title and fall back to its short id", () => {
    const view = { project: project(), coordinatorId: "coordinator-1" };
    expect(threadChips(messageThreadTurn("thread-abcdefgh"), "coordinator-1", view, () => "Lookout")).toEqual([
        { threadId: "thread-abcdefgh", title: "Lookout" },
    ]);
    expect(threadChips(messageThreadTurn("thread-abcdefgh"), "coordinator-1", view, () => undefined)).toEqual([
        { threadId: "thread-abcdefgh", title: "thread-a" },
    ]);
    expect(threadChips(messageThreadTurn("thread-abcdefgh"), "thread-abcdefgh", view, () => "Lookout")).toEqual([]);
});

test("@core one thread named twice in a turn gets one chip, and a start's result names its thread", () => {
    const view = { project: project(), coordinatorId: "coordinator-1" };
    const turn: Turn = {
        key: "turn-2",
        work: [{
            kind: "tools",
            key: "tools-2",
            active: false,
            calls: [
                {
                    tool: "start_thread",
                    title: "Start Lookout",
                    args: { title: "Lookout" },
                    output: JSON.stringify({ thread_id: "thread-abcdefgh" }),
                    state: "done",
                },
                { tool: "message_thread", title: "Message Lookout", args: { thread_id: "thread-abcdefgh" }, state: "done" },
                { tool: "start_thread", title: "Start Chores", args: { title: "Chores" }, state: "done", output: "Started" },
            ],
        }],
        thoughtCharacters: 0,
    };
    expect(threadChips(turn, "coordinator-1", view, (id) => id === "thread-abcdefgh" ? "Lookout" : undefined)).toEqual([
        { threadId: "thread-abcdefgh", title: "Lookout", started: true },
        { title: "Chores" },
    ]);
});

test("@core a failed or withheld message_thread call gets no chip", () => {
    const view = { project: project(), coordinatorId: "coordinator-1" };
    for (const state of ["failed", "withheld"] as const) {
        const turn: Turn = {
            key: `turn-${state}`,
            work: [{
                kind: "tools",
                key: `tools-${state}`,
                active: false,
                calls: [{ tool: "message_thread", title: "Message Lookout", args: { thread_id: "thread-abcdefgh" }, state }],
            }],
            thoughtCharacters: 0,
        };
        expect(threadChips(turn, "coordinator-1", view, () => "Lookout")).toEqual([]);
    }
});

test("@core a message chip opens only a listed thread, while a start result opens by id", () => {
    const listed = { project: project(), coordinatorId: "coordinator-1" };
    const unlisted = { project: project({ sessions: [{ id: "coordinator-1", role: "coordinator" as const }] }), coordinatorId: "coordinator-1" };
    expect(threadChipKnown({ threadId: "thread-abcdefgh", title: "Lookout" }, listed, () => "Lookout")).toBe(true);
    expect(threadChipKnown({ threadId: "thread-elsewhere", title: "Elsewhere" }, listed, () => "Elsewhere")).toBe(false);
    expect(threadChipTarget({ threadId: "thread-elsewhere", title: "Elsewhere" }, listed.project, () => "Elsewhere")).toBeUndefined();
    expect(threadChipKnown({ threadId: "thread-new", title: "New", started: true }, unlisted, () => "New")).toBe(true);
    expect(threadChipKnown({ threadId: "thread-new", title: "New" }, unlisted, () => "New")).toBe(false);
});

test("@core the report key takes a chip's own thread ids from a transcript", () => {
    const view = { project: project(), coordinatorId: "coordinator-1" };
    const blocks: Block[] = [
        { kind: "tools", key: "tools-1", active: false, calls: [
            { tool: "start_thread", title: "Start Lookout", args: { title: "Lookout" }, output: JSON.stringify({ thread_id: "thread-abcdefgh" }), state: "done" },
            { tool: "message_thread", title: "Message Chores", args: { thread_id: "thread-chores" }, state: "done" },
            { tool: "message_thread", title: "Message Gone", args: { thread_id: "thread-gone" }, state: "failed" },
        ] },
    ];
    expect(threadChipIds(blocks, "coordinator-1", view)).toEqual(["thread-abcdefgh", "thread-chores"]);
});

test("@core a report revision includes a chip's own thread and follows its row", () => {
    const coordinatorOnly = project({ sessions: [{ id: "coordinator-1", role: "coordinator" }] });
    const working = new Map([["thread-new", { id: "thread-new", name: "New", workspace: "", status: "working" as const, updatedAt: 10, live: true, chat: false }]]);
    const idle = new Map([["thread-new", { id: "thread-new", name: "New", workspace: "", status: "idle" as const, updatedAt: 20, live: false, chat: false }]]);
    expect(threadReportRevision(coordinatorOnly, ["thread-new"], (id) => working.get(id))).toBe("thread-new:working:10");
    expect(threadReportRevision(coordinatorOnly, ["thread-new"], (id) => idle.get(id))).toBe("thread-new:idle:20");
    expect(threadReportRevision(undefined, ["thread-new"], (id) => idle.get(id))).toBe("");
});

test("@core a start that returned an id is clickable and shows running before the project lists it", () => {
    const view = {
        project: project({ sessions: [{ id: "coordinator-1", role: "coordinator" as const }] }),
        coordinatorId: "coordinator-1",
    };
    const chip = threadChips({
        key: "turn-3",
        work: [{
            kind: "tools",
            key: "tools-3",
            active: false,
            calls: [{
                tool: "start_thread",
                title: "Start Lookout",
                args: { title: "Lookout" },
                output: JSON.stringify({ thread_id: "thread-abcdefgh" }),
                state: "done",
            }],
        }],
        thoughtCharacters: 0,
    }, "coordinator-1", view, () => undefined)[0];
    expect(chip).toEqual({ threadId: "thread-abcdefgh", title: "Lookout", started: true });
    expect(threadChipKnown(chip!, view, () => undefined)).toBe(true);
    expect(threadChipLabel(chip!.title, "running")).toBe("Lookout, working");
});

test("@core a chip's state prefers a running session, then the thread's report, then waiting", () => {
    expect(threadChipStateFor("working", "done")).toBe("running");
    expect(threadChipStateFor("idle", "working")).toBe("running");
    expect(threadChipStateFor("idle", "needs_you")).toBe("needs_you");
    expect(threadChipStateFor("idle", "ready_for_review")).toBe("ready_for_review");
    expect(threadChipStateFor("idle", "done")).toBe("done");
    expect(threadChipStateFor("waiting", undefined)).toBe("needs_you");
    expect(threadChipStateFor("idle", undefined)).toBe("idle");
});

test("@core a chip names its state for screen readers", () => {
    expect(threadChipLabel("Lookout", "running")).toBe("Lookout, working");
    expect(threadChipLabel("Lookout", "needs_you")).toBe("Lookout, needs you");
    expect(threadChipLabel("Lookout", "ready_for_review")).toBe("Lookout, ready for review");
    expect(threadChipLabel("Lookout", "done")).toBe("Lookout, done");
    expect(threadChipLabel("Lookout", "idle")).toBe("Lookout");
});

test("@core a thread title comes from the loaded row, then the one-shot read", () => {
    const rows = [{ id: "thread-abcdefgh", name: "Lookout", workspace: "", status: "idle" as const, live: false, chat: false }];
    const read = threadTitleLookup(rows, { "thread-outside": { name: " Chores " } });
    expect(read("thread-abcdefgh")).toBe("Lookout");
    expect(read("thread-outside")).toBe("Chores");
    expect(read("thread-missing")).toBeUndefined();
    expect(threadTitleLookup([], { "thread-outside": { name: "  " } })("thread-outside")).toBeUndefined();
});
