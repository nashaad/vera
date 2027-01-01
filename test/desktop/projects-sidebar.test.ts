import { afterEach, beforeEach, expect, test } from "bun:test";

import { openChatTab } from "../../clients/ui/src/chat/open.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { defaultLayout, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout, type ResolvedLayout } from "../../clients/ui/src/layout/resolve.ts";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { openProject, openProjectThread } from "../../clients/ui/src/projects/open.ts";
import { clearProjectView, followedProjectThread, projectPanelFits, projectPanelState, projectViewState } from "../../clients/ui/src/projects/selection.ts";
import { anyProjectWaiting, groupProjectThreads, mergeProjectSummaries, projectStatus, projectThread, shortProjectSessionId, threadGroupId } from "../../clients/ui/src/projects/threadRows.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";

const contributions = new ContributionRegistry();
registerCoreContributions(contributions);
const snapshot = contributions.snapshot();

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
            { id: "thread-1", role: "thread" },
        ],
        ...overrides,
    };
}

function fakeHost(): { readonly host: Parameters<typeof openProject>[0]; readonly state: () => LayoutState; readonly actions: LayoutAction[] } {
    let state = defaultLayout();
    const actions: LayoutAction[] = [];
    const host = {
        get layout(): ResolvedLayout {
            return resolveLayout(state, snapshot);
        },
        dispatch: (action: LayoutAction) => {
            actions.push(action);
            state = reduceLayout(state, action, snapshot);
        },
    };
    return { host, state: () => state, actions };
}

beforeEach(() => {
    chatTabs.reset();
    clearProjectView();
});
afterEach(() => {
    chatTabs.reset();
    clearProjectView();
});

test("@core a project's status waits, then works, then rests", () => {
    const rows = new Map<string, SessionRow>([
        ["coordinator-1", { id: "coordinator-1", name: "Captain", workspace: "", status: "working", live: true, chat: false }],
        ["thread-1", { id: "thread-1", name: "Lookout", workspace: "", status: "waiting", live: true, chat: false }],
    ]);
    expect(projectStatus(project(), rows)).toBe("waiting");
    rows.set("thread-1", { ...rows.get("thread-1")!, status: "working" });
    expect(projectStatus(project(), rows)).toBe("working");
    rows.set("thread-1", { ...rows.get("thread-1")!, status: "completed" });
    rows.set("coordinator-1", { ...rows.get("coordinator-1")!, status: "completed" });
    expect(projectStatus(project(), rows)).toBe("idle");
    expect(projectStatus(project({ sessions: [{ id: "missing", role: "thread" }] }), new Map())).toBe("idle");
});

test("a project is waiting when any of its sessions is, and other sessions do not count", () => {
    const row = (id: string, status: SessionRow["status"]): SessionRow => (
        { id, name: id, workspace: "", status, live: true, chat: false }
    );
    expect(anyProjectWaiting([project()], [row("thread-1", "waiting")])).toBe(true);
    expect(anyProjectWaiting([project()], [row("thread-1", "working"), row("elsewhere", "waiting")])).toBe(false);
    expect(anyProjectWaiting([], [row("thread-1", "waiting")])).toBe(false);
});

test("thread groups keep a fixed order and a report overrides the session state", () => {
    const rows = new Map<string, SessionRow>([
        ["thread-working", { id: "thread-working", name: "Working", workspace: "", status: "working", live: true, chat: false }],
        ["thread-waiting", { id: "thread-waiting", name: "Waiting", workspace: "", status: "waiting", live: true, chat: false }],
        ["thread-idle", { id: "thread-idle", name: "Idle", workspace: "", status: "idle", live: true, chat: false }],
    ]);
    const working = projectThread({ id: "thread-working", role: "thread" }, rows);
    const waiting = projectThread({ id: "thread-waiting", role: "thread" }, rows, { status: "ready_for_review", summary: "Checks passed" });
    const idle = projectThread({ id: "thread-idle", role: "thread" }, rows, { status: "done" });
    const groups = groupProjectThreads([idle, waiting, working]);
    expect(groups.map((group) => group.id)).toEqual(["working", "waiting", "review", "idle"]);
    expect(groups.map((group) => group.threads.length)).toEqual([1, 0, 1, 1]);
    expect(groups[0]?.threads[0]?.name).toBe("Working");
    expect(groups[2]?.threads[0]?.report?.summary).toBe("Checks passed");
    expect(threadGroupId(idle)).toBe("idle");
    expect(threadGroupId(projectThread({ id: "missing", role: "thread" }, new Map()))).toBe("idle");
});

test("the project panel stays in front only over the tab it opened on", () => {
    expect(projectPanelFits(undefined, "tab-1")).toBe(false);
    expect(projectPanelFits({ coordinatorId: "c", panel: "threads" }, "tab-1")).toBe(true);
    expect(projectPanelFits({ coordinatorId: "c", panel: "threads", baseTab: "tab-1" }, "tab-1")).toBe(true);
    expect(projectPanelFits({ coordinatorId: "c", panel: "threads", baseTab: "tab-1" }, "tab-2")).toBe(false);
    expect(projectPanelFits({ coordinatorId: "c", panel: "threads", baseTab: "" }, undefined)).toBe(true);
});

test("@core project rows fall back to a short id and keep live state", () => {
    const row = projectThread({ id: "thread-abcdefgh", role: "thread" }, new Map());
    expect(row.name).toBe("thread-a");
    expect(row.status).toBe("idle");
    expect(row.live).toBe(false);
    expect(shortProjectSessionId("short")).toBe("short");
    expect(shortProjectSessionId("sable-delta-5e6dd43d8a1f4c2e")).toBe("sable-delta-5e6d");
});

test("@core project pages append without duplicating a project", () => {
    const first = project();
    const second = project({ id: "project-2", title: "Second", updated_at: 3 });
    expect(mergeProjectSummaries([first], [first, second]).map((item) => item.id)).toEqual(["project-1", "project-2"]);
});

test("a project with no coordinator opens its Threads panel and no chat", () => {
    const { host, state } = fakeHost();
    expect(openProject(host, project({ sessions: [{ id: "thread-1", role: "thread" }] }), new Map())).toBe(true);
    expect(chatTabs.snapshot().size).toBe(0);
    expect(resolveLayout(state(), snapshot).locations.rightPane.visible).toBe(true);
    expect(projectPanelState()).toMatchObject({ coordinatorId: "project-1", panel: "threads" });
});

test("opening a project puts only the coordinator chat in the center and shows Threads", () => {
    const { host, state } = fakeHost();
    const crow = project();
    expect(openProject(host, crow, new Map())).toBe(true);
    const layout = resolveLayout(state(), snapshot);
    expect(layout.panes.center.tabs).toHaveLength(1);
    const id = layout.panes.center.activeTab?.id;
    expect(id).toBeDefined();
    expect(chatTabs.snapshot().get(id!)?.agentId).toBe("coordinator-1");
    expect(layout.locations.rightPane.visible).toBe(true);
    expect(projectViewState()?.coordinatorId).toBe("coordinator-1");
    expect(projectPanelState()).toMatchObject({ coordinatorId: "coordinator-1", panel: "threads" });
    expect(followedProjectThread()).toBeUndefined();

    openProject(host, crow, new Map());
    expect(chatTabs.snapshot().size).toBe(1);
    expect(resolveLayout(state(), snapshot).panes.center.tabs).toHaveLength(1);
});

test("opening a project keeps an existing coordinator Chat tab in the center and closes other center tabs", () => {
    const { host, state } = fakeHost();
    const other = openChatTab(host, {
        kind: "session", agentId: "other", title: "Other", folder: undefined, chat: false,
    }, "center")!;
    const target = openChatTab(host, {
        kind: "session", agentId: "coordinator-1", title: "Captain", folder: undefined, chat: false,
    }, "center")!;
    openProject(host, project(), new Map());
    const layout = resolveLayout(state(), snapshot);
    expect(layout.panes.center.tabs.map((tab) => tab.id)).toEqual([target]);
    expect(layout.panes.center.tabs.some((tab) => tab.id === other)).toBe(false);
    expect(layout.panes.center.activeTab?.id).toBe(target);
});

test("opening a project when a project center is full still opens the coordinator in the center", () => {
    const local = new ContributionRegistry();
    registerCoreContributions(local);
    local.setCenterTabs({ max: 4, projectMax: 1, inProject: true });
    const policy = local.snapshot();
    let state = defaultLayout();
    const host = {
        get layout(): ResolvedLayout {
            return resolveLayout(state, policy);
        },
        dispatch: (action: LayoutAction) => {
            state = reduceLayout(state, action, policy);
        },
    };
    const previous = openChatTab(host, {
        kind: "session", agentId: "previous", title: "Previous", folder: undefined, chat: false,
    }, "center")!;
    expect(openProject(host, project(), new Map())).toBe(true);
    const layout = resolveLayout(state, policy);
    expect(layout.panes.center.tabs).toHaveLength(1);
    expect(layout.panes.center.tabs.some((tab) => tab.id === previous)).toBe(false);
    expect(chatTabs.snapshot().get(layout.panes.center.activeTab!.id)?.agentId).toBe("coordinator-1");
});

test("opening a project moves its coordinator Chat tab from the right pane to the center", () => {
    const { host, state } = fakeHost();
    const tab = openChatTab(host, {
        kind: "session", agentId: "coordinator-1", title: "Captain", folder: undefined, chat: false,
    }, "rightPane")!;
    openProject(host, project(), new Map());
    const layout = resolveLayout(state(), snapshot);
    expect(layout.panes.center.activeTab?.id).toBe(tab);
    expect(layout.panes.rightPane.tabs.some((candidate) => candidate.id === tab)).toBe(false);
});

test("opening a thread puts its chat in the right pane and marks it followed", () => {
    const { host, state } = fakeHost();
    const crow = project();
    openProjectThread(host, crow, { id: "thread-1", role: "thread" }, new Map());
    const layout = resolveLayout(state(), snapshot);
    expect(layout.panes.center.tabs).toHaveLength(1);
    expect(chatTabs.snapshot().get(layout.panes.center.activeTab!.id)?.agentId).toBe("coordinator-1");
    const thread = layout.panes.rightPane.tabs.find((tab) => chatTabs.snapshot().get(tab.id)?.agentId === "thread-1");
    expect(thread).toBeDefined();
    expect(layout.panes.rightPane.activeTab?.id).toBe(thread!.id);
    expect(followedProjectThread()).toMatchObject({ coordinatorId: "coordinator-1", threadId: "thread-1" });
    expect(projectPanelState()).toBeUndefined();

    openProjectThread(host, crow, { id: "thread-1", role: "thread" }, new Map());
    expect(chatTabs.snapshot().size).toBe(2);
    expect(resolveLayout(state(), snapshot).panes.rightPane.tabs.filter((tab) => chatTabs.snapshot().get(tab.id)?.agentId === "thread-1")).toHaveLength(1);
});

test("a thread report outranks its session, as it does in the Threads panel", () => {
    const needsYou = new Map([["thread-1", { status: "needs_you" as const }]]);
    const review = new Map([["thread-1", { status: "ready_for_review" as const }]]);
    const answered: SessionRow = { id: "thread-1", name: "thread-1", workspace: "", status: "waiting", live: true, chat: false };
    const rows = new Map([["thread-1", answered]]);
    expect(projectStatus(project(), new Map(), needsYou)).toBe("waiting");
    expect(projectStatus(project(), rows, review)).toBe("idle");
    expect(anyProjectWaiting([project()], [], { projectId: project().id, reports: needsYou })).toBe(true);
    expect(anyProjectWaiting([project()], [], { projectId: "another", reports: needsYou })).toBe(false);
});
