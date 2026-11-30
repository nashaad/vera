import { expect, test } from "bun:test";
import { sessionEndpoint } from "../../src/host/session-host/endpoint.ts";
import type { SessionHost } from "../../src/host/session-host/types.ts";

function fixture() {
    let resolve!: (value: "queued" | "idle") => void;
    let reject!: (error: Error) => void;
    let pending = false;
    let calls = 0;
    const result = new Promise<"queued" | "idle">((ok, fail) => { resolve = ok; reject = fail; });
    const worker = {
        get hasUnsettledObservations() { return pending; },
        async queueWhileActive() {
            calls++;
            pending = true;
            try { return await result; } finally { pending = false; }
        },
    };
    const entry = {
        agent: { id: "crow", closed: false, failed: false, idleForShutdown: () => true },
        store: { header: { timestamp: "2026-01-01" }, agentFailure: () => undefined, latestMessageTimestamp: () => undefined, isMaterialized: () => true },
        worker, pendingAsyncTurns: 0, pendingCompletionDeliveries: 0,
    };
    const registry = {
        agents: new Map([["crow", entry]]), trashingIds: new Set<string>(), startingIds: new Set<string>(),
        activeAdmissions: new Map<string, readonly string[]>(),
        deliveryTasks: new Set(), processRegistry: { hasUnsettledObservedProcess: () => false },
        ownedTreeIds: () => ["crow"],
    };
    const host = { registry, handlers: { releaseAgent: async () => ({ status: "closed" }) } } as unknown as SessionHost;
    return { endpoint: sessionEndpoint(host), registry, resolve, reject, calls: () => calls };
}

test("@core timeout leaves admission pinned until late acknowledgment", async () => {
    const f = fixture();
    await expect(f.endpoint.queueWhileActive!("crow", "ahoy")).rejects.toThrow("unconfirmed");
    expect(f.registry.activeAdmissions.has("crow")).toBe(true);
    expect(f.registry.trashingIds.size).toBe(0);
    f.resolve("queued");
    await Bun.sleep(0);
    expect(f.registry.activeAdmissions.has("crow")).toBe(false);
}, 4000);

test("@core parking and release are blocked until acknowledgment", async () => {
    const f = fixture();
    const request = f.endpoint.queueWhileActive!("crow", "ahoy");
    expect((await f.endpoint.parkFacts())[0]?.idle).toBe(false);
    expect(await f.endpoint.release("crow")).toBeUndefined();
    expect(await f.endpoint.canClose("crow")).toBe(false);
    await expect(f.endpoint.quiesceClose(["crow"])).rejects.toThrow("busy");
    f.resolve("queued");
    expect(await request).toBe("queued");
    expect((await f.endpoint.parkFacts())[0]?.idle).toBe(true);
    expect(await f.endpoint.canClose("crow")).toBe(true);
});

test("@core duplicate admission is refused while pending", async () => {
    const f = fixture();
    const first = f.endpoint.queueWhileActive!("crow", "ahoy");
    expect(await f.endpoint.queueWhileActive!("crow", "again")).toBe("busy");
    expect(f.calls()).toBe(1);
    f.resolve("queued");
    expect(await first).toBe("queued");
});

test("@core turn exit returns idle and releases reservation", async () => {
    const f = fixture();
    const request = f.endpoint.queueWhileActive!("crow", "ahoy");
    f.resolve("idle");
    expect(await request).toBe("idle");
    expect(f.registry.activeAdmissions.size).toBe(0);
});

test("@core transport loss rejects and releases reservation", async () => {
    const f = fixture();
    const request = f.endpoint.queueWhileActive!("crow", "ahoy");
    f.reject(new Error("pipe closed"));
    await expect(request).rejects.toThrow("pipe closed");
    expect(f.registry.activeAdmissions.size).toBe(0);
});
