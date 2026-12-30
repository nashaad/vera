import { centerLimit } from "./center-tabs.ts";
import { countedTabs } from "./content.ts";
import type { CenterTabsPolicy, ContentAreaId, LayoutState, LocationId, PaneItem, RegistrySnapshot, SavedTabSession, SidebarFolds } from "./model.ts";
import { CONTENT_AREAS, LOCATIONS, MAX_TABS } from "./model.ts";
import { SETTINGS_PANE_KIND, type PaneRoute } from "../pages/pane-route.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";

export interface ResolvedView {
    readonly id: string;
    readonly title: string;
    readonly container: string;
    readonly hidden: boolean;
    readonly collapsed: boolean;
}

export interface ResolvedContainer {
    readonly id: string;
    readonly title: string;
    readonly icon: string;
    readonly location: LocationId;
    readonly generated: boolean;
    readonly hidden: boolean;
    // Every view in the container, in order, hidden ones included.
    readonly views: readonly ResolvedView[];
    // The container appears only while it has a visible view and is not hidden itself.
    readonly shown: boolean;
    // Tabs of this kind across both panes, and the limit when one is set.
    readonly tabCount: number;
    readonly maxTabs: number | undefined;
}

// One content tab. Two tabs can show the same container.
export interface ResolvedTab {
    readonly id: string;
    readonly container: ResolvedContainer;
    readonly route?: PaneRoute;
    readonly item?: PaneItem;
    // A session route tab keeps the session it shows until a chat entry exists for it.
    readonly session?: SavedTabSession;
}

export interface ResolvedContentPane {
    readonly tabs: readonly ResolvedTab[];
    readonly activeTab: ResolvedTab | undefined;
}

export interface ResolvedLocation {
    readonly id: LocationId;
    readonly visible: boolean;
    readonly size: number;
    // Containers that appear in the location, in order.
    readonly containers: readonly ResolvedContainer[];
    // The right pane's tabs in strip order; empty elsewhere. Tabs of containers that are not shown are left out.
    readonly tabs: readonly ResolvedTab[];
    readonly activeTab: ResolvedTab | undefined;
    // Every container placed here in order, hidden and empty ones included.
    readonly all: readonly ResolvedContainer[];
    // In the right pane the container of the active tab, and none while the pane has no tabs.
    readonly active: ResolvedContainer | undefined;
}

export interface ResolvedLayout {
    readonly arcGroupCollapsed: boolean;
    readonly sidebarFolds: SidebarFolds;
    readonly locations: Readonly<Record<LocationId, ResolvedLocation>>;
    readonly containers: readonly ResolvedContainer[];
    readonly panes: Readonly<Record<ContentAreaId, ResolvedContentPane>>;
    readonly pageAreas: Readonly<Record<string, ContentAreaId>>;
    // The tabs in each pane that count toward its limit, without a preview.
    readonly paneTotals: Readonly<Record<ContentAreaId, number>>;
    // Every right-pane tab, including tabs whose containers are not shown.
    readonly tabTotal: number;
    // Tab ids, the most recently active first.
    readonly recentTabs: readonly string[];
    // The center's tab policy, when the window sets one, and how many tabs it holds now.
    readonly centerTabs: CenterTabsPolicy | undefined;
    readonly centerLimit: number;
}

interface ContainerDefinition {
    readonly id: string;
    readonly title: string;
    readonly icon: string;
    readonly defaultLocation: LocationId;
    readonly generated: boolean;
    readonly maxTabs: number | undefined;
}

// Orders ids by their place in a saved list; ids the list does not name keep their
// original order after the listed ones.
function ordered<T>(items: readonly T[], idOf: (item: T) => string, saved: readonly string[] | undefined): T[] {
    if (saved === undefined || saved.length === 0) return [...items];
    const rank = new Map<string, number>();
    saved.forEach((id, index) => {
        if (!rank.has(id)) rank.set(id, index);
    });
    const listed = items.filter((item) => rank.has(idOf(item)));
    const rest = items.filter((item) => !rank.has(idOf(item)));
    listed.sort((a, b) => rank.get(idOf(a))! - rank.get(idOf(b))!);
    return [...listed, ...rest];
}

// Saved state wins over defaults. A saved id the registry does not know is skipped
// here and kept in the saved state.
export function resolveLayout(state: LayoutState, registry: RegistrySnapshot): ResolvedLayout {
    const definitions = new Map<string, ContainerDefinition>();
    for (const container of registry.containers) {
        definitions.set(container.id, {
            id: container.id,
            title: container.title,
            icon: container.icon,
            defaultLocation: container.location,
            generated: false,
            maxTabs: container.maxTabs,
        });
    }
    for (const [id, generated] of Object.entries(state.generated)) {
        if (definitions.has(id)) continue;
        definitions.set(id, {
            id,
            title: generated.title,
            icon: generated.icon,
            defaultLocation: "sidebar",
            generated: true,
            maxTabs: undefined,
        });
    }

    const viewsByContainer = new Map<string, typeof registry.views[number][]>();
    for (const view of registry.views) {
        const saved = state.viewContainer[view.id];
        const containerId = saved !== undefined && definitions.has(saved) ? saved : view.container;
        if (!definitions.has(containerId)) continue;
        const list = viewsByContainer.get(containerId) ?? [];
        list.push(view);
        viewsByContainer.set(containerId, list);
    }

    const hiddenContainers = new Set(state.hiddenContainers);
    const tabCounts = new Map<string, number>();
    for (const tab of [...state.panes.center.tabs, ...state.panes.rightPane.tabs]) {
        tabCounts.set(tab.container, (tabCounts.get(tab.container) ?? 0) + 1);
    }
    const hiddenViews = new Set(state.hiddenViews);
    const collapsedViews = new Set(state.collapsedViews);
    const resolved = new Map<string, ResolvedContainer>();
    for (const definition of definitions.values()) {
        const views = ordered(viewsByContainer.get(definition.id) ?? [], (view) => view.id, state.viewOrder[definition.id])
            .map((view): ResolvedView => ({
                id: view.id,
                title: view.title,
                container: definition.id,
                hidden: hiddenViews.has(view.id),
                collapsed: collapsedViews.has(view.id),
            }));
        const hidden = hiddenContainers.has(definition.id);
        const location = state.containerLocation[definition.id] ?? definition.defaultLocation;
        const shown = !hidden && views.some((view) => !view.hidden);
        resolved.set(definition.id, {
            id: definition.id,
            title: definition.title,
            icon: definition.icon,
            location,
            generated: definition.generated,
            hidden,
            views,
            shown,
            tabCount: tabCounts.get(definition.id) ?? 0,
            maxTabs: definition.maxTabs,
        });
    }

    const panes = {} as Record<ContentAreaId, ResolvedContentPane>;
    const paneTotals = {} as Record<ContentAreaId, number>;
    for (const area of CONTENT_AREAS) {
        const saved = state.panes[area];
        const tabs = saved.tabs.flatMap((tab): ResolvedTab[] => {
            const container = resolved.get(tab.container);
            if (container === undefined || !container.shown || container.location !== "rightPane") return [];
            return [{ id: tab.id, container, ...(tab.route === undefined ? {} : { route: tab.route }),
                ...(tab.item === undefined ? {} : { item: tab.item }), ...(tab.session === undefined ? {} : { session: tab.session }) }];
        });
        panes[area] = { tabs, activeTab: tabs.find((tab) => tab.id === saved.active) ?? tabs[0] };
        paneTotals[area] = countedTabs(state, area);
    }

    const locations = {} as Record<LocationId, ResolvedLocation>;
    for (const location of LOCATIONS) {
        const all = ordered(
            [...resolved.values()].filter((container) => container.location === location),
            (container) => container.id,
            state.containerOrder[location],
        );
        const here = all.filter((container) => container.shown);
        const saved = state.locations[location];
        const tabs = location === "rightPane" ? panes.rightPane.tabs : [];
        const activeTab = location === "rightPane" ? panes.rightPane.activeTab : undefined;
        locations[location] = {
            id: location,
            visible: saved.visible,
            size: saved.size,
            containers: here,
            tabs,
            activeTab,
            all,
            active: location === "rightPane" ? activeTab?.container : here.find((container) => container.id === saved.active) ?? here[0],
        };
    }
    return { arcGroupCollapsed: state.arcGroupCollapsed, sidebarFolds: state.sidebarFolds, locations, containers: [...resolved.values()], panes, pageAreas: state.pageAreas, paneTotals, tabTotal: state.panes.rightPane.tabs.length, recentTabs: state.recentTabs,
        centerTabs: registry.centerTabs, centerLimit: centerLimit(registry.centerTabs) };
}

export function recentVisibleTab(layout: ResolvedLayout): { area: ContentAreaId; id: string } | undefined {
    const center = layout.panes.center.activeTab?.id;
    const right = layout.locations.rightPane.visible ? layout.panes.rightPane.activeTab?.id : undefined;
    const id = layout.recentTabs.find((candidate) => candidate === center || candidate === right) ?? center ?? right;
    if (id === undefined) return undefined;
    return { area: id === center ? "center" : "rightPane", id };
}

export function findView(layout: ResolvedLayout, viewId: string): ResolvedView | undefined {
    for (const container of layout.containers) {
        const view = container.views.find((candidate) => candidate.id === viewId);
        if (view !== undefined) return view;
    }
    return undefined;
}

export function findContainer(layout: ResolvedLayout, containerId: string): ResolvedContainer | undefined {
    return layout.containers.find((container) => container.id === containerId);
}

// Whether another tab can open without exceeding its kind's shared limit or the destination pane's limit.
// Callers that unhide the container first pass allowHidden, since `shown` is still false in the current layout.
export function canOpenTab(layout: ResolvedLayout, containerId: string, area: ContentAreaId = "rightPane", options: { readonly allowHidden?: boolean } = {}): boolean {
    const container = findContainer(layout, containerId);
    if (area === "rightPane" && containerId === SETTINGS_PANE_KIND) return false;
    if (container === undefined || (!options.allowHidden && !container.shown) || container.location !== "rightPane") return false;
    const governed = area === "center" && layout.centerTabs !== undefined;
    if (!governed && containerId !== CORE_CONTAINERS.chat && layout.paneTotals[area] >= MAX_TABS) return false;
    return container.maxTabs === undefined || container.tabCount < container.maxTabs;
}
