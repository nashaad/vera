import type { ContentAreaId } from "../layout/model.ts";
import type { LayoutAction } from "../layout/reducer.ts";
import { canOpenTab, findContainer, type ResolvedLayout, type ResolvedTab } from "../layout/resolve.ts";
import { pageAreaKey } from "../layout/page-areas.ts";
import { showToast } from "../overlays/toasts.ts";
import type { ServedPage } from "../protocol/bridge.ts";
import { GENERIC_PAGE_KIND, SINGLE_TAB_PAGES, pageKindId, pagePathOfKind } from "./kinds.ts";
import { itemRoute } from "../workbench/item-registry.ts";
import { pageFramePath } from "./resolve-request.ts";
import { pageTabs } from "./store.ts";

// What opening a page reads and changes; the workbench provides both.
export interface PageHost {
    readonly layout: ResolvedLayout;
    readonly dispatch: (action: LayoutAction) => void;
    readonly centerPage?: string;
}

function matchesPagePath(shown: string, path: string): boolean {
    return shown === path || (path === pageFramePath(path) && pageFramePath(shown) === path);
}

function itemPath(tab: ResolvedTab): string | undefined {
    if (tab.item === undefined) return undefined;
    const target = itemRoute(tab.item.type, tab.item.id);
    if (target?.kind !== "pageServerItem") return undefined;
    const query = new URLSearchParams(target.query).toString();
    return query === "" ? target.path : `${target.path}?${query}`;
}

function sameItemPath(shown: string, requested: string): boolean {
    if (pageFramePath(shown) !== pageFramePath(requested) || !shown.includes("?") || !requested.includes("?")) return false;
    const left = new URLSearchParams(shown.slice(shown.indexOf("?") + 1));
    const right = new URLSearchParams(requested.slice(requested.indexOf("?") + 1));
    left.sort();
    right.sort();
    return left.toString() === right.toString();
}

function shownPath(tab: ResolvedTab): string | undefined {
    return pageTabs.get(tab.id) ?? pagePathOfKind(tab.container.id);
}

function matchingTab(host: PageHost, path: string): ResolvedTab | undefined {
    const tabs = [...host.layout.panes.center.tabs, ...host.layout.panes.rightPane.tabs];
    return tabs.find((tab) => {
        if (tab.item !== undefined) {
            const shown = itemPath(tab);
            return shown !== undefined && sameItemPath(shown, path);
        }
        const shown = shownPath(tab);
        return shown !== undefined && matchesPagePath(shown, path);
    });
}

// A page that keeps one tab shows what it is asked for in the tab it has.
function singleTab(host: PageHost, page: ServedPage, path: string): string | undefined {
    if (!SINGLE_TAB_PAGES.includes(page.path)) return undefined;
    const tab = [...host.layout.panes.center.tabs, ...host.layout.panes.rightPane.tabs].find((candidate) => {
        const shown = shownPath(candidate);
        return candidate.item === undefined && shown !== undefined && pageFramePath(shown) === page.path;
    });
    if (tab === undefined) return undefined;
    if (pageFramePath(path) !== path) pageTabs.show(tab.id, path);
    host.dispatch({ type: "activateTab", tab: tab.id });
    return tab.id;
}

function openArea(host: PageHost, page: ServedPage, kind: string, preferredArea?: ContentAreaId, forceArea?: ContentAreaId): ContentAreaId | undefined {
    if (forceArea !== undefined) return canOpenTab(host.layout, kind, forceArea) ? forceArea : undefined;
    const key = pageAreaKey(page.path);
    const chosen = (key === undefined ? undefined : host.layout.pageAreas[key]) ?? preferredArea ?? page.preferredArea ?? "rightPane";
    const other = chosen === "center" ? "rightPane" : "center";
    if (canOpenTab(host.layout, kind, chosen)) return chosen;
    return canOpenTab(host.layout, kind, other) ? other : undefined;
}

// The center already shows the page: a bare path matches whatever query it shows there.
function centerTab(host: PageHost, path: string): string | undefined {
    const center = host.centerPage;
    const tab = host.layout.panes.center.activeTab;
    if (center === undefined || tab === undefined || tab.item !== undefined) return undefined;
    const shown = pageTabs.get(tab.id) ?? center;
    if (tab.container.id !== GENERIC_PAGE_KIND && tab.container.id !== pageKindId(pageFramePath(shown))) return undefined;
    return matchesPagePath(shown, path) ? tab.id : undefined;
}

// A page has its own kind of tab while that kind is shown; otherwise it uses the generic one.
function pageTabKind(layout: ResolvedLayout, page: ServedPage): string {
    const kind = pageKindId(page.path);
    const own = findContainer(layout, kind);
    return own !== undefined && own.shown && own.location === "rightPane" ? kind : GENERIC_PAGE_KIND;
}

export function pageTabsFull(title: string): string {
    return `Close a tab to open ${title}.`;
}

export function newPageTabId(): string {
    return `tab.page-${crypto.randomUUID().slice(0, 8)}`;
}

export type PageOpen = "opened" | "shown" | "full";

// Shows a path in its existing tab or opens a tab when there is room.
function openPageTabTarget(host: PageHost, page: ServedPage, path: string, preferredArea?: ContentAreaId, forceArea?: ContentAreaId): { readonly status: PageOpen; readonly tab?: string } {
    const center = centerTab(host, path);
    if (center !== undefined) {
        host.dispatch({ type: "activateTab", tab: center });
        return { status: "shown", tab: center };
    }
    const same = matchingTab(host, path);
    if (same !== undefined) {
        host.dispatch({ type: "activateTab", tab: same.id });
        return { status: "shown", tab: same.id };
    }
    const only = singleTab(host, page, path);
    if (only !== undefined) {
        host.dispatch({ type: "activateTab", tab: only });
        return { status: "shown", tab: only };
    }
    const kind = pageKindId(page.path);
    const area = openArea(host, page, kind, preferredArea, forceArea);
    if (area !== undefined) {
        const id = newPageTabId();
        pageTabs.show(id, path);
        host.dispatch({ type: "openTab", container: kind, tab: id, area });
        return { status: "opened", tab: id };
    }
    return { status: "full" };
}

export function openPageTab(host: PageHost, page: ServedPage, path: string, _preserveTabs = false, area?: ContentAreaId): PageOpen {
    return openPageTabTarget(host, page, path, area).status;
}

export function openListedPage(host: PageHost, page: ServedPage, path: string, callerTab?: string, preferredArea?: ContentAreaId): boolean {
    const center = centerTab(host, path);
    if (center !== undefined) {
        host.dispatch({ type: "activateTab", tab: center });
        return true;
    }
    const same = matchingTab(host, path);
    if (same !== undefined) {
        host.dispatch({ type: "activateTab", tab: same.id });
        return true;
    }
    if (singleTab(host, page, path) !== undefined) return true;
    const tabs = [...host.layout.panes.center.tabs, ...host.layout.panes.rightPane.tabs];
    const reusable = tabs.find((tab) => {
        const shown = shownPath(tab);
        return tab.item === undefined && tab.id !== callerTab && shown !== undefined && pageFramePath(shown) === page.path;
    });
    if (reusable !== undefined) {
        pageTabs.show(reusable.id, path);
        host.dispatch({ type: "activateTab", tab: reusable.id });
        return true;
    }
    const kind = pageTabKind(host.layout, page);
    const area = openArea(host, page, kind, preferredArea);
    if (area === undefined) return false;
    const id = newPageTabId();
    pageTabs.show(id, path);
    host.dispatch({ type: "openTab", container: kind, tab: id, area, ...(kind === GENERIC_PAGE_KIND ? { pagePath: page.path } : {}) });
    return true;
}

export function openPageServerPath(host: PageHost, page: ServedPage, path: string, preferredArea?: ContentAreaId, forceArea?: ContentAreaId, reload = false): string | undefined {
    const center = centerTab(host, path);
    if (center !== undefined) {
        if (reload) {
            pageTabs.show(center, path);
            pageTabs.reload(center);
        }
        host.dispatch({ type: "activateTab", tab: center });
        return center;
    }
    const same = matchingTab(host, path);
    if (same !== undefined) {
        if (reload) {
            pageTabs.show(same.id, path);
            pageTabs.reload(same.id);
        }
        host.dispatch({ type: "activateTab", tab: same.id });
        return same.id;
    }
    const only = singleTab(host, page, path);
    if (only !== undefined) {
        if (reload) pageTabs.reload(only);
        return only;
    }
    if (reload) {
        const reusable = [...host.layout.panes.center.tabs, ...host.layout.panes.rightPane.tabs].find((tab) => {
            const shown = shownPath(tab);
            return tab.item === undefined && shown !== undefined && pageFramePath(shown) === page.path;
        });
        if (reusable !== undefined) {
            pageTabs.show(reusable.id, path);
            pageTabs.reload(reusable.id);
            host.dispatch({ type: "activateTab", tab: reusable.id });
            return reusable.id;
        }
    }
    if (pageTabKind(host.layout, page) !== GENERIC_PAGE_KIND) {
        const result = openPageTabTarget(host, page, path, preferredArea, forceArea);
        if (result.status === "full") showToast(pageTabsFull(page.label), "danger");
        return result.tab;
    }
    const area = openArea(host, page, GENERIC_PAGE_KIND, preferredArea, forceArea);
    if (area !== undefined) {
        const id = newPageTabId();
        pageTabs.show(id, path);
        host.dispatch({ type: "openTab", container: GENERIC_PAGE_KIND, tab: id, area, pagePath: page.path });
        return id;
    }
    showToast(pageTabsFull(page.label), "danger");
    return undefined;
}

// The page's tab in either pane, whatever it shows inside the page.
export function pageTabFor(layout: ResolvedLayout, path: string): ResolvedTab | undefined {
    const kind = pageKindId(path);
    const tabs = [...layout.panes.center.tabs, ...layout.panes.rightPane.tabs];
    return tabs.find((tab) => {
        if (tab.container.id === kind) return true;
        const shown = shownPath(tab);
        return tab.item === undefined && shown !== undefined && pageFramePath(shown) === path;
    });
}

// Shows a page in the center with the right pane closed; `hideSidebar` also closes the sidebar until the person leaves.
export function openPageWithRoom(host: PageHost, page: ServedPage, hideSidebar: boolean): void {
    const existing = pageTabFor(host.layout, page.path);
    const tab = existing?.id ?? newPageTabId();
    if (existing === undefined) pageTabs.show(tab, page.path);
    const container = pageTabKind(host.layout, page);
    host.dispatch({
        type: "openWithRoom",
        container,
        tab,
        hideSidebar,
        ...(container === GENERIC_PAGE_KIND ? { pagePath: page.path } : {}),
    });
}
