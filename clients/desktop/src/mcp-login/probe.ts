import { isNumericLoopbackHostname } from "../../../../src/net/loopback.ts";

export type McpProbeStatus = "ok" | "expired" | "unreachable";

export interface McpProbeOptions {
    readonly url: string;
    readonly accessToken: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly timeoutMs?: number;
}

// The bearer token is only ever sent to HTTPS, or to a numeric loopback
// address for local development. A hostname such as 127.evil.com is not
// loopback, and a URL with userinfo is refused too.
function probeableUrl(value: string): URL | undefined {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return undefined;
    }
    if (url.username.length > 0 || url.password.length > 0) return undefined;
    if (url.protocol === "https:") return url;
    if (url.protocol === "http:" && isNumericLoopbackHostname(url.hostname)) {
        return url;
    }
    return undefined;
}

/**
 * Asks the MCP server to initialize with the stored token. It never refreshes:
 * a refresh here would rotate the same token the host is about to use.
 */
export async function probeMcpServer(
    options: McpProbeOptions,
): Promise<McpProbeStatus> {
    const url = probeableUrl(options.url);
    if (url === undefined) return "unreachable";
    const controller = new AbortController();
    const timer = setTimeout(
        () => controller.abort(),
        options.timeoutMs ?? 3_000,
    );
    try {
        const response = await fetch(url, {
            method: "POST",
            headers: {
                ...(options.headers ?? {}),
                authorization: `Bearer ${options.accessToken}`,
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                    protocolVersion: "2025-06-18",
                    capabilities: {},
                    clientInfo: { name: "vera", version: "0.1.0" },
                },
            }),
            // A redirect must not carry the stored bearer token to another host.
            redirect: "error",
            signal: controller.signal,
        });
        if (response.status === 401 || response.status === 403) {
            return "expired";
        }
        return response.ok || response.status === 202 ? "ok" : "unreachable";
    } catch {
        return "unreachable";
    } finally {
        clearTimeout(timer);
    }
}
