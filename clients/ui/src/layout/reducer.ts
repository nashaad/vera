import {
    clampSize,
    CONTENT_AREAS,
    type ContentAreaId,
    defaultLayout,
    type LayoutState,
    type LocationId,
    LOCATIONS,
    type PaneItem,
    type PaneTab,
    type RegistrySnapshot,
    type SidebarFolds,
} from "./model.ts";
import { findContainer, findView, recentVisibleTab, resolveLayout, type ResolvedLayout } from "./resolve.ts";
import { centerPlacement, trimToCenterLimit, type Placement } from "./center-tabs.ts";
import { isPageTab, isResolvedPageTab, pageShownInCenter } from "./full-page.ts";
import type { PaneRoute } from "../pages/pane-route.ts";
import { canOpenContent, moveContentTab } from "./content.ts";
import { openWithRoom } from "./room.ts";
import { endPreview, previewTask } from "./preview.ts";
import { dropTabs, markActive, nextTabId } from "./tabs.ts";
import { pageAreaKey } from "./page-areas.ts";
import { CORE_CONTAINERS, CORE_VIEWS } from "../registry/core.ts";

const MAX_SIDEBAR_FOLDS = 200;

export type ViewDestination =
    | { readonly container: string; readonly index?: number }
    // A location makes a new container there that holds only this view.
    | { readonly location: LocationId; readonly index?: number };

export type LayoutAction =
    | { readonly type: "toggleLocation"; readonly location: LocationId }
    // `automatic` marks a change the app makes on its own, which never takes the person off a full page.
    | { readonly type: "setLocationVisible"; readonly location: LocationId; readonly visible: boolean; readonly automatic?: true }
    | { readonly type: "resizeLocation"; readonly location: LocationId; readonly size: number }
    // In the right pane, activates the most recently active tab of the container, or opens one when it has none.
    | { readonly type: "activateContainer"; readonly container: string }
    // Always opens a new tab, even when the container already has one. `tab` names it when the caller must know the id.
    // `background` adds the tab behind the shown one and leaves a hidden pane hidden; a pane showing no tab shows it.
    | { readonly type: "openTab"; readonly container: string; readonly tab?: string; readonly background?: boolean; readonly area?: ContentAreaId; readonly pagePath?: string;
        readonly route?: PaneRoute; readonly item?: PaneItem; readonly automatic?: true }
    // Shows a center tab with the right pane closed; see room.ts. `tab` is opened in the center when it is new.
    | { readonly type: "openWithRoom"; readonly container: string; readonly tab: string; readonly pagePath?: string }
    // Shows a task in a temporary right-pane tab; see preview.ts. `endPreview` puts the right pane back as it was.
    | { readonly type: "previewTask"; readonly taskId: string }
    | { readonly type: "endPreview" }
    | { readonly type: "activateTab"; readonly tab: string; readonly automatic?: true }
    | { readonly type: "cycleTab"; readonly direction: -1 | 1; readonly area?: ContentAreaId }
    | { readonly type: "restoreTab"; readonly area: ContentAreaId; readonly tab: PaneTab; readonly index: number }
    | { readonly type: "closeTab"; readonly tab: string; readonly automatic?: true }
    // Closes the area's shown tab, or the most recently active visible tab when no area is named.
    | { readonly type: "closeActiveTab"; readonly area?: ContentAreaId }
    // `index` counts the pane's other shown tabs.
    | { readonly type: "moveTab"; readonly tab: string; readonly index: number }
    | { readonly type: "moveTabToPane"; readonly tab: string; readonly area: ContentAreaId; readonly exchange?: string; readonly index?: number }
    | { readonly type: "moveView"; readonly view: string; readonly to: ViewDestination }
    | {
        readonly type: "moveContainer";
        readonly container: string;
        readonly location: LocationId;
        readonly index?: number;
    }
    | { readonly type: "setViewHidden"; readonly view: string; readonly hidden: boolean }
    | { readonly type: "setContainerHidden"; readonly container: string; readonly hidden: boolean }
    | { readonly type: "setViewCollapsed"; readonly view: string; readonly collapsed: boolean }
    | { readonly type: "toggleArcGroup" }
    | { readonly type: "setArcGroupCollapsed"; readonly collapsed: boolean }
    | { readonly type: "seedExpandedProjects"; readonly projects: readonly string[] }
    | { readonly type: "toggleProjectFold"; readonly project: string }
    | { readonly type: "toggleSectionFold"; readonly section: string }
    | { readonly type: "setSectionClosed"; readonly section: string; readonly closed: boolean }
    | { readonly type: "setProjectsCollapsed"; readonly collapsed: boolean }
    | { readonly type: "resetView"; readonly view: string }
    | { readonly type: "resetContainer"; readonly container: string }
    | { readonly type: "resetLayout" };

// Pure: the registry snapshot is an argument so ids it does not know are left alone.
// A no-op returns the same state object, so callers can skip saving.
export function reduceLayout(
    state: LayoutState,
    action: LayoutAction,
    registry: RegistrySnapshot,
): LayoutState {
    switch (action.type) {
        case "toggleLocation":
            return withLocation(state, action.location, { visible: !state.locations[action.location].visible });
        case "setLocationVisible":
            return withLocation(state, action.location, { visible: action.visible });
        case "resizeLocation":
            return withLocation(state, action.location, { size: clampSize(action.location, action.size) });
        case "activateContainer":
            return reveal(state, resolveLayout(state, registry), action.container, registry);
        case "openTab":
            return openTab(state, registry, action.container, action.tab, action.background === true, action.area ?? "rightPane", {
                ...(action.pagePath === undefined ? {} : { pagePath: action.pagePath }),
                ...(action.route === undefined ? {} : { route: action.route }),
                ...(action.item === undefined ? {} : { item: action.item }),
            });
        case "openWithRoom":
            return openWithRoom(state, registry, action, reduceLayout);
        case "previewTask":
            return previewTask(state, registry, action.taskId);
        case "endPreview":
            return endPreview(state);
        case "activateTab":
            return activateTab(state, registry, action.tab);
        case "cycleTab": {
            if (action.area === "rightPane" && !state.locations.rightPane.visible) return state;
            const layout = resolveLayout(state, registry);
            // A full page hides the right pane, so a key that names no pane means the center.
            const area = action.area ?? (pageShownInCenter(state) ? "center" : recentVisibleTab(layout)?.area);
            if (area === undefined) return state;
            const pane = layout.panes[area];
            const tabs = area === "center" ? pane.tabs.filter((tab) => !isResolvedPageTab(tab)) : pane.tabs;
            const at = tabs.findIndex((tab) => tab.id === pane.activeTab?.id);
            // From a full page, which is not among them, the keys enter the strip at either end.
            const from = at === -1 && action.direction === -1 ? 0 : at;
            const tab = tabs[(from + action.direction + tabs.length) % tabs.length];
            return tab === undefined || tab.id === pane.activeTab?.id ? state : activateTab(state, registry, tab.id);
        }
        case "restoreTab": {
            const item = action.tab.item;
            if (item !== undefined && CONTENT_AREAS.some((area) => state.panes[area].tabs.some((tab) =>
                tab.container === action.tab.container && tab.item?.type === item.type && tab.item.id === item.id))) return state;
            const opened = openTab(state, registry, action.tab.container, action.tab.id, false, action.area, action.tab);
            if (opened === state) return state;
            // A project's full center sends the tab to the right pane, where it keeps its saved content but not its index.
            const landed = CONTENT_AREAS.find((area) => opened.panes[area].tabs.some((tab) => tab.id === action.tab.id)) ?? action.area;
            const pane = opened.panes[landed];
            const tabs = pane.tabs.filter((tab) => tab.id !== action.tab.id);
            tabs.splice(landed === action.area ? Math.max(0, Math.min(tabs.length, action.index)) : tabs.length, 0, action.tab);
            return { ...opened, panes: { ...opened.panes, [landed]: { ...pane, tabs } } };
        }
        case "closeTab":
            return closeTab(state, registry, action.tab);
        case "closeActiveTab": {
            if (action.area === "rightPane" && !state.locations.rightPane.visible) return state;
            const layout = resolveLayout(state, registry);
            const area = action.area ?? (pageShownInCenter(state) ? "center" : undefined);
            const active = area === undefined ? recentVisibleTab(layout)?.id : layout.panes[area].activeTab?.id;
            return active === undefined ? state : closeTab(state, registry, active);
        }
        case "moveTab":
            return moveTab(state, registry, action.tab, action.index);
        case "moveTabToPane": {
            const from = CONTENT_AREAS.find((area) => state.panes[area].tabs.some((tab) => tab.id === action.tab));
            return from === undefined ? state : moveContentTab(state, registry, from, action.area, action.tab, {
                exchange: action.exchange, index: action.index,
            });
        }
        case "moveView":
            return moveView(state, registry, action.view, action.to);
        case "moveContainer":
            return moveContainer(state, registry, action.container, action.location, action.index);
        case "setViewHidden":
            return setViewHidden(state, registry, action.view, action.hidden);
        case "setContainerHidden":
            return setContainerHidden(state, registry, action.container, action.hidden);
        case "setViewCollapsed":
            return withList(state, "collapsedViews", action.view, action.collapsed);
        case "toggleArcGroup":
            return { ...state, arcGroupCollapsed: !state.arcGroupCollapsed };
        case "setArcGroupCollapsed":
            return state.arcGroupCollapsed === action.collapsed ? state : { ...state, arcGroupCollapsed: action.collapsed };
        case "seedExpandedProjects":
            return state.sidebarFolds.expandedProjects === undefined
                ? withSidebarFolds(state, { expandedProjects: action.projects })
                : state;
        case "toggleProjectFold":
            return withSidebarFolds(state, { expandedProjects: toggled(state.sidebarFolds.expandedProjects ?? [], action.project) });
        case "toggleSectionFold":
            return withSidebarFolds(state, { closedSections: toggled(state.sidebarFolds.closedSections, action.section) });
        case "setSectionClosed":
            return state.sidebarFolds.closedSections.includes(action.section) === action.closed
                ? state
                : withSidebarFolds(state, { closedSections: toggled(state.sidebarFolds.closedSections, action.section) });
        case "setProjectsCollapsed":
            return state.sidebarFolds.projectsCollapsed === action.collapsed
                ? state
                : withSidebarFolds(state, { projectsCollapsed: action.collapsed });
        case "resetView":
            return resetView(state, registry, action.view);
        case "resetContainer":
            return resetContainer(state, registry, action.container);
        case "resetLayout":
            return {
                ...defaultLayout(),
                sidebarFolds: state.sidebarFolds,
                panes: { center: state.panes.center, rightPane: { tabs: [] } },
                recentTabs: state.recentTabs.filter((tab) => state.panes.center.tabs.some((candidate) => candidate.id === tab)),
                tabSeq: state.tabSeq,
            };
    }
}

function withLocation(
    state: LayoutState,
    location: LocationId,
    change: Partial<LayoutState["locations"][LocationId]>,
): LayoutState {
    const current = state.locations[location];
    const next = { ...current, ...change };
    if (next.visible === current.visible && next.size === current.size && next.active === current.active) {
        return state;
    }
    return { ...state, locations: { ...state.locations, [location]: next } };
}

function withSidebarFolds(state: LayoutState, change: Partial<SidebarFolds>): LayoutState {
    return { ...state, sidebarFolds: { ...state.sidebarFolds, ...change } };
}

// Adds or removes the id. The oldest ids fall off, so folds of long-gone rows do not pile up.
function toggled(list: readonly string[], id: string): readonly string[] {
    if (list.includes(id)) return list.filter((entry) => entry !== id);
    return [...list, id].slice(-MAX_SIDEBAR_FOLDS);
}

function withList(
    state: LayoutState,
    key: "hiddenContainers" | "hiddenViews" | "collapsedViews",
    id: string,
    present: boolean,
): LayoutState {
    const list = state[key];
    if (list.includes(id) === present) return state;
    return { ...state, [key]: present ? [...list, id] : list.filter((entry) => entry !== id) };
}

// Makes the container's location visible and the container its active one. In the right pane that
// is its most recently active tab, or a new tab when it has none.
function reveal(state: LayoutState, layout: ResolvedLayout, containerId: string, registry: RegistrySnapshot): LayoutState {
    const container = findContainer(layout, containerId);
    if (container === undefined || !container.shown) return state;
    if (container.location !== "rightPane") {
        return withLocation(state, container.location, { visible: true, active: container.id });
    }
    const shown = new Set(layout.locations.rightPane.tabs.filter((tab) => tab.container.id === containerId).map((tab) => tab.id));
    const latest = state.recentTabs.find((id) => shown.has(id)) ?? [...shown][0];
    if (latest !== undefined) return markActive(state, "rightPane", latest);
    return openTab(state, registry, containerId, undefined, false, "rightPane");
}

// Hidden pages alone never fill the center: closing its last other tab empties it, so New Chat shows.
function closeTab(state: LayoutState, registry: RegistrySnapshot, id: string): LayoutState {
    // A tab whose pane is turned off stays saved, and is never the one a close moves on to.
    const drawn = resolveLayout(state, registry).panes;
    const canShow = new Set(CONTENT_AREAS.flatMap((area) => drawn[area].tabs.map((tab) => tab.id)));
    const next = dropTabs(state, (tab) => tab.id === id, (tab) => canShow.has(tab.id));
    const { tabs, active } = next.panes.center;
    if (next === state || active !== undefined || tabs.some((tab) => !isPageTab(tab) && canShow.has(tab.id))) return next;
    return dropTabs(next, (tab) => tabs.includes(tab) && isPageTab(tab));
}

function openTab(
    state: LayoutState,
    registry: RegistrySnapshot,
    containerId: string,
    requested: string | undefined,
    background: boolean,
    requestedArea: ContentAreaId,
    content: Pick<PaneTab, "pagePath" | "route" | "item"> = {},
): LayoutState {
    const { pagePath, route, item } = content;
    const opening = { container: containerId, ...(route === undefined ? {} : { route }), ...(item === undefined ? {} : { item }) };
    const placement: Placement = requestedArea === "center" ? centerPlacement(state, registry, opening) : { area: requestedArea };
    const area = placement.area;
    if (!canOpenContent(state, registry, area, containerId)) return state;
    if (requested !== undefined && CONTENT_AREAS.some((entry) => state.panes[entry].tabs.some((tab) => tab.id === requested))) return state;
    const fresh = nextTabId(state);
    const page = containerId === "page.generic" ? pageAreaKey(pagePath) : undefined;
    const tab: PaneTab = { id: requested ?? fresh.id, ...opening, ...(page === undefined ? {} : { pagePath: page }) };
    // The tab that gives way is dropped like a closed one, and the new tab sits where it was.
    const slot = placement.displace === undefined ? -1 : state.panes[area].tabs.findIndex((entry) => entry.id === placement.displace);
    const base = placement.displace === undefined ? state : dropTabs(state, (entry) => entry.id === placement.displace);
    const pane = base.panes[area];
    const tabs = [...pane.tabs];
    tabs.splice(slot === -1 ? tabs.length : slot, 0, tab);
    const added: LayoutState = {
        ...base,
        panes: { ...base.panes, [area]: { ...pane, tabs } },
        tabSeq: requested === undefined ? fresh.seq : base.tabSeq,
    };
    const showsNothing = (area === "center" || base.locations.rightPane.visible) && pane.active === undefined;
    const opened = background && !showsNothing ? added : markActive(added, area, tab.id);
    return area === "center" ? trimToCenterLimit(opened, registry, tab.id) : opened;
}

function activateTab(state: LayoutState, registry: RegistrySnapshot, tabId: string): LayoutState {
    const area = CONTENT_AREAS.find((entry) => state.panes[entry].tabs.some((tab) => tab.id === tabId));
    if (area === undefined) return state;
    const tab = state.panes[area].tabs.find((entry) => entry.id === tabId)!;
    const container = findContainer(resolveLayout(state, registry), tab.container);
    return container?.shown && container.location === "rightPane" ? markActive(state, area, tabId) : state;
}

function moveTab(state: LayoutState, registry: RegistrySnapshot, tabId: string, index: number): LayoutState {
    const area = CONTENT_AREAS.find((entry) => state.panes[entry].tabs.some((tab) => tab.id === tabId));
    if (area === undefined) return state;
    const pane = state.panes[area];
    const layout = resolveLayout(state, registry);
    const others = pane.tabs.filter((tab) => tab.id !== tabId);
    const shown = others.filter((tab) => {
        const container = findContainer(layout, tab.container);
        return container?.shown && container.location === "rightPane";
    });
    const order = insertAt(others.map((tab) => tab.id), shown.map((tab) => tab.id), tabId, index);
    const byId = new Map(pane.tabs.map((tab) => [tab.id, tab]));
    const tabs = order.map((id) => byId.get(id)!);
    return tabs.every((tab, at) => tab === pane.tabs[at]) ? state : { ...state, panes: { ...state.panes, [area]: { ...pane, tabs } } };
}

function without(list: readonly string[], id: string): readonly string[] {
    return list.includes(id) ? list.filter((entry) => entry !== id) : list;
}

// Puts `id` into `full` (the current order, hidden entries included, `id` excluded) before
// the entry at `index` of `shown`, or last when the index is absent or past the end.
function insertAt(full: readonly string[], shown: readonly string[], id: string, index: number | undefined): string[] {
    const anchor = index === undefined ? undefined : shown[index];
    const at = anchor === undefined ? -1 : full.indexOf(anchor);
    const next = [...full];
    if (at === -1) next.push(id);
    else next.splice(at, 0, id);
    return next;
}

// An order list written from the current layout. Ids it named that are not registered stay at the end.
function writeOrder(previous: readonly string[] | undefined, current: readonly string[]): readonly string[] {
    const known = new Set(current);
    return [...current, ...(previous ?? []).filter((id) => !known.has(id))];
}

function dropFromViewOrders(
    orders: LayoutState["viewOrder"],
    view: string,
    keep?: string,
): LayoutState["viewOrder"] {
    const next: Record<string, readonly string[]> = {};
    for (const [container, list] of Object.entries(orders)) {
        next[container] = container === keep ? list : without(list, view);
    }
    return next;
}

function dropFromContainerOrders(
    orders: LayoutState["containerOrder"],
    container: string,
    keep?: LocationId,
): LayoutState["containerOrder"] {
    const next = {} as Record<LocationId, readonly string[]>;
    for (const location of LOCATIONS) {
        next[location] = location === keep ? orders[location] : without(orders[location], container);
    }
    return next;
}

function freshContainerId(state: LayoutState, view: string): string {
    let n = 1;
    while (`generated.${view}.${n}` in state.generated) n += 1;
    return `generated.${view}.${n}`;
}

function moveView(
    state: LayoutState,
    registry: RegistrySnapshot,
    viewId: string,
    to: ViewDestination,
): LayoutState {
    const layout = resolveLayout(state, registry);
    const view = findView(layout, viewId);
    const registered = registry.views.find((candidate) => candidate.id === viewId);
    const from = view === undefined ? undefined : findContainer(layout, view.container);
    if (view === undefined || registered === undefined || from === undefined) return state;
    if (viewId === CORE_VIEWS.chat) {
        const destination = "container" in to ? findContainer(layout, to.container)?.location : to.location;
        if (destination !== "rightPane") return state;
    }

    let next = state;
    let targetId: string;
    let index: number | undefined;
    if ("container" in to) {
        const target = findContainer(layout, to.container);
        if (target === undefined) return state;
        targetId = target.id;
        index = to.index;
    } else {
        if (from.generated && from.views.length === 1 && from.location === to.location) {
            return reveal(state, layout, from.id, registry);
        }
        targetId = freshContainerId(state, viewId);
        next = {
            ...next,
            generated: { ...next.generated, [targetId]: { title: view.title, icon: from.icon } },
            containerLocation: { ...next.containerLocation, [targetId]: to.location },
            containerOrder: {
                ...next.containerOrder,
                [to.location]: writeOrder(
                    next.containerOrder[to.location],
                    insertAt(
                        layout.locations[to.location].all.map((c) => c.id),
                        layout.locations[to.location].containers.map((c) => c.id),
                        targetId,
                        to.index,
                    ),
                ),
            },
        };
        index = 0;
    }

    const target = findContainer(layout, targetId);
    const members = (target?.views ?? []).filter((member) => member.id !== viewId);
    const order = insertAt(
        members.map((member) => member.id),
        members.filter((member) => !member.hidden).map((member) => member.id),
        viewId,
        index,
    );
    const viewContainer = { ...next.viewContainer };
    if (targetId === registered.container) delete viewContainer[viewId];
    else viewContainer[viewId] = targetId;
    next = {
        ...next,
        viewContainer,
        viewOrder: {
            ...dropFromViewOrders(next.viewOrder, viewId, targetId),
            [targetId]: writeOrder(next.viewOrder[targetId]?.filter((id) => id !== viewId), order),
        },
        hiddenViews: without(next.hiddenViews, viewId),
    };
    next = pruneGenerated(next);
    return reveal(next, resolveLayout(next, registry), targetId, registry);
}

function moveContainer(
    state: LayoutState,
    registry: RegistrySnapshot,
    containerId: string,
    location: LocationId,
    index: number | undefined,
): LayoutState {
    if (containerId === CORE_CONTAINERS.chat && location !== "rightPane") return state;
    const layout = resolveLayout(state, registry);
    const container = findContainer(layout, containerId);
    if (container === undefined) return state;
    const registered = registry.containers.find((candidate) => candidate.id === containerId);

    const siblings = layout.locations[location].containers.filter((sibling) => sibling.id !== containerId);
    const full = layout.locations[location].all.filter((sibling) => sibling.id !== containerId);
    const order = insertAt(full.map((sibling) => sibling.id), siblings.map((sibling) => sibling.id), containerId, index);
    const containerLocation = { ...state.containerLocation };
    if (registered !== undefined && registered.location === location) delete containerLocation[containerId];
    else containerLocation[containerId] = location;
    let next: LayoutState = {
        ...state,
        containerLocation,
        containerOrder: {
            ...dropFromContainerOrders(state.containerOrder, containerId, location),
            [location]: writeOrder(state.containerOrder[location].filter((id) => id !== containerId), order),
        },
    };
    const previous = next.locations[container.location];
    if (container.location !== location && previous.active === containerId) {
        next = withLocation(next, container.location, { active: undefined });
    }
    // A container that leaves the right pane has no tabs there.
    if (location !== "rightPane") next = dropTabs(next, (tab) => tab.container === containerId);
    return reveal(next, resolveLayout(next, registry), containerId, registry);
}

function setViewHidden(state: LayoutState, registry: RegistrySnapshot, viewId: string, hidden: boolean): LayoutState {
    const next = withList(state, "hiddenViews", viewId, hidden);
    if (hidden || next === state) return next;
    const view = findView(resolveLayout(state, registry), viewId);
    if (view === undefined) return next;
    const shown = withList(next, "hiddenContainers", view.container, false);
    return reveal(shown, resolveLayout(shown, registry), view.container, registry);
}

function setContainerHidden(
    state: LayoutState,
    registry: RegistrySnapshot,
    containerId: string,
    hidden: boolean,
): LayoutState {
    if (containerId === CORE_CONTAINERS.chat && hidden) return state;
    let next = withList(state, "hiddenContainers", containerId, hidden);
    if (hidden) return dropTabs(next, (tab) => tab.container === containerId);
    const container = findContainer(resolveLayout(state, registry), containerId);
    if (container === undefined) return next;
    // A container whose views are all hidden would show nothing, so showing it shows them.
    if (container.views.length > 0 && container.views.every((view) => view.hidden)) {
        const ids = new Set(container.views.map((view) => view.id));
        next = { ...next, hiddenViews: next.hiddenViews.filter((id) => !ids.has(id)) };
    }
    return reveal(next, resolveLayout(next, registry), containerId, registry);
}

function resetView(state: LayoutState, registry: RegistrySnapshot, viewId: string): LayoutState {
    const registered = registry.views.find((candidate) => candidate.id === viewId);
    if (registered === undefined) return state;
    const viewContainer = { ...state.viewContainer };
    delete viewContainer[viewId];
    const next = pruneGenerated({
        ...state,
        viewContainer,
        viewOrder: dropFromViewOrders(state.viewOrder, viewId),
    });
    const view = findView(resolveLayout(state, registry), viewId);
    if (view === undefined || view.hidden) return next;
    const home = registry.containers.find((candidate) => candidate.id === registered.container);
    if (home !== undefined && next.containerLocation[home.id] !== undefined && next.containerLocation[home.id] !== home.location) {
        return resetContainer(next, registry, home.id);
    }
    return reveal(next, resolveLayout(next, registry), registered.container, registry);
}

function resetContainer(state: LayoutState, registry: RegistrySnapshot, containerId: string): LayoutState {
    const container = findContainer(resolveLayout(state, registry), containerId);
    if (container === undefined) return state;
    if (container.generated) {
        return container.views.reduce((next, view) => resetView(next, registry, view.id), state);
    }
    const containerLocation = { ...state.containerLocation };
    delete containerLocation[containerId];
    const registered = registry.containers.find((candidate) => candidate.id === containerId);
    const reset = {
        ...state,
        containerLocation,
        containerOrder: dropFromContainerOrders(state.containerOrder, containerId),
    };
    const next = registered?.location === "rightPane" ? reset : dropTabs(reset, (tab) => tab.container === containerId);
    return reveal(next, resolveLayout(next, registry), containerId, registry);
}

// A generated container lives only while some saved view points at it.
function pruneGenerated(state: LayoutState): LayoutState {
    const used = new Set(Object.values(state.viewContainer));
    const stale = Object.keys(state.generated).filter((id) => !used.has(id));
    if (stale.length === 0) return state;
    const gone = new Set(stale);
    const generated = { ...state.generated };
    const containerLocation = { ...state.containerLocation };
    const viewOrder = { ...state.viewOrder };
    const locations = { ...state.locations };
    for (const id of stale) {
        delete generated[id];
        delete containerLocation[id];
        delete viewOrder[id];
    }
    for (const location of LOCATIONS) {
        if (location !== "rightPane" && locations[location].active !== undefined && gone.has(locations[location].active)) {
            locations[location] = { ...locations[location], active: undefined };
        }
    }
    return dropTabs({
        ...state,
        generated,
        containerLocation,
        viewOrder,
        locations,
        containerOrder: {
            sidebar: state.containerOrder.sidebar.filter((id) => !gone.has(id)),
            rightPane: state.containerOrder.rightPane.filter((id) => !gone.has(id)),
            panel: state.containerOrder.panel.filter((id) => !gone.has(id)),
        },
        hiddenContainers: state.hiddenContainers.filter((id) => !gone.has(id)),
    }, (tab) => gone.has(tab.container));
}
