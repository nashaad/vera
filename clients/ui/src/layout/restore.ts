import { chatTabs, restoreChatTabs } from "../chat/store.ts";
import { CONTENT_AREAS, type LayoutState } from "./model.ts";
import { trimCenterTabs } from "./center-tabs.ts";

// A saved layout as the window opens. Chat tabs that cannot be restored go first, so the center limit
// counts only tabs that survive; a tab the limit then cuts gives its chat entry back.
export function restoreSavedLayout(saved: LayoutState, centerLimit: number): LayoutState {
    const restored = restoreChatTabs(saved);
    const trimmed = trimCenterTabs(restored, centerLimit);
    if (trimmed === restored) return trimmed;
    const kept = new Set(CONTENT_AREAS.flatMap((area) => trimmed.panes[area].tabs.map((tab) => tab.id)));
    chatTabs.drop(restored.panes.center.tabs.filter((tab) => !kept.has(tab.id)).map((tab) => tab.id));
    return trimmed;
}
