import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { runResidentHostProcess } from "../../clients/host/process-lifecycle.ts";
import { runHandoff } from "../../src/release/handoff.ts";
import { defaultEnsureHost, stopUnpublishedHost } from "../../src/release/upgrade.ts";
import {
    isAlive,
    killOnCleanup,
    makeRoot,
    runCleanups,
    waitUntilGone,
    withVeraHome,
    writeRelease,
} from "../support/fake-host-release.ts";

afterEach(runCleanups);

for (const interrupted of ["target", "restore"] as const) {
    test(`@core the after-close deadline stops an unpublished ${interrupted} before exit`, async () => {
        const root = makeRoot();
        const home = join(root, "home");
        const prefix = join(root, "prefix");
        mkdirSync(home, { recursive: true });
        const target = writeRelease(prefix, "vera-new", home, "silent");
        const own = writeRelease(prefix, "vera-old", home, "silent");
        const handoff = { prefix, ownRoot: own.root, ownBuildId: "vera-old", buildId: "vera-new" };
        const order: string[] = [];
        const attempts: string[] = [];
        let pid: number | undefined;
        await withVeraHome(home, async () => {
            await runResidentHostProcess({
                shutdownRequested: Promise.resolve(),
                close: async () => {},
            }, {
                waitForSignal: () => ({ promise: new Promise<void>(() => {}), dispose: () => {} }),
                log: () => {},
                exit: () => order.push("exit"),
                afterCloseDeadlineMs: 700,
                afterClose: (cancellation) => runHandoff(handoff, {
                    cancellation,
                    attemptTimeoutMs: 2_000,
                    activate: () => order.push("restore"),
                    report: () => {},
                    ensureHost: async (releaseRoot, options) => {
                        attempts.push(releaseRoot);
                        if (interrupted === "restore" && releaseRoot === target.root) throw new Error("target failed");
                        await defaultEnsureHost(releaseRoot, {
                            ...options,
                            recorder: {
                                launched: async (record) => {
                                    pid = record.pid;
                                    killOnCleanup(record.pid);
                                    order.push("launched");
                                },
                                resolved: async () => {},
                            },
                            stopStartedHost: async (child, graceMs) => {
                                order.push("stopping");
                                await Bun.sleep(40);
                                const stopped = await stopUnpublishedHost(child, graceMs);
                                order.push("stopped");
                                return stopped;
                            },
                        });
                    },
                }),
            });
            expect(pid).toBeDefined();
            expect(await waitUntilGone(pid!)).toBe(true);
            expect(order.slice(-3)).toEqual(["stopping", "stopped", "exit"]);
            await Bun.sleep(80);
            expect(attempts).toEqual(interrupted === "target" ? [target.root] : [target.root, own.root]);
        });
    });
}

test("@core an attempt timeout stops its child before starting the restore", async () => {
    const root = makeRoot();
    const home = join(root, "home");
    const prefix = join(root, "prefix");
    mkdirSync(home, { recursive: true });
    const target = writeRelease(prefix, "vera-new", home, "silent");
    const own = writeRelease(prefix, "vera-old", home, "silent");
    let pid: number | undefined;
    const order: string[] = [];
    await withVeraHome(home, async () => {
        await runHandoff({ prefix, ownRoot: own.root, ownBuildId: "vera-old", buildId: "vera-new" }, {
            attemptTimeoutMs: 500,
            activate: () => order.push("restore"),
            report: () => {},
            ensureHost: async (releaseRoot, options) => {
                if (releaseRoot === own.root) {
                    expect(pid).toBeDefined();
                    expect(isAlive(pid!)).toBe(false);
                    order.push("start previous");
                    return;
                }
                await defaultEnsureHost(releaseRoot, {
                    ...options,
                    recorder: {
                        launched: async (record) => {
                            pid = record.pid;
                            killOnCleanup(record.pid);
                        },
                        resolved: async () => {},
                    },
                    stopStartedHost: async (child, graceMs) => {
                        order.push("stopping");
                        await Bun.sleep(40);
                        const stopped = await stopUnpublishedHost(child, graceMs);
                        order.push("stopped");
                        return stopped;
                    },
                });
            },
        });
    });
    expect(order).toEqual(["stopping", "stopped", "restore", "start previous"]);
});

test("@core a start delayed past the deadline cannot launch later", async () => {
    const root = makeRoot();
    const home = join(root, "home");
    const prefix = join(root, "prefix");
    mkdirSync(home, { recursive: true });
    const target = writeRelease(prefix, "vera-new", home, "silent");
    const own = writeRelease(prefix, "vera-old", home, "silent");
    const gate = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    await withVeraHome(home, async () => {
        await runResidentHostProcess({ shutdownRequested: Promise.resolve(), close: async () => {} }, {
            waitForSignal: () => ({ promise: new Promise<void>(() => {}), dispose: () => {} }),
            log: () => {},
            exit: () => {},
            afterCloseDeadlineMs: 20,
            afterClose: (cancellation) => runHandoff({
                prefix, ownRoot: own.root, ownBuildId: "vera-old", buildId: "vera-new",
            }, {
                cancellation,
                attemptTimeoutMs: 2_000,
                activate: () => { throw new Error("must not restore"); },
                report: () => {},
                ensureHost: async (releaseRoot, options) => {
                    await gate.promise;
                    try {
                        await defaultEnsureHost(releaseRoot, options);
                    } finally {
                        resumed.resolve();
                    }
                },
            }),
        });
        gate.resolve();
        await resumed.promise;
        expect(existsSync(target.pidFile)).toBe(false);
        expect(existsSync(own.pidFile)).toBe(false);
    });
});

test("@core the after-close deadline reports a child that cannot be stopped", async () => {
    const root = makeRoot();
    const home = join(root, "home");
    const prefix = join(root, "prefix");
    mkdirSync(home, { recursive: true });
    const target = writeRelease(prefix, "vera-new", home, "silent");
    const own = writeRelease(prefix, "vera-old", home, "silent");
    const starts: string[] = [];
    const exits: number[] = [];
    await withVeraHome(home, async () => {
        await runResidentHostProcess({ shutdownRequested: Promise.resolve(), close: async () => {} }, {
            waitForSignal: () => ({ promise: new Promise<void>(() => {}), dispose: () => {} }),
            log: () => {},
            exit: (code) => exits.push(code),
            afterCloseDeadlineMs: 500,
            afterClose: (cancellation) => runHandoff({
                prefix, ownRoot: own.root, ownBuildId: "vera-old", buildId: "vera-new",
            }, {
                cancellation,
                attemptTimeoutMs: 2_000,
                activate: () => { throw new Error("must not restore"); },
                report: () => {},
                ensureHost: async (releaseRoot, options) => {
                    starts.push(releaseRoot);
                    await defaultEnsureHost(releaseRoot, {
                        ...options,
                        stopStartedHost: async (child) => {
                            if (child.pid !== undefined) killOnCleanup(child.pid);
                            return false;
                        },
                    });
                },
            }),
        });
    });
    expect(exits).toEqual([1]);
    expect(starts).toEqual([target.root]);
});

test("@core a host that cannot be stopped prevents a competing restore", async () => {
    const root = makeRoot();
    const home = join(root, "home");
    const prefix = join(root, "prefix");
    mkdirSync(home, { recursive: true });
    const target = writeRelease(prefix, "vera-new", home, "silent");
    const own = writeRelease(prefix, "vera-old", home, "silent");
    const starts: string[] = [];
    const reports: string[] = [];
    await withVeraHome(home, async () => {
        await runHandoff({ prefix, ownRoot: own.root, ownBuildId: "vera-old", buildId: "vera-new" }, {
            attemptTimeoutMs: 100,
            activate: () => { throw new Error("must not restore"); },
            report: (line) => reports.push(line),
            ensureHost: async (releaseRoot, options) => {
                starts.push(releaseRoot);
                await defaultEnsureHost(releaseRoot, {
                    ...options,
                    stopStartedHost: async (child) => {
                        if (child.pid !== undefined) killOnCleanup(child.pid);
                        return false;
                    },
                });
            },
        });
    });
    expect(starts).toEqual([target.root]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain("could not be confirmed stopped");
    expect(reports[0]).not.toContain("journal");
});
