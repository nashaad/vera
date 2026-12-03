import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { executeHostArc } from "../../src/host/arc-operations.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { indexStoredSessions } from "../../src/host/session-host/storage.ts";
import { workspaceFromSessionIndex, workspaceFromSessionWorkers } from "../../src/host/session-workspaces.ts";
import { acceptHostConnection, connectHost } from "../../src/host/connection.ts";
import { ControlPeer } from "../../src/host/pool/control.ts";
import { remoteSessionEndpoint, serveSessionEndpoint } from "../../src/host/pool/remote-endpoint.ts";
import type { SessionEndpoint } from "../../src/host/pool/session-endpoint.ts";
import { SessionStore } from "../../src/store/session-store.ts";

test("@core an Arc session lookup reads the stored index by ID and propagates errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-arc-workspace-"));
    const path = join(root, "original-name.jsonl");
    const owner = createHostArcOwner(join(root, "arc.sqlite"), Promise.resolve(true),
        (database) => openHostArcStore(database, async () => ({ account: "test", place: "mbp" })));
    try {
        await SessionStore.create(path, { sessionId: "stored-id", cwd: root });
        await writeFile(join(root, "broken.jsonl"), "not a session\n");
        const stored = new Map();
        const ready = indexStoredSessions(root, stored);
        await ready;
        const registry = { agents: new Map() };
        const lookup = async (id: string) => (await workspaceFromSessionIndex(id, registry, stored, ready))?.workspace ?? null;
        expect(await lookup("stored-id")).toBe(root);
        expect(await lookup("broken")).toBeNull();
        await SessionStore.create(join(root, "later.jsonl"), { sessionId: "later", cwd: root });
        expect(await lookup("later")).toBeNull();

        const handle = await owner.get();
        const store = handle.store;
        const task = store.createTask({ title: "Index lookup" });
        store.recordSession(task.id, "stored-id");
        const request = { type: "arc_get_recent_task_session", request_id: "one", ref: task.id } as const;
        expect(await executeHostArc(owner, request, () => false, undefined, lookup)).toMatchObject({
            type: "arc_result", result: { source: "task", sessionId: "stored-id", workspace: root },
        });
        expect(await executeHostArc(owner, request, () => false, undefined, async () => null)).toMatchObject({
            type: "arc_result", result: { source: "task", sessionId: "stored-id", workspace: null },
        });
        expect(await executeHostArc(owner, request, () => false, undefined, async () => {
            throw new Error("lookup failed");
        })).toMatchObject({ type: "arc_failed", code: "unavailable", message: "lookup failed" });
    } finally {
        owner.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core a worker workspace lookup crosses the control connection", async () => {
    const root = await mkdtemp(join(tmpdir(), "arc-peer-"));
    const socketPath = join(root, "peer.sock");
    const accepted = Promise.withResolvers<ControlPeer>();
    const server = createServer((socket) => accepted.resolve(new ControlPeer(acceptHostConnection(socket))));
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(socketPath, resolve); });
    const host = new ControlPeer(await connectHost({ socketPath }));
    const worker = await accepted.promise;
    try {
        const endpoint = {
            indexedWorkspace: async (id: string) => {
                if (id === "error") throw new Error("worker lookup failed");
                return id === "stored" ? { workspace: "/folder", resident: false } : null;
            },
        } as unknown as SessionEndpoint;
        worker.setHandler((method, args, signal) => serveSessionEndpoint(endpoint, method.slice("session.".length), args, signal));
        const remote = remoteSessionEndpoint(host);
        expect(await remote.indexedWorkspace("stored")).toEqual({ workspace: "/folder", resident: false });
        expect(await remote.indexedWorkspace("missing")).toBeNull();
        await expect(remote.indexedWorkspace("error")).rejects.toThrow("worker lookup failed");
    } finally {
        host.close();
        worker.close();
        await Promise.all([host.closed, worker.closed]);
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        await rm(root, { recursive: true, force: true });
    }
});

test("@core a routed workspace lookup rejects unavailable or changed workers", async () => {
    const host = { indexedWorkspace: async () => ({ workspace: "/old", resident: false }) };
    let generation = 1;
    let ready = true;
    const worker = {
        ready: () => ready,
        generation: () => generation,
        endpoint: { indexedWorkspace: async () => ({ workspace: "/active", resident: true }) },
    };
    expect(await workspaceFromSessionWorkers("id", host, [worker])).toBe("/active");
    expect(await workspaceFromSessionWorkers("missing", { indexedWorkspace: async () => null }, [])).toBeNull();
    ready = false;
    await expect(workspaceFromSessionWorkers("id", host, [worker])).rejects.toThrow("unavailable");
    ready = true;
    worker.endpoint.indexedWorkspace = async () => { throw new Error("worker failed"); };
    await expect(workspaceFromSessionWorkers("id", host, [worker])).rejects.toThrow("worker failed");
    worker.endpoint.indexedWorkspace = async () => {
        generation += 1;
        return { workspace: "/active", resident: true };
    };
    await expect(workspaceFromSessionWorkers("id", host, [worker])).rejects.toThrow("unavailable");
});
