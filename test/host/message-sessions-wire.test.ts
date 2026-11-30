import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectHost } from "../../src/host/connection.ts";
import { messageSessions } from "../../src/host/message-sessions.ts";
import { parseMessageSessionsResponse } from "../../src/host/message-sessions-client.ts";
import { HostRouter } from "../../src/host/pool/router.ts";
import type { SessionEndpoint } from "../../src/host/pool/session-endpoint.ts";
import { parseHostRequest, type MessageSessionsRequest } from "../../src/host/protocol.ts";
import { startHostServer } from "../../src/host/server.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const request: MessageSessionsRequest = { type: "message_sessions", request_id: "req-1", session_ids: ["one", "two"], text: "Ahoy" };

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
    expect(parseHostRequest("{" )).toBeUndefined();
});

test("@core message sessions response validates ids and outcomes", () => {
    const results = [{ session_id: "one", outcome: "queued" }, { session_id: "two", outcome: "idle" }] as const;
    const response = { type: "message_sessions_result", request_id: "req-1", results };
    expect(parseMessageSessionsResponse(response, request)).toEqual(results);
    expect(parseMessageSessionsResponse({ ...response, request_id: "other" }, request)).toBeUndefined();
    expect(parseMessageSessionsResponse({ ...response, results: [results[0], results[0]] }, request)).toBeUndefined();
    expect(parseMessageSessionsResponse({ ...response, results: [results[0], { session_id: "other", outcome: "idle" }] }, request)).toBeUndefined();
    expect(parseMessageSessionsResponse({ ...response, results: [results[0]] }, request)).toBeUndefined();
    expect(parseMessageSessionsResponse({ ...response, results: [results[0], { session_id: "two", outcome: "failed", reason: "blocked", detail: "" }] }, request)).toBeUndefined();
    expect(parseMessageSessionsResponse({ ...response, results: [] }, { ...request, session_ids: [] })).toEqual([]);
});

test("@core stored nonresident session is idle without ownership operations", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-msg-store-"));
    try {
        await SessionStore.create(join(root, "parked.jsonl"), { sessionId: "parked", cwd: root });
        const customPath = join(root, "custom-filename.jsonl");
        await SessionStore.create(customPath, { sessionId: "custom", cwd: root });
        let ownershipCalls = 0;
        const endpoint = {
            residents: async () => [],
            resume: async () => { ownershipCalls++; throw new Error("resume"); },
            release: async () => { ownershipCalls++; throw new Error("release"); },
            find: async () => { ownershipCalls++; throw new Error("find"); },
            rememberStored: async () => { ownershipCalls++; throw new Error("claim"); },
        } as unknown as SessionEndpoint;
        const router = new HostRouter({
            host: endpoint, worker: endpoint, hostSocket: "host", workerSocket: "worker", buildId: "test",
            sessionPathForId: (id) => join(root, `${id}.jsonl`),
            storedSessionPath: async (id) => id === "custom" ? customPath : undefined,
        });
        expect(await messageSessions(["parked", "custom", "unknown"], "Ahoy", (id, text) => router.queueWhileActive(id, text))).toEqual([
            { session_id: "parked", outcome: "idle" }, { session_id: "custom", outcome: "idle" },
            { session_id: "unknown", outcome: "not_found" },
        ]);
        expect(ownershipCalls).toBe(0);
    } finally { await rm(root, { recursive: true, force: true }); }
});

test("@core router reservations refuse only the starting or moving session", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const host = { residents: async () => [], forgetStored: async () => {} } as unknown as SessionEndpoint;
    const worker = {
        residents: async () => [
            { id: "moving", sessionPath: "/unused/moving" },
            { id: "one", sessionPath: "/unused/one" },
        ],
        queueWhileActive: async () => "queued",
        move: async () => { entered.resolve(); await release.promise; return { status: "moved", workspace: "/new" }; },
    } as unknown as SessionEndpoint;
    const router = new HostRouter({ host, worker, hostSocket: "host", workerSocket: "worker", buildId: "test" });
    await router.beginHostCreate("starting");
    const move = router.move("moving", { workspace: "/new" });
    try {
        await entered.promise;
        expect(await messageSessions(["one", "starting", "moving"], "Ahoy", (id, text) => router.queueWhileActive(id, text))).toEqual([
            { session_id: "one", outcome: "queued" },
            { session_id: "starting", outcome: "failed", reason: "unavailable", detail: "This session is busy." },
            { session_id: "moving", outcome: "failed", reason: "unavailable", detail: "This session is busy." },
        ]);
    } finally {
        router.endHostOpen("starting");
        release.resolve();
        await move;
    }
});

test("@core malformed and conflicting owner acknowledgments reject the batch", async () => {
    const resident = { id: "one", sessionPath: "/unused" };
    const host = { residents: async () => [] } as unknown as SessionEndpoint;
    const worker = {
        residents: async () => [resident],
        queueWhileActive: async () => "unexpected",
    } as unknown as SessionEndpoint;
    const router = new HostRouter({ host, worker, hostSocket: "host", workerSocket: "worker", buildId: "test" });
    await expect(messageSessions(["one"], "Ahoy", (id, text) => router.queueWhileActive(id, text))).rejects.toThrow("Invalid session owner acknowledgment");
    const duplicate = { residents: async () => [resident] } as unknown as SessionEndpoint;
    const conflicting = new HostRouter({ host: duplicate, worker, hostSocket: "host", workerSocket: "worker", buildId: "test" });
    await expect(messageSessions(["one"], "Ahoy", (id, text) => conflicting.queueWhileActive(id, text))).rejects.toThrow("resident on multiple hosts");
    const unavailable = new HostRouter({ host, worker, hostSocket: "host", workerSocket: "worker", buildId: "test", workerReady: () => false });
    await expect(messageSessions(["one"], "Ahoy", (id, text) => unavailable.queueWhileActive(id, text))).rejects.toThrow("ownership is unavailable");
});

test("@core an owner dropping before dispatch releases the routing reservation", async () => {
    let ready = true;
    let dropping = true;
    const host = { residents: async () => [] } as unknown as SessionEndpoint;
    const worker = {
        residents: async () => {
            if (!dropping) return [];
            ready = false;
            return [{ id: "one", sessionPath: "/unused" }];
        },
    } as unknown as SessionEndpoint;
    const router = new HostRouter({ host, worker, hostSocket: "host", workerSocket: "worker", buildId: "test", workerReady: () => ready });
    await expect(router.queueWhileActive("one", "Ahoy")).rejects.toThrow("session process is unavailable");
    dropping = false;
    ready = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            router.beginHostCreate("one"),
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Routing reservation was not released")), 1_000); }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
        router.endHostOpen("one");
    }
});

test("@core owner transport loss rejects instead of producing a per-id outcome", async () => {
    const host = { residents: async () => [] } as unknown as SessionEndpoint;
    const worker = {
        residents: async () => [{ id: "one", sessionPath: "/unused" }],
        queueWhileActive: async () => { throw new Error("transport lost"); },
    } as unknown as SessionEndpoint;
    const router = new HostRouter({ host, worker, hostSocket: "host", workerSocket: "worker", buildId: "test" });
    await expect(messageSessions(["one"], "Ahoy", (id, text) => router.queueWhileActive(id, text))).rejects.toThrow("transport lost");
});

test("@core message sessions wire returns result and closes without one on rejection", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-msg-wire-"));
    const socketPath = join(root, "host.sock");
    const server = await startHostServer({ socketPath, lockPath: join(root, "host.json"), messageSessions: async (_ids, text) => {
        if (text === "reject") throw new Error("transport lost");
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
