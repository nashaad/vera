import { isPageRoutePath } from "../extensions/contributions.ts";
import type { VeraPageRouteHandler } from "../sdk/pages.ts";

export const LIBRARY_DEFAULT_LIMIT = 48;
export const LIBRARY_MAX_LIMIT = 200;
export const LIBRARY_PAGE_TIMEOUT_MS = 1_000;
const MAX_ID_CHARS = 200;
const MAX_TITLE_CHARS = 200;
const MAX_PREVIEW_CHARS = 300;
const MAX_EXCERPT_CHARS = 300;
const MAX_QUERY_KEYS = 8;

export interface LibrarySource {
    readonly extensionId: string;
    readonly pageId: string;
    readonly route: string;
    // Set when the read asks for starred items only; the page must honour `starred=1`.
    readonly starred?: boolean;
    readonly handler: VeraPageRouteHandler | undefined;
}

export interface LibraryItem {
    readonly extensionId: string;
    readonly pageId: string;
    readonly id: string;
    readonly title: string;
    readonly updatedAt: string;
    readonly query: Readonly<Record<string, string>>;
    readonly previewPath?: string;
    readonly excerpt?: string;
    readonly starred?: boolean;
}

export interface LibraryFailure {
    readonly extensionId: string;
    readonly pageId: string;
}

export interface LibraryAnswer {
    readonly items: readonly LibraryItem[];
    readonly total: number;
    readonly failed: readonly LibraryFailure[];
}

interface PageRead {
    readonly items: readonly LibraryItem[];
    readonly total: number;
}

/** The limit query value, or undefined when it is not a whole number from 1 to 200. */
export function parseLibraryLimit(value: string | null): number | undefined {
    if (value === null) return LIBRARY_DEFAULT_LIMIT;
    if (!/^\d+$/.test(value)) return undefined;
    const limit = Number(value);
    return limit >= 1 && limit <= LIBRARY_MAX_LIMIT ? limit : undefined;
}

export async function collectLibraryItems(
    sources: readonly LibrarySource[],
    limit: number,
    log: (message: string) => void,
): Promise<LibraryAnswer> {
    const reads = await Promise.all(sources.map((source) => readSource(source, limit, log)));
    const items: LibraryItem[] = [];
    const failed: LibraryFailure[] = [];
    let total = 0;
    reads.forEach((read, index) => {
        const source = sources[index]!;
        if (read === undefined) {
            failed.push({ extensionId: source.extensionId, pageId: source.pageId });
            return;
        }
        items.push(...read.items);
        total += read.total;
    });
    items.sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
    return { items: items.slice(0, limit), total, failed };
}

async function readSource(
    source: LibrarySource,
    limit: number,
    log: (message: string) => void,
): Promise<PageRead | undefined> {
    try {
        const body = await withTimeout(answerBody(source, limit), LIBRARY_PAGE_TIMEOUT_MS);
        return readBody(source, body);
    } catch (error) {
        log(`${source.extensionId}/${source.pageId}: ${errorMessage(error)}`);
        return undefined;
    }
}

async function answerBody(source: LibrarySource, limit: number): Promise<unknown> {
    if (source.handler === undefined) {
        throw new Error(`library route ${source.route} is not registered`);
    }
    const starred = source.starred === true ? "&starred=1" : "";
    const url = new URL(
        `http://localhost/x/${encodeURIComponent(source.extensionId)}/${source.pageId}/api/${source.route}?limit=${limit}${starred}`,
    );
    const response = await source.handler(new Request(url.href), url);
    if (!response.ok) {
        throw new Error(`library route answered ${response.status}`);
    }
    return response.json();
}

function readBody(source: LibrarySource, body: unknown): PageRead {
    if (!isRecord(body) || !Array.isArray(body.items) || !Number.isSafeInteger(body.total) || (body.total as number) < 0) {
        throw new Error("library items came back in the wrong shape");
    }
    const items: LibraryItem[] = [];
    for (const candidate of body.items) {
        const item = libraryItem(source, candidate);
        if (item === undefined) continue;
        if (source.starred === true && item.starred !== true) continue;
        items.push(item);
    }
    return { items, total: body.total as number };
}

// An item that fails any check is dropped; the rest of the page still lists.
function libraryItem(source: LibrarySource, value: unknown): LibraryItem | undefined {
    if (!isRecord(value)) return undefined;
    const { id, title, updatedAt, query, preview, excerpt, starred } = value;
    if (typeof id !== "string" || id.length < 1 || id.length > MAX_ID_CHARS) return undefined;
    if (typeof title !== "string") return undefined;
    if (typeof updatedAt !== "string" || Number.isNaN(Date.parse(updatedAt))) return undefined;
    const queryValues = queryFields(query);
    if (queryValues === undefined) return undefined;
    if (preview !== undefined && !isPreviewPath(preview)) return undefined;
    if (excerpt !== undefined && typeof excerpt !== "string") return undefined;
    if (starred !== undefined && typeof starred !== "boolean") return undefined;
    return {
        extensionId: source.extensionId,
        pageId: source.pageId,
        id,
        title: title.trim().slice(0, MAX_TITLE_CHARS) || "Untitled",
        updatedAt,
        query: queryValues,
        ...(preview === undefined ? {} : { previewPath: previewUrl(source, preview) }),
        ...(excerpt === undefined ? {} : { excerpt: excerpt.slice(0, MAX_EXCERPT_CHARS) }),
        ...(starred === undefined ? {} : { starred }),
    };
}

function queryFields(value: unknown): Readonly<Record<string, string>> | undefined {
    if (!isRecord(value)) return undefined;
    const entries = Object.entries(value);
    if (entries.length > MAX_QUERY_KEYS) return undefined;
    if (entries.some(([, text]) => typeof text !== "string")) return undefined;
    return Object.fromEntries(entries) as Readonly<Record<string, string>>;
}

// The route name is checked by the same rule as page routes; the query string after it is free text.
function isPreviewPath(value: unknown): value is string {
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_PREVIEW_CHARS) return false;
    if (value.startsWith("/") || value.includes("://")) return false;
    return isPageRoutePath(value.split("?")[0] ?? "");
}

function previewUrl(source: LibrarySource, preview: string): string {
    return `/x/${encodeURIComponent(source.extensionId)}/${source.pageId}/api/${preview}`;
}

export class LibraryTimeoutError extends Error {}

// The work keeps running after the timeout; only the answer stops waiting for it.
export async function withTimeout<T>(work: Promise<T>, milliseconds: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
            () => reject(new LibraryTimeoutError(`library route did not answer within ${milliseconds} ms`)),
            milliseconds,
        );
    });
    try {
        return await Promise.race([work, expired]);
    } finally {
        clearTimeout(timer);
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
