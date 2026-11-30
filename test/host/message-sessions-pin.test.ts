import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acceptHostConnection, connectHost } from "../../src/host/connection.ts";
import { messageSessions } from "../../src/host/message-sessions.ts";
import { ControlPeer } from "../../src/host/pool/control.ts";
import { remoteSessionEndpoint, serveSessionEndpoint } from "../../src/host/pool/remote-endpoint.ts";
import { HostRouter } from "../../src/host/pool/router.ts";
import type { SessionEndpoint } from "../../src/host/pool/session-endpoint.ts";
import { sessionEndpoint } from "../../src/host/session-host/endpoint.ts";
import type { SessionHost } from "../../src/host/session-host/types.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import * as lifecycle from "../../src/host/agent-registry/lifecycle.ts";
import { moveSession } from "../../src/host/agent-registry/move.ts";

function fixture(queueImmediately = false) {
    const pending = new Map<string, { resolve: (value: "queued" | "idle") => void; reject: (error: Error) => void }>();
    const entries = ["parent", "crow", "raven"].map((id) => [id, {
        parentId: id === "parent" ? undefined : "parent",
        agent: { id, closed: false, failed: false, idleForShutdown: () => true, idleForReplacement: () => true },
        store: { header: { timestamp: "2026-01-01" }, agentFailure: () => undefined, latestMessageTimestamp: () => undefined, isMaterialized: () => true },
        worker: { queueWhileActive: () => queueImmediately
            ? Promise.resolve("queued" as const)
            : new Promise<"queued" | "idle">((resolve, reject) => pending.set(id, { resolve, reject })) },
        pendingAsyncTurns: 0, pendingCompletionDeliveries: 0,
    }] as const);
    const registry = {
        agents: new Map(entries), activeAdmissions: new Map<string, readonly string[]>(),
        trashingIds: new Set<string>(), startingIds: new Set<string>(), movingIds: new Set<string>(),
        deliveryTasks: new Set(), processRegistry: { hasUnsettledObservedProcess: () => false, hasLiveProcesses: () => false },
        ownedTreeIds: (id: string) => id === "parent" ? ["parent", "crow", "raven"] : [id],
        liveDescendantsOf: (id: string) => id === "parent" ? ["crow", "raven"] : [],
    };
    const host = { registry, handlers: { releaseAgent: async () => ({ status: "closed" }) } } as unknown as SessionHost;
    return { registry, reg: registry as unknown as AgentRegistry, first: sessionEndpoint(host), second: sessionEndpoint(host), pending };
}

test("@core admission does not mark ordinary operations as trashing", async () => {
    const f = fixture();
    const request = f.first.queueWhileActive!("crow", "ahoy");
    expect(f.registry.trashingIds.size).toBe(0);
    expect(lifecycle.find(f.reg, "crow")).toBeDefined();
    expect(await f.second.canClose("parent")).toBe(false);
    f.pending.get("crow")!.resolve("queued");
    expect(await request).toBe("queued");
    expect(f.registry.activeAdmissions.size).toBe(0);
});

test("@core independent endpoints share admissions and ancestor pins", async () => {
    const f = fixture();
    const first = f.first.queueWhileActive!("crow", "ahoy");
    expect(await messageSessions(["crow"], "again", (id, text) => f.second.queueWhileActive!(id, text))).toEqual([
        { session_id: "crow", outcome: "failed", reason: "unavailable", detail: "This session is busy." },
    ]);
    const second = f.second.queueWhileActive!("raven", "ahoy");
    await Bun.sleep(0);
    f.pending.get("crow")!.resolve("queued");
    expect(await first).toBe("queued");
    expect(await f.first.canClose("parent")).toBe(false);
    f.pending.get("raven")!.reject(new Error("pipe closed"));
    await expect(second).rejects.toThrow("pipe closed");
    expect(await f.first.canClose("parent")).toBe(true);
    expect(f.registry.activeAdmissions.size).toBe(0);
});

test("@core close release park trash move and shutdown stay busy", async () => {
    const f = fixture();
    const request = f.first.queueWhileActive!("crow", "ahoy");
    expect((await lifecycle.closeAgentTree(f.reg, "parent")).status).toBe("busy");
    expect((await lifecycle.releaseAgentTree(f.reg, "parent")).status).toBe("busy");
    expect(await f.second.release("parent")).toBeUndefined();
    expect((await f.second.parkFacts()).find((fact) => fact.id === "parent")?.idle).toBe(false);
    expect(await lifecycle.trashSession(f.reg, "parent")).toBe("busy");
    expect(lifecycle.reserveDistributedTrash(f.reg, ["parent"], "parent", [], ["parent"]).status).toBe("busy");
    expect((await moveSession(f.reg, "parent", { workspace: "/unused" }, "/unused")).status).toBe("busy");
    expect(lifecycle.idleForShutdown(f.reg)).toBe(false);
    expect(lifecycle.idleForReplacement(f.reg)).toBe(false);
    await expect(f.second.quiesceClose(["parent"])).rejects.toThrow("busy");
    await Bun.sleep(0);
    f.pending.get("crow")!.resolve("idle");
    expect(await request).toBe("idle");
    expect(lifecycle.idleForShutdown(f.reg)).toBe(true);
});

test("@core in-process admission stays pinned until its durable append settles", async () => {
    const f = fixture();
    const entry = f.registry.agents.get("crow")! as unknown as {
        worker: undefined;
        inbound: { queueWhileActive: () => Promise<"queued" | "idle"> };
    };
    entry.worker = undefined;
    entry.inbound = { queueWhileActive: () => new Promise((resolve, reject) => f.pending.set("crow", { resolve, reject })) };
    const request = f.first.queueWhileActive!("crow", "ahoy");
    expect(f.registry.activeAdmissions.has("crow")).toBe(true);
    expect(await f.second.canClose("parent")).toBe(false);
    await Bun.sleep(0);
    f.pending.get("crow")!.resolve("idle");
    expect(await request).toBe("idle");
    expect(f.registry.activeAdmissions.size).toBe(0);
    expect(await f.second.canClose("parent")).toBe(true);
});

test("@core one trashing session does not hide the other batch results", async () => {
    const f = fixture();
    f.registry.trashingIds.add("crow");
    const host = { residents: async () => [] } as unknown as SessionEndpoint;
    const router = new HostRouter({ host, worker: f.first, hostSocket: "host", workerSocket: "worker", buildId: "test" });
    const batch = messageSessions(["parent", "crow", "raven"], "ahoy", (id, text) => router.queueWhileActive(id, text));
    await Bun.sleep(0);
    expect(f.pending.has("crow")).toBe(false);
    f.pending.get("parent")!.resolve("queued");
    f.pending.get("raven")!.resolve("queued");
    expect(await batch).toEqual([
        { session_id: "parent", outcome: "queued" },
        { session_id: "crow", outcome: "failed", reason: "unavailable", detail: "This session is busy." },
        { session_id: "raven", outcome: "queued" },
    ]);
});

test("@core a busy refusal crosses the owner control socket without losing other results", async () => {
    const f = fixture(true);
    f.registry.trashingIds.add("crow");
    const root = await mkdtemp(join(tmpdir(), "msgall-control-"));
    const socketPath = join(root, "control.sock");
    const accepted = Promise.withResolvers<ControlPeer>();
    const server = createServer((socket) => accepted.resolve(new ControlPeer(acceptHostConnection(socket))));
    let hostPeer: ControlPeer | undefined;
    let workerPeer: ControlPeer | undefined;
    try {
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, resolve);
        });
        hostPeer = new ControlPeer(await connectHost({ socketPath }));
        workerPeer = await accepted.promise;
        workerPeer.setHandler((method, args, signal) => serveSessionEndpoint(f.first, method.slice("session.".length), args, signal));
        const host = { residents: async () => [] } as unknown as SessionEndpoint;
        const router = new HostRouter({ host, worker: remoteSessionEndpoint(hostPeer), hostSocket: "host", workerSocket: "worker", buildId: "test" });
        expect(await messageSessions(["parent", "crow", "raven"], "ahoy", (id, text) => router.queueWhileActive(id, text))).toEqual([
            { session_id: "parent", outcome: "queued" },
            { session_id: "crow", outcome: "failed", reason: "unavailable", detail: "This session is busy." },
            { session_id: "raven", outcome: "queued" },
        ]);
    } finally {
        hostPeer?.close();
        workerPeer?.close();
        await Promise.all([hostPeer?.closed, workerPeer?.closed]);
        if (server.listening) await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
        await rm(root, { recursive: true, force: true });
    }
});

test("@core existing trash and start reservations refuse admission and survive cleanup", async () => {
    const f = fixture();
    f.registry.trashingIds.add("parent");
    expect(await f.first.queueWhileActive!("crow", "ahoy")).toBe("busy");
    f.registry.movingIds.add("parent");
    expect(await f.first.queueWhileActive!("crow", "ahoy")).toBe("busy");
    f.registry.movingIds.delete("parent");
    f.registry.trashingIds.delete("parent");
    f.registry.startingIds.add("parent");
    f.registry.startingIds.add("missing");
    expect(await f.first.queueWhileActive!("crow", "ahoy")).toBe("busy");
    expect(await f.first.queueWhileActive!("missing", "ahoy")).toBe("busy");
    f.registry.startingIds.delete("parent");
    f.registry.startingIds.delete("missing");
    const request = f.first.queueWhileActive!("crow", "ahoy");
    await Bun.sleep(0);
    f.registry.trashingIds.add("parent");
    f.registry.startingIds.add("parent");
    f.pending.get("crow")!.resolve("queued");
    expect(await request).toBe("queued");
    expect(f.registry.trashingIds.has("parent")).toBe(true);
    expect(f.registry.startingIds.has("parent")).toBe(true);
});
