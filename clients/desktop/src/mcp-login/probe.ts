export type McpProbeStatus = "ok" | "expired" | "unreachable";

export interface McpProbeOptions {
    readonly url: string;
    readonly accessToken: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly timeoutMs?: number;
}

/**
 * Asks the MCP server to initialize with the stored token. It never refreshes:
 * a refresh here would rotate the same token the host is about to use.
 */
export async function probeMcpServer(
    options: McpProbeOptions,
): Promise<McpProbeStatus> {
    const controller = new AbortController();
    const timer = setTimeout(
        () => controller.abort(),
        options.timeoutMs ?? 3_000,
    );
    try {
        const response = await fetch(options.url, {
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
