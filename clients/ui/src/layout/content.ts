import { SETTINGS_PANE_KIND } from "../pages/pane-route.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { centerLimit, leastRecentCenterTab, trimToCenterLimit } from "./center-tabs.ts";
import { isPageTab } from "./full-page.ts";
import { MAX_TABS, type ContentAreaId, type ContentPaneState, type LayoutState, type RegistrySnapshot } from "./model.ts";
import { pageAreaKeyOfTab, setPageArea } from "./page-areas.ts";

export { SETTINGS_PANE_KIND } from "../pages/pane-route.ts";

// Whether a kind can show in the right pane at all: registered, not hidden, placed there and shown by a view.
export function kindIsShown(state: LayoutState, registry: RegistrySnapshot, kind: string): boolean {
    const container = registry.containers.find((entry) => entry.id === kind);
    const generated = state.generated[kind];
    if ((container === undefined && generated === undefined) || state.hiddenContainers.includes(kind)) return false;
    if ((state.containerLocation[kind] ?? container?.location ?? "sidebar") !== "rightPane") return false;
    return registry.views.some((view) => (state.viewContainer[view.id] ?? view.container) === kind && !state.hiddenViews.includes(view.id));
}

// The tabs that count toward the pane's limit. A preview ends when another tab is selected, so it is left
// out, and so are the full pages in the center.
export function countedTabs(state: LayoutState, area: ContentAreaId): number {
    const temporary = state.preview?.kept === true ? undefined : state.preview?.tab;
    return state.panes[area].tabs.filter((tab) => tab.id !== temporary && !(area === "center" && isPageTab(tab))).length;
}

export function canOpenContent(state: LayoutState, registry: RegistrySnapshot, area: ContentAreaId, kind: string): boolean {
    if (area === "rightPane" && kind === SETTINGS_PANE_KIND) return false;
    if (!kindIsShown(state, registry, kind)) return false;
    const container = registry.containers.find((entry) => entry.id === kind);
    // A center with a tab policy never refuses for being full: the open takes a tab's place or goes to the right pane.
    const governed = area === "center" && registry.centerTabs !== undefined;
    if (!governed && kind !== CORE_CONTAINERS.chat && countedTabs(state, area) >= MAX_TABS) return false;
    if (container?.maxTabs === undefined) return true;
    const count = state.panes.center.tabs.filter((tab) => tab.container === kind).length
        + state.panes.rightPane.tabs.filter((tab) => tab.container === kind).length;
    return count < container.maxTabs;
}

function withoutTab(area: ContentAreaId, pane: ContentPaneState, id: string): ContentPaneState {
    const index = pane.tabs.findIndex((tab) => tab.id === id);
    const tabs = pane.tabs.filter((tab) => tab.id !== id);
    if (pane.active !== id) return { ...pane, tabs };
    const open = area === "center" ? tabs.filter((tab) => !isPageTab(tab)) : tabs;
    const active = (open.find((tab) => tabs.indexOf(tab) >= index) ?? open.at(-1))?.id;
    // A center left with hidden pages only empties, so New Chat shows.
    if (active === undefined) return { tabs: [] };
    return { tabs, active };
}

export interface MoveContentOptions {
    readonly exchange?: string;
    readonly index?: number;
}

export function moveContentTab(
    state: LayoutState,
    registry: RegistrySnapshot,
    from: ContentAreaId,
    to: ContentAreaId,
    id: string,
    options: MoveContentOptions = {},
): LayoutState {
    if (from === to) return state;
    const source = state.panes[from];
    const destination = state.panes[to];
    const tab = source.tabs.find((entry) => entry.id === id);
    if (tab === undefined || (!registry.containers.some((entry) => entry.id === tab.container) && state.generated[tab.container] === undefined)) return state;
    if (to === "rightPane" && tab.container === SETTINGS_PANE_KIND) return state;
    let exchange = options.exchange;
    if (exchange === undefined && to === "center" && registry.centerTabs !== undefined && !isPageTab(tab)
        && countedTabs(state, "center") >= centerLimit(registry.centerTabs)) {
        // A full center swaps its least recently used tab into the pane the tab came from; a project's center takes nothing more.
        if (registry.centerTabs.inProject) return state;
        exchange = leastRecentCenterTab(state, (entry) => from !== "rightPane" || entry.container !== SETTINGS_PANE_KIND)?.id;
    }
    const displaced = exchange === undefined ? undefined : destination.tabs.find((entry) => entry.id === exchange);
    if (exchange !== undefined && displaced === undefined) return state;
    if (displaced !== undefined && (from === "rightPane" && displaced.container === SETTINGS_PANE_KIND)) return state;
    if (displaced !== undefined && !registry.containers.some((entry) => entry.id === displaced.container)
        && state.generated[displaced.container] === undefined) return state;
    if (displaced === undefined && tab.container !== CORE_CONTAINERS.chat && countedTabs(state, to) >= MAX_TABS
        && !(to === "center" && registry.centerTabs !== undefined)) return state;

    let nextSource: ContentPaneState;
    let nextDestination: ContentPaneState;
    if (displaced !== undefined) {
        nextSource = { tabs: source.tabs.map((entry) => entry.id === id ? displaced : entry), active: displaced.id };
        nextDestination = { tabs: destination.tabs.map((entry) => entry.id === displaced.id ? tab : entry), active: tab.id };
    } else {
        nextSource = withoutTab(from, source, id);
        const tabs = [...destination.tabs];
        const index = options.index === undefined ? tabs.length : Math.max(0, Math.min(tabs.length, Math.floor(options.index)));
        tabs.splice(index, 0, tab);
        nextDestination = { tabs, active: tab.id };
    }
    const locations = to === "rightPane"
        ? { ...state.locations, rightPane: { ...state.locations.rightPane, visible: true } }
        : state.locations;
    const displacedAreas = displaced === undefined ? state.pageAreas : setPageArea(state.pageAreas, pageAreaKeyOfTab(displaced), from);
    const pageAreas = setPageArea(displacedAreas, pageAreaKeyOfTab(tab), to);
    const moved: LayoutState = {
        ...state,
        locations,
        pageAreas,
        panes: { ...state.panes, [from]: nextSource, [to]: nextDestination },
        recentTabs: [tab.id, ...state.recentTabs.filter((entry) => entry !== tab.id)].slice(0, MAX_TABS * 2),
    };
    return to === "center" ? trimToCenterLimit(moved, registry, tab.id) : moved;
}
