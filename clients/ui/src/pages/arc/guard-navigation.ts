import { CONTENT_AREAS } from "../../layout/model.ts";
import type { WorkbenchState } from "../../workbench/state.ts";
import { currentRoute, sameRoute, type RouterState } from "../routes.ts";
import { arcDraftIsDirty } from "./draft-guard.ts";

export function arcNavigationNeedsWarning(current: RouterState, proposed: RouterState): boolean {
    return arcDraftIsDirty() && !sameRoute(currentRoute(current), currentRoute(proposed));
}

export function removedDirtyArcTabs(current: WorkbenchState, proposed: WorkbenchState): Set<string> {
    const remaining = new Set(CONTENT_AREAS.flatMap((area) => proposed.layout.panes[area].tabs.map((tab) => tab.id)));
    const removed = new Set(CONTENT_AREAS.flatMap((area) => current.layout.panes[area].tabs
        .filter((tab) => !remaining.has(tab.id)).map((tab) => tab.id)));
    return new Set([...removed].filter((tab) => arcDraftIsDirty(new Set([tab]))));
}

export function arcWorkbenchNeedsWarning(current: WorkbenchState, proposed: WorkbenchState): boolean {
    return removedDirtyArcTabs(current, proposed).size > 0;
}
