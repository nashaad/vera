import type { LayoutAction } from "../layout/reducer.ts";
import { canOpenTab, findContainer, type ResolvedLayout } from "../layout/resolve.ts";
import { showToast } from "../overlays/toasts.ts";
import type { AnnexPage } from "../protocol/bridge.ts";
import { GENERIC_PAGE_KIND, pageKindId } from "./kinds.ts";
import { pageFramePath } from "./resolve-request.ts";
import { pageTabs } from "./store.ts";

// What opening a page reads and changes; the workbench provides both.
export interface PageHost {
    readonly layout: ResolvedLayout;
    readonly dispatch: (action: LayoutAction) => void;
    readonly centerPage?: string;
}

// The center already shows the page: a bare path matches whatever query it shows there.
function inCenter(host: PageHost, path: string): boolean {
    const center = host.centerPage;
    if (center === undefined) return false;
    return center === path || (path === pageFramePath(path) && pageFramePath(center) === path);
}

export function pageTabsFull(title: string): string {
    return `Close a tab in the right pane to open ${title}.`;
}

export function newPageTabId(): string {
    return `tab.page-${crypto.randomUUID().slice(0, 8)}`;
}

export type PageOpen = "opened" | "shown" | "full";

// Shows `path` (the page's annex path, with any query) in a tab of the page's own pane: the tab already on it, a new tab
// while there is room, else the last tab of the pane. Opens the right pane if it was closed and never moves keyboard focus.
export function openPageTab(host: PageHost, page: AnnexPage, path: string, preserveTabs = false): PageOpen {
    if (inCenter(host, path)) return "shown";
    const kind = pageKindId(page.path);
    const tabs = host.layout.locations.rightPane.tabs.filter((tab) => tab.container.id === kind);
    const same = tabs.find((tab) => (pageTabs.get(tab.id) ?? page.path) === path);
    if (same !== undefined) {
        host.dispatch({ type: "activateTab", tab: same.id });
        return "shown";
    }
    if (canOpenTab(host.layout, kind)) {
        const id = newPageTabId();
        pageTabs.show(id, path);
        host.dispatch({ type: "openTab", container: kind, tab: id });
        return "opened";
    }
    if (preserveTabs) return "full";
    const last = tabs.at(-1);
    if (last === undefined) return "full";
    pageTabs.show(last.id, path);
    host.dispatch({ type: "activateTab", tab: last.id });
    return "shown";
}

export function openListedPage(host: PageHost, page: AnnexPage, path: string, callerTab?: string): boolean {
    if (inCenter(host, path)) return true;
    const ownKind = pageKindId(page.path);
    const own = findContainer(host.layout, ownKind);
    const kind = own !== undefined && own.shown && own.location === "rightPane" ? ownKind : GENERIC_PAGE_KIND;
    const tabs = host.layout.locations.rightPane.tabs.filter((tab) => tab.container.id === kind);
    const shownPath = (tab: { readonly id: string }): string => pageTabs.get(tab.id) ?? (kind === ownKind ? page.path : "");
    const same = tabs.find((tab) => shownPath(tab) === path);
    if (same !== undefined) {
        host.dispatch({ type: "activateTab", tab: same.id });
        return true;
    }
    const reusable = tabs.find((tab) => tab.id !== callerTab && pageFramePath(shownPath(tab)) === page.path);
    if (reusable !== undefined) {
        pageTabs.show(reusable.id, path);
        host.dispatch({ type: "activateTab", tab: reusable.id });
        return true;
    }
    if (!canOpenTab(host.layout, kind)) return false;
    const id = newPageTabId();
    pageTabs.show(id, path);
    host.dispatch({ type: "openTab", container: kind, tab: id });
    return true;
}

export function openAnnexPath(host: PageHost, page: AnnexPage, path: string): void {
    if (inCenter(host, path)) return;
    const own = findContainer(host.layout, pageKindId(page.path));
    if (own !== undefined && own.shown && own.location === "rightPane") {
        if (openPageTab(host, page, path) === "full") showToast(pageTabsFull(page.label), "danger");
        return;
    }
    const tabs = host.layout.locations.rightPane.tabs.filter((tab) => tab.container.id === GENERIC_PAGE_KIND);
    const same = tabs.find((tab) => pageTabs.get(tab.id) === path);
    if (same !== undefined) {
        host.dispatch({ type: "activateTab", tab: same.id });
    } else if (canOpenTab(host.layout, GENERIC_PAGE_KIND)) {
        const id = newPageTabId();
        pageTabs.show(id, path);
        host.dispatch({ type: "openTab", container: GENERIC_PAGE_KIND, tab: id });
    } else {
        showToast(pageTabsFull(page.label), "danger");
    }
}
