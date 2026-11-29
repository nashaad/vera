import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forceStopResidentHost, stopResidentHostWhenIdle } from "../../src/host/force-stop.ts";
import { assertWindowsWorkerStopped } from "../../src/host/pool/worker-records.ts";

for (const force of [false, true]) {
    test(`@core Windows ${force ? "force" : "plain"} stop retains unverified worker records without signalling workers`, async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-stop-report-"));
        try {
            const runtime = join(home, "runtime");
            const workers = join(runtime, "workers");
            mkdirSync(workers, { recursive: true });
            const lockPath = join(runtime, "host.json");
            const workerPath = join(workers, "w0.json");
            const started_at = new Date().toISOString();
            writeFileSync(lockPath, JSON.stringify({ schema_version: 3, pid: 123, started_at, socket_path: "test-pipe", build_id: "test" }));
            writeFileSync(workerPath, JSON.stringify({ id: "w0", pid: 456, started_at }));
            let alive = true;
            const killed: number[] = [];
            const options = {
                home, lockPath, platform: "win32" as const,
                startupClaim: { release: async () => {} },
                reportUnverifiedWindowsWorkers: true,
                isProcessAlive: (pid: number) => pid === 123 && alive,
                requestWindowsIdentity: async () => ({ pid: 123 }),
                inspectWindowsWorker: async (worker: { pid: number }) => { throw new Error(`Could not confirm session process PID ${worker.pid} stopped.`); },
                stopWindowsProcess: (pid: number) => { killed.push(pid); alive = false; return undefined; },
                kill: (pid: number) => { throw new Error(`unexpected signal ${pid}`); },
            };
            const outcome = force
                ? await forceStopResidentHost({ ...options, requestWindowsStop: async () => ({ type: "timed_out" as const }) })
                : await stopResidentHostWhenIdle({ ...options, requestStop: async () => { alive = false; return { type: "stopped" as const }; } });
            expect(outcome?.unverifiedWorkerPids).toEqual([456]);
            expect(killed).toEqual(force ? [123] : []);
            expect(existsSync(lockPath)).toBe(false);
            expect(existsSync(workerPath)).toBe(true);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
}

test("@core strict Windows worker assertion still rejects an unverified identity", async () => {
    const hash = "a".repeat(64);
    const worker = {
        id: "w0", pid: 456, started_at: new Date().toISOString(),
        path: join("workers", "w0.json"), index: 0,
        socketPath: `\\\\.\\pipe\\vera-${hash}-w0`,
        controlPath: `\\\\.\\pipe\\vera-${hash}-control`,
    };
    await expect(assertWindowsWorkerStopped(worker, async () => false, async () => undefined))
        .rejects.toThrow("Could not confirm session process PID 456 stopped.");
});
