import { findChatTab, openChatTab, showOrOpenChatTab, type ChatTabHost } from "../chat/open.ts";
import type { ChatSeed } from "../chat/store.ts";
import type { Route } from "../pages/routes.ts";
import { shortProjectSessionId, projectCoordinator, type ProjectRowLookup } from "./threadRows.ts";
import type { ProjectSessionRef, ProjectSummary } from "../protocol/projects.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import {
    clearProjectThread, clearProjectView, selectProjectPanel, selectProjectThread, selectProjectView,
    type ProjectView,
} from "./selection.ts";
import { markProjectSeen, markThreadSeen } from "./threadSeen.ts";

export interface ProjectOpenHost extends ChatTabHost {}

function chatTitle(project: ProjectSummary, session: ProjectSessionRef, row: SessionRow | undefined): string {
    if (row?.name !== undefined && row.name !== "") return row.name;
    return session.role === "coordinator" ? project.title : shortProjectSessionId(session.id);
}

function chatSeed(project: ProjectSummary, session: ProjectSessionRef, row: SessionRow | undefined): ChatSeed {
    return {
        kind: "session",
        agentId: session.id,
        title: chatTitle(project, session, row),
        folder: row?.workspace === undefined || row.workspace === "" ? undefined : row.workspace,
        chat: row?.chat ?? false,
    };
}

// Puts the coordinator chat in the center and leaves nothing else there. A Chat tab already open beside it moves.
function centerCoordinator(host: ProjectOpenHost, seed: ChatSeed): void {
    const match = findChatTab(host, seed.agentId);
    const displaced = host.layout.panes.center.tabs
        .filter((tab) => tab.id !== match?.tab)
        .map((tab) => tab.id);
    for (const id of displaced) host.dispatch({ type: "closeTab", tab: id });
    let tab = match?.tab;
    if (match === undefined) {
        tab = openChatTab(host, seed, "center");
    } else if (match.area !== "center") {
        host.dispatch({ type: "moveTabToPane", tab: match.tab, area: "center" });
    }
    if (tab !== undefined) host.dispatch({ type: "activateTab", tab });
    host.dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
}

// A project opens on its coordinator chat in the center and its Threads tab in the right pane. Opening the
// project reads every thread it already has; opening one thread reads only that thread.
function openProjectLayout(host: ProjectOpenHost, project: ProjectSummary, rows: ProjectRowLookup, readAll: boolean): ProjectSessionRef | undefined {
    const coordinator = projectCoordinator(project);
    if (coordinator === undefined) return undefined;
    centerCoordinator(host, chatSeed(project, coordinator, rows.get(coordinator.id)));
    selectProjectView(project, coordinator.id);
    if (readAll) markProjectSeen(project, Date.now());
    clearProjectThread();
    selectProjectPanel(coordinator.id, "threads");
    return coordinator;
}

// A project without a coordinator has nothing to open.
export function openProject(host: ProjectOpenHost, project: ProjectSummary, rows: ProjectRowLookup): boolean {
    return openProjectLayout(host, project, rows, true) !== undefined;
}

// A thread opens its chat beside the coordinator; the center never leaves the coordinator.
export function openProjectThread(host: ProjectOpenHost, project: ProjectSummary, thread: ProjectSessionRef, rows: ProjectRowLookup): void {
    const coordinator = openProjectLayout(host, project, rows, false);
    if (coordinator === undefined) return;
    markThreadSeen(thread.id, Date.now());
    const row = rows.get(thread.id);
    const seed = chatSeed(project, thread, row);
    const match = findChatTab(host, seed.agentId);
    const tab = match === undefined ? openChatTab(host, seed, "rightPane") : match.tab;
    if (match !== undefined && match.area === "center") host.dispatch({ type: "moveTabToPane", tab: match.tab, area: "rightPane" });
    if (tab !== undefined) host.dispatch({ type: "activateTab", tab });
    selectProjectThread(coordinator.id, thread.id, chatTitle(project, thread, row));
}

// A session opened outside a project leaves it: a chat sitting in the right pane takes the center, and the
// project's fixed tabs go away. The coordinator is reachable again from the sidebar.
export function leaveProject(host: ProjectOpenHost, sessionId: string): void {
    const match = findChatTab(host, sessionId);
    if (match !== undefined && match.area === "rightPane") {
        for (const tab of [...host.layout.panes.center.tabs]) host.dispatch({ type: "closeTab", tab: tab.id });
        host.dispatch({ type: "moveTabToPane", tab: match.tab, area: "center" });
        host.dispatch({ type: "activateTab", tab: match.tab });
    }
    clearProjectView();
}

export interface ProjectRouteSync {
    readonly host: ProjectOpenHost;
    readonly route: Route;
    readonly projects: readonly ProjectSummary[];
    readonly rows: ProjectRowLookup;
    readonly chats: ReadonlyMap<string, { readonly agentId: string }>;
    readonly view: ProjectView | undefined;
}

export type ProjectRouteResult =
    | { readonly kind: "none" }
    | { readonly kind: "coordinator"; readonly project: ProjectSummary }
    | { readonly kind: "thread"; readonly project: ProjectSummary; readonly coordinator: ProjectSessionRef };

// Makes the open project match a session route, whichever entry opened it. A coordinator opens its project
// like the project row does; a thread opens the project with the thread beside the coordinator; any other
// session leaves the project.
export function syncProjectForRoute(input: ProjectRouteSync): ProjectRouteResult {
    const { host, route, projects, rows, chats, view } = input;
    if (route.kind !== "session") return { kind: "none" };
    const center = host.layout.panes.center.activeTab;
    const centerAgent = center === undefined ? undefined : chats.get(center.id)?.agentId ?? center.session?.agentId;
    for (const project of projects) {
        const coordinator = projectCoordinator(project);
        if (coordinator?.id === route.agentId) {
            const open = view?.project.id === project.id && view.coordinatorId === coordinator.id && centerAgent === coordinator.id;
            if (!open) openProject(host, project, rows);
            else host.dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
            return { kind: "coordinator", project };
        }
    }
    for (const project of projects) {
        const thread = project.sessions?.find((session) => session.id === route.agentId && session.role === "thread");
        const coordinator = projectCoordinator(project);
        if (thread === undefined || coordinator === undefined) continue;
        const open = view?.project.id === project.id && view.coordinatorId === coordinator.id && centerAgent === coordinator.id;
        if (open) {
            showOrOpenChatTab(host, chatSeed(project, thread, rows.get(thread.id)), "rightPane");
            selectProjectThread(coordinator.id, thread.id, chatTitle(project, thread, rows.get(thread.id)));
            host.dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
        } else {
            openProjectThread(host, project, thread, rows);
        }
        return { kind: "thread", project, coordinator };
    }
    if (view !== undefined) leaveProject(host, route.agentId);
    return { kind: "none" };
}
