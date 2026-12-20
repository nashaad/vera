import type { VeraAnnexPageApi, VeraAnnexRouteHandler } from "../../src/sdk/annex-pages.ts";

interface LoadedRoutes {
    readonly handlers: Map<string, VeraAnnexRouteHandler>;
    readonly dispose: () => Promise<void>;
}

export function activatePage(page: VeraAnnexPageApi): () => Promise<void> {
    let loading: Promise<LoadedRoutes> | undefined;
    let disposal: Promise<void> | undefined;
    let disposed = false;
    function load(): Promise<LoadedRoutes> {
        loading ??= import("./page-routes.ts").then(module => {
            const handlers = new Map<string, VeraAnnexRouteHandler>();
            const dispose = module.activatePage({ ...page, route: (name, handler) => { handlers.set(name, handler); } });
            return { handlers, dispose };
        }).catch((error: unknown) => {
            loading = undefined;
            throw error;
        });
        return loading;
    }
    for (const name of [
        "read", "image", "image-upload",
        "editors", "editor-default", "view-preference", "note-width", "discovery-layout", "library", "discover", "list", "head", "changes", "save", "create", "rename", "delete", "trash",
        "history", "revision", "restore", "conflicts", "resolve", "resolve-link", "backlinks",
        "editor", "suggest-titles", "broken-links", "block-id", "restore-block", "bundle",
    ]) {
        page.route(name, async (request, url) => {
            if (disposed) throw new Error("page is disposed");
            const routes = await load();
            if (disposed) throw new Error("page is disposed");
            return routes.handlers.get(name)!(request, url);
        });
    }
    return () => {
        if (disposal === undefined) {
            disposed = true;
            disposal = (async () => {
                const routes = await loading?.catch(() => undefined);
                await routes?.dispose();
            })();
        }
        return disposal;
    };
}
