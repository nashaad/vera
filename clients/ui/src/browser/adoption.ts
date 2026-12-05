import type { ContentAreaId } from "../layout/model.ts";
import type { BrowserTab } from "./native-types.ts";

export interface Adoption {
    readonly page: number;
    readonly area: ContentAreaId;
}

export function placeBrowserPages(
    pages: readonly number[],
    native: readonly BrowserTab[],
    bound: Readonly<Record<string, number | undefined>>,
    areas: Readonly<Record<string, ContentAreaId>>,
    capacity: Readonly<Record<ContentAreaId, number>>,
): Adoption[] {
    const room = { ...capacity };
    const pageAreas = new Map<number, ContentAreaId>();
    for (const [slot, page] of Object.entries(bound)) {
        if (page !== undefined && areas[slot] !== undefined) pageAreas.set(page, areas[slot]!);
    }
    const pending = new Set(pages);
    const openers = new Map(native.map((tab) => [tab.id, tab.opener]));
    const visiting = new Set<number>();
    const place = (page: number): void => {
        if (!pending.has(page) || visiting.has(page)) return;
        visiting.add(page);
        const opener = openers.get(page);
        if (opener !== undefined && !pageAreas.has(opener)) place(opener);
        const preferred = opener === undefined ? "rightPane" : pageAreas.get(opener) ?? "rightPane";
        const other = preferred === "center" ? "rightPane" : "center";
        const area = room[preferred] > 0 ? preferred : room[other] > 0 ? other : undefined;
        if (area !== undefined) {
            room[area] -= 1;
            pageAreas.set(page, area);
        }
        visiting.delete(page);
        pending.delete(page);
    };
    for (const page of pages) place(page);
    return pages.flatMap((page) => {
        const area = pageAreas.get(page);
        return area === undefined ? [] : [{ page, area }];
    });
}
