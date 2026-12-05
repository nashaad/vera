import { CONTENT_AREAS, type ContentPaneState, type LayoutState, type PaneTab } from "./model.ts";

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

export function dropTabs(state: LayoutState, doomed: (tab: PaneTab) => boolean): LayoutState {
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
            const after = pane.tabs.slice(at + 1).find((tab) => tabs.includes(tab));
            const before = pane.tabs.slice(0, Math.max(at, 0)).reverse().find((tab) => tabs.includes(tab));
            active = (after ?? before)?.id;
        }
        const next: ContentPaneState = active === undefined ? { tabs } : { tabs, active };
        panes[area] = next;
    }
    if (!changed) return state;
    const ids = new Set(CONTENT_AREAS.flatMap((area) => panes[area].tabs.map((tab) => tab.id)));
    return { ...state, panes, recentTabs: state.recentTabs.filter((id) => ids.has(id)) };
}
