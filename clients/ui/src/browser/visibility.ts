import type { ResolvedLayout } from "../layout/resolve.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";

export function visibleBrowserTab(layout: ResolvedLayout, rightVisible: boolean): string | undefined {
    const center = layout.panes.center.activeTab;
    const right = rightVisible && layout.locations.rightPane.visible ? layout.panes.rightPane.activeTab : undefined;
    const candidates = [center, right].filter((tab) => tab?.container.id === CORE_CONTAINERS.browser);
    if (candidates.length < 2) return candidates[0]?.id;
    return layout.recentTabs.find((id) => candidates.some((tab) => tab?.id === id)) ?? candidates[0]?.id;
}
