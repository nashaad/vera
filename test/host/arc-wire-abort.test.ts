import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { executeHostArc } from "../../src/host/arc-operations.ts";
import { connectHost, type HostConnection } from "../../src/host/connection.ts";
import { startHostServer } from "../../src/host/server.ts";
import { socketTest } from "../support/socket-probe.ts";

test("@core a disconnected queued Arc call does not start after the startup gate", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-abort-"));
    const started = Promise.withResolvers<boolean>();
    const owner = createHostArcOwner(join(directory, "arc.db"), started.promise, path =>
        openHostArcStore(path, async () => ({ account: "local", place: "one" })));
    let closed = false;
    try {
        const pending = executeHostArc(owner, { type: "arc_create_task", request_id: "queued", input: { title: "queued" } }, () => closed);
        closed = true;
        started.resolve(true);
        expect(await pending).toBeUndefined();
        const store = await owner.get();
        expect(store.store.listTasks({}).items).toHaveLength(0);
    } finally {
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
});

socketTest("@core disconnect drops a queued Arc write on a real socket", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arc-disconnect-"));
    const socketPath = join(directory, "s");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), async (path) => {
        entered.resolve();
        await release.promise;
        return openHostArcStore(path, async () => ({ account: "local", place: "one" }));
    });
    const host = await startHostServer({ socketPath, lockPath: join(directory, "l"), arcOwner: owner });
    const client = await connectHost({ socketPath });
    try {
        await client.send({ type: "arc_create_task", request_id: "queued", input: { title: "Crow" } });
        await entered.promise;
        client.close();
        await new Promise((resolve) => setTimeout(resolve, 30));
        release.resolve();
        const handle = await owner.get();
        await new Promise((resolve) => setImmediate(resolve));
        expect(handle.store.listTasks().items).toHaveLength(0);
    } finally {
        release.resolve();
        client.close();
        await host.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
});

socketTest("@core a synchronous Arc write finishes when its client disconnects", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arc-running-"));
    const socketPath = join(directory, "s");
    const written = Promise.withResolvers<void>();
    let client: HostConnection | undefined;
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), async (path) => {
        const handle = await openHostArcStore(path, async () => ({ account: "local", place: "one" }));
        const create = handle.store.createTask.bind(handle.store);
        handle.store.createTask = (input, options) => {
            client!.close();
            const result = create(input, options);
            written.resolve();
            return result;
        };
        return handle;
    });
    const host = await startHostServer({ socketPath, lockPath: join(directory, "l"), arcOwner: owner });
    client = await connectHost({ socketPath });
    try {
        await client.send({ type: "arc_create_task", request_id: "running", input: { title: "Crow" } });
        const reply = client.receive();
        void reply.catch(() => {});
        await written.promise;
        await expect(reply).rejects.toThrow();
        expect((await owner.get()).store.listTasks().items.map((item) => item.title)).toEqual(["Crow"]);
    } finally {
        client.close();
        await host.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
});
