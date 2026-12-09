import { afterEach, beforeEach, expect, test } from "bun:test";

import { openChatTab } from "../../clients/ui/src/chat/open.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { defaultLayout, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout, type ResolvedLayout } from "../../clients/ui/src/layout/resolve.ts";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { openProject, openProjectThread, syncProjectForRoute } from "../../clients/ui/src/projects/open.ts";
import { clearProjectView, followedProjectThread, projectPanelState, projectViewState } from "../../clients/ui/src/projects/selection.ts";
import type { ProjectRowLookup } from "../../clients/ui/src/projects/threadRows.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { CORE_CONTAINERS, registerCoreContributions } from "../../clients/ui/src/registry/core.ts";

const contributions = new ContributionRegistry();
registerCoreContributions(contributions);
const snapshot = contributions.snapshot();

const crow: ProjectSummary = {
    id: "project-1",
    title: "Crow chart",
    created_at: 1,
    updated_at: 2,
    session_count: 2,
    coordinator_count: 1,
    sessions: [
        { id: "coordinator-1", role: "coordinator" },
        { id: "thread-a", role: "thread" },
    ],
};

const heron: ProjectSummary = {
    id: "project-2",
    title: "Heron plan",
    created_at: 3,
    updated_at: 4,
    session_count: 2,
    coordinator_count: 1,
    sessions: [
        { id: "coordinator-2", role: "coordinator" },
        { id: "thread-b", role: "thread" },
    ],
};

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

function rightPaneAgentIds(host: Parameters<typeof openProject>[0]): readonly string[] {
    return host.layout.panes.rightPane.tabs.flatMap((tab) => {
        const agentId = chatTabs.snapshot().get(tab.id)?.agentId ?? tab.session?.agentId;
        return agentId === undefined ? [] : [agentId];
    });
}

function rightPaneTabCount(host: Parameters<typeof openProject>[0], agentId: string): number {
    return rightPaneAgentIds(host).filter((id) => id === agentId).length;
}

// A session row names a thread that the project summary only lists, as the sidebar does.
function rowsWithName(id: string, name: string): ProjectRowLookup {
    return {
        get: (candidate) => candidate === id
            ? { id, name, workspace: "", status: "idle" as const, live: true, chat: false }
            : undefined,
    };
}

beforeEach(() => {
    chatTabs.reset();
    clearProjectView();
});
afterEach(() => {
    chatTabs.reset();
    clearProjectView();
});

test("@core opening another project closes its right-pane thread chats", () => {
    const { host, state } = fakeHost();
    expect(openProject(host, crow, new Map())).toBe(true);
    openProjectThread(host, crow, { id: "thread-a", role: "thread" }, new Map());
    expect(rightPaneAgentIds(host)).toContain("thread-a");

    expect(openProject(host, heron, new Map())).toBe(true);
    const layout = resolveLayout(state(), snapshot);
    expect(layout.panes.center.activeTab?.id).toBeDefined();
    expect(rightPaneAgentIds(host)).not.toContain("thread-a");
    expect(projectViewState()?.project.id).toBe("project-2");
});

test("@core a restored layout drops another project's right-pane thread", () => {
    // Startup restores the center and right pane before any project view exists, so the view is undefined.
    const { host } = fakeHost();
    openChatTab(host, { kind: "session", agentId: "coordinator-2", title: "Heron plan", folder: undefined, chat: false }, "center");
    openChatTab(host, { kind: "session", agentId: "thread-a", title: "Crow thread", folder: undefined, chat: false }, "rightPane");
    expect(rightPaneAgentIds(host)).toContain("thread-a");

    const result = syncProjectForRoute({
        host,
        route: { kind: "session", agentId: "coordinator-2", title: "Heron plan" },
        projects: [crow, heron],
        rows: new Map(),
        chats: chatTabs.snapshot(),
        view: projectViewState(),
    });
    expect(result.kind).toBe("coordinator");
    expect(rightPaneAgentIds(host)).not.toContain("thread-a");
    expect(projectViewState()?.project.id).toBe("project-2");
});

test("@core opening a project keeps a right-pane chat that belongs to no project", () => {
    const { host } = fakeHost();
    openChatTab(host, { kind: "session", agentId: "help-1", title: "Help", folder: undefined, chat: true }, "rightPane");
    expect(openProject(host, crow, new Map(), [crow, heron])).toBe(true);
    openProjectThread(host, crow, { id: "thread-a", role: "thread" }, new Map(), [crow, heron]);

    expect(openProject(host, heron, new Map(), [crow, heron])).toBe(true);
    expect(rightPaneAgentIds(host)).toContain("help-1");
    expect(rightPaneAgentIds(host)).not.toContain("thread-a");
});

test("@core a started thread opens without closing other center tabs", () => {
    const { host, state } = fakeHost();
    expect(openProject(host, crow, new Map())).toBe(true);
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files, tab: "tab.files", area: "center" });
    const coordinatorTab = resolveLayout(state(), snapshot).panes.center.tabs
        .find((tab) => chatTabs.snapshot().get(tab.id)?.agentId === "coordinator-1");
    host.dispatch({ type: "activateTab", tab: coordinatorTab!.id });
    const started: ProjectSummary = {
        ...crow,
        updated_at: 5,
        session_count: 3,
        sessions: [...crow.sessions!, { id: "thread-new", role: "thread" }],
    };
    syncProjectForRoute({
        host,
        route: { kind: "session", agentId: "coordinator-1", title: "Crow chart" },
        projects: [started],
        rows: new Map(),
        chats: chatTabs.snapshot(),
        view: projectViewState(),
    });
    const layout = resolveLayout(state(), snapshot);
    expect(layout.panes.center.tabs.some((tab) => tab.id === "tab.files")).toBe(true);
    expect(rightPaneTabCount(host, "thread-new")).toBe(1);
});

test("@core opening a project keeps non-chat right-pane tabs", () => {
    const { host, state } = fakeHost();
    expect(openProject(host, crow, new Map())).toBe(true);
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files, tab: "tab.files", area: "rightPane" });
    openChatTab(host, { kind: "session", agentId: "thread-a", title: "Crow thread", folder: undefined, chat: false }, "rightPane");

    expect(openProject(host, heron, new Map())).toBe(true);
    const tabs = resolveLayout(state(), snapshot).panes.rightPane.tabs;
    expect(tabs.some((tab) => tab.id === "tab.files")).toBe(true);
    expect(rightPaneAgentIds(host)).not.toContain("thread-a");
    expect(resolveLayout(state(), snapshot).panes.center.activeTab?.id).toBeDefined();
    expect(chatTabs.snapshot().get(resolveLayout(state(), snapshot).panes.center.activeTab!.id)?.agentId).toBe("coordinator-2");
});

test("@core a thread the coordinator starts opens in the right pane with its name", () => {
    const { host, state } = fakeHost();
    expect(openProject(host, crow, new Map())).toBe(true);
    const started: ProjectSummary = {
        ...crow,
        updated_at: 5,
        session_count: 3,
        sessions: [...crow.sessions!, { id: "thread-new", role: "thread" }],
    };
    const result = syncProjectForRoute({
        host,
        route: { kind: "session", agentId: "coordinator-1", title: "Crow chart" },
        projects: [started],
        rows: rowsWithName("thread-new", "Greeting thread"),
        chats: chatTabs.snapshot(),
        view: projectViewState(),
    });
    expect(result.kind).toBe("coordinator");
    const layout = resolveLayout(state(), snapshot);
    const tab = layout.panes.rightPane.tabs.find(
        (candidate) => chatTabs.snapshot().get(candidate.id)?.agentId === "thread-new",
    );
    expect(tab).toBeDefined();
    expect(layout.panes.rightPane.activeTab?.id).toBe(tab!.id);
    expect(chatTabs.snapshot().get(tab!.id)?.title).toBe("Greeting thread");
    expect(followedProjectThread()).toMatchObject({ coordinatorId: "coordinator-1", threadId: "thread-new" });
    expect(projectPanelState()).toBeUndefined();
});

test("@core a started thread opens once and not again on the next refresh", () => {
    const { host } = fakeHost();
    expect(openProject(host, crow, new Map())).toBe(true);
    const started: ProjectSummary = {
        ...crow,
        updated_at: 5,
        session_count: 3,
        sessions: [...crow.sessions!, { id: "thread-new", role: "thread" }],
    };
    const sync = (projects: readonly ProjectSummary[]) => syncProjectForRoute({
        host,
        route: { kind: "session", agentId: "coordinator-1", title: "Crow chart" },
        projects,
        rows: new Map(),
        chats: chatTabs.snapshot(),
        view: projectViewState(),
    });
    sync([started]);
    expect(rightPaneTabCount(host, "thread-new")).toBe(1);

    // The same summary arrives again as a fresh object; the view's baseline already holds the thread.
    sync([{ ...started, updated_at: 6 }]);
    expect(rightPaneTabCount(host, "thread-new")).toBe(1);
});

test("@core each new thread in one refresh opens once", () => {
    const { host, state } = fakeHost();
    expect(openProject(host, crow, new Map())).toBe(true);
    const started: ProjectSummary = {
        ...crow,
        updated_at: 5,
        session_count: 4,
        sessions: [...crow.sessions!, { id: "thread-new-1", role: "thread" }, { id: "thread-new-2", role: "thread" }],
    };
    const sync = (projects: readonly ProjectSummary[]) => syncProjectForRoute({
        host,
        route: { kind: "session", agentId: "coordinator-1", title: "Crow chart" },
        projects,
        rows: new Map(),
        chats: chatTabs.snapshot(),
        view: projectViewState(),
    });
    sync([started]);
    expect(rightPaneTabCount(host, "thread-new-1")).toBe(1);
    expect(rightPaneTabCount(host, "thread-new-2")).toBe(1);
    expect(chatTabs.snapshot().get(resolveLayout(state(), snapshot).panes.rightPane.activeTab!.id)?.agentId).toBe("thread-new-2");

    sync([{ ...started, updated_at: 6 }]);
    expect(rightPaneTabCount(host, "thread-new-1")).toBe(1);
    expect(rightPaneTabCount(host, "thread-new-2")).toBe(1);
});

test("@core a thread from a project not on screen does not open", () => {
    const { host } = fakeHost();
    expect(openProject(host, crow, new Map())).toBe(true);
    const crowWithNew: ProjectSummary = {
        ...crow,
        updated_at: 5,
        session_count: 3,
        sessions: [...crow.sessions!, { id: "thread-new", role: "thread" }],
    };
    // The center moves to another project's coordinator; the first project's new thread must stay closed.
    const result = syncProjectForRoute({
        host,
        route: { kind: "session", agentId: "coordinator-2", title: "Heron plan" },
        projects: [crowWithNew, heron],
        rows: new Map(),
        chats: chatTabs.snapshot(),
        view: projectViewState(),
    });
    expect(result.kind).toBe("coordinator");
    expect(rightPaneAgentIds(host)).not.toContain("thread-new");
    expect(projectViewState()?.project.id).toBe("project-2");
});

test("@core a known thread does not reopen on every project refresh", () => {
    const { host, state } = fakeHost();
    expect(openProject(host, crow, new Map())).toBe(true);
    openProjectThread(host, crow, { id: "thread-a", role: "thread" }, new Map());
    const threadTab = resolveLayout(state(), snapshot).panes.rightPane.activeTab?.id;
    expect(threadTab).toBeDefined();

    syncProjectForRoute({
        host,
        route: { kind: "session", agentId: "coordinator-1", title: "Crow chart" },
        projects: [{ ...crow, updated_at: 9 }],
        rows: new Map(),
        chats: chatTabs.snapshot(),
        view: projectViewState(),
    });
    expect(resolveLayout(state(), snapshot).panes.rightPane.activeTab?.id).toBe(threadTab!);
    expect(followedProjectThread()).toMatchObject({ threadId: "thread-a" });
});
