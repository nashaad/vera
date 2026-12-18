import { CONTENT_AREAS, type PaneTab } from "../layout/model.ts";
import type { WorkbenchState } from "../workbench/state.ts";
import { chatTabs } from "./store.ts";

export interface EndingSidekick {
    readonly tab: string;
    readonly title: string;
}

function tabsOf(state: WorkbenchState): readonly PaneTab[] {
    return CONTENT_AREAS.flatMap((area) => state.layout.panes[area].tabs);
}

// The side chat tab that going from `current` to `proposed` would close, which deletes its chat.
export function endingSidekick(current: WorkbenchState, proposed: WorkbenchState): EndingSidekick | undefined {
    const remaining = new Set(tabsOf(proposed).map((tab) => tab.id));
    for (const tab of tabsOf(current)) {
        if (remaining.has(tab.id)) continue;
        const entry = chatTabs.get(tab.id);
        if ((entry?.kind ?? tab.session?.kind) !== "sidekick") continue;
        return { tab: tab.id, title: entry?.title ?? tab.session?.title ?? "Btw" };
    }
    return undefined;
}

export function hasTab(state: WorkbenchState, id: string): boolean {
    return tabsOf(state).some((tab) => tab.id === id);
}
