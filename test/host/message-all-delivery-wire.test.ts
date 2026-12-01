import { expect, test } from "bun:test";

import { EngineEventBus } from "../../src/engine/events.ts";
import { createProtocolEncoder } from "../../src/engine/protocol.ts";
import type { AgentUpdate } from "../../src/engine/protocol.ts";
import type { ModelMessage } from "../../src/model/types.ts";
import { parseAgentUpdate, parseHistoryPagePayload } from "../../src/host/agent-update-wire.ts";
import { recordDeliveryAndNotify } from "../../src/host/delivery-notifier.ts";

const facts = { type: "message_all", origin: "session", from: "Crow", session_id: "session-1" } as const;
const delivery = {
    id: "delivery-1", sourceAgentId: "source-1", content: "hello", kind: "peer" as const,
    facts, modelEnvelope: { prefix: "private", suffix: "private" }, reviewAsUser: true as const,
};

test("delivery facts reach live and history updates without internal metadata", async () => {
    const updates: AgentUpdate[] = [];
    const events = new EngineEventBus();
    const message: ModelMessage = { role: "user", internal: true, content: [{ type: "text", text: "private" }] };
    const encoder = createProtocolEncoder({ send: (update) => updates.push(update) }, undefined, undefined, undefined, undefined, () => new Map([[message, delivery]]));
    events.subscribe(encoder);
    expect(await recordDeliveryAndNotify({ recordDelivery: async () => true }, events, delivery)).toBe(true);
    encoder.checkpoint([message]);
    expect(updates[0]).toEqual({ type: "task_notification", deliveryId: delivery.id, sourceAgentId: delivery.sourceAgentId, content: "hello", kind: "peer", facts, seq: 1 });
    if (updates[0]?.type !== "task_notification") throw new Error("missing notification");
    expect(updates[0].facts).not.toBe(facts);
    expect(parseAgentUpdate(updates[0])).toEqual(updates[0]);
    const history = updates[1];
    expect(history?.type).toBe("history");
    if (history?.type !== "history") throw new Error("missing history");
    expect(history.entries).toEqual([{ kind: "delivery", deliveryId: delivery.id, sourceAgentId: delivery.sourceAgentId, deliveryKind: "peer", content: "hello", facts }]);
    const item = history.entries[0];
    if (item?.kind !== "delivery") throw new Error("missing delivery");
    expect(item.facts).not.toBe(facts);
    expect(parseAgentUpdate(history)).toEqual(history);
});

test("live, history and history pages validate delivery facts", () => {
    const entry = { kind: "delivery", deliveryId: "d", sourceAgentId: "s", deliveryKind: "peer", content: "hello" };
    const live = { type: "task_notification", deliveryId: "d", sourceAgentId: "s", content: "hello", seq: 1 };
    const history = { type: "history", entries: [entry], seq: 1 };
    const page = { type: "history_page", request_id: "r", before: "b", entries: [entry], page: { pageVersion: 1, hasMore: false } };
    for (const facts of [
        { type: "message_all", origin: "session", from: "Crow", session_id: "s".repeat(256) },
        { type: "message_all", origin: "work", from: "Work" },
        { type: "message_all", origin: "new_chat", from: "New Chat" },
        { type: "unknown", value: 3, enabled: true },
        { type: "message_all", origin: "session" },
        { title: "Crow\nChart" },
        {},
    ]) {
        expect(parseAgentUpdate({ ...live, facts })).toBeDefined();
        expect(parseAgentUpdate({ ...history, entries: [{ ...entry, facts }] })).toBeDefined();
        expect(parseHistoryPagePayload({ ...page, entries: [{ ...entry, facts }] })).toBeDefined();
    }
    for (const facts of [null, [], { nested: {} }, { title: "s".repeat(257) }, { Bad: true }, { value: Infinity }, Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, i]))]) {
        expect(parseAgentUpdate({ ...live, facts })).toBeUndefined();
        expect(parseAgentUpdate({ ...history, entries: [{ ...entry, facts }] })).toBeUndefined();
        expect(parseHistoryPagePayload({ ...page, entries: [{ ...entry, facts }] })).toBeUndefined();
    }
    expect(parseAgentUpdate(live)).toBeDefined();
    expect(parseAgentUpdate(history)).toBeDefined();
});
