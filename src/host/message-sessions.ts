import type { MessageSessionResult } from "./protocol.ts";

export type ActiveQueueResult = "queued" | "idle" | "blocked" | "queue_full" | "failed" | "missing" | "busy";

export async function messageSessions(
    ids: readonly string[],
    text: string,
    queue: (id: string, text: string) => Promise<ActiveQueueResult>,
): Promise<readonly MessageSessionResult[]> {
    if (ids.length > 100) throw new Error("At most 100 sessions may be messaged at once");
    return await Promise.all(ids.map(async (session_id): Promise<MessageSessionResult> => {
        const result = await queue(session_id, text);
        if (result === "queued" || result === "idle") return { session_id, outcome: result };
        if (result === "missing") return { session_id, outcome: "not_found" };
        const reason = result === "failed" || result === "busy" ? "unavailable" : result;
        const detail = result === "busy" ? "This session is busy."
            : reason === "blocked" ? "This session is blocked."
            : reason === "queue_full" ? "The session's message queue is full."
            : "The session is unavailable.";
        return { session_id, outcome: "failed", reason, detail };
    }));
}
