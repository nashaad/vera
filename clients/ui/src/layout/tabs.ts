import { isPageTab, latestTab } from "./full-page.ts";
import { CONTENT_AREAS, type ContentAreaId, type ContentPaneState, type LayoutState, MAX_TABS, type PaneTab } from "./model.ts";

const TAB_ID = /^tab\.(\d+)$/;

export function nextTabId(state: LayoutState): { readonly id: string; readonly seq: number } {
    let seq = state.tabSeq < Number.MAX_SAFE_INTEGER ? state.tabSeq + 1 : 1;
    while (CONTENT_AREAS.some((area) => state.panes[area].tabs.some((tab) => tab.id === `tab.${seq}`))) {
        seq = seq < Number.MAX_SAFE_INTEGER ? seq + 1 : 1;
    }
    return { id: `tab.${seq}`, seq };
}

export function highestTabNumber(tabs: readonly PaneTab[]): number {
    let highest = 0;
    for (const tab of tabs) {
        const match = TAB_ID.exec(tab.id);
        if (match === null) continue;
        const number = Number(match[1]);
        if (Number.isSafeInteger(number)) highest = Math.max(highest, number);
    }
    return highest;
}

export function dropTabs(
    state: LayoutState,
    doomed: (tab: PaneTab) => boolean,
    canShow: (tab: PaneTab) => boolean = () => true,
): LayoutState {
    let changed = false;
    const panes = { ...state.panes };
    for (const area of CONTENT_AREAS) {
        const pane = state.panes[area];
        const tabs = pane.tabs.filter((tab) => !doomed(tab));
        if (tabs.length === pane.tabs.length) continue;
        changed = true;
        let active = pane.active;
        if (active !== undefined && !tabs.some((tab) => tab.id === active)) {
            const at = pane.tabs.findIndex((tab) => tab.id === active);
            // The center never moves on to a hidden page. Closing a page returns to the tab shown before it.
            const open = tabs.filter((tab) => canShow(tab) && (area !== "center" || !isPageTab(tab)));
            const after = pane.tabs.slice(at + 1).find((tab) => open.includes(tab));
            const before = pane.tabs.slice(0, Math.max(at, 0)).reverse().find((tab) => open.includes(tab));
            const closed = pane.tabs[at];
            active = area === "center" && closed !== undefined && isPageTab(closed)
                ? latestTab(open, state.recentTabs)?.id
                : (after ?? before)?.id;
        }
        const next: ContentPaneState = active === undefined ? { tabs } : { tabs, active };
        panes[area] = next;
    }
    if (!changed) return state;
    const ids = new Set(CONTENT_AREAS.flatMap((area) => panes[area].tabs.map((tab) => tab.id)));
    return { ...state, panes, recentTabs: state.recentTabs.filter((id) => ids.has(id)) };
}

// Selects a tab in its pane and moves it to the front of the recent list. A right pane is shown while it is selected.
export function markActive(state: LayoutState, area: ContentAreaId, tabId: string): LayoutState {
    const pane = state.panes[area];
    if ((area !== "rightPane" || state.locations.rightPane.visible) && pane.active === tabId && state.recentTabs[0] === tabId) return state;
    return {
        ...state,
        panes: { ...state.panes, [area]: { ...pane, active: tabId } },
        recentTabs: [tabId, ...state.recentTabs.filter((id) => id !== tabId)].slice(0, MAX_TABS * 2),
        locations: area === "rightPane"
            ? { ...state.locations, rightPane: { ...state.locations.rightPane, visible: true } }
            : state.locations,
    };
}
