import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forceStopHostProcess, forceStopResidentHost } from "./force-stop.ts";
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
