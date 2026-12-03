import { randomUUID } from "node:crypto";
import { connectHost } from "./connection.ts";
import type { MessageSessionResult, MessageSessionsOrigin, MessageSessionsRequest } from "./protocol.ts";

export async function messageSessionsThroughHost(
    socketPath: string,
    sessionIds: readonly string[],
    text: string,
    origin: MessageSessionsOrigin,
): Promise<readonly MessageSessionResult[]> {
    const request: MessageSessionsRequest = {
        type: "message_sessions", request_id: randomUUID(), session_ids: sessionIds, text, origin,
    };
    const connection = await connectHost({ socketPath });
    try {
        await connection.send(request);
        const response = await connection.receive();
        const results = parseMessageSessionsResponse(response, request);
        if (results === undefined) throw new Error("Host returned an invalid message sessions response");
        return results;
    } finally {
        connection.close();
    }
}

export function parseMessageSessionsResponse(
    value: unknown,
    request: MessageSessionsRequest,
): readonly MessageSessionResult[] | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const response = value as Record<string, unknown>;
    if (response.type !== "message_sessions_result" || response.request_id !== request.request_id
        || !Array.isArray(response.results) || response.results.length !== request.session_ids.length) return undefined;
    const remaining = new Set(request.session_ids);
    const results: MessageSessionResult[] = [];
    for (const item of response.results) {
        if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
        const row = item as Record<string, unknown>;
        if (typeof row.session_id !== "string" || !remaining.delete(row.session_id)) return undefined;
        if (row.outcome === "queued" || row.outcome === "not_open" || row.outcome === "not_found") {
            results.push({ session_id: row.session_id, outcome: row.outcome });
        } else if (row.outcome === "failed"
            && (row.reason === "queue_full" || row.reason === "blocked" || row.reason === "unavailable")
            && typeof row.detail === "string" && row.detail.trim().length > 0 && row.detail.length <= 500) {
            results.push({ session_id: row.session_id, outcome: "failed", reason: row.reason, detail: row.detail });
        } else return undefined;
    }
    return results;
}
