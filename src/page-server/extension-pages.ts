import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { isPageRoutePath, type PageLibraryContribution } from "../extensions/contributions.ts";
import { includedExtensions } from "../extensions/included.ts";
import { loadExtensionManifest, realFileWithin } from "../extensions/manifest.ts";
import { canonicalExtensionPath } from "../extensions/plugin-paths.ts";
import { extensionStorage } from "../extensions/storage.ts";
import { callExtensionThroughHost, requestExtensionPageThroughHost } from "../host/extension-request-client.ts";
import type {
    VeraEditorPage,
    VeraEditorPageBatch,
    VeraEditorPageListOptions,
    VeraPageApi,
    VeraPageModule,
    VeraPageRouteHandler,
    VeraPageArea,
} from "../sdk/pages.ts";
import type { JsonValue } from "../sdk/hooks.ts";
import { markdownBlocks } from "./markdown-blocks.ts";
import { collectLibraryItems, parseLibraryLimit, type LibrarySource } from "./library-items.ts";
import { libraryActionRoute, type LibraryActionPage } from "./library-actions.ts";
import { isSafeMethod, isSameOrigin } from "./same-origin.ts";
import { exactRoute, prefixRoute, type PageServerRoute } from "./routes.ts";

const HOST_REQUEST_TIMEOUT_MS = 30_000;

export interface ExtensionPageSummary {
    readonly extensionId: string;
    readonly pageId: string;
    readonly label: string;
    readonly href: string;
    readonly pane?: true;
    readonly preferredArea?: VeraPageArea;
    readonly place?: "library";
    readonly layout?: "full";
    readonly library?: PageLibraryContribution;
    // The page is part of Vera. Decided by the extension's directory, never by its manifest.
    readonly shipped?: true;
}

interface LoadedPage {
    readonly summary: ExtensionPageSummary;
    readonly editorFor?: string;
    readonly browserPath: string;
    readonly handlers: ReadonlyMap<string, VeraPageRouteHandler>;
}

export interface ExtensionPageOptions {
    /** The host that spawned this page server. Without it, `page.host.request` rejects. */
    readonly hostSocketPath?: string;
    readonly extensionCallCredential?: string;
    readonly log?: (message: string) => void;
}

export async function extensionPageRoutes(
    directories: readonly string[],
    html: string,
    options: ExtensionPageOptions = {},
): Promise<readonly PageServerRoute[]> {
    const log = options.log ?? ((message: string) => {
        process.stderr.write(`vera-page-server: ${message}\n`);
    });
    const pages = new Map<string, LoadedPage>();
    for (const directory of directories) {
        for (const page of await loadPages(directory, pages, options.hostSocketPath, options.extensionCallCredential, log)) {
            pages.set(pageKey(page.summary.extensionId, page.summary.pageId), page);
        }
    }
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const actionRoute = libraryActionRoute((extensionId, pageId) => actionPage(pages, extensionId, pageId), log);
    return [
        exactRoute("/api/pages", () => Response.json(
            { pages: [...pages.values()].map((page) => page.summary) },
            { headers: { "cache-control": "no-store" } },
        )),
        exactRoute("/api/library", ({ request, url }) => libraryRoute(pages, request, url, log)),
        exactRoute("/api/library/action", ({ request, url }) => actionRoute(request, url)),
        prefixRoute("/x/", async ({ request, url }) => {
            const match = /^\/x\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(url.pathname);
            const page = match === null
                ? undefined
                : pages.get(pageKey(decodeURIComponent(match[1] ?? ""), match[2] ?? ""));
            if (match === null || page === undefined) {
                return new Response("Not found", { status: 404 });
            }
            const rest = match[3] ?? "";
            if (rest === "") {
                return new Response(html, {
                    headers: { "content-type": "text/html; charset=utf-8" },
                });
            }
            if (rest === "page.js") {
                const source = await Bun.file(page.browserPath).text();
                return new Response(transpiler.transformSync(source), {
                    headers: {
                        "content-type": "text/javascript; charset=utf-8",
                        "cache-control": "no-store",
                    },
                });
            }
            if (!rest.startsWith("api/")) {
                return new Response("Not found", { status: 404 });
            }
            const handler = page.handlers.get(rest.slice("api/".length));
            if (handler === undefined) {
                return new Response("Not found", { status: 404 });
            }
            if (!isSafeMethod(request.method) && !isSameOrigin(request, url)) {
                return new Response("Forbidden", { status: 403 });
            }
            try {
                return await handler(request, url);
            } catch (error) {
                log(`${page.summary.extensionId}/${page.summary.pageId}: ${errorMessage(error)}`);
                return Response.json({ error: "page route failed" }, { status: 500 });
            }
        }),
    ];
}

function isShippedDirectory(directory: string): boolean {
    const path = canonicalExtensionPath(directory);
    return includedExtensions().some((extension) => canonicalExtensionPath(extension.path) === path);
}

async function loadPages(
    directory: string,
    pages: ReadonlyMap<string, LoadedPage>,
    hostSocketPath: string | undefined,
    extensionCallCredential: string | undefined,
    log: (message: string) => void,
): Promise<readonly LoadedPage[]> {
    let manifest;
    try {
        manifest = loadExtensionManifest(directory);
    } catch (error) {
        log(`skipped extension pages in ${directory}: ${errorMessage(error)}`);
        return [];
    }
    const extensionId = manifest.manifest.id;
    const shipped = isShippedDirectory(directory);
    const loaded: LoadedPage[] = [];
    for (const contribution of manifest.manifest.contributes.pages) {
        try {
            const serverPath = realFileWithin(
                manifest.directory,
                resolve(manifest.directory, contribution.server),
                "page module",
            );
            const browserPath = realFileWithin(
                manifest.directory,
                resolve(manifest.directory, contribution.browser),
                "page module",
            );
            const handlers = new Map<string, VeraPageRouteHandler>();
            const api: VeraPageApi = Object.freeze({
                extensionId,
                pageId: contribution.id,
                storage: extensionStorage(extensionId),
                editors: Object.freeze({
                    list: (options?: VeraEditorPageListOptions) => listEditors(pages, extensionId, options),
                }),
                route(path: string, handler: VeraPageRouteHandler): void {
                    if (!isPageRoutePath(path)) {
                        throw new Error(`Invalid page route path: ${path}`);
                    }
                    handlers.set(path, handler);
                },
                markdownBlocks,
                host: Object.freeze({
                    async request(
                        name: string,
                        payload: JsonValue = null,
                        signal: AbortSignal = AbortSignal.timeout(HOST_REQUEST_TIMEOUT_MS),
                    ): Promise<JsonValue> {
                        if (hostSocketPath === undefined) {
                            throw new Error("This page server has no host to ask");
                        }
                        return requestExtensionPageThroughHost(
                            hostSocketPath, extensionCallCredential, extensionId,
                            contribution.id, name, payload, signal,
                        );
                    },
                    async call(
                        targetExtensionId: string,
                        name: string,
                        payload: JsonValue = null,
                        signal: AbortSignal = AbortSignal.timeout(HOST_REQUEST_TIMEOUT_MS),
                    ): Promise<JsonValue> {
                        if (hostSocketPath === undefined) {
                            throw new Error("This page server has no host to ask");
                        }
                        return callExtensionThroughHost(
                            hostSocketPath, extensionCallCredential, extensionId,
                            targetExtensionId, name, payload, signal,
                        );
                    },
                }),
            });
            const module = await import(pathToFileURL(serverPath).href) as Partial<VeraPageModule>;
            if (typeof module.activatePage !== "function") {
                throw new Error("page server module must export activatePage");
            }
            await module.activatePage(api);
            loaded.push({
                summary: {
                    extensionId,
                    pageId: contribution.id,
                    label: contribution.label,
                    href: `/x/${encodeURIComponent(extensionId)}/${contribution.id}`,
                    ...(contribution.pane === true ? { pane: true as const } : {}),
                    ...(contribution.preferred_area === undefined ? {} : { preferredArea: contribution.preferred_area }),
                    ...(contribution.place === undefined ? {} : { place: contribution.place }),
                    ...(contribution.layout === undefined ? {} : { layout: contribution.layout }),
                    ...(contribution.library === undefined ? {} : { library: contribution.library }),
                    ...(shipped ? { shipped: true as const } : {}),
                },
                ...(contribution.editor_for === undefined ? {} : { editorFor: contribution.editor_for }),
                browserPath,
                handlers,
            });
        } catch (error) {
            log(`page ${extensionId}/${contribution.id} failed to load: ${errorMessage(error)}`);
        }
    }
    return loaded;
}

function listEditors(
    pages: ReadonlyMap<string, LoadedPage>,
    extensionId: string,
    options: VeraEditorPageListOptions = {},
): VeraEditorPageBatch {
    const offset = options.offset ?? 0;
    const limit = options.limit ?? 50;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new RangeError("Invalid editor page offset or limit");
    }
    const result: VeraEditorPage[] = [];
    let index = 0;
    for (const page of pages.values()) {
        if (page.editorFor !== extensionId) continue;
        if (index++ < offset) continue;
        if (result.length === limit) {
            return { pages: result, nextOffset: offset + result.length };
        }
        result.push({
            extensionId: page.summary.extensionId,
            pageId: page.summary.pageId,
            title: page.summary.label,
        });
    }
    return { pages: result, nextOffset: null };
}

function libraryRoute(
    pages: ReadonlyMap<string, LoadedPage>,
    request: Request,
    url: URL,
    log: (message: string) => void,
): Promise<Response> | Response {
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
    const limit = parseLibraryLimit(url.searchParams.get("limit"));
    if (limit === undefined) return Response.json({ error: "invalid limit" }, { status: 400 });
    const starredOnly = url.searchParams.get("starred") === "1";
    const sources = librarySources(pages, url.searchParams.get("page"), starredOnly);
    if (sources === undefined) return Response.json({ error: "unknown page" }, { status: 404 });
    return collectLibraryItems(sources, limit, log).then((answer) => Response.json(answer, {
        headers: { "cache-control": "no-store" },
    }));
}

// `page` is `<extensionId>/<pageId>`; without it every library page with items is read.
// Starred reads cover only the pages that declare `star`; a named page without it is unknown.
function librarySources(
    pages: ReadonlyMap<string, LoadedPage>,
    pageParam: string | null,
    starredOnly: boolean,
): readonly LibrarySource[] | undefined {
    if (pageParam === null) {
        return [...pages.values()].flatMap((page) => librarySource(page, starredOnly) ?? []);
    }
    const slash = pageParam.indexOf("/");
    const page = slash < 0 ? undefined : pages.get(pageKey(pageParam.slice(0, slash), pageParam.slice(slash + 1)));
    const source = page === undefined ? undefined : librarySource(page, starredOnly);
    return source === undefined ? undefined : [source];
}

function librarySource(page: LoadedPage, starredOnly: boolean): LibrarySource | undefined {
    const library = page.summary.library;
    const route = library?.items;
    if (route === undefined) return undefined;
    if (starredOnly && library?.star === undefined) return undefined;
    return {
        extensionId: page.summary.extensionId,
        pageId: page.summary.pageId,
        route,
        starred: starredOnly,
        handler: page.handlers.get(route),
    };
}

function actionPage(
    pages: ReadonlyMap<string, LoadedPage>,
    extensionId: string,
    pageId: string,
): LibraryActionPage | undefined {
    const page = pages.get(pageKey(extensionId, pageId));
    if (page === undefined) return undefined;
    return {
        extensionId: page.summary.extensionId,
        pageId: page.summary.pageId,
        library: page.summary.library,
        handlers: page.handlers,
    };
}

function pageKey(extensionId: string, pageId: string): string {
    return `${extensionId}\u0000${pageId}`;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
