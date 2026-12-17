import { connectHost } from "./connection.ts";

// Undefined means the host predates get_work_rows, so the caller cannot tell and should attach as before.
export async function isSessionLiveThroughHost(
    socketPath: string,
    agentId: string,
    responseTimeoutMs = 2_000,
): Promise<boolean | undefined> {
    const connection = await connectHost({ socketPath });
    try {
        await connection.send({ type: "get_work_rows", session_ids: [agentId] });
        const response = asRecord(await connection.receiveWithin(
            responseTimeoutMs,
            "Host work rows deadline exceeded",
        ));
        if (response?.type === "protocol_error") return undefined;
        const sessions = asRecord(response?.sessions);
        if (response?.type !== "work_rows" || sessions === undefined) {
            throw new Error("Host returned an invalid work row reply");
        }
        const row = Object.hasOwn(sessions, agentId) ? asRecord(sessions[agentId]) : undefined;
        return row?.live === true;
    } finally {
        connection.close();
    }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}
