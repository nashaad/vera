import { PAGE_SERVER_BUILT_IN_PAGES } from "../../../src/page-server/built-in-pages.ts";
import { pageServerBase, readPageServerUrlThroughHost } from "../../../src/page-server/host-client.ts";
import { isPageRoutePath } from "../../../src/extensions/contributions.ts";
import { EXTENSION_PAGE_ID_PATTERN, isExtensionId } from "../../../src/extensions/extension-id.ts";
import { isVeraPageArea } from "../../../src/sdk/page-open.ts";
import type {
    LibraryItem,
    LibraryItemActionRequest,
    LibraryItemActionResult,
    LibraryItemsAnswer,
    LibraryItemsRequest,
    LibraryItemsResult,
    ServedPage,
    ServedPageLibrary,
    ServedPageLibraryNew,
    ServedPagesResult,
} from "../../ui/src/protocol/bridge.ts";

const HOST_TIMEOUT_MS = 5_000;
const PAGES_TIMEOUT_MS = 5_000;
const LIBRARY_TIMEOUT_MS = 5_000;
// One entry per page an enabled extension adds; more than this is a reply this client refuses.
const MAX_PAGES = 200;
const MAX_LABEL_CHARS = 200;
const MAX_PATH_CHARS = 2_000;
const MAX_LIBRARY_LABEL_CHARS = 40;
const MAX_LIBRARY_QUERY_KEYS = 8;
const MAX_LIBRARY_LIMIT = 200;
const MAX_LIBRARY_ID_CHARS = 200;
const MAX_LIBRARY_EXCERPT_CHARS = 300;
// The aggregator caps a preview route at 300 chars, then prefixes /x/<extension>/<page>/api/.
// Extension ids are capped at 256 by the host protocol; page ids by EXTENSION_PAGE_ID_PATTERN (32 chars).
const MAX_EXTENSION_ID_CHARS = 256;
const MAX_PAGE_ID_CHARS = 32;
const MAX_LIBRARY_PREVIEW_ROUTE_CHARS = 300;
const LIBRARY_PREVIEW_PREFIX_CHARS = "/x/".length + MAX_EXTENSION_ID_CHARS + "/".length + MAX_PAGE_ID_CHARS + "/api/".length;
const MAX_LIBRARY_PREVIEW_CHARS = LIBRARY_PREVIEW_PREFIX_CHARS + MAX_LIBRARY_PREVIEW_ROUTE_CHARS;
const MAX_PREVIEW_BYTES = 100_000;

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

// Reads the items of the Library pages. The renderer cannot reach the page server, so the host asks for them.
export async function readLibraryItems(base: string, request: LibraryItemsRequest): Promise<LibraryItemsResult> {
    const query = new URLSearchParams({ limit: String(request.limit) });
    if (request.page !== undefined) query.set("page", request.page);
    if (request.starred === true) query.set("starred", "1");
    const address = pageServerAddress(base, `/api/library?${query.toString()}`);
    if (address === undefined) return { ok: false, reason: "The library address is not on the page server." };
    try {
        const response = await fetch(address, { signal: AbortSignal.timeout(LIBRARY_TIMEOUT_MS) });
        if (!response.ok) return { ok: false, reason: `The library request failed with status ${response.status}.` };
        const answer = parseLibraryAnswer(await response.json(), base);
        return answer === undefined
            ? { ok: false, reason: "The library came back in a form this window could not read." }
            : { ok: true, url: base, ...answer };
    } catch (error) {
        return { ok: false, reason: error instanceof Error && error.message.length > 0 ? error.message : "The library did not load." };
    }
}

// The text of one preview. Only a small SVG from the page's own API route is returned.
export async function readLibraryPreview(base: string, previewPath: unknown): Promise<string | undefined> {
    if (!isLibraryPreviewPath(previewPath)) return undefined;
    const address = pageServerAddress(base, previewPath);
    if (address === undefined) return undefined;
    try {
        const response = await fetch(address, { signal: AbortSignal.timeout(LIBRARY_TIMEOUT_MS) });
        if (!response.ok || !(response.headers.get("content-type") ?? "").includes("image/svg+xml")) return undefined;
        return await readCappedText(response);
    } catch {
        return undefined;
    }
}

// Stops reading as soon as the body passes the cap, so an oversized preview is never held whole.
async function readCappedText(response: Response): Promise<string | undefined> {
    const declared = response.headers.get("content-length");
    if (declared !== null && Number(declared) > MAX_PREVIEW_BYTES) {
        await response.body?.cancel();
        return undefined;
    }
    const reader = response.body?.getReader();
    if (reader === undefined) return "";
    const decoder = new TextDecoder();
    let text = "";
    let received = 0;
    let chunk = await reader.read();
    while (!chunk.done) {
        received += chunk.value.byteLength;
        if (received > MAX_PREVIEW_BYTES) {
            await reader.cancel();
            return undefined;
        }
        text += decoder.decode(chunk.value, { stream: true });
        chunk = await reader.read();
    }
    return text + decoder.decode();
}

// Deletes, stars or unstars one item. The page server checks the origin, so the request names the base origin.
export async function libraryItemAction(base: string, request: LibraryItemActionRequest): Promise<LibraryItemActionResult> {
    const address = pageServerAddress(base, "/api/library/action");
    if (address === undefined) return { ok: false, reason: "The library action address is not on the page server." };
    try {
        const response = await fetch(address, {
            method: "POST",
            headers: { "content-type": "application/json", origin: new URL(base).origin },
            body: JSON.stringify(request),
            signal: AbortSignal.timeout(LIBRARY_TIMEOUT_MS),
        });
        return response.ok ? { ok: true } : { ok: false, reason: `The library action failed with status ${response.status}.` };
    } catch (error) {
        return { ok: false, reason: error instanceof Error && error.message.length > 0 ? error.message : "The library action did not complete." };
    }
}

// The renderer's request is checked here, before it reaches the page server.
export function parseLibraryRequest(value: unknown): LibraryItemsRequest | undefined {
    if (!isFields(value) || typeof value.limit !== "number" || !Number.isSafeInteger(value.limit)) return undefined;
    if (value.limit < 1 || value.limit > MAX_LIBRARY_LIMIT) return undefined;
    if (value.starred !== undefined && typeof value.starred !== "boolean") return undefined;
    const starred = value.starred === undefined ? {} : { starred: value.starred };
    if (value.page === undefined) return { limit: value.limit, ...starred };
    if (typeof value.page !== "string" || value.page.length > MAX_LABEL_CHARS * 2 || !value.page.includes("/")) return undefined;
    return { limit: value.limit, page: value.page, ...starred };
}

// The renderer's action is checked here, before it reaches the page server.
export function parseLibraryActionRequest(value: unknown): LibraryItemActionRequest | undefined {
    if (!isFields(value)) return undefined;
    const { page, id, action } = value;
    if (typeof page !== "string" || page.length > MAX_LABEL_CHARS * 2 || !page.includes("/")) return undefined;
    if (typeof id !== "string" || id.length < 1 || id.length > MAX_LIBRARY_ID_CHARS) return undefined;
    if (action !== "delete" && action !== "star" && action !== "unstar") return undefined;
    return { page, id, action };
}

// A bad item is dropped on its own; only a wrong outer shape refuses the whole answer.
export function parseLibraryAnswer(value: unknown, base: string): Omit<LibraryItemsAnswer, "ok" | "url"> | undefined {
    if (!isFields(value) || !Array.isArray(value.items) || value.items.length > MAX_LIBRARY_LIMIT) return undefined;
    if (typeof value.total !== "number" || !Number.isSafeInteger(value.total) || value.total < 0) return undefined;
    if (!Array.isArray(value.failed) || value.failed.length > MAX_PAGES) return undefined;
    return {
        items: keepValid(value.items, (entry) => parseLibraryItem(entry, base)),
        total: value.total,
        failed: keepValid(value.failed, parseLibraryFailure),
    };
}

function keepValid<T>(entries: readonly unknown[], parse: (entry: unknown) => T | undefined): T[] {
    return entries.flatMap((entry) => {
        const parsed = parse(entry);
        return parsed === undefined ? [] : [parsed];
    });
}

function parseLibraryFailure(value: unknown): { extensionId: string; pageId: string } | undefined {
    if (!isFields(value)) return undefined;
    const { extensionId, pageId } = value;
    if (typeof extensionId !== "string" || typeof pageId !== "string" || !isPageKey(extensionId, pageId)) return undefined;
    return { extensionId, pageId };
}

function parseLibraryItem(value: unknown, base: string): LibraryItem | undefined {
    if (!isFields(value)) return undefined;
    const { extensionId, pageId } = value;
    if (typeof extensionId !== "string" || typeof pageId !== "string" || !isPageKey(extensionId, pageId)) return undefined;
    if (typeof value.id !== "string" || value.id.length < 1 || value.id.length > MAX_LIBRARY_ID_CHARS) return undefined;
    if (typeof value.title !== "string" || typeof value.updatedAt !== "string" || Number.isNaN(Date.parse(value.updatedAt))) return undefined;
    const query = parseStringFields(value.query, MAX_LIBRARY_QUERY_KEYS);
    if (query === undefined) return undefined;
    if (value.previewPath !== undefined && !isLibraryPreviewPath(value.previewPath)) return undefined;
    if (value.excerpt !== undefined && (typeof value.excerpt !== "string" || value.excerpt.length > MAX_LIBRARY_EXCERPT_CHARS)) return undefined;
    if (value.starred !== undefined && typeof value.starred !== "boolean") return undefined;
    return {
        extensionId,
        pageId,
        id: value.id,
        title: value.title,
        updatedAt: value.updatedAt,
        query,
        ...(typeof value.previewPath === "string" ? { previewPath: value.previewPath } : {}),
        ...(typeof value.excerpt === "string" ? { excerpt: value.excerpt } : {}),
        ...(typeof value.starred === "boolean" ? { starred: value.starred } : {}),
    };
}

const PREVIEW_PATH_PATTERN = /^\/x\/([^/?#]+)\/([^/?#]+)\/api\/([^?#]+)(\?[^#]*)?$/;

// A page's own API route with an optional query: /x/<extension>/<page>/api/<route>[?query].
function isLibraryPreviewPath(value: unknown): value is string {
    if (typeof value !== "string" || value.length > MAX_LIBRARY_PREVIEW_CHARS) return false;
    const match = PREVIEW_PATH_PATTERN.exec(value);
    if (match === null) return false;
    const [, extensionId = "", pageId = "", route = ""] = match;
    return extensionId.length <= MAX_EXTENSION_ID_CHARS
        && isExtensionId(extensionId)
        && EXTENSION_PAGE_ID_PATTERN.test(pageId)
        && isPageRoutePath(route);
}

function isPageKey(extensionId: string, pageId: string): boolean {
    return isExtensionId(extensionId)
        && EXTENSION_PAGE_ID_PATTERN.test(pageId);
}

function parseStringFields(value: unknown, maxKeys: number): Readonly<Record<string, string>> | undefined {
    if (!isFields(value)) return undefined;
    const entries = Object.entries(value);
    if (entries.length > maxKeys) return undefined;
    const fields: Record<string, string> = {};
    for (const [name, text] of entries) {
        if (typeof text !== "string") return undefined;
        fields[name] = text;
    }
    return fields;
}

function parseLibraryContribution(value: unknown): ServedPageLibrary | undefined {
    if (!isFields(value)) return undefined;
    const { items, delete: remove, star } = value;
    for (const route of [items, remove, star]) {
        if (route !== undefined && (typeof route !== "string" || !isPageRoutePath(route))) return undefined;
    }
    const created = value.new === undefined ? undefined : parseLibraryNew(value.new);
    if (value.new !== undefined && created === undefined) return undefined;
    return {
        ...(typeof items === "string" ? { items } : {}),
        ...(created === undefined ? {} : { new: created }),
        ...(typeof remove === "string" ? { delete: remove } : {}),
        ...(typeof star === "string" ? { star } : {}),
    };
}

function parseLibraryNew(value: unknown): ServedPageLibraryNew | undefined {
    if (!isFields(value) || typeof value.label !== "string") return undefined;
    const label = value.label.trim();
    if (label.length < 1 || label.length > MAX_LIBRARY_LABEL_CHARS) return undefined;
    const query = parseStringFields(value.query, MAX_LIBRARY_QUERY_KEYS);
    return query === undefined ? undefined : { label, query };
}

export function parseExtensionPages(value: unknown): readonly ServedPage[] | undefined {
    if (!Array.isArray(value) || value.length > MAX_PAGES) return undefined;
    const pages: ServedPage[] = [];
    for (const entry of value) {
        if (!isFields(entry) || typeof entry.label !== "string" || typeof entry.href !== "string" || typeof entry.extensionId !== "string" || typeof entry.pageId !== "string" || entry.pageId.length === 0 || entry.pageId.length > MAX_LABEL_CHARS || entry.extensionId.length === 0 || entry.extensionId.length > MAX_LABEL_CHARS) return undefined;
        if (!isExtensionId(entry.extensionId) || !EXTENSION_PAGE_ID_PATTERN.test(entry.pageId)) return undefined;
        if (entry.href !== `/x/${encodeURIComponent(entry.extensionId)}/${encodeURIComponent(entry.pageId)}`) return undefined;
        if (entry.preferredArea !== undefined && !isVeraPageArea(entry.preferredArea)) return undefined;
        if (entry.place !== undefined && entry.place !== "library") return undefined;
        const library = entry.library === undefined ? undefined : parseLibraryContribution(entry.library);
        if (entry.library !== undefined && (library === undefined || entry.place !== "library")) return undefined;
        pages.push({
            label: entry.label.slice(0, MAX_LABEL_CHARS),
            path: entry.href,
            extensionId: entry.extensionId,
            pageId: entry.pageId,
            ...(entry.pane === true ? { pane: true as const } : {}),
            ...(entry.preferredArea === undefined ? {} : { preferredArea: entry.preferredArea }),
            ...(entry.place === undefined ? {} : { place: "library" as const }),
            ...(library === undefined ? {} : { library }),
            ...(entry.shipped === true ? { shipped: true as const } : {}),
        });
    }
    return pages;
}

function isFields(value: unknown): value is Fields {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
