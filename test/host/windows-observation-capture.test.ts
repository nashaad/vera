import { expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { createJsonPipe } from "../../src/host/worker/pipe.ts";
import { createChildObservationTracker } from "../../src/host/worker/process-observations.ts";
import { ManagedProcessRegistry, type ManagedProcessObservationStart, type ManagedProcessObservationSettlement } from "../../src/tools/process-runtime.ts";

test("@core Windows observation captures exact child creation time before start and settlement", async () => {
    const lookup = Promise.withResolvers<{ pid: number; parentPid: number; createdAt?: string }[] | undefined>();
    const started: ManagedProcessObservationStart[] = [];
    const settled: ManagedProcessObservationSettlement[] = [];
    const exit = Promise.withResolvers<number>();
    const tracker = createChildObservationTracker("crow", {
        async onObservationStarted(value) { started.push(value); },
        async onObservationSettled(value) { settled.push(value); },
        async onObservationInterrupted() {},
    });
    const toHost = new PassThrough();
    const toChild = new PassThrough();
    const host = createJsonPipe({ input: toHost, output: toChild }, {
        async onRequest(body) {
            const request = body as { method: string; value: ManagedProcessObservationSettlement };
            if (request.method === "start") return tracker.handlers.onObservationStarted!(request.value);
            return tracker.handlers.onObservationSettled!(request.value);
        },
    });
    const child = createJsonPipe({ input: toChild, output: toHost });
    const stream = () => new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } });
    const registry = new ManagedProcessRegistry({
        spawnPlatform: "win32", windowsBash: "bash.exe",
        spawn: (() => ({ pid: 4321, stdout: stream(), stderr: stream(), exited: exit.promise })) as unknown as typeof Bun.spawn,
        processGroupAlive: () => false,
        readWindowsProcessTable: () => lookup.promise,
        onObservationStarted: async (value) => { await child.request({ method: "start", value }); },
        onObservationSettled: async (value) => { await child.request({ method: "settle", value }); },
    });
    try {
        const run = registry.scope("crow").run({ command: "echo crow", cwd: ".", env: {}, interactive: false, observation: { extensionId: "monitor", description: "crow" } });
        await Bun.sleep(10);
        expect(started).toHaveLength(0);
        lookup.resolve([{ pid: 1234, parentPid: 1, createdAt: "133500000000000001" }, { pid: 4321, parentPid: 1, createdAt: "133500000000000002" }]);
        for (let i = 0; i < 50 && started.length === 0; i++) await Bun.sleep(1);
        expect(started[0]?.windowsCreatedAt).toBe("133500000000000002");
        exit.resolve(0);
        expect((await run).kind).toBe("exited");
        expect(settled[0]?.windowsCreatedAt).toBe(started[0]?.windowsCreatedAt);
        expect(await tracker.finish()).toBe(0);
    } finally {
        await registry.close();
        child.close(); host.close(); toHost.destroy(); toChild.destroy();
    }
});

test("@core Windows observation omits a late creation time after child exit", async () => {
    const lookup = Promise.withResolvers<{ pid: number; parentPid: number; createdAt?: string }[] | undefined>();
    const exit = Promise.withResolvers<number>();
    const started: ManagedProcessObservationStart[] = [];
    const settled: ManagedProcessObservationSettlement[] = [];
    const stream = () => new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } });
    const registry = new ManagedProcessRegistry({
        spawnPlatform: "win32", windowsBash: "bash.exe",
        spawn: (() => ({ pid: 4321, stdout: stream(), stderr: stream(), exited: exit.promise })) as unknown as typeof Bun.spawn,
        processGroupAlive: () => false,
        readWindowsProcessTable: () => lookup.promise,
        onObservationStarted: async (value) => { started.push(value); },
        onObservationSettled: async (value) => { settled.push(value); },
    });
    try {
        const run = registry.scope("crow").run({ command: "echo crow", cwd: ".", env: {}, interactive: false, observation: { extensionId: "monitor", description: "crow" } });
        exit.resolve(0);
        await Bun.sleep(10);
        lookup.resolve([{ pid: 4321, parentPid: 1, createdAt: "133500000000000002" }]);
        expect((await run).kind).toBe("exited");
        expect(started[0]?.windowsCreatedAt).toBeUndefined();
        expect(settled[0]?.windowsCreatedAt).toBeUndefined();
    } finally {
        await registry.close();
    }
});

test("@core child observation rejects malformed or conflicting Windows creation times", async () => {
    const tracker = createChildObservationTracker("crow", {
        async onObservationStarted() {}, async onObservationSettled() {}, async onObservationInterrupted() {},
    });
    const start = { ownerId: "crow", processId: "p", extensionId: "monitor", description: "crow", pid: 42, startedAt: "2026-11-16T12:00:00.000Z", windowsCreatedAt: "133500000000000001" };
    for (const value of ["", "-1", "123x", "9999999999999999999"]) {
        expect(() => tracker.handlers.onObservationStarted!({ ...start, windowsCreatedAt: value })).toThrow();
    }
    await tracker.handlers.onObservationStarted!(start);
    expect(() => tracker.handlers.onObservationStarted!({ ...start, windowsCreatedAt: "133500000000000002" })).toThrow("Conflicting");
    expect(await tracker.finish()).toBe(0);
});
