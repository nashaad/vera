import { CONTENT_AREAS, type PaneTab } from "../../layout/model.ts";
import type { WorkbenchState } from "../../workbench/state.ts";
import { currentRoute, sameRoute, type RouterState } from "../routes.ts";
import { arcDraftIsDirty } from "./draft-guard.ts";

export function arcNavigationNeedsWarning(current: RouterState, proposed: RouterState): boolean {
    return arcDraftIsDirty() && !sameRoute(currentRoute(current), currentRoute(proposed));
}

function allTabs(state: WorkbenchState): PaneTab[] {
    return CONTENT_AREAS.flatMap((area) => [...state.layout.panes[area].tabs]);
}

function keepsItsPage(tab: PaneTab, after: PaneTab | undefined): boolean {
    if (after === undefined) return false;
    if (tab.route === undefined || after.route === undefined) return true;
    return sameRoute(tab.route, after.route);
}

// Tabs with an unsaved draft that close, or that take another page in place.
export function removedDirtyArcTabs(current: WorkbenchState, proposed: WorkbenchState): Set<string> {
    const after = new Map(allTabs(proposed).map((tab) => [tab.id, tab]));
    const losing = allTabs(current).filter((tab) => !keepsItsPage(tab, after.get(tab.id)));
    return new Set(losing.map((tab) => tab.id).filter((id) => arcDraftIsDirty(new Set([id]))));
}

export function arcWorkbenchNeedsWarning(current: WorkbenchState, proposed: WorkbenchState): boolean {
    return removedDirtyArcTabs(current, proposed).size > 0;
}
