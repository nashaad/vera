import { NOTES_PAGE_PATH } from "../../../../extensions/notes/desktop-placement.ts";
import { pageKindId } from "../pagepane/kinds.ts";
import type { LayoutState, PaneTab } from "./model.ts";

// A full page takes the whole area right of the sidebar while it is the center's shown tab. Its tab stays
// in the center, where it is left off the strip and out of the tab limit.

const ROUTE_PAGES: Readonly<Record<string, string>> = {
    projects: "projects",
    work: "work",
    customize: "plugins",
    arcHome: "arc",
    arcTasks: "arc",
    arcTodos: "arc",
    arcProjects: "arc",
    arcTask: "arcTask",
};

export type PageTabShape = Pick<PaneTab, "container" | "route" | "item">;

// Which page the tab holds; undefined for a chat, a file, an item dragged in and every other tab.
export function pageOfTab(tab: PageTabShape): string | undefined {
    if (tab.item !== undefined) return undefined;
    if (tab.route !== undefined) return ROUTE_PAGES[tab.route.kind];
    return tab.container === pageKindId(NOTES_PAGE_PATH) ? "notes" : undefined;
}

export function isPageTab(tab: PageTabShape): boolean {
    return pageOfTab(tab) !== undefined;
}

// The same test for a tab of a resolved layout, which holds its container and not the id.
export function isResolvedPageTab(tab: Omit<PageTabShape, "container"> & { readonly container: { readonly id: string } }): boolean {
    return isPageTab({ ...tab, container: tab.container.id });
}

export function shownCenterTab(state: LayoutState): PaneTab | undefined {
    const { tabs, active } = state.panes.center;
    return tabs.find((tab) => tab.id === active) ?? tabs[0];
}

export function pageShownInCenter(state: LayoutState): boolean {
    const shown = shownCenterTab(state);
    return shown !== undefined && isPageTab(shown);
}

// The tab of `tabs` that was shown last, or the last of them when none was.
export function latestTab(tabs: readonly PaneTab[], recent: readonly string[]): PaneTab | undefined {
    for (const id of recent) {
        const tab = tabs.find((candidate) => candidate.id === id);
        if (tab !== undefined) return tab;
    }
    return tabs.at(-1);
}
