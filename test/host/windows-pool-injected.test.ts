import { expect, test } from "bun:test";
import { prepareProcessWorker, type ProcessWorkerOptions } from "../../src/host/pool/process-worker.ts";
import type { ControlPeer } from "../../src/host/pool/control.ts";
import type { SessionWorkerSupervisorOptions } from "../../src/host/pool/supervisor.ts";

const snapshot = { residents: [], summaries: [], work: [], unreadSources: [] };

function fixture(failStartup = false, workerCount = 1, failCleanup = true, failBeforeCleanup = false) {
    const logs: Array<Record<string, unknown>> = [];
    const starts: Array<{ options: SessionWorkerSupervisorOptions; exit: PromiseWithResolvers<number | null>; closed: PromiseWithResolvers<void> }> = [];
    const requests: Array<{ index: number; method: string; args: readonly unknown[] }> = [];
    const cleanupGate = Promise.withResolvers<void>();
    const retryGate = Promise.withResolvers<void>();
    let cleanupAttempts = 0;
    const host = {
        inboxDelivery: {}, extensions: { extensionIds: () => [], toolsByExtension: () => [], commands: () => [] },
        pluginWorkerExtensions: [], registry: { options: {}, agents: new Map(), stopWaitTargets: () => [] },
        handlers: { setImportedSourceHash() {}, onRosterChanged: () => () => {} },
        setExtensionSessions() {}, setParkIdle() {},
    };
    const options = {
        host, hostOptions: {}, workerCount, credentials: { lease() {} },
        interruptedScan: false, restartLedger: {}, recoverableWorkers: [], stoppedWorkers: [], pendingWorkers: [], unrecordedWorkers: [],
        onGlobalChangeReady() {}, hostSocket: "/host", workerSocket: "/worker", lockPath: "/lock", buildId: "test", capabilities: [],
        sessionOptions: { home: "/x", config: {}, currentConfig: () => ({}), configPath: "/config", hostLog: (entry: Record<string, unknown>) => logs.push(entry) },
    } as unknown as ProcessWorkerOptions;
    const worker = prepareProcessWorker(options, {
        startControlServer: async () => ({ path: "/control", register: () => () => {}, close: async () => {} }),
        recoverySleep: async () => { await retryGate.promise; },
        processIsAlive: () => false,
        startSupervisor: async (opts) => {
            const exit = Promise.withResolvers<number | null>();
            const closed = Promise.withResolvers<void>();
            starts.push({ options: opts, exit, closed });
            if (failBeforeCleanup && starts.length === 1) throw new Error("early startup failure");
            const peer = {
                closed: closed.promise, setFrameObserver() {}, event: async () => {},
                request: async (method: string, args: readonly unknown[] = []) => {
                    requests.push({ index: opts.index!, method, args });
                    if (method === "session.snapshot") return snapshot;
                    if (method === "session.stopWaitTargets") return [{ session_id: "responsive", name: null, status: "working" }];
                    return undefined;
                },
            } as unknown as ControlPeer;
            const cleanup = async () => {
                cleanupAttempts++;
                if (failCleanup && cleanupAttempts === 1) throw new Error("exit unconfirmed");
                await cleanupGate.promise;
            };
            opts.onCleanupReady?.(cleanup);
            if (failStartup && starts.length === 1) throw new Error("startup failed");
            opts.onConnected(peer);
            opts.onReady?.();
            return { pid: 99999999, startedAt: "2020-01-01T00:00:00.000Z", peer, snapshot, exited: exit.promise,
                exitDetails: () => ({ code: null, signal: null, stderr: null }), kill() { throw new Error("unexpected kill"); }, close: cleanup };
        },
    });
    return { worker, starts, logs, requests, cleanupGate, retryGate, get cleanupAttempts() { return cleanupAttempts; } };
}

async function until(predicate: () => boolean) {
    for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await Bun.sleep(5);
    }
    throw new Error("Timed out waiting for pool state");
}

test("@core early startup failure without cleanup registration closes without retry", async () => {
    const f = fixture(false, 1, false, true);
    try {
        await expect(f.worker.start({ pid: 1, started_at: "2020-01-01T00:00:00.000Z" })).rejects.toThrow("early startup failure");
        expect(f.cleanupAttempts).toBe(0);
        expect(f.starts).toHaveLength(1);
    } finally {
        f.retryGate.resolve(); f.cleanupGate.resolve();
        await f.worker.close();
    }
});

test("@core duplicate lost-worker events wait for confirmed cleanup and replace exactly once", async () => {
    const f = fixture();
    try {
        await f.worker.start({ pid: 1, started_at: "2020-01-01T00:00:00.000Z" });
        expect(f.worker.workerHealth!()[0]).toMatchObject({ generation: 1, state: "ready" });
        f.starts[0]!.closed.resolve();
        f.starts[0]!.exit.resolve(null);
        await until(() => f.cleanupAttempts === 1);
        expect(f.starts).toHaveLength(1);
        expect(f.worker.workerHealth!()[0]).toMatchObject({ state: "unavailable", reason: "recovery_cleanup_pending" });
        f.retryGate.resolve();
        await until(() => f.cleanupAttempts === 2);
        expect(f.starts).toHaveLength(1);
        f.cleanupGate.resolve();
        await until(() => f.worker.workerHealth!()[0]?.generation === 2 && f.worker.workerHealth!()[0]?.state === "replaced");
        expect(f.starts).toHaveLength(2);
        expect(f.logs.filter((entry) => entry.type === "session_process_lost")).toHaveLength(1);
        expect(f.logs.filter((entry) => entry.type === "session_process_replaced")).toHaveLength(1);
    } finally {
        f.retryGate.resolve(); f.cleanupGate.resolve();
        await f.worker.close();
    }
});

test("@core failed startup fences replacement until cleanup succeeds", async () => {
    const f = fixture(true);
    try {
        await f.worker.start({ pid: 1, started_at: "2020-01-01T00:00:00.000Z" });
        await until(() => f.cleanupAttempts === 2);
        expect(f.starts).toHaveLength(1);
        expect(f.worker.workerHealth!()[0]?.state).not.toBe("ready");
        f.cleanupGate.resolve();
        await until(() => f.worker.workerHealth!()[0]?.generation === 2 && f.worker.workerHealth!()[0]?.state === "replaced");
        expect(f.starts).toHaveLength(2);
    } finally {
        f.retryGate.resolve(); f.cleanupGate.resolve();
        await f.worker.close();
    }
});

test("@core repeated worker losses preserve the crash-loop breaker", async () => {
    const f = fixture();
    try {
        f.retryGate.resolve(); f.cleanupGate.resolve();
        await f.worker.start({ pid: 1, started_at: "2020-01-01T00:00:00.000Z" });
        for (let generation = 1; generation <= 3; generation++) {
            f.starts[generation - 1]!.closed.resolve();
            await until(() => generation === 3
                ? f.worker.workerHealth!()[0]?.reason === "crash_loop"
                : f.worker.workerHealth!()[0]?.generation === generation + 1 && f.worker.workerHealth!()[0]?.state === "replaced");
        }
        expect(f.starts).toHaveLength(3);
        expect(f.worker.workerHealth!()[0]).toMatchObject({ generation: 3, state: "unavailable", reason: "crash_loop" });
        await Bun.sleep(20);
        expect(f.starts).toHaveLength(3);
    } finally {
        f.retryGate.resolve(); f.cleanupGate.resolve();
        await f.worker.close();
    }
});

test("@core stop seams reach responsive workers while another worker is unavailable", async () => {
    const f = fixture(false, 2);
    try {
        await f.worker.start({ pid: 1, started_at: "2020-01-01T00:00:00.000Z" });
        f.starts[0]!.closed.resolve();
        await until(() => f.cleanupAttempts === 1);
        expect(f.worker.workerHealth!()[0]).toMatchObject({ state: "unavailable", reason: "recovery_cleanup_pending" });
        f.requests.length = 0;
        await f.worker.setTurnsHeld!(true);
        expect(await f.worker.waitingOn!()).toEqual([{ session_id: "responsive", name: null, status: "working" }]);
        expect(f.requests.filter((request) => request.method === "worker.setTurnsHeld")).toEqual([
            { index: 1, method: "worker.setTurnsHeld", args: [true] },
        ]);
        expect(f.requests.filter((request) => request.method === "session.stopWaitTargets")).toEqual([
            { index: 1, method: "session.stopWaitTargets", args: [] },
        ]);
    } finally {
        f.retryGate.resolve(); f.cleanupGate.resolve();
        await f.worker.close();
    }
});

test("@core stop seams wait for ordinary replacement", async () => {
    const f = fixture(false, 1, false);
    try {
        await f.worker.start({ pid: 1, started_at: "2020-01-01T00:00:00.000Z" });
        f.starts[0]!.closed.resolve();
        await until(() => f.cleanupAttempts === 1);
        let heldDone = false;
        let waitingDone = false;
        const held = f.worker.setTurnsHeld!(true).then(() => { heldDone = true; });
        const waiting = f.worker.waitingOn().then((targets) => { waitingDone = true; return targets; });
        await Bun.sleep(20);
        expect(heldDone).toBe(false);
        expect(waitingDone).toBe(false);
        f.cleanupGate.resolve();
        await held;
        expect(await waiting).toEqual([{ session_id: "responsive", name: null, status: "working" }]);
        expect(f.starts).toHaveLength(2);
        expect(f.requests.filter((request) => request.method === "worker.setTurnsHeld").at(-1)?.args).toEqual([true]);
    } finally {
        f.retryGate.resolve(); f.cleanupGate.resolve();
        await f.worker.close();
    }
});

test("@core stop seams end an active replacement wait when recovery is fenced", async () => {
    const f = fixture(false, 1, false);
    try {
        await f.worker.start({ pid: 1, started_at: "2020-01-01T00:00:00.000Z" });
        f.starts[0]!.closed.resolve();
        await until(() => f.cleanupAttempts === 1);
        const held = f.worker.setTurnsHeld!(true);
        const waiting = f.worker.waitingOn();
        f.cleanupGate.reject(new Error("exit unconfirmed"));
        await until(() => f.worker.workerHealth!()[0]?.reason === "recovery_cleanup_pending");
        expect(await Promise.race([held.then(() => "done"), Bun.sleep(200).then(() => "timeout")])).toBe("done");
        expect(await Promise.race([waiting, Bun.sleep(200).then(() => "timeout")])).toEqual([]);
    } finally {
        f.worker.stopSupervising!();
        f.retryGate.resolve();
        await f.worker.close().catch(() => {});
    }
});

test("@core shutdown during cleanup retry does not leak a rejection", async () => {
    const f = fixture();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
        await f.worker.start({ pid: 1, started_at: "2020-01-01T00:00:00.000Z" });
        f.starts[0]!.closed.resolve();
        await until(() => f.cleanupAttempts === 1);
        f.cleanupGate.resolve();
        const closing = f.worker.close();
        const outcome = await Promise.race([closing.then(() => "closed"), Bun.sleep(200).then(() => "timed out")]);
        expect(outcome).toBe("closed");
        await closing;
        f.retryGate.reject(new Error("late sleep failure"));
        await Bun.sleep(20);
        expect(unhandled).toEqual([]);
        expect(f.starts).toHaveLength(1);
    } finally {
        f.retryGate.resolve(); f.cleanupGate.resolve();
        process.off("unhandledRejection", onUnhandled);
    }
});
