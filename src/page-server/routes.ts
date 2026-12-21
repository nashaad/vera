
export interface PageServerRequestContext {
    readonly request: Request;
    readonly url: URL;
}

export interface PageServerRoute {
    readonly match: (pathname: string) => boolean;
    readonly handle: (
        context: PageServerRequestContext,
    ) => Promise<Response> | Response;
}

export function exactRoute(
    path: string,
    handle: PageServerRoute["handle"],
): PageServerRoute {
    return {
        match: (pathname) => pathname === path,
        handle,
    };
}

export function prefixRoute(
    prefix: string,
    handle: PageServerRoute["handle"],
): PageServerRoute {
    return {
        match: (pathname) => pathname.startsWith(prefix),
        handle,
    };
}

export function dispatchPageServerRoute(
    routes: readonly PageServerRoute[],
    request: Request,
): Promise<Response> | Response {
    const url = new URL(request.url);
    for (const route of routes) {
        if (route.match(url.pathname)) {
            return route.handle({ request, url });
        }
    }
    return new Response("Not found", { status: 404 });
}
