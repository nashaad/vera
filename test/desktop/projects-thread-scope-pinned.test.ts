import { afterEach, expect, test } from "bun:test";

import { openChatTab } from "../../clients/ui/src/chat/open.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { defaultLayout, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout, type ResolvedLayout } from "../../clients/ui/src/layout/resolve.ts";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { syncProjectForRoute } from "../../clients/ui/src/projects/open.ts";
import { clearProjectView, projectViewState } from "../../clients/ui/src/projects/selection.ts";
import { ensurePinnedProjects, knownProjects, loadProjects, resetProjects } from "../../clients/ui/src/projects/store.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";

const contributions = new ContributionRegistry();
registerCoreContributions(contributions);
const snapshot = contributions.snapshot();
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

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

type RouteHost = Parameters<typeof syncProjectForRoute>[0]["host"];

function fakeHost(): RouteHost {
    let state: LayoutState = defaultLayout();
    return {
        get layout(): ResolvedLayout {
            return resolveLayout(state, snapshot);
        },
        dispatch: (action: LayoutAction) => {
            state = reduceLayout(state, action, snapshot);
        },
    };
}

function rightPaneAgentIds(host: RouteHost): readonly string[] {
    return host.layout.panes.rightPane.tabs.flatMap((tab) => {
        const agentId = chatTabs.snapshot().get(tab.id)?.agentId ?? tab.session?.agentId;
        return agentId === undefined ? [] : [agentId];
    });
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

afterEach(() => {
    chatTabs.reset();
    clearProjectView();
    resetProjects();
    if (previousWindow === undefined) delete (globalThis as unknown as { window?: unknown }).window;
    else Object.defineProperty(globalThis, "window", previousWindow);
});

test("@core a route open closes a right-pane thread of a pinned project outside the loaded page", async () => {
    Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: { veraDesktop: {
        projects: async (name: string, payload: Record<string, unknown>) => {
            if (name === "list") return { ok: true, value: { projects: [heron], total: 2, next_cursor: null } };
            if (name === "get") {
                return { ok: true, value: {
                    schema_version: 1,
                    id: String(payload.id),
                    title: "Pinned far away",
                    ask: "",
                    created_at: 5,
                    updated_at: 6,
                    sessions: [
                        { id: "pinned-coordinator", role: "coordinator", values: {} },
                        { id: "pinned-thread", role: "thread", values: {} },
                    ],
                    values: {},
                } };
            }
            return { ok: false, reason: "unexpected" };
        },
    } } });
    loadProjects();
    await flush();
    ensurePinnedProjects(["project-pinned"]);
    await flush();
    expect(knownProjects().map((project) => project.id)).toContain("project-pinned");

    chatTabs.reset();
    clearProjectView();
    const host = fakeHost();
    openChatTab(host, { kind: "session", agentId: "pinned-thread", title: "Pinned thread", folder: undefined, chat: false }, "rightPane");
    expect(rightPaneAgentIds(host)).toContain("pinned-thread");

    syncProjectForRoute({
        host,
        route: { kind: "session", agentId: "coordinator-2", title: "Heron plan" },
        projects: [heron],
        rows: new Map(),
        chats: chatTabs.snapshot(),
        view: projectViewState(),
    });
    expect(projectViewState()?.project.id).toBe("project-2");
    expect(rightPaneAgentIds(host)).not.toContain("pinned-thread");
});
