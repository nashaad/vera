import { expect, test } from "bun:test";
import { closeWindowsWorker, confirmWindowsWorkerExit, waitForSpawnedWorkerExit } from "../../src/host/pool/supervisor.ts";
import { retryWorkerRecoveryStage } from "../../src/host/pool/process-worker.ts";

test("@core Windows exit confirmation fences unknown and matching processes", async () => {
    const identity = { pid: 123, started_at: "2020-01-01T00:00:00.000Z" };
    await expect(confirmWindowsWorkerExit(identity, async () => undefined)).rejects.toThrow();
    await expect(confirmWindowsWorkerExit(identity, async () => [{ pid: 123, parentPid: 1 }])).rejects.toThrow();
    await expect(confirmWindowsWorkerExit(identity, async () => [
        { pid: 123, parentPid: 1, createdAt: "132223104000000000" },
    ])).rejects.toThrow();
    await expect(confirmWindowsWorkerExit(identity, async () => [])).resolves.toBeUndefined();
    await expect(confirmWindowsWorkerExit(identity, async () => [
        { pid: 123, parentPid: 1, createdAt: "132223105000000000" },
    ])).resolves.toBeUndefined();
});

test("@core lost-slot cleanup retries with stage and first-failure logging", async () => {
    const logs: Array<{ type: string; slot: string; stage: string; message?: string }> = [];
    const delays: number[] = [];
    let attempts = 0;
    let failures = 0;
    await retryWorkerRecoveryStage({
        slot: "w0", stage: "cleanup", isClosing: () => false,
        action: async () => { if (++attempts < 4) throw new Error(`failure ${attempts}`); },
        onFailure: () => { failures++; },
        log: (entry) => logs.push(entry),
        sleep: async (delay) => { delays.push(delay); },
    });
    expect(attempts).toBe(4);
    expect(failures).toBe(3);
    expect(delays).toEqual([250, 500, 1000]);
    expect(logs).toEqual([
        { type: "session_process_recovery_stage", slot: "w0", stage: "cleanup" },
        { type: "session_process_recovery_failed", slot: "w0", stage: "cleanup", message: "failure 1" },
    ]);
});

test("@core recovery stops retrying on shutdown", async () => {
    let closing = false;
    let attempts = 0;
    await expect(retryWorkerRecoveryStage({
        slot: "w0", stage: "observations", isClosing: () => closing,
        action: async () => { attempts++; throw new Error("unavailable"); },
        onFailure: () => {}, log: () => {}, sleep: async () => { closing = true; },
    })).rejects.toThrow("Session process recovery stopped");
    expect(attempts).toBe(1);
});

test("@core Windows close ends an owned child only after grace and confirms its exit", async () => {
    const identity = { pid: 123, started_at: "2020-01-01T00:00:00.000Z" };
    const ended = Promise.withResolvers<number | null>();
    let kills = 0;
    const child = { kill: () => { kills++; ended.resolve(null); return true; } };
    const closing = closeWindowsWorker(identity, child, ended.promise, {
        graceMs: 10, confirmMs: 10, confirm: async () => { throw new Error("unexpected lookup"); },
    });
    expect(kills).toBe(0);
    expect(await closing).toBe(true);
    expect(kills).toBe(1);
});

test("@core Windows close skips an exited child and fences an unconfirmed stop", async () => {
    const identity = { pid: 123, started_at: "2020-01-01T00:00:00.000Z" };
    let kills = 0;
    const child = { kill: () => { kills++; return false; } };
    expect(await closeWindowsWorker(identity, child, Promise.resolve(0), { graceMs: 1 })).toBe(true);
    expect(kills).toBe(0);
    await expect(closeWindowsWorker(identity, child, new Promise(() => {}), { graceMs: 1, confirmMs: 1 })).rejects.toThrow("Could not confirm");
    expect(kills).toBe(1);
});

test("@core Windows close confirms adopted workers without signalling", async () => {
    const identity = { pid: 123, started_at: "2020-01-01T00:00:00.000Z" };
    let checks = 0;
    const confirm = async (record: typeof identity) => { expect(record).toEqual(identity); checks++; };
    expect(await closeWindowsWorker(identity, undefined, new Promise(() => {}), { confirm })).toBe(false);
    expect(checks).toBe(1);
    await expect(closeWindowsWorker(identity, undefined, new Promise(() => {}), {
        confirm: async () => { throw new Error("unconfirmed"); },
    })).rejects.toThrow("unconfirmed");
});

test("@core spawned-worker exit wait fences a pending child", async () => {
    expect(await waitForSpawnedWorkerExit(Promise.resolve(0), 10)).toBe(true);
    expect(await waitForSpawnedWorkerExit(new Promise(() => {}), 1)).toBe(false);
});
