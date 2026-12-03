import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import {
    MESSAGE_SESSIONS_MAX_IDS,
    MESSAGE_SESSIONS_MAX_TEXT_BYTES,
    type MessageSessionResult,
    type MessageSessionsOrigin,
    type MessageSessionsResult,
} from "../../ui/src/protocol/message-sessions.ts";

const BATCH_SIZE = 100;
const MAX_ID_CHARS = 256;
const MAX_FRAME_BYTES = 1_048_576;
const TIMEOUT_MS = 10_000;
const CAPABILITY = "host.message-sessions.v2";
const UNCONFIRMED: MessageSessionsResult = { ok: false, kind: "unconfirmed", reason: "The host did not confirm delivery. Some sessions may have received the message." };

export type Exchange = (request: Record<string, unknown>) => Promise<unknown>;

export function messageSessionsArguments(ids: unknown, text: unknown): ids is string[] {
    return Array.isArray(ids) && ids.length > 0 && ids.length <= MESSAGE_SESSIONS_MAX_IDS
        && ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= MAX_ID_CHARS)
        && new Set(ids).size === ids.length
        && typeof text === "string" && text.trim().length > 0 && Buffer.byteLength(text, "utf8") <= MESSAGE_SESSIONS_MAX_TEXT_BYTES;
}

export function messageSessionsOrigin(value: unknown): value is MessageSessionsOrigin {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const origin = value as Record<string, unknown>;
    if (origin.type === "session") {
        return Object.keys(origin).length === 2 && typeof origin.session_id === "string"
            && origin.session_id.length > 0 && origin.session_id.length <= MAX_ID_CHARS;
    }
    return (origin.type === "work" || origin.type === "new_chat") && Object.keys(origin).length === 1;
}

export async function messageSessions(exchange: Exchange, ids: readonly string[], text: string, origin: MessageSessionsOrigin): Promise<MessageSessionsResult> {
    if (!messageSessionsArguments(ids, text) || !messageSessionsOrigin(origin)) return { ok: false, kind: "unconfirmed", reason: "The message or session list is invalid." };
    try {
        const identity = await exchange({ type: "host_identity" });
        if (!isIdentity(identity)) return UNCONFIRMED;
        if (!identity.capabilities?.includes(CAPABILITY)) {
            return { ok: false, kind: "restart_required", reason: "Restart the host to send messages to sessions." };
        }
        const results: MessageSessionResult[] = [];
        for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
            const batch = ids.slice(offset, offset + BATCH_SIZE);
            const requestId = randomUUID();
            const reply = await exchange({ type: "message_sessions", request_id: requestId, session_ids: batch, text, origin });
            const parsed = parseResults(reply, requestId, batch);
            if (parsed === undefined) return UNCONFIRMED;
            results.push(...parsed);
        }
        return { ok: true, results };
    } catch {
        return UNCONFIRMED;
    }
}

function isIdentity(value: unknown): value is { capabilities?: string[] } {
    if (typeof value !== "object" || value === null) return false;
    const identity = value as Record<string, unknown>;
    return identity.type === "host_identity" && typeof identity.pid === "number" && Number.isSafeInteger(identity.pid)
        && typeof identity.protocol_version === "number" && Number.isSafeInteger(identity.protocol_version)
        && (identity.build_id === undefined || identity.build_id === null || typeof identity.build_id === "string")
        && (identity.capabilities === undefined || (Array.isArray(identity.capabilities) && identity.capabilities.every((entry) => typeof entry === "string")));
}

function parseResults(value: unknown, requestId: string, ids: readonly string[]): MessageSessionResult[] | undefined {
    if (typeof value !== "object" || value === null) return undefined;
    const reply = value as Record<string, unknown>;
    if (reply.type !== "message_sessions_result" || reply.request_id !== requestId || !Array.isArray(reply.results) || reply.results.length !== ids.length) return undefined;
    const remaining = new Set(ids);
    const parsed: MessageSessionResult[] = [];
    for (const item of reply.results) {
        if (typeof item !== "object" || item === null) return undefined;
        const result = item as Record<string, unknown>;
        if (typeof result.session_id !== "string" || !remaining.delete(result.session_id)) return undefined;
        if (result.outcome === "queued" || result.outcome === "not_open" || result.outcome === "not_found") {
            parsed.push({ session_id: result.session_id, outcome: result.outcome });
        } else if (result.outcome === "failed" && (result.reason === "queue_full" || result.reason === "blocked" || result.reason === "unavailable") && typeof result.detail === "string" && result.detail.trim().length > 0 && result.detail.length <= 500) {
            parsed.push({ session_id: result.session_id, outcome: "failed", reason: result.reason, detail: result.detail });
        } else return undefined;
    }
    return parsed;
}

export function socketExchange(socketPath: string): Exchange {
    return (request) => new Promise((resolve, reject) => {
        const socket = createConnection(socketPath);
        let buffered = "";
        let done = false;
        const finish = (error?: Error, value?: unknown): void => {
            if (done) return;
            done = true;
            socket.destroy();
            if (error) reject(error); else resolve(value);
        };
        socket.setEncoding("utf8");
        const timer = setTimeout(() => finish(new Error("Host timeout")), TIMEOUT_MS);
        socket.once("close", () => clearTimeout(timer));
        socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`));
        socket.on("data", (chunk: string) => {
            buffered += chunk;
            const newline = buffered.indexOf("\n");
            if (newline >= 0) {
                if (Buffer.byteLength(buffered.slice(0, newline), "utf8") > MAX_FRAME_BYTES) return finish(new Error("Host frame too large"));
                try { finish(undefined, JSON.parse(buffered.slice(0, newline))); } catch { finish(new Error("Invalid host frame")); }
            } else if (Buffer.byteLength(buffered, "utf8") > MAX_FRAME_BYTES) finish(new Error("Host frame too large"));
        });
        socket.once("error", () => finish(new Error("Host connection failed")));
        socket.once("close", () => finish(new Error("Host connection closed")));
    });
}
