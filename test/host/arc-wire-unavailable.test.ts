import { expect, test } from "bun:test";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { executeHostArc } from "../../src/host/arc-operations.ts";
import type { HostArcDatabase } from "../../src/host/arc-store.ts";

test("Arc status reports a ready store", async () => {
    const owner = createHostArcOwner<HostArcDatabase>("unused", Promise.resolve(true), () => ({
        account: "crow", place: "mbp", path: "unused", recreatedAt: null, recreatedThisRun: false,
        store: {} as HostArcDatabase["store"], close() {}, setPlace() {},
    }));
    try {
        const response = await executeHostArc(owner, { type: "arc_status", request_id: "ready" }, () => false);
        expect(response).toMatchObject({ type: "arc_result", result: { state: "ready", account: "crow", place: "mbp" } });
    } finally { owner.close(); }
});

test("@core Arc status reports an unavailable store without blocking startup", async () => {
    let opens = 0;
    const owner = createHostArcOwner<HostArcDatabase>("unused", Promise.resolve(true), () => {
        opens++;
        throw new Error("x".repeat(2000));
    });
    try {
        expect(opens).toBe(0);
        const response = await executeHostArc(owner, { type: "arc_status", request_id: "status" }, () => false);
        expect(response?.type).toBe("arc_result");
        if (response?.type !== "arc_result") throw new Error("Expected status result");
        expect(response.result).toEqual({ state: "unavailable", reason: "x".repeat(1024), recreatedAt: null, recreatedThisRun: false });
        expect(opens).toBe(1);
    } finally { owner.close(); }
});
