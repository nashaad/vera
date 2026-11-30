import { pageTargetQuery } from "../../../../src/sdk/annex-page-open.ts";
import type { AnnexPage } from "../protocol/bridge.ts";

export function pageFramePath(path: string): string {
    const query = path.indexOf("?");
    return query < 0 ? path : path.slice(0, query);
}

export function resolvePageRequest(pages: readonly AnnexPage[], extensionId: unknown, pageId: unknown, queryValue: unknown): { readonly page: AnnexPage; readonly path: string } | undefined {
    if (typeof extensionId !== "string" || typeof pageId !== "string") return undefined;
    const query = pageTargetQuery(queryValue);
    if (query === undefined) return undefined;
    const page = pages.find((item) => item.extensionId === extensionId && item.pageId === pageId);
    if (page === undefined) return undefined;
    return { page, path: `${page.path}${query === "" ? "" : `?${query}`}` };
}
