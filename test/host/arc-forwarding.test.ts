import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { HOST_CAPABILITIES } from "../../src/host/capabilities.ts";
import { connectHost } from "../../src/host/connection.ts";
import { forwardLocalRequest } from "../../src/host/pool/public-forward.ts";
import { requestHostIdentity } from "../../src/host/protocol.ts";
import { startHostServer, startWorkerServer } from "../../src/host/server.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("@core workers forward Arc requests without advertising Arc", async () => {
    const root = await mkdtemp(join(tmpdir(), "arc-forward-"));
    const hostPath = join(root, "h");
    const workerPath = join(root, "w");
    const owner = createHostArcOwner(join(root, "arc.db"), Promise.resolve(true), path =>
        openHostArcStore(path, async () => ({ account: "crow", place: "mbp" })));
    const host = await startHostServer({ socketPath: hostPath, lockPath: join(root, "l"), arcOwner: owner, capabilities: [...HOST_CAPABILITIES, "arc.v1"] });
    const worker = await startWorkerServer({
        socketPath: workerPath, capabilities: HOST_CAPABILITIES,
        forwardHostRequest: (request, send, signal) => forwardLocalRequest(hostPath, request, send, signal),
    }, { id: "w0", index: 0, count: 1, generation: 1 });
    const connection = await connectHost({ socketPath: workerPath });
    try {
        expect((await requestHostIdentity(hostPath))?.capabilities).toContain("arc.v1");
        expect((await requestHostIdentity(workerPath))?.capabilities).not.toContain("arc.v1");
        await connection.send({ type: "arc_create_task", request_id: "forwarded", input: { title: "Crow" } });
        expect(await connection.receive()).toMatchObject({
            type: "arc_result", request_id: "forwarded", operation: "arc_create_task", result: { title: "Crow" },
        });
        expect((await owner.get()).store.listTasks().items.map((item) => item.title)).toEqual(["Crow"]);
        const invalid = await connectHost({ socketPath: workerPath });
        try {
            await invalid.send({ type: "arc_create_task", request_id: "forwarded-invalid" });
            expect(await invalid.receive()).toMatchObject({
                type: "arc_failed", request_id: "forwarded-invalid", operation: "arc_create_task", code: "invalid_request",
            });
        } finally { invalid.close(); }
    } finally {
        connection.close();
        await worker.close();
        await host.close();
        owner.close();
        await rm(root, { recursive: true, force: true });
    }
});
