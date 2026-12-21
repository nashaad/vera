import { connectHost } from "../host/connection.ts";

export type PageServerUrlResult =
    | { readonly url: string }
    | { readonly unavailable: string };

export async function readPageServerUrlThroughHost(
    socketPath: string,
    responseTimeoutMs = 2_000,
): Promise<PageServerUrlResult> {
    const connection = await connectHost({ socketPath });
    connection.expectPeerClose();
    try {
        await connection.send({ type: "page_server_url" });
        const response = await connection.receiveWithin(
            responseTimeoutMs,
            "The host did not give the page server's address in time",
        );
        const record = typeof response === "object" && response !== null
            ? response as Record<string, unknown>
            : undefined;
        if (record?.type === "page_server_url" && typeof record.url === "string") {
            return { url: record.url };
        }
        if (
            record?.type === "page_server_unavailable"
            && typeof record.reason === "string"
        ) {
            return { unavailable: record.reason };
        }
        return {
            unavailable:
                "This page can't open. Restart the host to bring it back.",
        };
    } finally {
        connection.close();
    }
}

// The page server only answers requests that name a loopback host, so only those are framed.
const PAGE_SERVER_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);

// The base URL with a trailing slash, or undefined for anything but plain http on a loopback host.
export function pageServerBase(value: string): string | undefined {
    let parsed: URL;
    try {
        parsed = new URL(value);
    } catch {
        return undefined;
    }
    if (parsed.protocol !== "http:" || !PAGE_SERVER_HOSTS.has(parsed.hostname) || parsed.port === "") return undefined;
    return `${parsed.origin}/`;
}
