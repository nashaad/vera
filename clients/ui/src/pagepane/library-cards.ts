import type { LibraryItem, ServedPage } from "../protocol/bridge.ts";

export const FIRST_LOAD = 48;
export const LOAD_STEP = 48;
export const LOAD_CAP = 96;
const SLOT_COUNT = 6;

export type LibraryTab = "recents" | "starred" | { readonly page: string };

export function pageKey(page: ServedPage): string {
    return `${page.extensionId}/${page.pageId}`;
}

export function itemPageKey(item: LibraryItem): string {
    return `${item.extensionId}/${item.pageId}`;
}

export function tabPage(tab: LibraryTab): string | undefined {
    return typeof tab === "string" ? undefined : tab.page;
}

export function libraryItemKey(item: LibraryItem): string {
    return `${itemPageKey(item)}:${item.id}`;
}

// A page's colour slot from its place in the Library order. A repeated page key keeps its first slot.
export function slotsByPage(pages: readonly ServedPage[]): ReadonlyMap<string, number> {
    const slots = new Map<string, number>();
    pages.forEach((page, index) => {
        const key = pageKey(page);
        if (!slots.has(key)) slots.set(key, index % SLOT_COUNT);
    });
    return slots;
}

export function sameTab(left: LibraryTab, right: LibraryTab): boolean {
    if (typeof left === "string" || typeof right === "string") return left === right;
    return left.page === right.page;
}

// The next limit after "Show more", never past the cap.
export function nextLimit(limit: number): number {
    return Math.min(LOAD_CAP, limit + LOAD_STEP);
}

// The address that opens an item, or a new item, in its page.
export function pagePathWithQuery(path: string, query: Readonly<Record<string, string>>): string {
    const search = new URLSearchParams(query).toString();
    return search === "" ? path : `${path}?${search}`;
}

// "Edited 5m ago" style age from an ISO time.
export function editedLabel(updatedAt: string, now: number): string {
    const time = Date.parse(updatedAt);
    if (Number.isNaN(time)) return "";
    const elapsed = Math.max(0, now - time);
    const minute = 60_000;
    if (elapsed < minute) return "Edited just now";
    if (elapsed < 60 * minute) return `Edited ${Math.floor(elapsed / minute)}m ago`;
    if (elapsed < 24 * 60 * minute) return `Edited ${Math.floor(elapsed / (60 * minute))}h ago`;
    const days = Math.floor(elapsed / (24 * 60 * minute));
    if (days < 7) return `Edited ${days}d ago`;
    return `Edited ${new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
}

