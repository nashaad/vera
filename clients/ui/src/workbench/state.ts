import { isPageServerPath } from "../browser/address.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { GENERIC_PAGE_KIND, SINGLE_TAB_PAGES, pageKindId, pagePathOfKind } from "../pagepane/kinds.ts";
import { pageFramePath } from "../pagepane/resolve-request.ts";
import { pageTabs } from "../pagepane/store.ts";
import { CONTENT_AREAS, defaultLayout, MAX_TABS, type ContentAreaId, type LayoutState, type PaneTab, type RegistrySnapshot } from "../layout/model.ts";
import { addedTab, dropRepeatedPages, withoutProjectCenter } from "../layout/center-tabs.ts";
import { isPageTab, latestTab, pageOfTab, pageShownInCenter, shownCenterTab } from "../layout/full-page.ts";
import { settleRoom, withoutRoom } from "../layout/room.ts";
import { isPreviewTab, settlePreview } from "../layout/preview.ts";
import { reduceLayout, type LayoutAction } from "../layout/reducer.ts";
import { resolveLayout } from "../layout/resolve.ts";
import { nextTabId } from "../layout/tabs.ts";
import { ROUTE_PANE_KIND, SETTINGS_PANE_KIND, type PaneRoute } from "../pages/pane-route.ts";
import { projectSessionRole, projectViewState } from "../projects/selection.ts";
import { itemRoute } from "./item-registry.ts";
import {
    currentRoute, INITIAL_ROUTER, initialRouterState, isArcListRoute, reduceRouter, sameRoute, serializeSessionRoute,
    type ArcListRoute, type ExtensionRoute, type Route, type RouterAction, type RouterState, type SessionRoute,
} from "../pages/routes.ts";

export type ContentRoute = Route;

export interface WorkbenchState {
    readonly layout: LayoutState;
    readonly router: RouterState;
    readonly focus?: { readonly tab: string; readonly item?: true };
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
    readonly route?: ContentRoute;
    readonly expectedCenter?: string;
    readonly expectedRoute: Route;
}

export interface MoveToSide {
    readonly type: "moveContent";
    readonly from: "center";
    readonly tab: string;
    readonly shown?: ShownDestination;
}

export interface OpenItem {
    readonly type: "openItem";
    readonly itemType: string;
    readonly id: string;
    readonly area: ContentAreaId;
    readonly index?: number;
}

export interface PageVisit {
    readonly type: "pageVisit";
    readonly tab: string;
    // The page's page server path with the query that names the place.
    readonly path: string;
    readonly title: string;
    readonly replace: boolean;
}

// The sidebar entry (no route), an Arc list route, or a right-pane tab that takes the route in place.
export interface ArcVisit {
    readonly type: "arcVisit";
    readonly route?: ArcListRoute;
    readonly tab?: string;
}

export type WorkbenchAction =
    | { readonly type: "layout"; readonly action: LayoutAction }
    | { readonly type: "router"; readonly action: RouterAction }
    | PageVisit
    | ArcVisit
    | MoveToCenter | MoveToSide | OpenItem;

export function isMovableContent(container: string): boolean {
    return container !== SETTINGS_PANE_KIND;
}

// A session route that the open project does not own leaves the project; its tab takes the center under the
// normal center limit instead of joining the right pane.
function routeLeavesProject(route: Route): boolean {
    const view = projectViewState();
    if (route.kind === "home") return view !== undefined;
    if (route.kind !== "session") return false;
    return view !== undefined && projectSessionRole(view, route.agentId) === undefined;
}

function activeTab(layout: LayoutState, area: ContentAreaId): PaneTab | undefined {
    const pane = layout.panes[area];
    return pane.tabs.find((tab) => tab.id === pane.active);
}

function tabRoute(tab: PaneTab, registry: RegistrySnapshot, entries: SessionTabEntries, legacy?: SessionRoute): Route | undefined {
    if (tab.route !== undefined) return tab.route;
    if (tab.container === CORE_CONTAINERS.chat) {
        const saved = tab.session;
        const agentId = entries.get(tab.id)?.agentId;
        if (agentId !== undefined && saved?.agentId !== agentId && !(tab.restoreSession && legacy?.agentId === agentId)) {
            return { kind: "session", agentId, title: agentId };
        }
        if (saved !== undefined && (agentId === undefined || saved.agentId === agentId)) return {
            kind: "session", agentId: saved.agentId, title: saved.title,
            ...(saved.folder === undefined ? {} : { workspace: saved.folder }),
            ...(saved.chat ? { chat: true } : {}),
        };
        if (tab.restoreSession && legacy !== undefined) return legacy;
        return agentId === undefined ? undefined : { kind: "session", agentId, title: agentId };
    }
    const path = pageTabs.place(tab.id) ?? pagePathOfKind(tab.container);
    if (path === undefined || !isPageServerPath(path)) return undefined;
    return { kind: "extension", path, title: registry.containers.find((entry) => entry.id === tab.container)?.title ?? path, tab: tab.id };
}

function matchingTab(layout: LayoutState, route: Route, registry: RegistrySnapshot, entries: SessionTabEntries): { area: ContentAreaId; tab: PaneTab } | undefined {
    if (route.kind === "extension" && route.tab !== undefined) {
        for (const area of CONTENT_AREAS) {
            const tab = layout.panes[area].tabs.find((candidate) => candidate.id === route.tab);
            if (tab === undefined || tab.item !== undefined || isPreviewTab(layout, tab.id)) continue;
            const shown = tabRoute(tab, registry, entries);
            if (shown?.kind === "extension" && pageFramePath(shown.path) === pageFramePath(route.path)) return { area, tab };
        }
    }
    for (const area of CONTENT_AREAS) {
        for (const tab of layout.panes[area].tabs) {
            if (tab.item !== undefined || isPreviewTab(layout, tab.id)) continue;
            const shown = tabRoute(tab, registry, entries);
            if (shown !== undefined && (sameRoute(shown, route) || (shown.kind === "extension" && route.kind === "extension"
                && route.path === pageFramePath(route.path) && pageFramePath(shown.path) === route.path))) return { area, tab };
        }
    }
    return undefined;
}

function isArcListTab(tab: PaneTab | undefined, registry: RegistrySnapshot, entries: SessionTabEntries): boolean {
    if (tab === undefined) return false;
    const shown = tabRoute(tab, registry, entries);
    return shown !== undefined && isArcListRoute(shown);
}

function activeCenterIsArcList(layout: LayoutState, registry: RegistrySnapshot, entries: SessionTabEntries): boolean {
    return isArcListTab(activeTab(layout, "center"), registry, entries);
}

function withTabRoute(layout: LayoutState, area: ContentAreaId, tabId: string, route: PaneRoute): LayoutState {
    const pane = layout.panes[area];
    const tabs = pane.tabs.map((tab): PaneTab => tab.id === tabId ? { ...tab, route } : tab);
    return { ...layout, panes: { ...layout.panes, [area]: { ...pane, tabs } } };
}

// The active center tab takes the route in place; the router is left to the caller.
function placeInActiveCenter(state: WorkbenchState, route: ArcListRoute): WorkbenchState {
    const active = activeTab(state.layout, "center");
    if (active === undefined) return state;
    return { ...state, layout: withTabRoute(state.layout, "center", active.id, route) };
}

function visitInPlace(state: WorkbenchState, route: ArcListRoute): WorkbenchState {
    const placed = placeInActiveCenter(state, route);
    return { ...placed, router: reduceRouter(state.router, { type: "navigate", route }) };
}

function visitArcTab(state: WorkbenchState, tabId: string, route: ArcListRoute, registry: RegistrySnapshot, entries: SessionTabEntries): WorkbenchState {
    const tab = state.layout.panes.rightPane.tabs.find((candidate) => candidate.id === tabId);
    if (!isArcListTab(tab, registry, entries)) return state;
    return { ...state, layout: withTabRoute(state.layout, "rightPane", tabId, route) };
}

// An Arc list page, or a task opened as its own page.
function isArcPageTab(tab: PaneTab): boolean {
    return pageOfTab(tab)?.startsWith("arc") === true;
}

function recentCenterTab(layout: LayoutState, accept: (tab: PaneTab) => boolean): PaneTab | undefined {
    for (const id of layout.recentTabs) {
        const tab = layout.panes.center.tabs.find((candidate) => candidate.id === id);
        if (tab !== undefined && accept(tab)) return tab;
    }
    return undefined;
}

function visitArcRoute(state: WorkbenchState, route: ArcListRoute, registry: RegistrySnapshot, entries: SessionTabEntries): WorkbenchState {
    const shownInCenter = matchingTab(state.layout, route, registry, entries)?.area === "center";
    if (!shownInCenter && activeCenterIsArcList(state.layout, registry, entries)) return visitInPlace(state, route);
    return reduceWorkbenchChange(state, { type: "router", action: { type: "navigate", route } }, registry, entries);
}

// From another page this returns to the Arc page shown last. On a task it goes to the list, and on a list to Home.
function visitArcSidebar(state: WorkbenchState, registry: RegistrySnapshot, entries: SessionTabEntries): WorkbenchState {
    const shown = activeTab(state.layout, "center");
    const onArcPage = shown !== undefined && isArcPageTab(shown);
    // Under the Library the tab still holds the last Arc view, so it is only uncovered.
    if (onArcPage && libraryShown(state)) return leaveLibrary(state, registry, entries);
    if (isArcListTab(shown, registry, entries)) return visitArcRoute(state, { kind: "arcHome" }, registry, entries);
    const recent = recentCenterTab(state.layout, onArcPage ? (tab) => isArcListTab(tab, registry, entries) : isArcPageTab);
    if (recent === undefined) {
        return reduceWorkbenchChange(state, { type: "router", action: { type: "navigate", route: { kind: "arcHome" } } }, registry, entries);
    }
    const layout = reduceLayout(state.layout, { type: "activateTab", tab: recent.id }, registry);
    const next = syncCenter(state, layout, registry, entries);
    return { ...next, focus: { tab: recent.id } };
}

function reduceArcVisit(state: WorkbenchState, action: ArcVisit, registry: RegistrySnapshot, entries: SessionTabEntries): WorkbenchState {
    if (action.tab !== undefined) return visitArcTab(state, action.tab, action.route ?? { kind: "arcHome" }, registry, entries);
    if (action.route === undefined) return visitArcSidebar(state, registry, entries);
    return visitArcRoute(state, action.route, registry, entries);
}

function openRoute(layout: LayoutState, route: Route, registry: RegistrySnapshot, area: ContentAreaId = "center"): LayoutState {
    let container: string;
    if (route.kind === "session") container = CORE_CONTAINERS.chat;
    else if (route.kind === "extension") {
        const dedicated = pageKindId(route.path);
        container = registry.containers.some((entry) => entry.id === dedicated) ? dedicated : GENERIC_PAGE_KIND;
    } else container = route.kind === "settings" ? SETTINGS_PANE_KIND : ROUTE_PANE_KIND;
    const pagePath = route.kind === "extension" && container === GENERIC_PAGE_KIND ? pageFramePath(route.path) : undefined;
    const opened = reduceLayout(layout, {
        type: "openTab", area, container,
        ...(pagePath === undefined ? {} : { pagePath }),
        ...(route.kind === "session" || route.kind === "extension" ? {} : { route }),
    }, registry);
    if (opened === layout) return layout;
    const added = addedTab(layout, opened);
    if (added === undefined) return layout;
    const pane = opened.panes[added.area];
    const tabs = pane.tabs.map((tab): PaneTab => {
        if (tab.id !== added.tab.id) return tab;
        if (route.kind !== "session") return tab;
        return { ...tab, restoreSession: true, session: {
            kind: "session", agentId: route.agentId, title: route.title,
            ...(route.workspace === undefined ? {} : { folder: route.workspace }), chat: route.chat === true,
        } };
    });
    return { ...opened, panes: { ...opened.panes, [added.area]: { ...pane, tabs } } };
}

export function initialWorkbenchState(
    layout: LayoutState = defaultLayout(),
    session: SessionRoute | undefined = undefined,
    registry: RegistrySnapshot = { containers: [], views: [] },
    entries: SessionTabEntries = NO_SESSION_TABS,
): WorkbenchState {
    const center = activeTab(layout, "center");
    const route = center === undefined ? undefined : tabRoute(center, registry, entries, session);
    if (route !== undefined) {
        if (center?.restoreSession === true && center.session === undefined && route.kind === "session") {
            const pane = layout.panes.center;
            const tabs = pane.tabs.map((tab): PaneTab => tab.id !== center.id ? tab : { ...tab, session: {
                kind: "session", agentId: route.agentId, title: route.title,
                ...(route.workspace === undefined ? {} : { folder: route.workspace }), chat: route.chat === true,
            } });
            layout = { ...layout, panes: { ...layout.panes, center: { ...pane, tabs } } };
        }
        return { layout, router: { history: [route], cursor: 0 } };
    }
    if (center !== undefined) return { layout, router: initialRouterState(session) };
    if (session !== undefined) {
        const fresh = nextTabId(layout);
        const tab: PaneTab = { id: fresh.id, container: CORE_CONTAINERS.chat, restoreSession: true, session: {
            kind: "session", agentId: session.agentId, title: session.title,
            ...(session.workspace === undefined ? {} : { folder: session.workspace }), chat: session.chat === true,
        } };
        return {
            layout: {
                ...layout,
                panes: { ...layout.panes, center: { tabs: [...layout.panes.center.tabs, tab], active: tab.id } },
                recentTabs: [tab.id, ...layout.recentTabs.filter((id) => id !== tab.id)].slice(0, MAX_TABS * 2),
                tabSeq: fresh.seq,
            },
            router: initialRouterState(session),
        };
    }
    const router = initialRouterState(session);
    return { layout: openRoute(layout, currentRoute(router), registry), router };
}

// The right pane is hidden beside a full page, except while Arc previews a task there.
export function rightPaneAllowed(state: WorkbenchState): boolean {
    if (!fullPageShown(state)) return true;
    const shown = shownCenterTab(state.layout);
    const arc = shown !== undefined && isArcPageTab(shown);
    return state.layout.preview !== undefined && arc && !libraryShown(state);
}

export function storedWorkbenchSession(state: WorkbenchState): string | undefined {
    const center = activeTab(state.layout, "center");
    return center === undefined || center.restoreSession === true ? serializeSessionRoute(currentRoute(state.router)) : undefined;
}

export function rightPageTab(layout: LayoutState, registry: RegistrySnapshot, path: string, anyQuery: boolean): string | undefined {
    const bare = anyQuery && path === pageFramePath(path);
    for (const tab of layout.panes.rightPane.tabs) {
        if (tab.item !== undefined) continue;
        const route = tabRoute(tab, registry, NO_SESSION_TABS);
        if (route?.kind === "extension" && (route.path === path || (bare && pageFramePath(route.path) === path))) return tab.id;
    }
    return undefined;
}

// The route of the last shown center tab that has one, pages aside.
function routeUnder(layout: LayoutState, registry: RegistrySnapshot, entries: SessionTabEntries): Route | undefined {
    for (const id of layout.recentTabs) {
        const tab = layout.panes.center.tabs.find((candidate) => candidate.id === id);
        if (tab === undefined || isPageTab(tab)) continue;
        const route = tabRoute(tab, registry, entries);
        if (route !== undefined) return route;
    }
    return undefined;
}

// A tab with no route of its own, such as Files, keeps the current one, but never a page's or a closed tab's.
function centerRoute(state: WorkbenchState, layout: LayoutState, tab: PaneTab,
    registry: RegistrySnapshot, entries: SessionTabEntries, closed = false): Route | undefined {
    const own = tabRoute(tab, registry, entries);
    if (own !== undefined || !(closed || fullPageShown(state))) return own;
    return routeUnder(layout, registry, entries) ?? { kind: "home" };
}

// The route-less tab that was shown over `route`, so Back from a page can return to it.
function tabShownOver(layout: LayoutState, route: Route, registry: RegistrySnapshot, entries: SessionTabEntries): PaneTab | undefined {
    const drawn = new Set(resolveLayout(layout, registry).panes.center.tabs.map((tab) => tab.id));
    const latest = latestTab(layout.panes.center.tabs.filter((tab) => drawn.has(tab.id) && !isPageTab(tab)), layout.recentTabs);
    if (latest === undefined || tabRoute(latest, registry, entries) !== undefined) return undefined;
    const under = routeUnder(layout, registry, entries);
    return under !== undefined && sameRoute(under, route) ? latest : undefined;
}

function syncCenter(state: WorkbenchState, layout: LayoutState, registry: RegistrySnapshot, entries: SessionTabEntries,
    change: "navigate" | "replace" = "navigate"): WorkbenchState {
    const before = activeTab(state.layout, "center");
    const after = activeTab(layout, "center");
    if (before?.id === after?.id) return { ...state, layout };
    const closed = before !== undefined && !CONTENT_AREAS.some((area) => layout.panes[area].tabs.some((tab) => tab.id === before.id));
    const route = after === undefined ? INITIAL_ROUTER.history[0] : centerRoute(state, layout, after, registry, entries, closed);
    if (route === undefined || sameRoute(currentRoute(state.router), route)) return { ...state, layout };
    const router = reduceRouter(state.router, change === "replace" ? { type: "replace", route } : { type: "navigate", route });
    return { ...state, layout, router };
}

// The Library is a route shown over the center. It is never a tab: no tab holds, matches or is replaced by it.
export function libraryShown(state: WorkbenchState): boolean {
    return currentRoute(state.router).kind === "library";
}

export function fullPageShown(state: WorkbenchState): boolean {
    return libraryShown(state) || pageShownInCenter(state.layout);
}

// Picking a center tab, even the one already active, takes the center back from the Library.
function leaveLibrary(state: WorkbenchState, registry: RegistrySnapshot, entries: SessionTabEntries): WorkbenchState {
    const active = activeTab(state.layout, "center");
    const route = active === undefined ? INITIAL_ROUTER.history[0] : centerRoute(state, state.layout, active, registry, entries);
    if (route === undefined) return state;
    return { ...state, router: reduceRouter(state.router, { type: "navigate", route }) };
}

// Back to the center tab under the Library, or to the latest one that is not a page, or else New Chat.
function leaveFullPage(state: WorkbenchState, registry: RegistrySnapshot, entries: SessionTabEntries): WorkbenchState {
    const others = state.layout.panes.center.tabs.filter((tab) => !isPageTab(tab));
    const shown = shownCenterTab(state.layout);
    const tab = shown !== undefined && !isPageTab(shown) ? shown : latestTab(others, state.layout.recentTabs);
    if (tab === undefined) {
        return reduceWorkbenchChange(state, { type: "router", action: { type: "navigate", route: { kind: "home" } } }, registry, entries);
    }
    const layout = reduceLayout(state.layout, { type: "activateTab", tab: tab.id }, registry);
    const route = centerRoute(state, layout, tab, registry, entries);
    if (route === undefined || sameRoute(currentRoute(state.router), route)) return { ...state, layout };
    return { ...state, layout, router: reduceRouter(state.router, { type: "navigate", route }) };
}

// The tab a person's action asked to see; undefined for anything the app does on its own.
function tabAskedFor(action: WorkbenchAction, before: WorkbenchState, after: WorkbenchState): string | undefined {
    const added = () => addedTab(before.layout, after.layout)?.tab.id;
    if (action.type === "moveContent") return action.tab;
    if (action.type === "openItem") return added() ?? after.focus?.tab;
    if (action.type === "router") {
        if (action.action.type !== "navigate" || action.action.route.kind === "library") return undefined;
        return added() ?? after.focus?.tab;
    }
    if (action.type !== "layout") return undefined;
    const change = action.action;
    const shown = activeTab(after.layout, "rightPane");
    switch (change.type) {
        case "openTab": return change.background || change.automatic ? undefined : added();
        case "activateTab": return change.automatic ? undefined : change.tab;
        case "activateContainer": return shown?.container === change.container ? shown.id : undefined;
        case "restoreTab": return change.tab.id;
        case "moveTabToPane": return change.tab;
        case "setLocationVisible": return change.location === "rightPane" && change.visible && !change.automatic ? shown?.id : undefined;
        default: return undefined;
    }
}

// What was just asked for in the right pane must be seen, so a full page gives way to it.
function revealRightPane(action: WorkbenchAction, before: WorkbenchState, after: WorkbenchState,
    registry: RegistrySnapshot, entries: SessionTabEntries): WorkbenchState {
    if (!fullPageShown(before) || !fullPageShown(after)) return after;
    const asked = tabAskedFor(action, before, after);
    if (asked === undefined || isPreviewTab(after.layout, asked)
        || !after.layout.panes.rightPane.tabs.some((tab) => tab.id === asked)) return after;
    const left = leaveFullPage(after, registry, entries);
    return { ...left, layout: reduceLayout(left.layout, { type: "activateTab", tab: asked }, registry) };
}

// A page in the center tab moved somewhere inside itself; replace updates the current entry instead.
function visitPage(state: WorkbenchState, action: PageVisit): WorkbenchState {
    if (state.layout.panes.center.active !== action.tab || !isPageServerPath(action.path)) return state;
    const route: ExtensionRoute = { kind: "extension", path: action.path, title: action.title, tab: action.tab };
    const current = currentRoute(state.router);
    const replace = action.replace && current.kind === "extension" && pageFramePath(current.path) === pageFramePath(action.path);
    const router = reduceRouter(state.router, replace || sameRoute(current, route) ? { type: "replace", route } : { type: "navigate", route });
    return { ...state, router };
}

// Every change goes through here, so a temporary room is settled after each one.
export function reduceWorkbench(
    state: WorkbenchState,
    action: WorkbenchAction,
    registry: RegistrySnapshot,
    entries: SessionTabEntries = NO_SESSION_TABS,
): WorkbenchState {
    const changed = reduceWorkbenchChange(state, action, registry, entries);
    const next = revealRightPane(action, state, changed, registry, entries);
    const settled = settleRoom(settlePreview(dropRepeatedPages(next.layout)));
    // The Library covers the center without changing its tab, so it ends the room itself.
    const layout = libraryShown(next) ? withoutRoom(settled) : settled;
    return layout === next.layout ? next : { ...next, layout };
}

function reduceWorkbenchChange(
    state: WorkbenchState,
    action: WorkbenchAction,
    registry: RegistrySnapshot,
    entries: SessionTabEntries,
): WorkbenchState {
    if (action.type === "layout") {
        const change = action.action;
        // The toggle does nothing on a full page, and Close Tab on the Library leaves it without closing a tab.
        if (change.type === "toggleLocation" && change.location === "rightPane" && fullPageShown(state)) return state;
        if (change.type === "closeActiveTab" && change.area !== "rightPane" && libraryShown(state)) return leaveFullPage(state, registry, entries);
        const layout = reduceLayout(state.layout, action.action, registry);
        const focusTab = action.action.type === "activateTab" || action.action.type === "openWithRoom" ? action.action.tab : undefined;
        if (layout === state.layout) {
            if (focusTab === undefined) return state;
            if (libraryShown(state) && state.layout.panes.center.active === focusTab) {
                return { ...leaveLibrary(state, registry, entries), focus: { tab: focusTab } };
            }
            const visible = resolveLayout(layout, registry).panes;
            if (!CONTENT_AREAS.some((area) => visible[area].activeTab?.id === focusTab)) return state;
            return { ...state, focus: { tab: focusTab } };
        }
        // Closing a tab does not take the center back from the Library.
        let next = action.action.type === "closeTab" && libraryShown(state) ? { ...state, layout } : syncCenter(state, layout, registry, entries);
        // The tab was already the center's active one, so syncCenter saw no change to follow.
        if (focusTab !== undefined && libraryShown(next) && layout.panes.center.active === focusTab) next = leaveLibrary(next, registry, entries);
        if (focusTab !== undefined) return { ...next, focus: { tab: focusTab } };
        if (action.action.type === "restoreTab") return { ...next, focus: { tab: action.action.tab.id, ...(action.action.tab.item === undefined ? {} : { item: true as const }) } };
        if (action.action.type === "cycleTab" && layout.recentTabs[0] !== undefined) return { ...next, focus: { tab: layout.recentTabs[0] } };
        return next;
    }
    if (action.type === "pageVisit") return visitPage(state, action);
    if (action.type === "arcVisit") return reduceArcVisit(state, action, registry, entries);
    if (action.type === "router") {
        let router = reduceRouter(state.router, action.action);
        if (currentRoute(router).kind === "library") return router === state.router ? state : { ...state, router };
        // An empty center is Home itself, so leaving the Library for Home must not pick a New Chat in the right pane.
        const centerEmpty = state.layout.panes.center.tabs.length === 0;
        if (libraryShown(state) && centerEmpty && currentRoute(router).kind === "home") return { ...state, router };
        if (action.action.type === "back" || action.action.type === "forward") {
            while (router !== state.router && matchingTab(state.layout, currentRoute(router), registry, entries)?.area === "rightPane") {
                const next = reduceRouter(router, action.action);
                if (next === router) return state;
                router = next;
            }
        }
        const route = currentRoute(router);
        const leaves = routeLeavesProject(route);
        const found = matchingTab(state.layout, route, registry, entries);
        const shown = found?.tab.route;
        // The open tab keeps its own form of the task's id, so the page and the window title agree.
        if (route.kind === "arcTask" && shown?.kind === "arcTask" && shown.taskId !== route.taskId) {
            router = reduceRouter(router, { type: "replace", route: shown });
        }
        const stepping = action.action.type === "back" || action.action.type === "forward";
        const over = stepping && fullPageShown(state) ? tabShownOver(state.layout, route, registry, entries) : undefined;
        if (over !== undefined) {
            const layout = reduceLayout(state.layout, { type: "activateTab", tab: over.id }, registry);
            return { layout, router, focus: { tab: over.id } };
        }
        if (found !== undefined) {
            if (leaves && found.area === "rightPane") {
                let layout = state.layout;
                for (const tab of layout.panes.center.tabs.filter((tab) => !isPageTab(tab))) layout = reduceLayout(layout, { type: "closeTab", tab: tab.id }, withoutProjectCenter(registry));
                layout = reduceLayout(layout, { type: "moveTabToPane", tab: found.tab.id, area: "center" }, withoutProjectCenter(registry));
                layout = reduceLayout(layout, { type: "activateTab", tab: found.tab.id }, withoutProjectCenter(registry));
                if (layout === state.layout) return state;
                return { layout, router, focus: { tab: found.tab.id } };
            }
            // A page opened by name goes to the center, wherever its tab was left. A task stays beside the chat it is with.
            const toCenter = action.action.type === "navigate" && found.area === "rightPane"
                && isPageTab(found.tab) && pageOfTab(found.tab) !== "arcTask";
            const layout = reduceLayout(state.layout, toCenter
                ? { type: "moveTabToPane", tab: found.tab.id, area: "center" }
                : { type: "activateTab", tab: found.tab.id }, registry);
            if (toCenter) return { layout, router, focus: { tab: found.tab.id } };
            if (layout === state.layout && router === state.router && state.focus?.tab === found.tab.id) return state;
            return { layout, router: found.area === "center" ? router : state.router, focus: { tab: found.tab.id } };
        }
        if (stepping && isArcListRoute(route) && activeCenterIsArcList(state.layout, registry, entries)) {
            return { ...placeInActiveCenter(state, route), router };
        }
        const layout = openRoute(state.layout, route, leaves ? withoutProjectCenter(registry) : registry);
        if (layout === state.layout) return state;
        // A project's center sends it to the right pane, so the center keeps its route.
        if (addedTab(state.layout, layout)?.area === "rightPane") return { layout, router: state.router };
        return { layout, router };
    }
    if (action.type === "openItem") {
        if (action.area !== "center" && action.area !== "rightPane") return state;
        if (action.itemType === "pane.tab") {
            const from = CONTENT_AREAS.find((area) => state.layout.panes[area].tabs.some((tab) => tab.id === action.id));
            if (from === undefined) return state;
            let layout = state.layout;
            if (from === action.area) {
                if (action.index === undefined && layout.panes[from].active === action.id
                    && (from !== "rightPane" || layout.locations.rightPane.visible)) return state;
                if (action.index !== undefined) layout = reduceLayout(layout, { type: "moveTab", tab: action.id, index: action.index }, registry);
                layout = reduceLayout(layout, { type: "activateTab", tab: action.id }, registry);
            } else {
                // A preview never trades places with another tab, and a project's full center still takes it.
                const preview = isPreviewTab(layout, action.id);
                const destination = activeTab(layout, action.area);
                const exchange = !preview && action.index === undefined && destination !== undefined
                    && !isPageTab(destination) && !isPageTab(state.layout.panes[from].tabs.find((tab) => tab.id === action.id)!)
                    && (action.area !== "rightPane" || layout.locations.rightPane.visible)
                    && !isPreviewTab(layout, destination.id)
                    && isMovableContent(destination.container) ? destination.id : undefined;
                layout = reduceLayout(layout, { type: "moveTabToPane", tab: action.id, area: action.area, exchange, index: action.index }, preview ? withoutProjectCenter(registry) : registry);
            }
            if (layout === state.layout) return state;
            // A preview moved to the center is a navigation, so Back returns to the page before it.
            const navigates = from === action.area || isPreviewTab(state.layout, action.id);
            return { ...syncCenter(state, layout, registry, entries, navigates ? "navigate" : "replace"), focus: { tab: action.id } };
        }
        const route = itemRoute(action.itemType, action.id);
        if (route === undefined || (route.kind === "settings" && action.area === "rightPane")) return state;
        let found: { area: ContentAreaId; tab: PaneTab } | undefined;
        if (route.kind === "pageServerItem") {
            for (const area of CONTENT_AREAS) {
                const tab = state.layout.panes[area].tabs.find((candidate) => candidate.container === pageKindId(route.path)
                    && (SINGLE_TAB_PAGES.includes(route.path) || (candidate.item?.type === action.itemType && candidate.item.id === action.id)));
                if (tab !== undefined) { found = { area, tab }; break; }
            }
        } else found = matchingTab(state.layout, route, registry, entries);
        let layout: LayoutState;
        if (found !== undefined && route.kind === "pageServerItem" && SINGLE_TAB_PAGES.includes(route.path)
            && (found.tab.item?.type !== action.itemType || found.tab.item.id !== action.id)) {
            // The page's one tab takes the item in place of what it held.
            const pane = state.layout.panes[found.area];
            const tabs = pane.tabs.map((tab): PaneTab => tab.id === found!.tab.id ? { ...tab, item: { type: action.itemType, id: action.id } } : tab);
            state = { ...state, layout: { ...state.layout, panes: { ...state.layout.panes, [found.area]: { ...pane, tabs } } } };
            found = { area: found.area, tab: tabs.find((tab) => tab.id === found!.tab.id)! };
        }
        if (found !== undefined) {
            layout = reduceLayout(state.layout, found.area === action.area
                ? { type: "activateTab", tab: found.tab.id }
                : { type: "moveTabToPane", tab: found.tab.id, area: action.area, index: action.index }, registry);
        } else if (route.kind === "pageServerItem") {
            layout = reduceLayout(state.layout, {
                type: "openTab", area: action.area, container: pageKindId(route.path),
                item: { type: action.itemType, id: action.id },
            }, registry);
        } else layout = openRoute(state.layout, route, registry, action.area);
        if (layout === state.layout) {
            if (found === undefined || found.area !== action.area || activeTab(layout, action.area)?.id !== found.tab.id) return state;
            if (action.index === undefined) return { ...state, focus: { tab: found.tab.id, ...(route.kind === "pageServerItem" ? { item: true as const } : {}) } };
        }
        // A project's full center opens a new tab in the right pane, where the drop index means nothing.
        const opened = found === undefined ? addedTab(state.layout, layout) : undefined;
        const area = opened?.area ?? action.area;
        const placed = found?.tab.id ?? activeTab(layout, area)?.id;
        if (action.index !== undefined && placed !== undefined && area === action.area && (found === undefined || found.area === action.area)) {
            layout = reduceLayout(layout, { type: "moveTab", tab: placed, index: action.index }, registry);
        }
        if (layout === state.layout) return found === undefined ? state : { ...state, focus: { tab: found.tab.id, ...(route.kind === "pageServerItem" ? { item: true as const } : {}) } };
        const next = syncCenter(state, layout, registry, entries,
            found !== undefined && found.area !== action.area ? "replace" : "navigate");
        const active = activeTab(layout, area);
        return active === undefined ? next : { ...next, focus: { tab: active.id, ...(route.kind === "pageServerItem" ? { item: true as const } : {}) } };
    }
    if (action.from === "rightPane") {
        if (state.layout.panes.center.active !== action.expectedCenter || !sameRoute(currentRoute(state.router), action.expectedRoute)) return state;
    }
    const moving = state.layout.panes[action.from].tabs.find((tab) => tab.id === action.tab);
    if (moving === undefined) return state;
    const area = action.from === "center" ? "rightPane" : "center";
    const destination = activeTab(state.layout, area);
    // A preview never trades places with another tab, and a project's full center still takes it.
    const preview = isPreviewTab(state.layout, action.tab);
    const exchange = !preview && destination !== undefined && !isPageTab(destination) && !isPageTab(moving) && (area !== "rightPane" || state.layout.locations.rightPane.visible)
        && !isPreviewTab(state.layout, destination.id)
        && isMovableContent(destination.container) ? destination.id : undefined;
    if (action.from === "center" && action.shown?.tab !== (state.layout.locations.rightPane.visible ? destination?.id : undefined)) return state;
    const layout = reduceLayout(state.layout, { type: "moveTabToPane", tab: action.tab, area, exchange }, preview ? withoutProjectCenter(registry) : registry);
    if (layout === state.layout) return state;
    let next = syncCenter(state, layout, registry, entries, preview ? "navigate" : "replace");
    if (action.from === "rightPane" && action.route !== undefined && activeTab(layout, "center")?.id === action.tab) {
        next = { ...next, router: reduceRouter(state.router, { type: "replace", route: action.route }) };
    }
    return { ...next, focus: { tab: action.tab } };
}
