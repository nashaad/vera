import { join } from "node:path";

import { packedPageServerRoot } from "../release/layout.ts";
import { createAuthStorage } from "../providers/auth-storage.ts";
import { createOpenAICodexLimitsReader } from "../providers/openai-codex-limits.ts";
import type { SubscriptionLimits } from "../providers/subscription-limits.ts";
import { extensionPageRoutes } from "./extension-pages.ts";
import { refuseForeignRequest } from "./request-guard.ts";
import { foldRunDetail, foldRunRows, readRunBlob } from "./runs-report.ts";
import {
    dispatchPageServerRoute,
    exactRoute,
    prefixRoute,
    type PageServerRoute,
} from "./routes.ts";
import {
    foldUsageLifetime,
    foldUsageReport,
    foldUsageSessionDetail,
    UsageLifetimeCache,
    isUsageWindowId,
    type UsageReport,
    type UsageWindowId,
} from "./usage-report.ts";
import { isUsageSessionId } from "./usage-ids.ts";

export interface PageServer {
    readonly url: string;
    readonly port: number;
    close(): Promise<void>;
}

export interface StartPageServerOptions {
    readonly sessionDirectory: string;
    readonly catalogCacheDir?: string;
    readonly modelPricesPath?: string;
    readonly reviewLogPath?: string;
    readonly authStoragePath?: string;
    readonly readSubscriptionLimits?: () => Promise<readonly SubscriptionLimits[]>;
    /** Halcyon file journals. Without it the runs page lists nothing. */
    readonly workflowDirectory?: string;
    readonly webRoot?: string;
    readonly hostname?: string;
    readonly port?: number;
    /** When `port` is taken, listen on any free port instead of failing. */
    readonly anyPortIfBusy?: boolean;
    readonly fold?: (window: UsageWindowId) => Promise<UsageReport>;
    /** Extra pages. Adding one must not require a change under src/host/. */
    readonly extraRoutes?: readonly PageServerRoute[];
    /** Extension directories whose manifests contribute pages. */
    readonly extensionDirectories?: readonly string[];
    /** Lets page servers call their extension's host handlers. */
    readonly hostSocketPath?: string;
    readonly extensionCallCredential?: string;
}

interface PackedPageServerAssets {
    readonly html: string;
    readonly js: string;
    readonly css: string;
}

export async function startPageServer(
    options: StartPageServerOptions,
): Promise<PageServer> {
    const hostname = options.hostname ?? "127.0.0.1";
    const webRoot = options.webRoot ?? packedPageServerRoot();
    const fold = options.fold ?? ((window) => foldUsageReport({
        sessionDirectory: options.sessionDirectory,
        window,
        ...(options.catalogCacheDir === undefined
            ? {}
            : { catalogCacheDir: options.catalogCacheDir }),
        ...(options.modelPricesPath === undefined
            ? {}
            : { modelPricesPath: options.modelPricesPath }),
        ...(options.reviewLogPath === undefined
            ? {}
            : { reviewLogPath: options.reviewLogPath }),
        ...(options.workflowDirectory === undefined
            ? {}
            : { workflowDirectory: options.workflowDirectory }),
    }));
    const assets = await readPackedPageServerAssets(webRoot);
    const routes: PageServerRoute[] = [
        ...usageRoutes(options, assets, fold),
        ...runRoutes(options, assets),
        ...await extensionPageRoutes(
            options.extensionDirectories ?? [],
            assets.html,
            {
                ...(options.hostSocketPath === undefined ? {} : { hostSocketPath: options.hostSocketPath }),
                ...(options.extensionCallCredential === undefined
                    ? {} : { extensionCallCredential: options.extensionCallCredential }),
            },
        ),
        ...(options.extraRoutes ?? []),
    ];
    const serveOn = (port: number) => Bun.serve({
        hostname,
        port,
        fetch(request) {
            const refused = refuseForeignRequest(request, server.port ?? 0);
            if (refused !== undefined) return refused;
            return dispatchPageServerRoute(routes, request);
        },
    });
    const server = listen(serveOn, options.port ?? 0, options.anyPortIfBusy === true);
    return {
        url: `http://${hostname}:${server.port}/`,
        port: server.port ?? 0,
        async close() {
            server.stop(true);
        },
    };
}

type BunServer = ReturnType<typeof Bun.serve>;

function listen(
    serveOn: (port: number) => BunServer,
    port: number,
    anyPortIfBusy: boolean,
): BunServer {
    try {
        return serveOn(port);
    } catch (error) {
        const code = (error as { code?: unknown }).code;
        if (!anyPortIfBusy || port === 0 || code !== "EADDRINUSE") throw error;
        return serveOn(0);
    }
}

function usageRoutes(
    options: StartPageServerOptions,
    assets: PackedPageServerAssets,
    fold: (window: UsageWindowId) => Promise<UsageReport>,
): readonly PageServerRoute[] {
    const readLimits = options.readSubscriptionLimits ?? subscriptionReader(options.authStoragePath);
    const lifetimeCache = new UsageLifetimeCache();
    return [
        exactRoute("/usage", () => new Response(assets.html, {
            headers: { "content-type": "text/html; charset=utf-8" },
        })),
        exactRoute("/main.js", () => new Response(assets.js, {
            headers: { "content-type": "text/javascript; charset=utf-8" },
        })),
        exactRoute("/styles.css", () => new Response(assets.css, {
            headers: { "content-type": "text/css; charset=utf-8" },
        })),
        exactRoute("/api/usage", async ({ url }) => {
            const raw = url.searchParams.get("window") ?? "7d";
            if (!isUsageWindowId(raw)) {
                return Response.json(
                    { error: "unknown window" },
                    { status: 400 },
                );
            }
            const report = await fold(raw);
            return Response.json(report, {
                headers: { "cache-control": "no-store" },
            });
        }),
        exactRoute("/api/usage/lifetime", async ({ url }) => {
            const sessionId = url.searchParams.get("session");
            if (!isUsageSessionId(sessionId)) {
                return Response.json(
                    { error: "unknown session" },
                    { status: 400 },
                );
            }
            const lifetime = await foldUsageLifetime({
                sessionDirectory: options.sessionDirectory,
                sessionId,
                includeSubagents: url.searchParams.get("subagents") === "1",
                cache: lifetimeCache,
            });
            if (lifetime === undefined) {
                return Response.json(
                    { error: "unknown session" },
                    { status: 404 },
                );
            }
            return Response.json(lifetime, {
                headers: { "cache-control": "no-store" },
            });
        }),
        exactRoute("/api/usage/subscriptions", async () => {
            let limits: readonly SubscriptionLimits[] = [];
            try {
                limits = await readLimits();
            } catch {
            }
            return Response.json({ limits }, {
                headers: { "cache-control": "no-store" },
            });
        }),
        prefixRoute("/api/usage/session/", async ({ url }) => {
            const sessionMatch = /^\/api\/usage\/session\/([^/]+)$/.exec(
                url.pathname,
            );
            if (sessionMatch === null) {
                return new Response("Not found", { status: 404 });
            }
            const raw = url.searchParams.get("window") ?? "7d";
            if (!isUsageWindowId(raw)) {
                return Response.json(
                    { error: "unknown window" },
                    { status: 400 },
                );
            }
            const detail = await foldUsageSessionDetail({
                sessionDirectory: options.sessionDirectory,
                window: raw,
                sessionId: decodeURIComponent(sessionMatch[1] ?? ""),
                ...(options.catalogCacheDir === undefined
                    ? {}
                    : { catalogCacheDir: options.catalogCacheDir }),
                ...(options.modelPricesPath === undefined
                    ? {}
                    : { modelPricesPath: options.modelPricesPath }),
                ...(options.reviewLogPath === undefined
                    ? {}
                    : { reviewLogPath: options.reviewLogPath }),
            });
            if (detail === undefined) {
                return Response.json(
                    { error: "unknown session" },
                    { status: 404 },
                );
            }
            return Response.json(detail, {
                headers: { "cache-control": "no-store" },
            });
        }),
    ];
}

function subscriptionReader(
    authStoragePath: string | undefined,
): () => Promise<readonly SubscriptionLimits[]> {
    if (authStoragePath === undefined) return async () => [];
    const read = createOpenAICodexLimitsReader({
        authStorage: createAuthStorage({ path: authStoragePath }),
    });
    return async () => {
        const limits = await read();
        return limits === null ? [] : [limits];
    };
}

function runRoutes(
    options: StartPageServerOptions,
    assets: PackedPageServerAssets,
): readonly PageServerRoute[] {
    const directory = options.workflowDirectory;
    return [
        exactRoute("/runs", () => new Response(assets.html, {
            headers: { "content-type": "text/html; charset=utf-8" },
        })),
        exactRoute("/api/runs", () => Response.json(
            { rows: directory === undefined ? [] : foldRunRows(directory) },
            { headers: { "cache-control": "no-store" } },
        )),
        prefixRoute("/api/runs/", ({ url }) => {
            const blob = /^\/api\/runs\/([^/]+)\/blobs\/([^/]+)$/.exec(url.pathname);
            if (blob !== null && directory !== undefined) {
                const value = readRunBlob(
                    directory,
                    decodeURIComponent(blob[1] ?? ""),
                    decodeURIComponent(blob[2] ?? ""),
                );
                return value === undefined
                    ? Response.json({ error: "unknown blob" }, { status: 404 })
                    : Response.json({ value }, {
                        headers: { "cache-control": "no-store" },
                    });
            }
            const match = /^\/api\/runs\/([^/]+)$/.exec(url.pathname);
            if (match === null || directory === undefined) {
                return new Response("Not found", { status: 404 });
            }
            const detail = foldRunDetail(
                directory,
                decodeURIComponent(match[1] ?? ""),
            );
            if (detail === undefined) {
                return Response.json({ error: "unknown run" }, { status: 404 });
            }
            return Response.json(detail, {
                headers: { "cache-control": "no-store" },
            });
        }),
    ];
}

async function readPackedPageServerAssets(webRoot: string): Promise<PackedPageServerAssets> {
    const html = await readPackedAsset(webRoot, "index.html");
    const js = await readPackedAsset(webRoot, "main.js");
    const css = await readPackedAsset(webRoot, "styles.css");
    return { html, js, css };
}

async function readPackedAsset(webRoot: string, name: string): Promise<string> {
    const path = join(webRoot, name);
    const file = Bun.file(path);
    if (!(await file.exists())) {
        throw new Error(`Packed page server asset missing: ${path}`);
    }
    try {
        return await file.text();
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Packed page server asset unreadable: ${path}: ${reason}`);
    }
}
