import { describe, expect, test } from "bun:test";

import type { ExtensionRegistry } from "../../src/extensions/registry.ts";
import { serveWorkerExtensionRequest } from "../../src/host/pool/extension-catalog.ts";
import { ARC_OWNERSHIP_DEADLINE_MS, HostRouter } from "../../src/host/pool/router.ts";
import type { RoutedSession, SessionEndpoint } from "../../src/host/pool/session-endpoint.ts";

const session: RoutedSession = { id: "crow", workspace: "/crow", sessionPath: "/crow/session" };

function setup() {
    const endpoint = { residents: async () => [] } as unknown as SessionEndpoint;
    const router = new HostRouter({
        host: endpoint,
        worker: endpoint,
        hostSocket: "host",
        workerSocket: "worker",
        buildId: "test",
        keepResidentOwner: true,
        extraWorkers: [{ id: "w1", endpoint, socket: "worker-1", generation: () => 1, ready: () => true }],
    });
    return router;
}

async function begin(router: HostRouter): Promise<void> {
    await router.beginWorkerCreate("w0", session.id);
}

describe("Arc worker ownership", () => {
    test("confirms a live resident and refuses a stale cached resident", async () => {
        const router = setup();
        router.observe("w0", [session]);
        const signal = new AbortController().signal;
        expect(await router.waitForWorkerSession(session.id, "w0", signal, async () => session)).toBe(true);
        const controller = new AbortController();
        const waiting = router.waitForWorkerSession(session.id, "w0", controller.signal, async () => undefined);
        setTimeout(() => controller.abort(), 40);
        expect(await waiting).toBe(false);
    });

    test("waits for opening to complete and for resident visibility", async () => {
        const router = setup();
        await begin(router);
        let queries = 0;
        const waiting = router.waitForWorkerSession(session.id, "w0", new AbortController().signal, async () => {
            queries += 1;
            return queries > 1 ? session : undefined;
        });
        await Bun.sleep(35);
        expect(queries).toBe(0);
        router.endWorkerOpen(session.id);
        expect(await waiting).toBe(true);
        expect(queries).toBeGreaterThan(1);
    });

    test("refuses an opening that does not finish", async () => {
        const router = setup();
        await begin(router);
        let queries = 0;
        let writes = 0;
        const tool = { definition: { name: "arc_task_create" }, execute: async () => {
            writes += 1;
            return { kind: "output", output: "created" };
        } };
        const registry = { toolsByExtension: () => [{ extensionId: "vera.arc", tool }] } as unknown as ExtensionRegistry;
        const signal = new AbortController().signal;
        const start = performance.now();
        const result = await serveWorkerExtensionRequest(registry, "extension.executeTool", [
            "arc_task_create", { title: "Not written" },
            { workspace: session.workspace, isSubagent: true, sessionId: session.id },
        ], signal, (id) => router.waitForWorkerSession(id, "w0", signal, async () => {
            queries += 1;
            return session;
        }));
        expect(result).toMatchObject({ isError: true });
        expect(writes).toBe(0);
        expect(queries).toBe(0);
        expect(performance.now() - start).toBeGreaterThanOrEqual(ARC_OWNERSHIP_DEADLINE_MS - 100);
        router.endWorkerOpen(session.id);
    }, 5_000);

    test("immediately refuses wrong and unassigned slots", async () => {
        const router = setup();
        await begin(router);
        let queries = 0;
        const read = async () => { queries += 1; return session; };
        expect(await router.waitForWorkerSession(session.id, "w1", new AbortController().signal, read)).toBe(false);
        expect(await router.waitForWorkerSession("unknown", "w0", new AbortController().signal, read)).toBe(false);
        expect(queries).toBe(0);
        router.endWorkerOpen(session.id);
    });

    test("refuses a closed resident even when the snapshot is stale", async () => {
        const router = setup();
        router.observe("w0", [session]);
        const controller = new AbortController();
        const waiting = router.waitForWorkerSession(session.id, "w0", controller.signal, async () => ({ ...session, closed: true }));
        setTimeout(() => controller.abort(), 40);
        expect(await waiting).toBe(false);
    });

    test("cancellation interrupts a pending resident query", async () => {
        const router = setup();
        router.observe("w0", [session]);
        const controller = new AbortController();
        const waiting = router.waitForWorkerSession(session.id, "w0", controller.signal, async (signal) => {
            await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
            return session;
        });
        controller.abort();
        expect(await waiting).toBe(false);
    });
});
