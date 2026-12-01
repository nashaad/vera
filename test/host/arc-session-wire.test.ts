import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callArc } from "../../clients/desktop/src/arc-requests.ts";
import { createArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { requestArcOperation } from "../../src/host/arc-client.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { connectHost } from "../../src/host/connection.ts";
import { startHostServer } from "../../src/host/server.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("@core Arc session pages decorate titles through the socket and desktop bridge", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arc-sessions-"));
    const socketPath = join(directory, "s");
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), (path) =>
        openHostArcStore(path, async () => ({ account: "local", place: "mbp" })));
    const lookups: string[][] = [];
    const server = await startHostServer({
        socketPath,
        lockPath: join(directory, "l"),
        arcOwner: owner,
        capabilities: ["arc.v1"],
        readSessionTitles: async (ids) => {
            lookups.push([...ids]);
            return ids.map((id) => id === "session-000" ? "Bridge crew" : null);
        },
    });
    try {
        const store = (await owner.get()).store;
        const task = store.createTask({ title: "Chart a route" });
        for (let index = 0; index < 201; index += 1) {
            store.recordSession(task.id, `session-${String(index).padStart(3, "0")}`);
        }
        const first = await requestArcOperation(socketPath, "list_task_sessions", { ref: task.id, options: { limit: 201 } });
        expect(first.items).toHaveLength(200);
        expect(first.items[0]).toMatchObject({ sessionId: "session-000", title: "Bridge crew" });
        expect(first.items[1]).toMatchObject({ sessionId: "session-001", title: null });
        expect(first.nextCursor).not.toBeNull();
        const second = await requestArcOperation(socketPath, "list_task_sessions", {
            ref: task.id, options: { limit: 200, cursor: first.nextCursor },
        });
        expect(second.items).toHaveLength(1);
        expect(second.items[0]).toMatchObject({ sessionId: "session-200", title: null });
        expect(second.nextCursor).toBeNull();

        const bridge: Pick<DesktopBridge, "arc"> = { arc: (name, params) => callArc(socketPath, name, params) };
        const source = createArcSource(bridge);
        const displayed = await source.listTaskSessions(task.id, { limit: 2 });
        expect(displayed.items).toEqual([
            { id: "session-000", title: "Bridge crew" },
            { id: "session-001", title: "session-" },
        ]);
        expect(typeof displayed.nextCursor).toBe("string");
        expect(lookups.map((ids) => ids.length)).toEqual([200, 1, 2]);
    } finally {
        await server.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
});

socketTest("@core Arc session lookup drops its reply after the socket disconnects", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arc-session-disconnect-"));
    const socketPath = join(directory, "s");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), (path) =>
        openHostArcStore(path, async () => ({ account: "local", place: "mbp" })));
    let calls = 0;
    const server = await startHostServer({
        socketPath,
        lockPath: join(directory, "l"),
        arcOwner: owner,
        capabilities: ["arc.v1"],
        readSessionTitles: async (ids) => {
            calls += 1;
            entered.resolve();
            await release.promise;
            return ids.map(() => "Title");
        },
    });
    const client = await connectHost({ socketPath });
    try {
        const store = (await owner.get()).store;
        const task = store.createTask({ title: "Chart a route" });
        store.recordSession(task.id, "session-1");
        await client.send({ type: "arc_list_task_sessions", request_id: "session-page", ref: task.id });
        const reply = client.receive();
        void reply.catch(() => {});
        await entered.promise;
        client.close();
        await new Promise((resolve) => setTimeout(resolve, 30));
        release.resolve();
        await expect(reply).rejects.toThrow();
        expect(await requestArcOperation(socketPath, "status", {})).toMatchObject({ state: "ready" });
        const after = await requestArcOperation(socketPath, "list_task_sessions", { ref: task.id });
        expect(after.items[0]).toMatchObject({ sessionId: "session-1", title: "Title" });
        expect(calls).toBe(2);
    } finally {
        release.resolve();
        client.close();
        await server.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
});
