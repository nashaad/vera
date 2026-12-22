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

function withoutFragment(path: string): string {
    const hash = path.indexOf("#");
    return hash < 0 ? path : path.slice(0, hash);
}

function fragmentOf(path: string): string {
    const hash = path.indexOf("#");
    return hash < 0 ? "" : path.slice(hash + 1);
}

// The query with its parameters sorted, so their order does not matter. Repeated keys keep their value order.
function queryOf(path: string): string {
    const address = withoutFragment(path);
    const mark = address.indexOf("?");
    const params = new URLSearchParams(mark < 0 ? "" : address.slice(mark + 1));
    params.sort();
    return params.toString();
}

// The same page address: same frame, same query in any order, same fragment.
function sameQuery(shown: string, requested: string): boolean {
    return pageFramePath(withoutFragment(shown)) === pageFramePath(withoutFragment(requested))
        && queryOf(shown) === queryOf(requested)
        && fragmentOf(shown) === fragmentOf(requested);
}

// A request for the bare page path also matches that page shown with a query.
function matchesPagePath(shown: string, path: string): boolean {
    return sameQuery(shown, path) || (path === pageFramePath(path) && pageFramePath(shown) === path);
}

function itemPath(tab: ResolvedTab): string | undefined {
    if (tab.item === undefined) return undefined;
    const target = itemRoute(tab.item.type, tab.item.id);
    if (target?.kind !== "pageServerItem") return undefined;
    const query = new URLSearchParams(target.query).toString();
    return query === "" ? target.path : `${target.path}?${query}`;
}

function sameItemPath(shown: string, requested: string): boolean {
    return shown.includes("?") && requested.includes("?") && sameQuery(shown, requested);
}

function shownPath(tab: ResolvedTab): string | undefined {
    return pageTabs.get(tab.id) ?? pagePathOfKind(tab.container.id);
}

// Once a page moves inside its tab, the address it opened with no longer counts: a tab opened by ?new=1 shows a saved drawing.
function currentPath(tab: ResolvedTab): string | undefined {
    return pageTabs.place(tab.id) ?? shownPath(tab);
}

function matchingTab(host: PageHost, path: string): ResolvedTab | undefined {
    const tabs = [...host.layout.panes.center.tabs, ...host.layout.panes.rightPane.tabs];
    return tabs.find((tab) => {
        if (tab.item !== undefined) {
            const shown = itemPath(tab);
            return shown !== undefined && sameItemPath(shown, path);
        }
        const shown = currentPath(tab);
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
    const shown = pageTabs.place(tab.id) ?? center;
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

function pageTabsIn(host: PageHost, page: ServedPage, area: ContentAreaId): ResolvedTab[] {
    return host.layout.panes[area].tabs.filter((tab) => {
        const shown = shownPath(tab);
        return tab.item === undefined && shown !== undefined && pageFramePath(shown) === page.path;
    });
}

// Focuses the tab that already shows the path, in either pane.
function focusShownTab(host: PageHost, path: string, reload = false): string | undefined {
    const id = centerTab(host, path) ?? matchingTab(host, path)?.id;
    if (id === undefined) return undefined;
    if (reload) {
        pageTabs.show(id, path);
        pageTabs.reload(id);
    }
    host.dispatch({ type: "activateTab", tab: id });
    return id;
}

// The pane that already holds one of the page's tabs, if any: a page lives in one pane.
function paneOfPage(host: PageHost, page: ServedPage): ContentAreaId | undefined {
    if (pageTabsIn(host, page, "center").length > 0) return "center";
    if (pageTabsIn(host, page, "rightPane").length > 0) return "rightPane";
    return undefined;
}

// A new tab goes next to the page's existing tabs, never into the other pane and never over a tab that shows another address.
function openNewPageTab(host: PageHost, page: ServedPage, kind: string, path: string, preferredArea?: ContentAreaId, forceArea?: ContentAreaId): { readonly status: PageOpen; readonly tab?: string } {
    const area = openArea(host, page, kind, preferredArea, paneOfPage(host, page) ?? forceArea);
    if (area === undefined) return { status: "full" };
    const id = newPageTabId();
    pageTabs.show(id, path);
    host.dispatch({ type: "openTab", container: kind, tab: id, area, ...(kind === GENERIC_PAGE_KIND ? { pagePath: page.path } : {}) });
    return { status: "opened", tab: id };
}

// Shows a path in its existing tab or opens a tab when there is room.
function openPageTabTarget(host: PageHost, page: ServedPage, path: string, preferredArea?: ContentAreaId, forceArea?: ContentAreaId): { readonly status: PageOpen; readonly tab?: string } {
    const shown = focusShownTab(host, path) ?? singleTab(host, page, path);
    if (shown !== undefined) {
        host.dispatch({ type: "activateTab", tab: shown });
        return { status: "shown", tab: shown };
    }
    return openNewPageTab(host, page, pageKindId(page.path), path, preferredArea, forceArea);
}

export function openPageTab(host: PageHost, page: ServedPage, path: string, _preserveTabs = false, area?: ContentAreaId): PageOpen {
    return openPageTabTarget(host, page, path, area).status;
}

// Focuses the page's open tab, or opens it in exactly the given area.
export function openPageTabIn(host: PageHost, page: ServedPage, path: string, area: ContentAreaId): PageOpen {
    return openPageTabTarget(host, page, path, undefined, area).status;
}

export function openListedPage(host: PageHost, page: ServedPage, path: string, callerTab?: string, preferredArea?: ContentAreaId): boolean {
    if (focusShownTab(host, path) !== undefined || singleTab(host, page, path) !== undefined) return true;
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
    return openNewPageTab(host, page, pageTabKind(host.layout, page), path, preferredArea).status !== "full";
}

export function openPageServerPath(host: PageHost, page: ServedPage, path: string, preferredArea?: ContentAreaId, forceArea?: ContentAreaId, reload = false): string | undefined {
    const shown = focusShownTab(host, path, reload);
    if (shown !== undefined) return shown;
    const only = singleTab(host, page, path);
    if (only !== undefined) {
        if (reload) pageTabs.reload(only);
        return only;
    }
    if (reload) {
        const reusable = [...host.layout.panes.center.tabs, ...host.layout.panes.rightPane.tabs].find((tab) => {
            const current = shownPath(tab);
            return tab.item === undefined && current !== undefined && pageFramePath(current) === page.path;
        });
        if (reusable !== undefined) {
            pageTabs.show(reusable.id, path);
            pageTabs.reload(reusable.id);
            host.dispatch({ type: "activateTab", tab: reusable.id });
            return reusable.id;
        }
    }
    const opened = openNewPageTab(host, page, pageTabKind(host.layout, page), path, preferredArea, forceArea);
    if (opened.status === "full") showToast(pageTabsFull(page.label), "danger");
    return opened.tab;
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
