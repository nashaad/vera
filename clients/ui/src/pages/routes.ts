import { catalogListing } from "../plugins/catalog.ts";
import { folderName } from "../protocol/sessionGroups.ts";

export type PageKind = "home" | "search" | "projects" | "work" | "customize" | "library" | "settings" | "devices" | "tour" | "coverage" | "arcHome" | "arcTasks" | "arcTodos" | "arcProjects";

export interface PageRoute {
    readonly kind: Exclude<PageKind, "home" | "arcHome" | "arcTasks" | "arcProjects">;
}

export interface HomeRoute {
    readonly kind: "home";
    // New Chat starts in this folder when set, as "New chat here" asks.
    readonly folder?: string;
}

export interface WorkspaceRoute {
    readonly kind: "workspace";
    readonly folder: string;
}

export interface SessionRoute {
    readonly kind: "session";
    readonly agentId: string;
    // The name the session had when it was opened; the header shows it.
    readonly title: string;
    // The folder a session made on New Chat was created in, shown until the session list carries it.
    readonly workspace?: string;
    // Set for a chat, until the session list carries it.
    readonly chat?: boolean;
}

// Where a session runs, for a route that opens it before the session list carries its row.
export function sessionPlace(workspace: string, chat: boolean): Pick<SessionRoute, "workspace" | "chat"> {
    if (chat) return { chat: true };
    return workspace.length > 0 ? { workspace } : {};
}

// A page an extension declared with its own pane.
export interface ExtensionRoute {
    readonly kind: "extension";
    // The page's page server path, such as /x/<extension>/<page>.
    readonly path: string;
    // The page's label, which the header shows.
    readonly title: string;
    // The page tab that shows it, so Back and Forward return to that tab rather than any tab of the page.
    readonly tab?: string;
}

// A listed plugin's catalog page.
export interface PluginRoute {
    readonly kind: "plugin";
    readonly id: string;
}

export interface TaskScope {
    readonly project: number;
    readonly projectName: string;
    readonly epic?: number;
    readonly epicName?: string;
}

export interface ArcHomeRoute {
    readonly kind: "arcHome";
}

export interface ArcTasksRoute {
    readonly scope?: TaskScope;
    readonly kind: "arcTasks";
    readonly recent?: boolean;
    readonly savedFilterId?: number;
    readonly showSaved?: boolean;
    readonly criteria?: import("../../../../packages/arc/src/types.ts").TaskListOptions;
    // The work queue view of the task list.
    readonly queue?: true;
}

export interface ArcProjectsRoute {
    readonly kind: "arcProjects";
    readonly project?: number;
    readonly epic?: number;
    // The Epics tab, or an epic opened from it. Without it the route is the Projects tab or a project opened from it.
    readonly epics?: true;
}

export interface ArcTaskRoute {
    readonly kind: "arcTask";
    readonly taskId: string;
}

// The Arc pages that list things, as opposed to one task.
export type ArcListRoute = ArcHomeRoute | ArcTasksRoute | ArcProjectsRoute | { readonly kind: "arcTodos" };

export function isArcListRoute(route: Route): route is ArcListRoute {
    return route.kind === "arcHome" || route.kind === "arcTasks" || route.kind === "arcProjects" || route.kind === "arcTodos";
}

export type Route = HomeRoute | PageRoute | SessionRoute | WorkspaceRoute | ExtensionRoute | PluginRoute | ArcTaskRoute | ArcHomeRoute | ArcTasksRoute | ArcProjectsRoute;

export interface RouterState {
    readonly history: readonly Route[];
    readonly cursor: number;
}

export type RouterAction =
    | { readonly type: "navigate"; readonly route: Route }
    | { readonly type: "replace"; readonly route: Route }
    | { readonly type: "back" }
    | { readonly type: "forward" }
    | { readonly type: "reset" };

// Back and forward remember this many pages; older ones fall off the start.
export const HISTORY_LIMIT = 50;

export const INITIAL_ROUTER: RouterState = { history: [{ kind: "home" }], cursor: 0 };
export const SESSION_ROUTE_STORAGE_KEY = "vera.desktop.current-session-route";

export function parseSessionRoute(value: string | null): SessionRoute | undefined {
    if (value === null) return undefined;
    try {
        const parsed: unknown = JSON.parse(value);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
        const route = parsed as Record<string, unknown>;
        if (route.kind !== "session" || typeof route.agentId !== "string" || route.agentId.length === 0 || typeof route.title !== "string") return undefined;
        if (route.workspace !== undefined && typeof route.workspace !== "string") return undefined;
        if (route.chat !== undefined && typeof route.chat !== "boolean") return undefined;
        return {
            kind: "session",
            agentId: route.agentId,
            title: route.title,
            ...(typeof route.workspace === "string" ? { workspace: route.workspace } : {}),
            ...(typeof route.chat === "boolean" ? { chat: route.chat } : {}),
        };
    } catch {
        return undefined;
    }
}

export function serializeSessionRoute(route: Route): string | undefined {
    return route.kind === "session" ? JSON.stringify(route) : undefined;
}

export const PAGE_TITLES: Readonly<Record<PageKind, string>> = {
    home: "New Chat",
    search: "Search",
    projects: "Projects",
    work: "Work",
    customize: "Plugins",
    library: "Library",
    settings: "Settings",
    devices: "Devices",
    tour: "Tour",
    coverage: "Coverage",
    arcHome: "Arc",
    arcTasks: "Tasks",
    arcTodos: "Todos",
    arcProjects: "Arc projects",
};

const FULL_TASK_ID = /^[^/]+\/([^/]+)\/(\d+)$/;

// "nash/mbp/1" is shown as "mbp-1".
export function shortTaskId(taskId: string): string {
    return taskId.replace(FULL_TASK_ID, "$1-$2");
}

// Arc accepts a task's full id and its short one, and callers pass either. Two full ids must be equal.
export function sameTask(left: string, right: string): boolean {
    if (left === right) return true;
    if (FULL_TASK_ID.test(left) === FULL_TASK_ID.test(right)) return false;
    return shortTaskId(left) === shortTaskId(right);
}

export function sameRoute(left: Route, right: Route): boolean {
    if (left.kind === "arcProjects") return right.kind === "arcProjects" && left.project === right.project && left.epic === right.epic && left.epics === right.epics;
    if (left.kind === "arcTasks") return right.kind === "arcTasks" && left.recent === right.recent && left.savedFilterId === right.savedFilterId && left.queue === right.queue
        && JSON.stringify(left.criteria) === JSON.stringify(right.criteria) && left.scope?.project === right.scope?.project && left.scope?.epic === right.scope?.epic;
    if (left.kind === "arcTask") return right.kind === "arcTask" && sameTask(left.taskId, right.taskId);
    if (left.kind === "session") return right.kind === "session" && left.agentId === right.agentId;
    if (left.kind === "workspace") return right.kind === "workspace" && left.folder === right.folder;
    if (left.kind === "home") return right.kind === "home" && left.folder === right.folder;
    if (left.kind === "extension") return right.kind === "extension" && left.path === right.path;
    if (left.kind === "plugin") return right.kind === "plugin" && left.id === right.id;
    return left.kind === right.kind;
}

export function currentRoute(state: RouterState): Route {
    return state.history[state.cursor] ?? INITIAL_ROUTER.history[0] as Route;
}

// The newest session at or before the page shown, so Search can offer "This conversation".
export function lastSession(state: RouterState): SessionRoute | undefined {
    for (let index = state.cursor; index >= 0; index -= 1) {
        const route = state.history[index];
        if (route?.kind === "session") return route;
    }
    return undefined;
}

export function canGoBack(state: RouterState): boolean {
    return state.cursor > 0;
}

export function canGoForward(state: RouterState): boolean {
    return state.cursor < state.history.length - 1;
}

export function initialRouterState(route: SessionRoute | undefined): RouterState {
    return route === undefined ? INITIAL_ROUTER : { history: [route], cursor: 0 };
}

export function reduceRouter(state: RouterState, action: RouterAction): RouterState {
    switch (action.type) {
        case "reset":
            return INITIAL_ROUTER;
        case "back":
            return canGoBack(state) ? { ...state, cursor: state.cursor - 1 } : state;
        case "forward":
            return canGoForward(state) ? { ...state, cursor: state.cursor + 1 } : state;
        case "replace": {
            const history = [...state.history];
            history[state.cursor] = action.route;
            return { ...state, history };
        }
        case "navigate": {
            if (sameRoute(currentRoute(state), action.route)) return state;
            // Going somewhere new drops the forward entries, as a browser does.
            const kept = [...state.history.slice(0, state.cursor + 1), action.route];
            const history = kept.slice(Math.max(0, kept.length - HISTORY_LIMIT));
            return { history, cursor: history.length - 1 };
        }
    }
}

// A session route keeps the title its row had when it was opened; the live title of the same session replaces it.
export function routeTitle(route: Route, liveSession?: { readonly agentId: string; readonly title: string }): string {
    if (route.kind === "arcTask") return route.taskId;
    if (route.kind === "session") return liveSession?.agentId === route.agentId ? liveSession.title : route.title;
    if (route.kind === "workspace") return folderName(route.folder);
    if (route.kind === "extension") return route.title;
    if (route.kind === "arcTasks" && route.queue === true) return "Queue";
    if (route.kind === "arcProjects" && route.epics === true) return "Arc epics";
    if (route.kind === "plugin") return catalogListing(route.id)?.name ?? "Plugin";
    return PAGE_TITLES[route.kind];
}
