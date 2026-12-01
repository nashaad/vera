export interface MessageAll {
    readonly origin: "session" | "work" | "new_chat";
    readonly from: string;
    readonly sessionId?: string;
}

export function parseMessageAllFacts(value: unknown): MessageAll | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    if (!("type" in value) || value.type !== "message_all" || !("from" in value)
        || typeof value.from !== "string" || value.from.trim() === "" || !("origin" in value)) return undefined;
    if (value.origin === "session") {
        if (!("session_id" in value) || typeof value.session_id !== "string" || value.session_id.trim() === "") return undefined;
        return { origin: "session", from: value.from, sessionId: value.session_id };
    }
    if ((value.origin === "work" || value.origin === "new_chat") && !("session_id" in value)) {
        return { origin: value.origin, from: value.from };
    }
    return undefined;
}
