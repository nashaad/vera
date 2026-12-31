// Which pages the Library lists and which get a sidebar row.
import type { ServedPage } from "../protocol/bridge.ts";
import { pageKey } from "./library-cards.ts";

// An installed page with its own pane: the user decides whether it has a sidebar row.
export function canPinPage(page: ServedPage): boolean {
    return page.extensionId !== undefined && page.pane === true && page.shipped !== true;
}

export function libraryPages(pages: readonly ServedPage[]): readonly ServedPage[] {
    return pages.filter((page) => page.extensionId !== undefined && (page.place === "library" || canPinPage(page)));
}

export function sidebarPages(pages: readonly ServedPage[], pinned: readonly string[]): readonly ServedPage[] {
    return pages.filter((page) => {
        if (page.extensionId === undefined || page.pane !== true) return false;
        if (canPinPage(page)) return pinned.includes(pageKey(page));
        return page.place !== "library";
    });
}
