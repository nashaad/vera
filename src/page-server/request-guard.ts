// Every request must name one of these hosts. A request that can change state
// and carries an Origin must come from the page server's own origin.
export const PAGE_SERVER_HOSTNAMES: readonly string[] = [
    "127.0.0.1",
    "localhost",
    "vera.localhost",
    "[::1]",
];

const FRAME_DESTINATIONS: ReadonlySet<string> = new Set(["iframe", "frame", "embed", "object", "fencedframe"]);

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

export function refuseForeignRequest(
    request: Request,
    port: number,
): Response | undefined {
    const host = request.headers.get("host");
    if (host === null || !isPageServerHost(host)) {
        return new Response(
            "This server answers only at 127.0.0.1, localhost and vera.localhost.\n",
            { status: 421 },
        );
    }
    if (isFramedByAnotherSite(request)) {
        return new Response("This server's pages cannot be shown inside another site.\n", {
            status: 403,
        });
    }
    if (SAFE_METHODS.has(request.method)) {
        return undefined;
    }
    const origin = request.headers.get("origin");
    if (origin !== null && !isPageServerOrigin(origin, port)) {
        return new Response("This server refuses requests from other sites.\n", {
            status: 403,
        });
    }
    return undefined;
}

// A site that shows a page in a hidden frame can get the user to click in it.
// The desktop shows these pages in frames of its own, so Electron is let through.
function isFramedByAnotherSite(request: Request): boolean {
    const site = request.headers.get("sec-fetch-site");
    if (site !== "cross-site" && site !== "same-site") return false;
    if (/\bElectron\//.test(request.headers.get("user-agent") ?? "")) return false;
    return FRAME_DESTINATIONS.has(request.headers.get("sec-fetch-dest") ?? "");
}

function isPageServerHost(host: string): boolean {
    const parsed = parseUrl(`http://${host}`);
    return parsed !== undefined && PAGE_SERVER_HOSTNAMES.includes(parsed.hostname);
}

function isPageServerOrigin(origin: string, port: number): boolean {
    const parsed = parseUrl(origin);
    return parsed !== undefined
        && parsed.protocol === "http:"
        && PAGE_SERVER_HOSTNAMES.includes(parsed.hostname)
        && parsed.port === String(port);
}

function parseUrl(text: string): URL | undefined {
    try {
        return new URL(text);
    } catch {
        return undefined;
    }
}
