import { CHAT_CONTAINER, findChatTab, openChatTab, showOrOpenChatTab, type ChatTabHost } from "../chat/open.ts";
import { chatTabs, type ChatSeed } from "../chat/store.ts";
import { isResolvedPageTab } from "../layout/full-page.ts";
import type { Route } from "../pages/routes.ts";
import { shortProjectSessionId, projectCoordinator, type ProjectRowLookup } from "./threadRows.ts";
import type { ProjectSessionRef, ProjectSummary } from "../protocol/projects.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import {
    clearProjectThread, clearProjectView, projectViewState, rememberProjectThreads, selectCoordinatorlessProject,
    selectProjectPanel,
    selectProjectThread, selectProjectView, unseenProjectThreads, type ProjectView,
} from "./selection.ts";
import { knownProjects } from "./store.ts";
import { markProjectSeen, markThreadSeen } from "./threadSeen.ts";

export interface ProjectOpenHost extends ChatTabHost {}

function chatTitle(project: ProjectSummary, session: ProjectSessionRef, row: SessionRow | undefined, eventTitle?: string): string {
    if (row?.name !== undefined && row.name !== "") return row.name;
    if (session.role === "coordinator") return project.title;
    // The session row can lag the start event; the event carries the title the started thread was given.
    return eventTitle !== undefined && eventTitle !== "" ? eventTitle : shortProjectSessionId(session.id);
}

function chatSeed(project: ProjectSummary, session: ProjectSessionRef, row: SessionRow | undefined, title?: string): ChatSeed {
    return {
        kind: "session",
        agentId: session.id,
        title: title ?? chatTitle(project, session, row),
        folder: row?.workspace === undefined || row.workspace === "" ? undefined : row.workspace,
        chat: row?.chat ?? false,
    };
}

// Puts the coordinator chat in the center and leaves nothing else there. A Chat tab already open beside it moves.
function centerCoordinator(host: ProjectOpenHost, seed: ChatSeed): void {
    const match = findChatTab(host, seed.agentId);
    const displaced = host.layout.panes.center.tabs
        .filter((tab) => tab.id !== match?.tab && !isResolvedPageTab(tab))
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

// A right-pane chat closes only when another known project lists its session, so Help and other chats that
// belong to no project stay. A summary without its session list closes nothing.
function closeForeignProjectChats(host: ProjectOpenHost, project: ProjectSummary, known: readonly ProjectSummary[]): void {
    if (project.sessions === undefined) return;
    const owned = new Set(project.sessions.map((session) => session.id));
    const foreign = new Set<string>();
    const left = projectViewState()?.project;
    for (const other of left === undefined ? known : [left, ...known]) {
        if (other.id === project.id) continue;
        for (const session of other.sessions ?? []) if (!owned.has(session.id)) foreign.add(session.id);
    }
    for (const tab of [...host.layout.panes.rightPane.tabs]) {
        if (tab.container.id !== CHAT_CONTAINER) continue;
        const agentId = chatTabs.get(tab.id)?.agentId ?? tab.session?.agentId;
        if (agentId === undefined || !foreign.has(agentId)) continue;
        host.dispatch({ type: "closeTab", tab: tab.id });
    }
}

// A project opens on its coordinator chat in the center and its Threads tab in the right pane. Opening the
// project reads every thread it already has; opening one thread reads only that thread.
function openProjectLayout(
    host: ProjectOpenHost, project: ProjectSummary, rows: ProjectRowLookup, readAll: boolean, known: readonly ProjectSummary[],
): ProjectSessionRef | undefined {
    const coordinator = projectCoordinator(project);
    if (coordinator === undefined) return undefined;
    centerCoordinator(host, chatSeed(project, coordinator, rows.get(coordinator.id)));
    closeForeignProjectChats(host, project, known);
    selectProjectView(project, coordinator.id);
    if (readAll) markProjectSeen(project, Date.now());
    clearProjectThread();
    selectProjectPanel(coordinator.id, "threads");
    return coordinator;
}

// A project with no coordinator has no chat to show, but its panel still belongs to the project.
// It anchors on the project id, which no session uses, so no chat is treated as its coordinator.
function openCoordinatorlessProject(
    host: ProjectOpenHost, project: ProjectSummary, known: readonly ProjectSummary[], readAll: boolean,
): string {
    closeForeignProjectChats(host, project, known);
    selectCoordinatorlessProject(project);
    if (readAll) markProjectSeen(project, Date.now());
    clearProjectThread();
    host.dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
    selectProjectPanel(project.id, "threads");
    return project.id;
}

export function openProject(
    host: ProjectOpenHost, project: ProjectSummary, rows: ProjectRowLookup, known: readonly ProjectSummary[] = knownProjects(),
): boolean {
    if (openProjectLayout(host, project, rows, true, known) !== undefined) return true;
    openCoordinatorlessProject(host, project, known, true);
    return true;
}

export interface ProjectRowOpenHost extends ProjectOpenHost {
    readonly navigate: (route: Route) => void;
}

// A project row moves the page to the project: its coordinator's chat, or Home when it has no coordinator.
// Home has to take the center before the panel opens; a Home route opened while a chat is in the center lands
// in the right pane, which leaves the session route in place and clears the panel.
export function openProjectRow(host: ProjectRowOpenHost, project: ProjectSummary, rows: ProjectRowLookup): void {
    const coordinator = projectCoordinator(project);
    if (coordinator === undefined) {
        for (const tab of [...host.layout.panes.center.tabs]) host.dispatch({ type: "closeTab", tab: tab.id });
        host.navigate({ kind: "home" });
        openProject(host, project, rows);
        return;
    }
    openProject(host, project, rows);
    host.navigate({ kind: "session", agentId: coordinator.id, title: project.title });
}

// A thread opens its chat beside the coordinator; the center never leaves the coordinator.
export function openProjectThread(
    host: ProjectOpenHost, project: ProjectSummary, thread: ProjectSessionRef, rows: ProjectRowLookup,
    known: readonly ProjectSummary[] = knownProjects(), threadTitles?: ReadonlyMap<string, string>,
): void {
    const coordinator = openProjectLayout(host, project, rows, false, known);
    if (coordinator === undefined) {
        showProjectThread(host, project, openCoordinatorlessProject(host, project, known, false), thread, rows, threadTitles);
        return;
    }
    showProjectThread(host, project, coordinator.id, thread, rows, threadTitles);
}

// Adds a thread's chat to the right pane and follows it, leaving the rest of the open project's layout alone.
function showProjectThread(
    host: ProjectOpenHost, project: ProjectSummary, anchorId: string, thread: ProjectSessionRef,
    rows: ProjectRowLookup, threadTitles?: ReadonlyMap<string, string>, automatic = false,
): void {
    markThreadSeen(thread.id, Date.now());
    const row = rows.get(thread.id);
    const title = chatTitle(project, thread, row, threadTitles?.get(thread.id));
    const seed = chatSeed(project, thread, row, title);
    const match = findChatTab(host, seed.agentId);
    const tab = match === undefined ? openChatTab(host, seed, "rightPane", undefined, automatic) : match.tab;
    if (match !== undefined && match.area === "center") host.dispatch({ type: "moveTabToPane", tab: match.tab, area: "rightPane" });
    if (tab !== undefined) host.dispatch({ type: "activateTab", tab, ...(automatic ? { automatic: true } : {}) });
    selectProjectThread(anchorId, thread.id, title);
}

// A session opened outside a project leaves it: a chat sitting in the right pane takes the center, and the
// project's fixed tabs go away. The coordinator is reachable again by opening the project.
export function leaveProject(host: ProjectOpenHost, sessionId: string): void {
    const match = findChatTab(host, sessionId);
    if (match !== undefined && match.area === "rightPane") {
        for (const tab of [...host.layout.panes.center.tabs]) {
            if (!isResolvedPageTab(tab)) host.dispatch({ type: "closeTab", tab: tab.id });
        }
        host.dispatch({ type: "moveTabToPane", tab: match.tab, area: "center" });
        host.dispatch({ type: "activateTab", tab: match.tab });
    }
    clearProjectView();
}

// Pinned projects outside the loaded pages still count as known, as they do when a row opens one.
function withKnownProjects(projects: readonly ProjectSummary[]): readonly ProjectSummary[] {
    const ids = new Set(projects.map((project) => project.id));
    return [...projects, ...knownProjects().filter((project) => !ids.has(project.id))];
}

export interface ProjectRouteSync {
    readonly host: ProjectOpenHost;
    readonly route: Route;
    readonly projects: readonly ProjectSummary[];
    readonly rows: ProjectRowLookup;
    readonly chats: ReadonlyMap<string, { readonly agentId: string }>;
    readonly view: ProjectView | undefined;
    // Title from a project-session event, keyed by session id, for a thread whose row the poll has not listed yet.
    readonly threadTitles?: ReadonlyMap<string, string>;
}

export type ProjectRouteResult =
    | { readonly kind: "none" }
    | { readonly kind: "coordinator"; readonly project: ProjectSummary }
    | { readonly kind: "thread"; readonly project: ProjectSummary; readonly coordinator: ProjectSessionRef };

// Makes the open project match a session route, whichever entry opened it. A coordinator opens its project
// like the project row does; a thread opens the project with the thread beside the coordinator; any other
// session leaves the project. ProjectViewSync calls this on every loaded-projects change too, which is the
// refresh after the host lists a new session, so a thread the coordinator starts is seen without a route change.
export function syncProjectForRoute(input: ProjectRouteSync): ProjectRouteResult {
    const { host, route, projects, rows, chats, view, threadTitles } = input;
    if (route.kind !== "session") return { kind: "none" };
    const center = host.layout.panes.center.activeTab;
    const centerAgent = center === undefined ? undefined : chats.get(center.id)?.agentId ?? center.session?.agentId;
    for (const project of projects) {
        const coordinator = projectCoordinator(project);
        if (coordinator?.id === route.agentId) {
            const open = view?.project.id === project.id && view.coordinatorId === coordinator.id && centerAgent === coordinator.id;
            if (!open) {
                openProject(host, project, rows, withKnownProjects(projects));
            } else {
                // The project summary gained one or more threads. Only the matching coordinator and open view reach
                // here, so a thread from a project that is not on screen cannot open. Each new thread opens once
                // without touching other tabs or the panel, and the baseline takes it so the next refresh skips it.
                const started = unseenProjectThreads(view, project);
                // Only a new thread reveals the pane: this runs on every layout change, so revealing
                // otherwise would undo the person closing it.
                if (started.length > 0) {
                    host.dispatch({ type: "setLocationVisible", location: "rightPane", visible: true, automatic: true });
                    for (const thread of started) showProjectThread(host, project, coordinator.id, thread, rows, threadTitles, true);
                    rememberProjectThreads(project);
                }
            }
            return { kind: "coordinator", project };
        }
    }
    for (const project of projects) {
        const thread = project.sessions?.find((session) => session.id === route.agentId && session.role === "thread");
        const coordinator = projectCoordinator(project);
        if (thread === undefined || coordinator === undefined) continue;
        const open = view?.project.id === project.id && view.coordinatorId === coordinator.id && centerAgent === coordinator.id;
        if (open) {
            const row = rows.get(thread.id);
            const title = chatTitle(project, thread, row, threadTitles?.get(thread.id));
            showOrOpenChatTab(host, chatSeed(project, thread, row, title), "rightPane");
            selectProjectThread(coordinator.id, thread.id, title);
            host.dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
        } else {
            openProjectThread(host, project, thread, rows, withKnownProjects(projects), threadTitles);
        }
        return { kind: "thread", project, coordinator };
    }
    if (view !== undefined) leaveProject(host, route.agentId);
    return { kind: "none" };
}
