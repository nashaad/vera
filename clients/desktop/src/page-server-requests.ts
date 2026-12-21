import { PAGE_SERVER_BUILT_IN_PAGES } from "../../../src/page-server/built-in-pages.ts";
import { pageServerBase, readPageServerUrlThroughHost } from "../../../src/page-server/host-client.ts";
import { EXTENSION_PAGE_ID_PATTERN, isExtensionId } from "../../../src/extensions/extension-id.ts";
import { isVeraPageArea } from "../../../src/sdk/page-open.ts";
import type { ServedPage, ServedPagesResult } from "../../ui/src/protocol/bridge.ts";

const HOST_TIMEOUT_MS = 5_000;
const PAGES_TIMEOUT_MS = 5_000;
// One entry per page an enabled extension adds; more than this is a reply this client refuses.
const MAX_PAGES = 200;
const MAX_LABEL_CHARS = 200;
const MAX_PATH_CHARS = 2_000;

type Fields = Record<string, unknown>;

const BUILT_IN: readonly ServedPage[] = PAGE_SERVER_BUILT_IN_PAGES.map((page) => ({ label: page.label, path: page.href, about: page.about }));

export async function readServedPages(socketPath: string | undefined): Promise<ServedPagesResult> {
    if (socketPath === undefined) return { ok: false, reason: "The host is not running." };
    try {
        const pageServer = await readPageServerUrlThroughHost(socketPath, HOST_TIMEOUT_MS);
        if ("unavailable" in pageServer) return { ok: false, reason: pageServer.unavailable };
        const url = pageServerBase(pageServer.url);
        if (url === undefined) return { ok: false, reason: `The host gave a page address this window does not open: ${pageServer.url}` };
        const listed = await readExtensionPages(url);
        return "pages" in listed
            ? { ok: true, url, pages: [...BUILT_IN, ...listed.pages] }
            : { ok: true, url, pages: BUILT_IN, extensionsFailure: listed.failure };
    } catch (error) {
        return { ok: false, reason: error instanceof Error && error.message.length > 0 ? error.message : "The host did not answer." };
    }
}

// The full address of a page server path, or undefined when the text is not a path on the page server.
export function pageServerAddress(base: string, path: unknown): string | undefined {
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.length > MAX_PATH_CHARS) return undefined;
    const address = new URL(path, base);
    return address.origin === new URL(base).origin ? address.href : undefined;
}

async function readExtensionPages(base: string): Promise<{ readonly pages: readonly ServedPage[] } | { readonly failure: string }> {
    try {
        const response = await fetch(new URL("api/pages", base), { signal: AbortSignal.timeout(PAGES_TIMEOUT_MS) });
        if (!response.ok) return { failure: `The page list request failed with status ${response.status}.` };
        const body: unknown = await response.json();
        const pages = isFields(body) ? parseExtensionPages(body.pages) : undefined;
        return pages === undefined ? { failure: "The page list came back in a form this window could not read." } : { pages };
    } catch (error) {
        return { failure: error instanceof Error && error.message.length > 0 ? error.message : "The page list did not load." };
    }
}

export function parseExtensionPages(value: unknown): readonly ServedPage[] | undefined {
    if (!Array.isArray(value) || value.length > MAX_PAGES) return undefined;
    const pages: ServedPage[] = [];
    for (const entry of value) {
        if (!isFields(entry) || typeof entry.label !== "string" || typeof entry.href !== "string" || typeof entry.extensionId !== "string" || typeof entry.pageId !== "string" || entry.pageId.length === 0 || entry.pageId.length > MAX_LABEL_CHARS || entry.extensionId.length === 0 || entry.extensionId.length > MAX_LABEL_CHARS) return undefined;
        if (!isExtensionId(entry.extensionId) || !EXTENSION_PAGE_ID_PATTERN.test(entry.pageId)) return undefined;
        if (entry.href !== `/x/${encodeURIComponent(entry.extensionId)}/${encodeURIComponent(entry.pageId)}`) return undefined;
        if (entry.preferredArea !== undefined && !isVeraPageArea(entry.preferredArea)) return undefined;
        pages.push({
            label: entry.label.slice(0, MAX_LABEL_CHARS),
            path: entry.href,
            extensionId: entry.extensionId,
            pageId: entry.pageId,
            ...(entry.pane === true ? { pane: true as const } : {}),
            ...(entry.preferredArea === undefined ? {} : { preferredArea: entry.preferredArea }),
        });
    }
    return pages;
}

function isFields(value: unknown): value is Fields {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
