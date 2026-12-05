import { sessionRouteOf } from "../chat/route.ts";
import { chatTabs } from "../chat/store.ts";
import type { ResolvedLayout, ResolvedTab } from "../layout/resolve.ts";
import { GENERIC_PAGE_KIND, pagePathOfKind } from "../pagepane/kinds.ts";
import { pageTabs } from "../pagepane/store.ts";
import { currentRoute } from "../pages/routes.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { isMovableContent, type ContentRoute, type MoveToCenter, type MoveToSide, type WorkbenchState } from "./state.ts";

export function contentRoute(tab: ResolvedTab): ContentRoute | undefined {
    if (tab.route !== undefined) return tab.route;
    if (tab.container.id === CORE_CONTAINERS.chat) {
        const entry = chatTabs.get(tab.id);
        if (entry === undefined) return undefined;
        return sessionRouteOf(entry);
    }
    if (!isMovableContent(tab.container.id)) return undefined;
    const path = pageTabs.get(tab.id) ?? pagePathOfKind(tab.container.id);
    if (path === undefined || (tab.container.id === GENERIC_PAGE_KIND && pageTabs.get(tab.id) === undefined)) return undefined;
    return { kind: "extension", path, title: tab.container.title };
}

export function moveToCenter(state: WorkbenchState, layout: ResolvedLayout, id: string): MoveToCenter | undefined {
    const tab = layout.locations.rightPane.tabs.find((candidate) => candidate.id === id);
    const route = tab === undefined ? undefined : contentRoute(tab);
    if (tab === undefined || !isMovableContent(tab.container.id)) return undefined;
    return {
        type: "moveContent",
        from: "rightPane",
        tab: id,
        ...(route === undefined ? {} : { route }),
        expectedRoute: currentRoute(state.router),
        ...(state.layout.panes.center.active === undefined ? {} : { expectedCenter: state.layout.panes.center.active }),
    };
}

export function moveToSide(state: WorkbenchState, layout: ResolvedLayout): MoveToSide | undefined {
    const center = state.layout.panes.center.tabs.find((tab) => tab.id === state.layout.panes.center.active);
    if (center === undefined || !isMovableContent(center.container)) return undefined;
    const right = layout.locations.rightPane;
    const shown = right.visible ? right.activeTab : undefined;
    if (shown === undefined) return { type: "moveContent", from: "center", tab: center.id };
    const route = contentRoute(shown);
    return {
        type: "moveContent",
        from: "center",
        tab: center.id,
        shown: { tab: shown.id, ...(route === undefined ? {} : { route }) },
    };
}
