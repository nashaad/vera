import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forceStopHostProcess, forceStopResidentHost, stopResidentHostWhenIdle, unverifiedHostMessage } from "./force-stop.ts";
import { targetPidIsAncestor } from "./process-ancestry.ts";
import { stopWindowsProcess } from "../windows-process.ts";

describe("Windows stop safety", () => {
    test("host-only termination does not request a process tree", () => {
        let command: string[] = [];
        expect(stopWindowsProcess(123, "win32", (args) => { command = args; return 0; })).toBeUndefined();
        expect(command).toEqual(["taskkill", "/pid", "123", "/f"]);
    });
    test("a live unverified PID is never signalled", async () => {
        let signalled = false;
        const result = await forceStopHostProcess({ pid: 123, started_at: new Date().toISOString() }, {
            platform: "win32",
            isProcessAlive: () => true,
            kill: () => { signalled = true; },
        });
        expect(result.endedBy).toBe("unverified");
        expect(signalled).toBe(false);
    });

    test("host stop requires a fresh matching pipe identity", async () => {
        let alive = true;
        const events: string[] = [];
        const outcome = await forceStopHostProcess({ pid: 123, started_at: "2026-01-01T00:00:00.000Z", socket_path: "pipe" }, {
            platform: "win32", isProcessAlive: () => alive,
            requestWindowsIdentity: async (path) => { events.push(`identity:${path}`); return { pid: 123 }; },
            stopWindowsProcess: (pid) => { events.push(`taskkill:${pid}`); alive = false; return undefined; },
        });
        expect(outcome.endedBy).toBe("sigkill");
        expect(events).toEqual(["identity:pipe", "taskkill:123"]);
    });

    test("host stop refuses unanswered and mismatched identities", async () => {
        for (const identity of [undefined, { pid: 456 }]) {
            let killed = false;
            const outcome = await forceStopHostProcess({ pid: 123, started_at: "2026-01-01T00:00:00.000Z", socket_path: "pipe" }, {
                platform: "win32", isProcessAlive: () => true,
                requestWindowsIdentity: async () => identity,
                pipeOccupied: async () => true,
                stopWindowsProcess: () => { killed = true; return undefined; },
            });
            expect(outcome.endedBy).toBe("unverified");
            expect(killed).toBe(false);
            expect(unverifiedHostMessage(outcome, "lock", "win32")).toContain("taskkill /pid 123 /t /f");
        }
    });

    test("a host-stop failure leaves the host recorded", async () => {
        const outcome = await forceStopHostProcess({ pid: 123, started_at: "2026-01-01T00:00:00.000Z", socket_path: "pipe" }, {
            platform: "win32", isProcessAlive: () => true,
            requestWindowsIdentity: async () => ({ pid: 123 }),
            stopWindowsProcess: () => "taskkill failed",
        });
        expect(outcome.endedBy).toBe("survived");
    });

    test("a busy host receives a forced stop request", async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-windows-stop-"));
        try {
            const runtime = join(home, "runtime");
            mkdirSync(runtime);
            const lockPath = join(runtime, "host.json");
            const startedAt = new Date().toISOString();
            writeFileSync(lockPath, JSON.stringify({ schema_version: 3, pid: 123, started_at: startedAt, socket_path: "test-pipe", build_id: "test" }));
            let alive = true;
            let forced = false;
            const outcome = await forceStopResidentHost({
                home, lockPath, platform: "win32",
                startupClaim: { release: async () => {} },
                isProcessAlive: () => alive,
                requestWindowsIdentity: async () => ({ pid: 123 }),
                requestWindowsStop: async (_path, _identity, _waiting, options) => {
                    forced = options?.force === true;
                    alive = false;
                    return { type: "stopped" };
                },
            });
            expect(forced).toBe(true);
            expect(outcome?.endedBy).toBe("sigterm");
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });

    test("a timed-out stop rechecks identity before host stop", async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-windows-stop-"));
        try {
            const runtime = join(home, "runtime");
            mkdirSync(runtime);
            const lockPath = join(runtime, "host.json");
            writeFileSync(lockPath, JSON.stringify({ schema_version: 3, pid: 123, started_at: new Date().toISOString(), socket_path: "test-pipe", build_id: "test" }));
            let checks = 0;
            let killed = false;
            const outcome = await forceStopResidentHost({
                home, lockPath, platform: "win32", startupClaim: { release: async () => {} },
                isProcessAlive: () => true,
                requestWindowsIdentity: async () => ++checks === 1 ? { pid: 123 } : undefined,
                pipeOccupied: async () => true,
                requestWindowsStop: async () => ({ type: "timed_out" }),
                stopWindowsProcess: () => { killed = true; return undefined; },
            });
            expect(checks).toBe(2);
            expect(outcome?.endedBy).toBe("unverified");
            expect(killed).toBe(false);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });

    test("@core absent Windows host pipes clear stale locks without signalling", async () => {
        for (const occupied of [false, true]) {
            for (const plain of [false, true]) {
                const home = mkdtempSync(join(tmpdir(), "vera-windows-stale-stop-"));
                try {
                    const runtime = join(home, "runtime");
                    mkdirSync(runtime);
                    const lockPath = join(runtime, "host.json");
                    writeFileSync(lockPath, JSON.stringify({ schema_version: 3, pid: 123, started_at: new Date().toISOString(), socket_path: "test-pipe", build_id: "test" }));
                    const options = {
                        home, lockPath, platform: "win32" as const,
                        startupClaim: { release: async () => {} },
                        isProcessAlive: () => true,
                        requestWindowsIdentity: async () => undefined,
                        pipeOccupied: async () => occupied,
                        stopWindowsProcess: () => { throw new Error("unexpected tree stop"); },
                    };
                    const result = plain ? await stopResidentHostWhenIdle(options) : await forceStopResidentHost(options);
                    expect(result?.endedBy).toBe(occupied ? "unverified" : "not_ours");
                    expect(existsSync(lockPath)).toBe(occupied);
                } finally {
                    rmSync(home, { recursive: true, force: true });
                }
            }
        }
    });

    test("@core Windows stop preserves an unrelated live process when the pipe is absent", async () => {
        if (process.platform !== "win32") return;
        const home = mkdtempSync(join(tmpdir(), "vera-windows-real-stale-"));
        const child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(3000)"], { stdout: "ignore", stderr: "ignore" });
        try {
            const runtime = join(home, "runtime");
            mkdirSync(runtime);
            const lockPath = join(runtime, "host.json");
            writeFileSync(lockPath, JSON.stringify({ schema_version: 3, pid: child.pid, started_at: new Date().toISOString(), socket_path: `\\\\.\\pipe\\vera-test-${crypto.randomUUID()}`, build_id: "test" }));
            const result = await forceStopResidentHost({ home, lockPath, startupClaim: { release: async () => {} } });
            expect(result?.endedBy).toBe("not_ours");
            expect(existsSync(lockPath)).toBe(false);
            expect(child.exitCode).toBeNull();
            expect(await child.exited).toBe(0);
        } finally {
            await child.exited;
            rmSync(home, { recursive: true, force: true });
        }
    });

    test("Windows ancestry does not invoke ps", () => {
        expect(targetPidIsAncestor(123, { platform: "win32", readWindowsTable: () => undefined })).toBeUndefined();
    });

    test("a dead PID needs no signal", async () => {
        const result = await forceStopHostProcess({ pid: 123, started_at: new Date().toISOString() }, {
            platform: "win32",
            isProcessAlive: () => false,
            kill: () => { throw new Error("unexpected signal"); },
        });
        expect(result.endedBy).toBe("already_dead");
    });
});
