import { isAnnexPath } from "../browser/address.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { GENERIC_PAGE_KIND, pageKindId, pagePathOfKind } from "../pagepane/kinds.ts";
import { pageFramePath } from "../pagepane/resolve-request.ts";
import { pageTabs } from "../pagepane/store.ts";
import { defaultLayout, MAX_TABS, type LayoutState, type PaneTab, type RegistrySnapshot } from "../layout/model.ts";
import { reduceLayout, type LayoutAction } from "../layout/reducer.ts";
import { findContainer, resolveLayout } from "../layout/resolve.ts";
import { dropTabs, nextTabId } from "../layout/tabs.ts";
import {
    currentRoute,
    INITIAL_ROUTER,
    initialRouterState,
    reduceRouter,
    sameRoute,
    serializeSessionRoute,
    type ExtensionRoute,
    type Route,
    type RouterAction,
    type RouterState,
    type SessionRoute,
} from "../pages/routes.ts";

export type ContentRoute = SessionRoute | ExtensionRoute;

export interface WorkbenchState {
    readonly layout: LayoutState;
    readonly router: RouterState;
    readonly focus?: { readonly tab: string };
}

export type SessionTabEntries = ReadonlyMap<string, { readonly agentId: string }>;

const NO_SESSION_TABS: SessionTabEntries = new Map();

export interface ShownDestination {
    readonly tab: string;
    readonly route?: ContentRoute;
}

export interface MoveToCenter {
    readonly type: "moveContent";
    readonly from: "rightPane";
    readonly tab: string;
    readonly route: ContentRoute;
    readonly expectedCenter?: string;
    readonly expectedRoute: Route;
}

export interface MoveToSide {
    readonly type: "moveContent";
    readonly from: "center";
    readonly tab: string;
    readonly shown?: ShownDestination;
}

export type WorkbenchAction =
    | { readonly type: "layout"; readonly action: LayoutAction }
    | { readonly type: "router"; readonly action: RouterAction }
    | MoveToCenter
    | MoveToSide;

export function isMovableContent(container: string): boolean {
    return container === CORE_CONTAINERS.chat || container === GENERIC_PAGE_KIND || pagePathOfKind(container) !== undefined;
}

function routeMatches(tab: PaneTab, route: Route): route is ContentRoute {
    if (tab.container === CORE_CONTAINERS.chat) return route.kind === "session" && route.agentId.length > 0;
    return isMovableContent(tab.container) && route.kind === "extension" && isAnnexPath(route.path);
}

function uniquePlacements(layout: LayoutState): boolean {
    const ids = new Set(layout.tabs.map((tab) => tab.id));
    return ids.size === layout.tabs.length && (layout.center === undefined || !ids.has(layout.center.id));
}

function withoutCenter(layout: LayoutState): LayoutState {
    if (layout.center === undefined) return layout;
    const { center: _center, ...rest } = layout;
    return rest;
}

function newCenter(layout: LayoutState, route: Route, registry: RegistrySnapshot): LayoutState {
    const cleared = withoutCenter(layout);
    if (route.kind !== "session" && route.kind !== "extension") return cleared;
    const fresh = nextTabId(layout);
    if (route.kind === "session") {
        return { ...cleared, tabSeq: fresh.seq, center: { id: fresh.id, container: CORE_CONTAINERS.chat, restoreSession: true } };
    }
    const dedicated = pageKindId(route.path);
    const container = registry.containers.some((entry) => entry.id === dedicated) ? dedicated : GENERIC_PAGE_KIND;
    return { ...cleared, tabSeq: fresh.seq, center: { id: fresh.id, container } };
}

export function initialWorkbenchState(
    layout: LayoutState = defaultLayout(),
    session: SessionRoute | undefined = undefined,
    registry: RegistrySnapshot = { containers: [], views: [] },
    entries: SessionTabEntries = NO_SESSION_TABS,
): WorkbenchState {
    const center = layout.center;
    const path = center === undefined ? undefined : pagePathOfKind(center.container);
    if (center !== undefined && path !== undefined && uniquePlacements(layout)) {
        const title = registry.containers.find((container) => container.id === center.container)?.title ?? path;
        return { layout, router: { history: [{ kind: "extension", path, title }], cursor: 0 } };
    }
    const cleared = withoutCenter(layout);
    const right = session === undefined ? undefined : rightSessions(cleared, registry, entries).get(session.agentId);
    if (right !== undefined) return { layout: withActive(cleared, right), router: INITIAL_ROUTER, focus: { tab: right } };
    const router = initialRouterState(session);
    return { layout: newCenter(cleared, currentRoute(router), registry), router };
}

export function rightPaneAllowed(state: WorkbenchState): boolean {
    if (currentRoute(state.router).kind !== "settings") return true;
    return state.focus !== undefined && state.layout.tabs.some((tab) => tab.id === state.focus?.tab);
}

export function storedWorkbenchSession(state: WorkbenchState): string | undefined {
    return state.layout.center?.restoreSession === true ? serializeSessionRoute(currentRoute(state.router)) : undefined;
}

function canInsert(layout: LayoutState, tab: PaneTab, registry: RegistrySnapshot): boolean {
    const resolved = resolveLayout(layout, registry);
    const container = findContainer(resolved, tab.container);
    if (container === undefined || !container.shown || container.location !== "rightPane") return false;
    if (layout.tabs.length + 1 > MAX_TABS) return false;
    return container.maxTabs === undefined || container.tabCount + 1 <= container.maxTabs;
}

function withActive(layout: LayoutState, tab: string): LayoutState {
    return {
        ...layout,
        recentTabs: [tab, ...layout.recentTabs.filter((id) => id !== tab)].slice(0, MAX_TABS),
        locations: { ...layout.locations, rightPane: { ...layout.locations.rightPane, visible: true, active: tab } },
    };
}

function rightSessions(layout: LayoutState, registry: RegistrySnapshot, entries: SessionTabEntries): ReadonlyMap<string, string> {
    const sessions = new Map<string, string>();
    if (entries.size === 0) return sessions;
    const right = resolveLayout(layout, registry).locations.rightPane;
    for (const tab of right.tabs) {
        if (tab.container.id !== CORE_CONTAINERS.chat) continue;
        const agentId = entries.get(tab.id)?.agentId;
        if (agentId === undefined) continue;
        if (!sessions.has(agentId) || right.activeTab?.id === tab.id) sessions.set(agentId, tab.id);
    }
    return sessions;
}

// The right pane's tab already showing the page at `path`. With `anyQuery`, a bare path matches the page whatever query it shows.
export function rightPageTab(layout: LayoutState, registry: RegistrySnapshot, path: string, anyQuery: boolean): string | undefined {
    const bare = anyQuery && path === pageFramePath(path);
    for (const tab of resolveLayout(layout, registry).locations.rightPane.tabs) {
        const kindPath = pagePathOfKind(tab.container.id);
        if (tab.container.id !== GENERIC_PAGE_KIND && kindPath === undefined) continue;
        const shown = pageTabs.get(tab.id) ?? kindPath;
        if (shown === undefined) continue;
        if (shown === path || (bare && pageFramePath(shown) === path)) return tab.id;
    }
    return undefined;
}

function replaceRoute(state: WorkbenchState, layout: LayoutState, route: Route, focused: string): WorkbenchState {
    return {
        layout,
        router: reduceRouter(state.router, { type: "replace", route }),
        focus: { tab: focused },
    };
}

function moveToCenter(state: WorkbenchState, action: MoveToCenter, registry: RegistrySnapshot): WorkbenchState {
    const { layout } = state;
    const right = resolveLayout(layout, registry).locations.rightPane;
    const center = layout.center;
    if (!right.visible || center?.id !== action.expectedCenter) return state;
    const current = currentRoute(state.router);
    if (!sameRoute(current, action.expectedRoute)) return state;
    if (center === undefined && (current.kind === "session" || current.kind === "extension")) return state;
    if (center !== undefined && !routeMatches(center, current)) return state;
    const source = layout.tabs.find((tab) => tab.id === action.tab);
    if (source === undefined || !right.tabs.some((tab) => tab.id === source.id) || !routeMatches(source, action.route)) return state;
    const removed = dropTabs(layout, (tab) => tab.id === source.id);
    if (center === undefined) {
        return replaceRoute(state, { ...removed, center: source }, action.route, source.id);
    }
    if (!isMovableContent(center.container) || !canInsert(removed, center, registry)) return state;
    const tabs = [...layout.tabs];
    tabs.splice(layout.tabs.indexOf(source), 1, center);
    const next = withActive({ ...removed, tabs, center: source }, center.id);
    return replaceRoute(state, next, action.route, source.id);
}

function moveToSide(state: WorkbenchState, action: MoveToSide, registry: RegistrySnapshot): WorkbenchState {
    const { layout } = state;
    const center = layout.center;
    if (center === undefined || center.id !== action.tab || !routeMatches(center, currentRoute(state.router))) return state;
    const right = resolveLayout(layout, registry).locations.rightPane;
    const shown = right.visible ? right.activeTab : undefined;
    if (shown?.id !== action.shown?.tab) return state;
    const destination = shown === undefined ? undefined : layout.tabs.find((tab) => tab.id === shown.id);
    const swap = destination !== undefined && isMovableContent(destination.container);
    if (swap && (action.shown?.route === undefined || !routeMatches(destination, action.shown.route))) return state;
    const removed = swap ? dropTabs(layout, (tab) => tab.id === destination.id) : layout;
    if (!canInsert(removed, center, registry)) return state;
    const tabs = [...layout.tabs];
    if (swap) tabs.splice(layout.tabs.indexOf(destination), 1, center);
    else tabs.push(center);
    const next = withActive({ ...withoutCenter(removed), tabs, ...(swap ? { center: destination } : {}) }, center.id);
    const route = swap ? action.shown!.route! : INITIAL_ROUTER.history[0]!;
    return replaceRoute(state, next, route, center.id);
}

export function reduceWorkbench(
    state: WorkbenchState,
    action: WorkbenchAction,
    registry: RegistrySnapshot,
    entries: SessionTabEntries = NO_SESSION_TABS,
): WorkbenchState {
    let next: WorkbenchState;
    if (action.type === "layout") {
        const layout = reduceLayout(state.layout, action.action, registry);
        next = layout === state.layout ? state : { ...state, layout };
    } else if (action.type === "router") {
        const sessions = rightSessions(state.layout, registry, entries);
        const requested = action.action;
        const route = requested.type === "navigate" || requested.type === "replace" ? requested.route : undefined;
        const tab = route?.kind === "session" ? sessions.get(route.agentId)
            : route?.kind === "extension" ? rightPageTab(state.layout, registry, route.path, true) : undefined;
        if (tab !== undefined) {
            next = { ...state, layout: withActive(state.layout, tab), focus: { tab } };
        } else {
            let router = reduceRouter(state.router, requested);
            if (requested.type === "back" || requested.type === "forward") {
                while (router !== state.router) {
                    const current = currentRoute(router);
                    if (current.kind !== "session" || !sessions.has(current.agentId)) break;
                    const following = reduceRouter(router, requested);
                    if (following === router) {
                        router = state.router;
                        break;
                    }
                    router = following;
                }
            }
            next = router === state.router ? state : { layout: newCenter(state.layout, currentRoute(router), registry), router };
        }
    } else {
        next = action.from === "rightPane" ? moveToCenter(state, action, registry) : moveToSide(state, action, registry);
    }
    const centerRoute = currentRoute(next.router);
    const duplicateSession = next.layout.center?.container === CORE_CONTAINERS.chat
        && centerRoute.kind === "session"
        && rightSessions(next.layout, registry, entries).has(centerRoute.agentId);
    const duplicatePage = next.layout.center !== undefined && centerRoute.kind === "extension"
        && next.layout.center.container !== CORE_CONTAINERS.chat
        && rightPageTab(next.layout, registry, centerRoute.path, false) !== undefined;
    return uniquePlacements(next.layout) && !duplicateSession && !duplicatePage ? next : state;
}
