import { afterEach, expect, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { HostStartCancellation } from "../../src/release/host-start-cancellation.ts";
import { defaultEnsureHost, StartedHostSurvivedError, stopUnpublishedHost } from "../../src/release/upgrade.ts";
import { stopWindowsProcessTreeAsync } from "../../src/windows-process.ts";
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

function fakeChild(pid: number): ChildProcess {
    return Object.assign(new EventEmitter(), {
        pid,
        exitCode: null,
        signalCode: null,
    }) as ChildProcess;
}

test("@core Windows cleanup stops the launched process tree and confirms exit", async () => {
    const child = fakeChild(7123);
    const commands: string[][] = [];
    const stopped = await stopUnpublishedHost(child, 50, "win32", (pid, platform) =>
        stopWindowsProcessTreeAsync(pid, platform, async (argv) => {
            commands.push(argv);
            setTimeout(() => {
                Object.assign(child, { signalCode: "SIGKILL" });
                child.emit("exit", null, "SIGKILL");
            }, 0);
            return 0;
        }));
    expect(commands).toEqual([["taskkill", "/pid", "7123", "/t", "/f"]]);
    expect(stopped).toBe(true);
});

test("@core Windows cleanup reports an unconfirmed stop", async () => {
    const child = fakeChild(7124);
    expect(await stopUnpublishedHost(child, 10, "win32", async () => "taskkill failed")).toBe(false);
    expect(await stopUnpublishedHost(child, 10, "win32", async () => undefined)).toBe(false);
});

test("@core cancelling a host start stops its unpublished child", async () => {
    const root = makeRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const release = writeRelease(join(root, "prefix"), "vera-new", home, "silent");
    const cancellation = new HostStartCancellation();
    const launched = Promise.withResolvers<number>();
    await withVeraHome(home, async () => {
        const starting = defaultEnsureHost(release.root, {
            cancellation,
            recorder: {
                launched: async (record) => {
                    killOnCleanup(record.pid);
                    launched.resolve(record.pid);
                },
                resolved: async () => {},
            },
        }).catch((error: unknown) => error);
        const pid = await launched.promise;
        expect(await cancellation.cancel(new Error("deadline"))).toBe("stopped");
        expect(await waitUntilGone(pid)).toBe(true);
        expect(await starting).toBeInstanceOf(Error);
    });
});

test("@core cancellation stops the child when the lock cannot be read", async () => {
    const root = makeRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const release = writeRelease(join(root, "prefix"), "vera-new", home, "silent");
    const cancellation = new HostStartCancellation();
    const launched = Promise.withResolvers<number>();
    const unblock = Promise.withResolvers<void>();
    await withVeraHome(home, async () => {
        const starting = defaultEnsureHost(release.root, {
            cancellation,
            recorder: {
                launched: async (record) => {
                    killOnCleanup(record.pid);
                    launched.resolve(record.pid);
                    await unblock.promise;
                },
                resolved: async () => {},
            },
        }).catch((error: unknown) => error);
        const pid = await launched.promise;
        mkdirSync(join(home, "runtime", "host.json"), { recursive: true });
        const cancelling = cancellation.cancel(new Error("deadline"));
        unblock.resolve();
        expect(await cancelling).toBe("stopped");
        expect(await waitUntilGone(pid)).toBe(true);
        expect(await starting).toBeInstanceOf(Error);
    });
});

test("@core cancelling after publication leaves the resident host running", async () => {
    const root = makeRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const release = writeRelease(join(root, "prefix"), "vera-new", home, "publish");
    const cancellation = new HostStartCancellation();
    const launched = Promise.withResolvers<number>();
    const unblock = Promise.withResolvers<void>();
    await withVeraHome(home, async () => {
        const starting = defaultEnsureHost(release.root, {
            cancellation,
            recorder: {
                launched: async (record) => {
                    killOnCleanup(record.pid);
                    launched.resolve(record.pid);
                    await unblock.promise;
                },
                resolved: async () => {},
            },
        });
        const pid = await launched.promise;
        const lockPath = join(home, "runtime", "host.json");
        const deadline = Date.now() + 2_000;
        while (!existsSync(lockPath) && Date.now() < deadline) await Bun.sleep(10);
        expect(existsSync(lockPath)).toBe(true);
        const cancelling = cancellation.cancel(new Error("deadline"));
        unblock.resolve();
        expect(await cancelling).toBe("started");
        expect(isAlive(pid)).toBe(true);
        await starting;
    });
});

test("@core an unrecorded survivor is reported without claiming a journal entry", async () => {
    const root = makeRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const release = writeRelease(join(root, "prefix"), "vera-new", home, "silent");
    await withVeraHome(home, async () => {
        const error = await defaultEnsureHost(release.root, {
            publishTimeoutMs: 30,
            stopStartedHost: async (child) => {
                if (child.pid !== undefined) killOnCleanup(child.pid);
                return false;
            },
        }).catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(StartedHostSurvivedError);
        expect((error as Error).message).toContain("could not be confirmed stopped");
        expect((error as Error).message).not.toContain("journal");
    });
});
