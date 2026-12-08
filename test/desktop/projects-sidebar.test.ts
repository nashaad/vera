import { afterEach, beforeEach, expect, test } from "bun:test";

import { openChatTab } from "../../clients/ui/src/chat/open.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { defaultLayout, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout, type ResolvedLayout } from "../../clients/ui/src/layout/resolve.ts";
import { openAnnexPath, type PageHost } from "../../clients/ui/src/pagepane/open.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { currentToasts, dismissToast } from "../../clients/ui/src/overlays/toasts.ts";
import type { AnnexPage } from "../../clients/ui/src/protocol/bridge.ts";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { PROJECT_ARTIFACTS_PAGE, openProject, openProjectThread } from "../../clients/ui/src/projects/open.ts";
import { mergeProjectSummaries, newestProjectId, projectStatus, projectThread, shortProjectSessionId } from "../../clients/ui/src/projects/threadRows.ts";
import { GENERIC_PAGE_KIND } from "../../clients/ui/src/pagepane/kinds.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions, registerPaneKind } from "../../clients/ui/src/registry/core.ts";

const contributions = new ContributionRegistry();
registerCoreContributions(contributions);
registerPaneKind(contributions, { id: GENERIC_PAGE_KIND, title: "Page", icon: "page", transientTabs: true });
const snapshot = contributions.snapshot();
const ARTIFACTS: AnnexPage = { label: "Artifacts", path: PROJECT_ARTIFACTS_PAGE };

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

function fakeHost(): { readonly host: PageHost; readonly state: () => LayoutState; readonly actions: LayoutAction[] } {
    let state = defaultLayout();
    const actions: LayoutAction[] = [];
    const host: PageHost = {
        get layout(): ResolvedLayout {
            return resolveLayout(state, snapshot);
        },
        dispatch: (action) => {
            actions.push(action);
            state = reduceLayout(state, action, snapshot);
        },
    };
    return { host, state: () => state, actions };
}

beforeEach(() => {
    pageTabs.reset();
    chatTabs.reset();
    for (const toast of currentToasts()) dismissToast(toast.id);
});
afterEach(() => {
    pageTabs.reset();
    chatTabs.reset();
    for (const toast of currentToasts()) dismissToast(toast.id);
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

test("@core project rows fall back to a short id and keep live state", () => {
    const row = projectThread({ id: "thread-abcdefgh", role: "thread" }, new Map());
    expect(row.name).toBe("thread-a");
    expect(row.status).toBe("idle");
    expect(row.live).toBe(false);
    expect(shortProjectSessionId("short")).toBe("short");
});

test("@core project pages append without duplicating a project", () => {
    const first = project();
    const second = project({ id: "project-2", title: "Second", updated_at: 3 });
    expect(newestProjectId([first, second])).toBe("project-2");
    expect(mergeProjectSummaries([first], [first, second]).map((item) => item.id)).toEqual(["project-1", "project-2"]);
});

test("a project with no coordinator opens nothing", () => {
    const { host, actions } = fakeHost();
    expect(openProject(host, project({ sessions: [{ id: "thread-1", role: "thread" }] }), new Map(), ARTIFACTS)).toBe(false);
    expect(actions).toEqual([]);
});

test("opening a project puts Artifacts in the center and Chat on the right, once", () => {
    const { host, state } = fakeHost();
    const crow = project();
    openProject(host, crow, new Map(), ARTIFACTS);
    const layout = resolveLayout(state(), snapshot);
    const page = layout.panes.center.tabs.find((tab) => pageTabs.get(tab.id)?.startsWith(PROJECT_ARTIFACTS_PAGE));
    expect(page).toBeDefined();
    expect(pageTabs.get(page!.id)).toBe(`${PROJECT_ARTIFACTS_PAGE}?session=coordinator-1`);
    expect(chatTabs.snapshot().size).toBe(1);
    expect(layout.panes.rightPane.tabs.some((tab) => tab.id === [...chatTabs.snapshot().keys()][0])).toBe(true);

    const pagesBefore = pageTabs.snapshot().size;
    openProject(host, crow, new Map(), ARTIFACTS);
    expect(pageTabs.snapshot().size).toBe(pagesBefore);
    expect(chatTabs.snapshot().size).toBe(1);
});

test("opening a project leaves an open center Chat tab where it is but keeps Artifacts active", () => {
    const { host, state } = fakeHost();
    const tab = openChatTab(host, {
        kind: "session", agentId: "coordinator-1", title: "Captain", folder: undefined, chat: false,
    }, "center");
    expect(tab).toBeDefined();
    openProject(host, project(), new Map(), ARTIFACTS);
    const layout = resolveLayout(state(), snapshot);
    expect(layout.panes.center.tabs.some((candidate) => candidate.id === tab)).toBe(true);
    expect(layout.panes.rightPane.tabs.some((candidate) => candidate.id === tab)).toBe(false);
    const artifacts = layout.panes.center.tabs.find((candidate) => pageTabs.get(candidate.id)?.startsWith(PROJECT_ARTIFACTS_PAGE));
    expect(artifacts).toBeDefined();
    expect(layout.panes.center.activeTab?.id).toBe(artifacts?.id);
});

test("opening a project activates an open Chat tab in the right pane", () => {
    const { host, state } = fakeHost();
    const tab = openChatTab(host, {
        kind: "session", agentId: "coordinator-1", title: "Captain", folder: undefined, chat: false,
    }, "rightPane");
    expect(tab).toBeDefined();
    openProject(host, project(), new Map(), ARTIFACTS);
    const layout = resolveLayout(state(), snapshot);
    expect(layout.panes.rightPane.activeTab?.id).toBe(tab);
});

test("opening a project activates its right-pane Chat tab when another tab is active", () => {
    const { host, state } = fakeHost();
    const other = openChatTab(host, {
        kind: "session", agentId: "other", title: "Other", folder: undefined, chat: false,
    }, "rightPane")!;
    const target = openChatTab(host, {
        kind: "session", agentId: "coordinator-1", title: "Captain", folder: undefined, chat: false,
    }, "rightPane")!;
    host.dispatch({ type: "activateTab", tab: other });
    expect(resolveLayout(state(), snapshot).panes.rightPane.activeTab?.id).toBe(other);

    openProject(host, project(), new Map(), ARTIFACTS);
    expect(resolveLayout(state(), snapshot).panes.rightPane.activeTab?.id).toBe(target);
});

test("a project without loaded Artifacts pages still opens the Artifacts tab", () => {
    const { host, state } = fakeHost();
    expect(openProject(host, project(), new Map(), undefined)).toBe(true);
    const layout = resolveLayout(state(), snapshot);
    const artifacts = layout.panes.center.tabs.find((candidate) => pageTabs.get(candidate.id)?.startsWith(PROJECT_ARTIFACTS_PAGE));
    expect(artifacts).toBeDefined();
    expect(chatTabs.snapshot().size).toBe(1);
    expect(currentToasts()).toEqual([]);
});

test("opening a thread reuses the project's tab only when the session matches", () => {
    const { host, state } = fakeHost();
    const crow = project();
    openProjectThread(host, crow, { id: "thread-1", role: "thread" }, new Map(), ARTIFACTS);
    openProjectThread(host, crow, { id: "thread-1", role: "thread" }, new Map(), ARTIFACTS);
    const layout = resolveLayout(state(), snapshot);
    const paths = layout.panes.center.tabs.map((tab) => pageTabs.get(tab.id)).filter((path) => path?.startsWith(PROJECT_ARTIFACTS_PAGE));
    expect(paths).toEqual([`${PROJECT_ARTIFACTS_PAGE}?session=thread-1`]);
    expect(chatTabs.snapshot().size).toBe(1);
});

test("an existing matching Artifacts tab is focused instead of opened again", () => {
    const { host } = fakeHost();
    pageTabs.show("manual", `${PROJECT_ARTIFACTS_PAGE}?session=coordinator-1&artifact=raid`);
    host.dispatch({ type: "openTab", container: "page.generic", tab: "manual", area: "center", pagePath: PROJECT_ARTIFACTS_PAGE });
    openProject(host, project(), new Map(), ARTIFACTS);
    expect(pageTabs.snapshot().size).toBe(1);
    expect([...pageTabs.snapshot().keys()]).toEqual(["manual"]);
});
