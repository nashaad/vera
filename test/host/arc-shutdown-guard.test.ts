import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectHost } from "../../src/host/connection.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { requestHostShutdownForReplacement, requestHostShutdownIfIdle } from "../../src/host/protocol.ts";
import { startHostServer } from "../../src/host/server.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("@core idle shutdown and replacement refuse an accepted Arc write", async () => {
    const root = await mkdtemp(join(tmpdir(), "arc-guard-"));
    const socketPath = join(root, "s");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const owner = createHostArcOwner(join(root, "arc.db"), Promise.resolve(true), async (path) => {
        entered.resolve();
        await release.promise;
        return openHostArcStore(path, async () => ({ account: "crow", place: "mbp" }));
    });
    const host = await startHostServer({ socketPath, lockPath: join(root, "l"), arcOwner: owner });
    const connection = await connectHost({ socketPath });
    try {
        await connection.send({ type: "arc_create_task", request_id: "write", input: { title: "Crow" } });
        await entered.promise;
        expect(await requestHostShutdownIfIdle(socketPath, host.identity)).toEqual({ type: "shutdown_if_idle_refused", reason: "busy" });
        expect(await requestHostShutdownForReplacement(socketPath, host.identity)).toEqual({ type: "shutdown_for_replacement_refused", reason: "busy" });
        release.resolve();
        expect(await connection.receive()).toMatchObject({ type: "arc_result", request_id: "write", result: { title: "Crow" } });
    } finally {
        release.resolve();
        connection.close();
        await host.close();
        owner.close();
        await rm(root, { recursive: true, force: true });
    }
});

socketTest("@core Arc status does not fence idle shutdown", async () => {
    const root = await mkdtemp(join(tmpdir(), "arc-status-"));
    const socketPath = join(root, "s");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let checked = false;
    const owner = createHostArcOwner(join(root, "arc.db"), Promise.resolve(true), async (path) => {
        entered.resolve();
        await release.promise;
        return openHostArcStore(path, async () => ({ account: "crow", place: "mbp" }));
    });
    const host = await startHostServer({
        socketPath, lockPath: join(root, "l"), arcOwner: owner,
        canShutdown: () => { checked = true; return false; },
    });
    const connection = await connectHost({ socketPath });
    try {
        await connection.send({ type: "arc_status", request_id: "status" });
        await entered.promise;
        expect(await requestHostShutdownIfIdle(socketPath, host.identity)).toEqual({ type: "shutdown_if_idle_refused", reason: "busy" });
        expect(checked).toBe(true);
        release.resolve();
        expect(await connection.receive()).toMatchObject({ type: "arc_result", request_id: "status", result: { state: "ready" } });
    } finally {
        release.resolve();
        connection.close();
        await host.close();
        owner.close();
        await rm(root, { recursive: true, force: true });
    }
});
