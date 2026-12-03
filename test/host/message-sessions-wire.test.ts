import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectHost } from "../../src/host/connection.ts";
import { parseMessageSessionsResponse } from "../../src/host/message-sessions-client.ts";
import { parseHostRequest, type MessageSessionsRequest } from "../../src/host/protocol.ts";
import { startHostServer } from "../../src/host/server.ts";

const request: MessageSessionsRequest = { type: "message_sessions", request_id: "req-1", session_ids: ["one", "two"], text: "Ahoy", origin: { type: "work" } };

test("@core message sessions parser validates limits, ids and malformed input", () => {
    const parse = (value: unknown) => parseHostRequest(JSON.stringify(value));
    expect(parse(request)).toEqual(request);
    expect(parse({ ...request, session_ids: [] })).toEqual({ ...request, session_ids: [] });
    expect(parse({ ...request, session_ids: Array.from({ length: 100 }, (_, i) => `id${i}`) })).toBeDefined();
    for (const patch of [
        { session_ids: Array.from({ length: 101 }, (_, i) => `id${i}`) },
        { session_ids: ["one", "one"] }, { session_ids: ["../bad"] },
        { session_ids: [""] }, { session_ids: [1] }, { session_ids: null },
        { request_id: "" }, { text: "  " }, { text: null }, { text: "é".repeat(131073) },
    ]) expect(parse({ ...request, ...patch })).toBeUndefined();
    for (const origin of [{ type: "work" }, { type: "new_chat" }, { type: "session", session_id: "one" }] as const) {
        expect(parse({ ...request, origin })).toEqual({ ...request, origin });
    }
    for (const origin of [undefined, null, {}, { type: "session" }, { type: "session", session_id: "../bad" },
        { type: "work", title: "spoof" }, { type: "session", session_id: "one", title: "spoof" }, { type: "other" }]) {
        expect(parse({ ...request, origin })).toBeUndefined();
    }
    expect(parse({ ...request, title: "spoof" })).toBeUndefined();
    expect(parseHostRequest("{" )).toBeUndefined();
});

test("@core message sessions response validates ids and outcomes", () => {
    const results = [{ session_id: "one", outcome: "queued" }, { session_id: "two", outcome: "not_open" }] as const;
    const response = { type: "message_sessions_result", request_id: "req-1", results };
    expect(parseMessageSessionsResponse(response, request)).toEqual(results);
    expect(parseMessageSessionsResponse({ ...response, request_id: "other" }, request)).toBeUndefined();
    expect(parseMessageSessionsResponse({ ...response, results: [results[0], results[0]] }, request)).toBeUndefined();
    expect(parseMessageSessionsResponse({ ...response, results: [results[0], { session_id: "other", outcome: "not_open" }] }, request)).toBeUndefined();
    expect(parseMessageSessionsResponse({ ...response, results: [results[0], { session_id: "two", outcome: "idle" }] }, request)).toBeUndefined();
    expect(parseMessageSessionsResponse({ ...response, results: [results[0]] }, request)).toBeUndefined();
    expect(parseMessageSessionsResponse({ ...response, results: [results[0], { session_id: "two", outcome: "failed", reason: "blocked", detail: "" }] }, request)).toBeUndefined();
    expect(parseMessageSessionsResponse({ ...response, results: [] }, { ...request, session_ids: [] })).toEqual([]);
});

test("@core message sessions wire returns result and closes without one on rejection", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-msg-wire-"));
    const socketPath = join(root, "host.sock");
    const server = await startHostServer({ socketPath, lockPath: join(root, "host.json"), messageSessions: async (incoming) => {
        if (incoming.text === "reject") throw new Error("transport lost");
        return [{ session_id: "one", outcome: "queued" }];
    } });
    try {
        const ok = await connectHost({ socketPath });
        await ok.send({ ...request, session_ids: ["one"] });
        expect(await ok.receive()).toEqual({ type: "message_sessions_result", request_id: "req-1", results: [{ session_id: "one", outcome: "queued" }] });
        ok.close();
        const failed = await connectHost({ socketPath });
        await failed.send({ ...request, session_ids: ["one"], text: "reject" });
        await expect(failed.receive()).rejects.toThrow("host connection closed");
        failed.close();
    } finally { await server.close(); await rm(root, { recursive: true, force: true }); }
});
