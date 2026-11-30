import { describe, expect, test } from "bun:test";
import { messageSessions } from "../../src/host/message-sessions.ts";

describe("message sessions", () => {
    test("@core maps acknowledged outcomes without restoring sessions", async () => {
        const outcomes = ["queued", "idle", "missing", "blocked", "queue_full", "failed", "busy"] as const;
        const results = await messageSessions(outcomes, "hello", async (id) => id as typeof outcomes[number]);
        expect(results.map((result) => result.outcome)).toEqual(["queued", "idle", "not_found", "failed", "failed", "failed", "failed"]);
        expect(results.slice(3).map((result) => result.outcome === "failed" ? result.reason : null)).toEqual(["blocked", "queue_full", "unavailable", "unavailable"]);
        expect(results.at(-1)).toEqual({ session_id: "busy", outcome: "failed", reason: "unavailable", detail: "This session is busy." });
    });

    test("@core rejects the whole batch on unconfirmed delivery", async () => {
        await expect(messageSessions(["one", "two"], "hello", async (id) => {
            if (id === "two") throw new Error("transport lost");
            return "queued";
        })).rejects.toThrow("transport lost");
    });

    test("@core rejects oversized batches before dispatch", async () => {
        let calls = 0;
        await expect(messageSessions(Array.from({ length: 101 }, (_, i) => String(i)), "hello", async () => {
            calls++;
            return "queued";
        })).rejects.toThrow();
        expect(calls).toBe(0);
    });
});
