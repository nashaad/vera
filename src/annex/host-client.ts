import { connectHost } from "../host/connection.ts";

export type AnnexUrlResult =
    | { readonly url: string }
    | { readonly unavailable: string };

export async function readAnnexUrlThroughHost(
    socketPath: string,
    responseTimeoutMs = 2_000,
): Promise<AnnexUrlResult> {
    const connection = await connectHost({ socketPath });
    connection.expectPeerClose();
    try {
        await connection.send({ type: "annex_url" });
        const response = await connection.receiveWithin(
            responseTimeoutMs,
            "Host annex deadline exceeded",
        );
        const record = typeof response === "object" && response !== null
            ? response as Record<string, unknown>
            : undefined;
        if (record?.type === "annex_url" && typeof record.url === "string") {
            return { url: record.url };
        }
        if (
            record?.type === "annex_unavailable"
            && typeof record.reason === "string"
        ) {
            return { unavailable: record.reason };
        }
        return {
            unavailable:
                "This host does not serve an annex. Restart the host to bring it back.",
        };
    } finally {
        connection.close();
    }
}

// The annex only answers requests that name a loopback host, so only those are framed.
const ANNEX_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);

// The base URL with a trailing slash, or undefined for anything but plain http on a loopback host.
export function annexBase(value: string): string | undefined {
    let parsed: URL;
    try {
        parsed = new URL(value);
    } catch {
        return undefined;
    }
    if (parsed.protocol !== "http:" || !ANNEX_HOSTS.has(parsed.hostname) || parsed.port === "") return undefined;
    return `${parsed.origin}/`;
}
