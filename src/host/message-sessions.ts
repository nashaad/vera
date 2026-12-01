import type { InboxEntry, InboxEntryInput } from "../store/inbox.ts";
import type { PendingDelivery } from "../store/session-store.ts";
import type { RegisteredAgentSummary } from "./agent-registry/support.ts";
import type { MessageSessionResult, MessageSessionsRequest } from "./protocol.ts";

export const MESSAGE_ALL_SOURCE = "vera/message-all";
export const MESSAGE_ALL_KIND = "message_all";

interface MessageAllDeliveryFacts {
    readonly origin: "session" | "work" | "new_chat";
    readonly from: string;
    readonly sessionId?: string;
}

interface MessageAllPayload {
    readonly version: 1;
    readonly text: string;
    readonly origin: MessageAllDeliveryFacts;
}

export async function messageSessions(
    request: MessageSessionsRequest,
    agents: readonly RegisteredAgentSummary[],
    append: (key: string, entry: InboxEntryInput) => Promise<unknown>,
    isResident: (id: string) => boolean = () => true,
    blockRefusal: (id: string) => string | undefined = () => undefined,
): Promise<readonly MessageSessionResult[]> {
    if (request.session_ids.length > 100) throw new Error("At most 100 sessions may be messaged at once");
    const wanted = new Set(request.session_ids);
    if (request.origin.type === "session") wanted.add(request.origin.session_id);
    const matches = new Map(agents.filter((agent) => wanted.has(agent.id)).map((agent) => [agent.id, agent]));
    let origin: MessageAllDeliveryFacts;
    if (request.origin.type === "session") {
        const source = matches.get(request.origin.session_id);
        if (source === undefined) return request.session_ids.map((session_id) => ({
            session_id, outcome: "failed", reason: "unavailable", detail: "The source session is unavailable.",
        }));
        origin = { origin: "session", from: source.title || source.name || source.id, sessionId: source.id };
    } else {
        origin = { origin: request.origin.type, from: request.origin.type === "work" ? "Work" : "New Chat" };
    }
    const payload: MessageAllPayload = { version: 1, text: request.text, origin };
    const encodedPayload = JSON.stringify(payload);
    return await Promise.all(request.session_ids.map(async (session_id): Promise<MessageSessionResult> => {
        const target = matches.get(session_id);
        if (target === undefined) return { session_id, outcome: "not_found" };
        if (target.kind !== "interactive" || target.parent_id !== undefined
            || target.live !== true || target.archived === true || target.has_user_content === false) {
            return { session_id, outcome: "not_open" };
        }
        if (!isResident(session_id)) {
            return { session_id, outcome: "failed", reason: "unavailable", detail: "The session is unavailable." };
        }
        const blocked = blockRefusal(session_id);
        if (blocked !== undefined) {
            return { session_id, outcome: "failed", reason: "blocked", detail: blocked };
        }
        await append(JSON.stringify([request.request_id, session_id]), {
            source: MESSAGE_ALL_SOURCE,
            kind: MESSAGE_ALL_KIND,
            address: session_id,
            payload: encodedPayload,
        });
        return { session_id, outcome: "queued" };
    }));
}

export function messageAllDelivery(entry: InboxEntry): PendingDelivery | undefined {
    if (entry.source !== MESSAGE_ALL_SOURCE || entry.kind !== MESSAGE_ALL_KIND) return undefined;
    let value: unknown;
    try {
        value = JSON.parse(entry.payload);
    } catch {
        return undefined;
    }
    if (!isRecord(value) || value.version !== 1 || typeof value.text !== "string"
        || value.text.trim().length === 0 || Buffer.byteLength(value.text, "utf8") > 256 * 1024
        || !isRecord(value.origin)) return undefined;
    const facts = value.origin;
    if (typeof facts.from !== "string" || facts.from.length === 0
        || (facts.origin !== "session" && facts.origin !== "work" && facts.origin !== "new_chat")
        || (facts.origin === "session"
            ? typeof facts.sessionId !== "string" || facts.sessionId.length === 0
            : facts.sessionId !== undefined)) return undefined;
    const origin: MessageAllDeliveryFacts = {
        origin: facts.origin,
        from: facts.from,
        ...(typeof facts.sessionId === "string" ? { sessionId: facts.sessionId } : {}),
    };
    const from = escapeXml(origin.from);
    const note = origin.origin === "session"
        ? `The user sent this from the conversation "${from}" to all open conversations. Answer here as usual. Message that conversation with agent_send, using this agent_id, only if the user asks you to.`
        : `The user sent this from the ${from} page to all open conversations.`;
    const prefix = [
        "<message_to_all>",
        `  <from>${from}</from>`,
        ...(origin.sessionId === undefined ? [] : [`  <agent_id>${escapeXml(origin.sessionId)}</agent_id>`]),
        `  <note>${note}</note>`,
        "  <message>",
    ].join("\n");
    return {
        id: `inbox:${entry.seq}`,
        sourceAgentId: origin.sessionId ?? origin.from,
        content: value.text,
        kind: "attention",
        facts: {
            type: MESSAGE_ALL_KIND,
            origin: origin.origin,
            from: origin.from,
            ...(origin.sessionId === undefined ? {} : { session_id: origin.sessionId }),
        },
        modelEnvelope: { prefix, suffix: "</message>\n</message_to_all>" },
        reviewAsUser: true,
        deliverDuringTurn: true,
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeXml(value: string): string {
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}
