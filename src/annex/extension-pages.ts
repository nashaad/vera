import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadExtensionManifest, realFileWithin } from "../extensions/manifest.ts";
import { extensionStorage } from "../extensions/storage.ts";
import { callExtensionThroughHost, requestExtensionPageThroughHost } from "../host/extension-request-client.ts";
import type {
    VeraAnnexEditorPage,
    VeraAnnexEditorPageBatch,
    VeraAnnexEditorPageListOptions,
    VeraAnnexPageApi,
    VeraAnnexPageModule,
    VeraAnnexRouteHandler,
    VeraPageArea,
} from "../sdk/annex-pages.ts";
import type { JsonValue } from "../sdk/hooks.ts";
import { markdownBlocks } from "./markdown-blocks.ts";
import { exactRoute, prefixRoute, type AnnexRoute } from "./routes.ts";

const API_PATH_PATTERN = /^[a-z0-9][a-z0-9/_-]*$/i;
const HOST_REQUEST_TIMEOUT_MS = 30_000;

export interface ExtensionPageSummary {
    readonly extensionId: string;
    readonly pageId: string;
    readonly label: string;
    readonly href: string;
    readonly pane?: true;
    readonly preferredArea?: VeraPageArea;
}

interface LoadedPage {
    readonly summary: ExtensionPageSummary;
    readonly editorFor?: string;
    readonly browserPath: string;
    readonly handlers: ReadonlyMap<string, VeraAnnexRouteHandler>;
}

export interface ExtensionPageOptions {
    /** The host that spawned this annex. Without it, `page.host.request` rejects. */
    readonly hostSocketPath?: string;
    readonly extensionCallCredential?: string;
    readonly log?: (message: string) => void;
}

export async function extensionPageRoutes(
    directories: readonly string[],
    html: string,
    options: ExtensionPageOptions = {},
): Promise<readonly AnnexRoute[]> {
    const log = options.log ?? ((message: string) => {
        process.stderr.write(`vera-annex: ${message}\n`);
    });
    const pages = new Map<string, LoadedPage>();
    for (const directory of directories) {
        for (const page of await loadPages(directory, pages, options.hostSocketPath, options.extensionCallCredential, log)) {
            pages.set(pageKey(page.summary.extensionId, page.summary.pageId), page);
        }
    }
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    return [
        exactRoute("/api/pages", () => Response.json(
            { pages: [...pages.values()].map((page) => page.summary) },
            { headers: { "cache-control": "no-store" } },
        )),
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
            const handlers = new Map<string, VeraAnnexRouteHandler>();
            const api: VeraAnnexPageApi = Object.freeze({
                extensionId,
                pageId: contribution.id,
                storage: extensionStorage(extensionId),
                editors: Object.freeze({
                    list: (options?: VeraAnnexEditorPageListOptions) => listEditors(pages, extensionId, options),
                }),
                route(path: string, handler: VeraAnnexRouteHandler): void {
                    if (!API_PATH_PATTERN.test(path) || path.split("/").includes("..")) {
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
                            throw new Error("This annex has no host to ask");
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
                            throw new Error("This annex has no host to ask");
                        }
                        return callExtensionThroughHost(
                            hostSocketPath, extensionCallCredential, extensionId,
                            targetExtensionId, name, payload, signal,
                        );
                    },
                }),
            });
            const module = await import(pathToFileURL(serverPath).href) as Partial<VeraAnnexPageModule>;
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
    options: VeraAnnexEditorPageListOptions = {},
): VeraAnnexEditorPageBatch {
    const offset = options.offset ?? 0;
    const limit = options.limit ?? 50;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new RangeError("Invalid editor page offset or limit");
    }
    const result: VeraAnnexEditorPage[] = [];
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

function pageKey(extensionId: string, pageId: string): string {
    return `${extensionId}\u0000${pageId}`;
}

function isSafeMethod(method: string): boolean {
    return method === "GET" || method === "HEAD";
}

// A loopback port is reachable from any tab, so writes must come from the page.
function isSameOrigin(request: Request, url: URL): boolean {
    const origin = request.headers.get("origin");
    if (origin !== null) return origin === url.origin;
    return request.headers.get("sec-fetch-site") === "same-origin";
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
