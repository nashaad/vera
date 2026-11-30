import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { startSessionWorkerSupervisor, type SessionWorkerSupervisorOptions } from "../../src/host/pool/supervisor.ts";
import type { WorkerControlServer } from "../../src/host/pool/control-server.ts";

function options(control?: WorkerControlServer): SessionWorkerSupervisorOptions {
    return {
        home: "/unused", socket: "/worker", generation: 1,
        bootstrap: { buildId: "test" } as SessionWorkerSupervisorOptions["bootstrap"],
        handler: async () => {}, onEvent() {}, onConnected() {},
        ...(control === undefined ? {} : { control }),
        spawnSpec: { command: "unused", args: [] },
    };
}

test("@core supervisor registers cleanup before control registration and spawn", async () => {
    const events: string[] = [];
    let cleanup: (() => Promise<void>) | undefined;
    const control = {
        path: "/control", register() { events.push("register"); return () => { events.push("unregister"); }; },
        async close() { events.push("control close"); },
    } as unknown as WorkerControlServer;
    await expect(startSessionWorkerSupervisor({
        ...options(control), onCleanupReady(close) { events.push("cleanup ready"); cleanup = close; },
    }, {
        spawn: (() => { events.push("spawn"); throw new Error("spawn failed"); }) as never,
    })).rejects.toThrow("spawn failed");
    expect(events).toEqual(["cleanup ready", "register", "spawn", "unregister"]);
    await cleanup!();
    expect(events).toEqual(["cleanup ready", "register", "spawn", "unregister"]);
});

test("@core synchronous spawn callback failure cleans the spawned child", async () => {
    const events: string[] = [];
    const child = Object.assign(new EventEmitter(), { pid: 424242, stderr: null });
    const control = {
        path: "/control", register() { return () => { events.push("unregister"); }; },
        async close() { events.push("control close"); },
    } as unknown as WorkerControlServer;
    await expect(startSessionWorkerSupervisor({
        ...options(), onCleanupReady() { events.push("cleanup ready"); },
        onSpawn() { throw new Error("spawn callback failed"); },
    }, {
        startControlServer: async () => control,
        platform: "linux",
        spawn: (() => { events.push("spawn"); return child; }) as never,
        stopWorkerProcess: async () => { events.push("stop"); child.emit("close", 0); },
    })).rejects.toThrow("spawn callback failed");
    expect(events).toEqual(["cleanup ready", "spawn", "unregister", "stop", "control close"]);
});

test("@core supervisor closes owned control when registration fails synchronously", async () => {
    const events: string[] = [];
    const control = {
        path: "/control", register() { events.push("register"); throw new Error("register failed"); },
        async close() { events.push("control close"); },
    } as unknown as WorkerControlServer;
    await expect(startSessionWorkerSupervisor({
        ...options(), onCleanupReady() { events.push("cleanup ready"); },
    }, {
        startControlServer: async () => control,
        spawn: (() => { throw new Error("unexpected spawn"); }) as never,
    })).rejects.toThrow("register failed");
    expect(events).toEqual(["cleanup ready", "register", "control close"]);
});

test("@core adopted worker registration failure leaves external control and worker untouched", async () => {
    let stopped = false;
    let controlClosed = false;
    const control = {
        path: "/control", register() { throw new Error("register failed"); },
        async close() { controlClosed = true; },
    } as unknown as WorkerControlServer;
    const adopt = { record: { pid: 424242, started_at: "2020-01-01T00:00:00.000Z" } } as SessionWorkerSupervisorOptions["adopt"];
    await expect(startSessionWorkerSupervisor({ ...options(control), adopt }, {
        platform: "linux",
        stopWorkerProcess: async () => { stopped = true; },
        spawn: (() => { throw new Error("unexpected spawn"); }) as never,
    })).rejects.toThrow("register failed");
    expect(stopped).toBe(false);
    expect(controlClosed).toBe(false);
});

test("@core supervisor cleanup registration failure closes owned control without spawning", async () => {
    let closed = false;
    const control = {
        path: "/control", register() { throw new Error("unexpected registration"); },
        async close() { closed = true; },
    } as unknown as WorkerControlServer;
    await expect(startSessionWorkerSupervisor({
        ...options(), onCleanupReady() { throw new Error("callback failed"); },
    }, {
        startControlServer: async () => control,
        spawn: (() => { throw new Error("unexpected spawn"); }) as never,
    })).rejects.toThrow("callback failed");
    expect(closed).toBe(true);
});
