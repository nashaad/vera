import { expect, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

import { HOST_STARTUP_RACE_EXIT_CODE, launchedChildRunning, startHostForAdoption } from "../../clients/host/launch.ts";
import { waitForLaunchedHost } from "../../src/host/boot.ts";
import { HostStartDeadlineError } from "../../src/host/discovery.ts";
import type { HostLockRecord } from "../../src/host/lockfile.ts";

test("the launched child check turns false on exit", () => {
    const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
    const running = launchedChildRunning(child as unknown as ChildProcess);
    expect(running()).toBe(true);
    child.emit("exit", HOST_STARTUP_RACE_EXIT_CODE, null);
    expect(running()).toBe(false);
});

test("@core a slow adoption start returns its published host for verification", async () => {
    let elapsed = 0;
    let starts = 0;
    const host = { pid: 51, worker_count: 1 } as HostLockRecord;
    const result = await startHostForAdoption(
        async () => { starts += 1; throw new HostStartDeadlineError(); },
        () => waitForLaunchedHost({
            launchedHostRunning: () => true,
            readPublishedHost: async () => elapsed >= 300 ? host : undefined,
            now: () => elapsed,
            wait: async (delayMs) => { elapsed += delayMs; },
        }),
    );
    expect(result).toBe(host);
    expect(starts).toBe(1);
    expect(elapsed).toBe(300);
});

test("an adoption deadline without a published host preserves the start error", async () => {
    const deadline = new HostStartDeadlineError();
    let elapsed = 0;
    await expect(startHostForAdoption(
        async () => { throw deadline; },
        () => waitForLaunchedHost({
            launchedHostRunning: () => elapsed < 300,
            readPublishedHost: async () => undefined,
            now: () => elapsed,
            wait: async (delayMs) => { elapsed += delayMs; },
        }),
    )).rejects.toBe(deadline);
    expect(elapsed).toBe(300);
});

test("an adoption wait that times out preserves the start error", async () => {
    const deadline = new HostStartDeadlineError();
    let elapsed = 0;
    await expect(startHostForAdoption(
        async () => { throw deadline; },
        () => waitForLaunchedHost({
            launchedHostRunning: () => true,
            readPublishedHost: async () => undefined,
            now: () => elapsed,
            wait: async (delayMs) => { elapsed += delayMs; },
        }),
    )).rejects.toBe(deadline);
    expect(elapsed).toBe(30_000);
});

test("adoption waits only for a start deadline", async () => {
    const failure = new Error("start failed");
    let waits = 0;
    await expect(startHostForAdoption(
        async () => { throw failure; },
        async () => { waits += 1; return undefined; },
    )).rejects.toBe(failure);
    expect(waits).toBe(0);
    const host = { pid: 51 } as HostLockRecord;
    expect(await startHostForAdoption(
        async () => host,
        async () => { waits += 1; return undefined; },
    )).toBe(host);
    expect(waits).toBe(0);
});
