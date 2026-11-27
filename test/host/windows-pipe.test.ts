import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

import { createHostLockfile, defaultHostSocketPath } from "../../src/host/lockfile.ts";
import { hostSocketPathProblem } from "../../src/host/startup-failure.ts";
import { waitForSocketLoss } from "../../clients/host/socket-watch.ts";
import { removeSocketFile, removeUnusedSocketFile, socketFileIdentity } from "../../src/host/socket-file.ts";
import { existingWindowsPipeName, readWindowsPipeKey, startupClaimPath, windowsPipeName } from "../../src/host/windows-pipe.ts";

const homes: string[] = [];
function home(): string {
    const path = mkdtempSync(join(tmpdir(), "vera-pipe-test-"));
    homes.push(path);
    return path;
}
afterEach(() => {
    for (const path of homes.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("Windows pipe names", () => {
    test("read-only lookup preserves missing keys and validates existing keys", () => {
        const path = home();
        expect(readWindowsPipeKey(path)).toBeUndefined();
        expect(existingWindowsPipeName(path, "host")).toBeUndefined();
        mkdirSync(join(path, "runtime"));
        const keyPath = join(path, "runtime", "pipe-key");
        writeFileSync(keyPath, "invalid");
        expect(() => readWindowsPipeKey(path)).toThrow("Invalid Windows pipe key");
        writeFileSync(keyPath, `${"a".repeat(64)}\n`);
        expect(readWindowsPipeKey(path)).toBe("a".repeat(64));
        expect(existingWindowsPipeName(path, "host")).toBe(windowsPipeName(path, "host"));
    });

    test("persist a random namespace per home and use absolute Windows addresses", () => {
        const first = home();
        const second = home();
        const host = windowsPipeName(first, "host");
        expect(host).toMatch(/^\\\\\.\\pipe\\vera-[a-f0-9]{64}-host$/);
        expect(win32.isAbsolute(host)).toBe(true);
        expect(defaultHostSocketPath(first, "win32")).toBe(host);
        expect(windowsPipeName(first, "host")).toBe(host);
        expect(windowsPipeName(first, "w0")).toBe(host.slice(0, -4) + "w0");
        expect(windowsPipeName(second, "host")).not.toBe(host);
        expect(readFileSync(join(first, "runtime", "pipe-key"), "utf8").trim()).toHaveLength(64);
        expect(startupClaimPath(first)).toBe(join(first, "runtime", "host.sock.starting"));
    });

    test("refuse an invalid key or a missing key with host or worker records", () => {
        const invalid = home();
        mkdirSync(join(invalid, "runtime"));
        writeFileSync(join(invalid, "runtime", "pipe-key"), "partial");
        expect(() => windowsPipeName(invalid, "host")).toThrow("Invalid Windows pipe key");
        const locked = home();
        mkdirSync(join(locked, "runtime"));
        writeFileSync(join(locked, "runtime", "host.json"), "{}");
        expect(() => windowsPipeName(locked, "host")).toThrow("pipe key is missing");
        const workers = home();
        mkdirSync(join(workers, "runtime", "workers"), { recursive: true });
        writeFileSync(join(workers, "runtime", "workers", "w0.json"), "{}");
        expect(() => windowsPipeName(workers, "host")).toThrow("pipe key is missing");
    });

    test("create a key when all recorded processes are dead and preserve records", () => {
        const path = home();
        const runtime = join(path, "runtime");
        mkdirSync(join(runtime, "workers"), { recursive: true });
        const hostRecord = JSON.stringify({ pid: 101 });
        const workerRecord = JSON.stringify({ pid: 102, host_pid: 101 });
        writeFileSync(join(runtime, "host.json"), hostRecord);
        writeFileSync(join(runtime, "workers", "w0.json"), workerRecord);
        const checked: number[] = [];
        const pipe = windowsPipeName(path, "host", (pid) => { checked.push(pid); return false; });
        expect(pipe).toMatch(/^\\\\\.\\pipe\\vera-[a-f0-9]{64}-host$/);
        expect(checked).toEqual([101, 102, 101]);
        expect(readFileSync(join(runtime, "host.json"), "utf8")).toBe(hostRecord);
        expect(readFileSync(join(runtime, "workers", "w0.json"), "utf8")).toBe(workerRecord);
        expect(windowsPipeName(path, "host", () => { throw new Error("unexpected check"); })).toBe(pipe);
    });

    test("refuse a missing key when any recorded PID is live", () => {
        for (const live of [101, 102]) {
            const path = home();
            const runtime = join(path, "runtime");
            mkdirSync(join(runtime, "workers"), { recursive: true });
            writeFileSync(join(runtime, "host.json"), JSON.stringify({ pid: 101 }));
            writeFileSync(join(runtime, "workers", "w0.json"), JSON.stringify({ pid: 102 }));
            expect(() => windowsPipeName(path, "host", (pid) => pid === live))
                .toThrow(`Windows pipe key is missing: ${join(runtime, "pipe-key")}; PID ${live}`);
        }
    });

    test("refuse malformed or unreadable records without removing them", () => {
        for (const contents of ["{", "{}", JSON.stringify({ pid: -1 }), JSON.stringify({ pid: 101, host_pid: "bad" })]) {
            const path = home();
            const runtime = join(path, "runtime");
            mkdirSync(runtime);
            const record = join(runtime, "host.json");
            writeFileSync(record, contents);
            expect(() => windowsPipeName(path, "host", () => false)).toThrow(join(runtime, "pipe-key"));
            expect(readFileSync(record, "utf8")).toBe(contents);
        }
        const path = home();
        const runtime = join(path, "runtime");
        mkdirSync(join(runtime, "host.json"), { recursive: true });
        expect(() => windowsPipeName(path, "host", () => false)).toThrow(join(runtime, "host.json"));
    });

    test("keep Unix socket paths unchanged", () => {
        const path = home();
        expect(defaultHostSocketPath(path, "darwin")).toBe(join(path, "runtime", "host.sock"));
        expect(defaultHostSocketPath(path, "linux")).toBe(join(path, "runtime", "host.sock"));
    });

    test("skip Unix path limits and inode watch on Windows", () => {
        const longHome = `/${"a".repeat(200)}`;
        expect(hostSocketPathProblem(longHome, "win32")).toBeUndefined();
        expect(hostSocketPathProblem(longHome, "darwin")).toBeDefined();
        expect(hostSocketPathProblem(longHome, "linux")).toBeDefined();
        let inspected = false;
        const watch = waitForSocketLoss("pipe", { platform: "win32", identify: () => { inspected = true; return ""; } });
        expect(inspected).toBe(false);
        watch.dispose();
    });

    test("Windows pipe cleanup does not inspect or remove a filesystem path", async () => {
        const path = join(home(), "ordinary-file");
        writeFileSync(path, "keep");
        expect(await socketFileIdentity(path, "win32")).toBeUndefined();
        await removeSocketFile(path, { dev: 0, ino: 0 }, "win32");
        await removeUnusedSocketFile(path, { dev: 0, ino: 0 }, "win32");
        expect(readFileSync(path, "utf8")).toBe("keep");
    });

    test("a missing Windows host pipe makes a live reused PID stale", async () => {
        const path = join(home(), "host.json");
        const socketPath = "pipe";
        const lock = createHostLockfile({ path, socketPath, pid: 101, startedAt: "2026-01-01T00:00:00.000Z" });
        await lock.publish();
        const reader = createHostLockfile({
            path, socketPath, platform: "win32", isProcessAlive: () => true,
            inspectSocket: async () => undefined, pipeOccupied: async () => false,
        });
        expect(await reader.diagnose!()).toEqual({});
        const replacement = await createHostLockfile({ path, socketPath, pid: 102 }).publish();
        expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(replacement);
    });

    test("a present silent Windows host pipe with a live PID remains wedged", async () => {
        const path = join(home(), "host.json");
        const socketPath = "pipe";
        const record = await createHostLockfile({ path, socketPath, pid: 101 }).publish();
        for (const platform of ["win32", "darwin", "linux"] as const) {
            let probed = false;
            const reader = createHostLockfile({
                path, socketPath, platform, isProcessAlive: () => true, matchesRecord: () => true,
                inspectSocket: async () => undefined,
                pipeOccupied: async () => { probed = true; return true; },
            });
            expect(await reader.diagnose!()).toEqual({ record, wedged: true });
            expect(probed).toBe(platform === "win32");
        }
    });

    test("reject invalid endpoint names", () => {
        expect(() => windowsPipeName(home(), "../host")).toThrow("Invalid Windows pipe name");
    });
});
