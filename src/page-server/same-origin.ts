export function isSafeMethod(method: string): boolean {
    return method === "GET" || method === "HEAD";
}

// A loopback port is reachable from any tab, so writes must come from the page.
export function isSameOrigin(request: Request, url: URL): boolean {
    const origin = request.headers.get("origin");
    if (origin !== null) return origin === url.origin;
    return request.headers.get("sec-fetch-site") === "same-origin";
}
