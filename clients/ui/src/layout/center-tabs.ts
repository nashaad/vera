import { SETTINGS_PANE_KIND } from "../pages/pane-route.ts";
import { parseCenterTabsConfig, type CenterTabsConfig } from "./center-config.ts";
import { CONTENT_AREAS, MAX_TABS, type CenterTabsPolicy, type ContentAreaId, type LayoutState, type PaneTab, type RegistrySnapshot } from "./model.ts";
import { isPageTab, pageOfTab, shownCenterTab, type PageTabShape } from "./full-page.ts";
import { dropTabs } from "./tabs.ts";

export const DEFAULT_CENTER_TABS: CenterTabsPolicy = {
    ...parseCenterTabsConfig(undefined),
    inProject: false,
};

export interface Placement {
    readonly area: ContentAreaId;
    // A center tab the open takes the place of.
    readonly displace?: string;
}

// The same registry with the center under its normal limit, for opens that must land in the center.
export function withoutProjectCenter(registry: RegistrySnapshot): RegistrySnapshot {
    if (registry.centerTabs === undefined) return registry;
    return { ...registry, centerTabs: { ...registry.centerTabs, inProject: false } };
}

export function centerTabsPolicy(config: CenterTabsConfig, inProject: boolean): CenterTabsPolicy {
    return { max: config.max, projectMax: config.projectMax, inProject };
}

export function centerLimit(policy: CenterTabsPolicy | undefined): number {
    if (policy === undefined) return MAX_TABS;
    return policy.inProject ? policy.projectMax : policy.max;
}

// The tab a full center gives up: the least recently active one that is not shown. A tab that is not in
// `recentTabs` is older than any that is, and the earlier of two such tabs goes first. Only a center
// holding the shown tab alone offers that tab.
export function leastRecentCenterTab(state: LayoutState, accept: (tab: PaneTab) => boolean = () => true): PaneTab | undefined {
    const tabs = state.panes.center.tabs.filter((tab) => !isPageTab(tab));
    const shown = shownCenterTab(state)?.id;
    const rank = (tab: PaneTab): number => {
        const at = state.recentTabs.indexOf(tab.id);
        return at === -1 ? Number.POSITIVE_INFINITY : at;
    };
    let chosen: PaneTab | undefined;
    for (const tab of tabs) {
        if (tab.id === shown || !accept(tab)) continue;
        if (chosen === undefined || rank(tab) > rank(chosen)) chosen = tab;
    }
    return chosen ?? tabs.find((tab) => tab.id === shown && accept(tab));
}

// Where an open aimed at the center lands. A full page always lands there and displaces nothing. Below the
// limit it stays; at the limit a project sends it to the right pane and anywhere else it takes the place of
// the least recently used tab. A kind that cannot sit in the right pane (Settings) takes a center tab's
// place in a project too.
export function centerPlacement(state: LayoutState, registry: RegistrySnapshot, opening: PageTabShape): Placement {
    const policy = registry.centerTabs;
    const tabs = state.panes.center.tabs.filter((tab) => !isPageTab(tab));
    if (policy === undefined || isPageTab(opening) || tabs.length < centerLimit(policy)) return { area: "center" };
    if (policy.inProject && opening.container !== SETTINGS_PANE_KIND) return { area: "rightPane" };
    const displace = leastRecentCenterTab(state);
    return displace === undefined ? { area: "center" } : { area: "center", displace: displace.id };
}

// A center with more tabs than `limit` keeps the shown tab, `keep` and the most recent others, in their order.
export function trimCenterTabs(state: LayoutState, limit: number, keep?: string): LayoutState {
    const tabs = state.panes.center.tabs.filter((tab) => !isPageTab(tab));
    if (tabs.length <= limit) return state;
    const shown = shownCenterTab(state)?.id;
    const rank = (tab: PaneTab): number => {
        if (tab.id === keep) return -2;
        if (tab.id === shown) return -1;
        const at = state.recentTabs.indexOf(tab.id);
        return at === -1 ? Number.POSITIVE_INFINITY : at;
    };
    const kept = new Set([...tabs]
        .map((tab, order) => ({ tab, order }))
        .sort((a, b) => rank(a.tab) - rank(b.tab) || a.order - b.order)
        .slice(0, limit)
        .map((entry) => entry.tab.id));
    const doomed = new Set(tabs.filter((tab) => !kept.has(tab.id)).map((tab) => tab.id));
    return dropTabs(state, (tab) => doomed.has(tab.id));
}

// The center holds one tab for each page: the shown one, or else the latest.
export function dropRepeatedPages(state: LayoutState): LayoutState {
    const kept = new Map<string, string>();
    const shown = shownCenterTab(state);
    const latestFirst = [shown?.id, ...state.recentTabs, ...state.panes.center.tabs.map((tab) => tab.id).reverse()];
    for (const id of latestFirst) {
        const tab = state.panes.center.tabs.find((candidate) => candidate.id === id);
        const page = tab === undefined ? undefined : pageOfTab(tab);
        if (page !== undefined && !kept.has(page)) kept.set(page, tab!.id);
    }
    const keptIds = new Set(kept.values());
    const repeated = new Set(state.panes.center.tabs.filter((tab) => isPageTab(tab) && !keptIds.has(tab.id)).map((tab) => tab.id));
    return repeated.size === 0 ? state : dropTabs(state, (tab) => repeated.has(tab.id));
}

// After an open or move into the center: a center above its current limit, which a larger limit in the
// other mode can leave behind, gives up its least recently used tabs. `keep` is the tab that just arrived.
export function trimToCenterLimit(state: LayoutState, registry: RegistrySnapshot, keep: string): LayoutState {
    return registry.centerTabs === undefined ? state : trimCenterTabs(state, centerLimit(registry.centerTabs), keep);
}

// The area and id of a tab that `after` has and `before` lacks.
export function addedTab(before: LayoutState, after: LayoutState): { readonly area: ContentAreaId; readonly tab: PaneTab } | undefined {
    for (const area of CONTENT_AREAS) {
        const known = new Set(before.panes[area].tabs.map((tab) => tab.id));
        const tab = after.panes[area].tabs.find((candidate) => !known.has(candidate.id));
        if (tab !== undefined) return { area, tab };
    }
    return undefined;
}
