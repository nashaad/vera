import { EXTENSION_PAGE_ID_PATTERN, isExtensionId } from "../../../../src/extensions/extension-id.ts";
import type { ContentAreaId, PaneTab } from "./model.ts";

export const MAX_PAGE_AREAS = 512;
const MAX_PAGE_KEY_LENGTH = 236;

export function pageAreaKey(value: unknown): string | undefined {
    if (typeof value !== "string" || value.length > MAX_PAGE_KEY_LENGTH) return undefined;
    const match = /^\/x\/([^/]+)\/([^/]+)$/.exec(value);
    if (match === null || match[1]!.length > 200 || !isExtensionId(match[1]!) || !EXTENSION_PAGE_ID_PATTERN.test(match[2]!)) return undefined;
    return value;
}

export function pageAreaKeyOfTab(tab: PaneTab): string | undefined {
    const path = tab.container.startsWith("page:") ? tab.container.slice("page:".length)
        : tab.container === "page.generic" ? tab.pagePath : undefined;
    return pageAreaKey(path);
}

export function setPageArea(
    areas: Readonly<Record<string, ContentAreaId>>,
    key: string | undefined,
    area: ContentAreaId,
): Readonly<Record<string, ContentAreaId>> {
    if (key === undefined) return areas;
    const entries = Object.entries(areas).filter(([entry]) => entry !== key);
    return Object.fromEntries([...entries.slice(-(MAX_PAGE_AREAS - 1)), [key, area]]);
}

export function parsePageAreas(value: unknown): Readonly<Record<string, ContentAreaId>> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const entries: Array<[string, ContentAreaId]> = [];
    for (const [key, area] of Object.entries(value)) {
        if (pageAreaKey(key) !== undefined && (area === "center" || area === "rightPane")) entries.push([key, area]);
    }
    return Object.fromEntries(entries.slice(-MAX_PAGE_AREAS));
}
