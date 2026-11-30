import { expect, test } from "bun:test";
import { messageSessions, messageSessionsArguments, type Exchange } from "../../clients/desktop/src/message-sessions.ts";

const identity = { type: "host_identity", pid: 42, protocol_version: 1, capabilities: ["host.message-sessions.v1"] };
const ids = (count: number): string[] => Array.from({ length: count }, (_, index) => `crow-${index}`);
function answer(request: Record<string, unknown>): unknown {
    return { type: "message_sessions_result", request_id: request.request_id, results: (request.session_ids as string[]).map((session_id) => ({ session_id, outcome: "queued" })) };
}

test("@core old host does not receive messages", async () => {
    const requests: Record<string, unknown>[] = [];
    const result = await messageSessions(async (request) => { requests.push(request); return { ...identity, capabilities: [] }; }, ["crow"], "hello");
    expect(result).toMatchObject({ ok: false, kind: "restart_required" });
    expect(requests).toEqual([{ type: "host_identity" }]);
});

test("@core drop after capability is unconfirmed without retry", async () => {
    let calls = 0;
    const result = await messageSessions(async () => { calls++; if (calls === 1) return identity; throw new Error("dropped"); }, ["crow"], "hello");
    expect(result).toMatchObject({ ok: false, kind: "unconfirmed" });
    expect(calls).toBe(2);
});

test("@core batches sequentially and returns all results", async () => {
    const requests: Record<string, unknown>[] = [];
    const result = await messageSessions(async (request) => { requests.push(request); return request.type === "host_identity" ? identity : answer(request); }, ids(201), "hello");
    expect(requests.map((request) => (request.session_ids as string[] | undefined)?.length)).toEqual([undefined, 100, 100, 1]);
    expect(result.ok && result.results.length).toBe(201);
});

test("@core partial batch failure returns no results and stops", async () => {
    let calls = 0;
    const result = await messageSessions(async (request) => { calls++; if (calls === 1) return identity; if (calls === 3) throw new Error("timeout"); return answer(request); }, ids(201), "hello");
    expect(result).toMatchObject({ ok: false, kind: "unconfirmed" });
    expect(result).not.toHaveProperty("results");
    expect(calls).toBe(3);
});

test("@core malformed identities and results are unconfirmed", async () => {
    for (const bad of [null, { ...identity, capabilities: [3] }, { ...identity, pid: "42" }]) {
        expect(await messageSessions(async () => bad, ["crow"], "hello")).toMatchObject({ ok: false, kind: "unconfirmed" });
    }
    const malformed: ((request: Record<string, unknown>) => unknown)[] = [
        (r) => ({ ...answer(r) as object, request_id: "wrong" }),
        (r) => ({ ...answer(r) as object, results: [{ session_id: "crow", outcome: "queued" }, { session_id: "crow", outcome: "idle" }] }),
        (r) => ({ ...answer(r) as object, results: [{ session_id: "other", outcome: "queued" }, { session_id: "crow", outcome: "idle" }] }),
        (r) => ({ ...answer(r) as object, results: [{ session_id: "crow", outcome: "failed", reason: "blocked" }, { session_id: "raven", outcome: "idle" }] }),
    ];
    for (const bad of malformed) {
        const exchange: Exchange = async (request) => request.type === "host_identity" ? identity : bad(request);
        expect(await messageSessions(exchange, ["crow", "raven"], "hello")).toMatchObject({ ok: false, kind: "unconfirmed" });
    }
});

test("@core arguments are bounded and unique", () => {
    expect(messageSessionsArguments(ids(10_000), "hello")).toBe(true);
    expect(messageSessionsArguments(ids(10_001), "hello")).toBe(false);
    expect(messageSessionsArguments(["crow", "crow"], "hello")).toBe(false);
    expect(messageSessionsArguments(["x".repeat(257)], "hello")).toBe(false);
    expect(messageSessionsArguments(["crow"], "x".repeat(262_145))).toBe(false);
    expect(messageSessionsArguments(["crow"], " ")).toBe(false);
});
