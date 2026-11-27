import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forceStopHostProcess, forceStopResidentHost, unverifiedHostMessage } from "./force-stop.ts";
import { targetPidIsAncestor } from "./process-ancestry.ts";

describe("Windows stop safety", () => {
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

    test("tree stop requires a fresh matching pipe identity", async () => {
        let alive = true;
        const events: string[] = [];
        const outcome = await forceStopHostProcess({ pid: 123, started_at: "2026-01-01T00:00:00.000Z", socket_path: "pipe" }, {
            platform: "win32", isProcessAlive: () => alive,
            requestWindowsIdentity: async (path) => { events.push(`identity:${path}`); return { pid: 123 }; },
            stopWindowsTree: (pid) => { events.push(`taskkill:${pid}`); alive = false; return undefined; },
        });
        expect(outcome.endedBy).toBe("sigkill");
        expect(events).toEqual(["identity:pipe", "taskkill:123"]);
    });

    test("tree stop refuses unanswered and mismatched identities", async () => {
        for (const identity of [undefined, { pid: 456 }]) {
            let killed = false;
            const outcome = await forceStopHostProcess({ pid: 123, started_at: "2026-01-01T00:00:00.000Z", socket_path: "pipe" }, {
                platform: "win32", isProcessAlive: () => true,
                requestWindowsIdentity: async () => identity,
                stopWindowsTree: () => { killed = true; return undefined; },
            });
            expect(outcome.endedBy).toBe("unverified");
            expect(killed).toBe(false);
            expect(unverifiedHostMessage(outcome, "lock", "win32")).toContain("taskkill /pid 123 /t /f");
        }
    });

    test("a tree-stop failure leaves the host recorded", async () => {
        const outcome = await forceStopHostProcess({ pid: 123, started_at: "2026-01-01T00:00:00.000Z", socket_path: "pipe" }, {
            platform: "win32", isProcessAlive: () => true,
            requestWindowsIdentity: async () => ({ pid: 123 }),
            stopWindowsTree: () => "taskkill failed",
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

    test("a timed-out stop rechecks identity before tree stop", async () => {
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
                requestWindowsStop: async () => ({ type: "timed_out" }),
                stopWindowsTree: () => { killed = true; return undefined; },
            });
            expect(checks).toBe(2);
            expect(outcome?.endedBy).toBe("unverified");
            expect(killed).toBe(false);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });

    test("Windows ancestry does not invoke ps", () => {
        expect(targetPidIsAncestor(123, { platform: "win32" })).toBeUndefined();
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
