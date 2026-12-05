import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { stopResidentHostWhenIdle } from "../../src/host/force-stop.ts";
import { startHostServer } from "../../src/host/server.ts";
import { StopWhenIdle } from "../../src/host/stop-when-idle.ts";
import { handOffUpdate } from "../../src/release/handoff.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("@core updater handoff interrupts held foreground work through the host protocol", async () => {
    const directory = mkdtempSync(join(import.meta.dir, ".soft-update-test-"));
    const socketPath = join(directory, "host.sock");
    const lockPath = join(directory, "host.json");
    const offers: string[] = [];
    let held = false;
    const control = new StopWhenIdle({
        waitingOn: () => [{ session_id: "s1", name: "foreground", status: "working" }],
        updateGraceMs: 20,
        interruptWrapUp: async (id) => { offers.push(id); return await new Promise<boolean>(() => {}); },
        onStopped: () => { held = true; },
    });
    const server = await startHostServer({ socketPath, lockPath, pid: 104, startedAt: "2026-07-17T12:00:00.123Z", stopWhenIdle: control });
    try {
        const outcome = await handOffUpdate({
            buildId: "vera-new", insideSession: false, update: true, report: () => {}, timeoutMs: 100,
            stopHost: (options) => stopResidentHostWhenIdle({ ...options, lockPath, home: directory, matchesRecord: () => true, isProcessAlive: () => true }),
            readLiveHost: async () => ({ schema_version: 3, pid: 105, started_at: "2026-07-17T12:00:00.123Z", socket_path: socketPath, build_id: "vera-new" }),
        });
        expect(outcome.kind).toBe("updated");
        expect(offers).toEqual(["s1"]);
        expect(held).toBe(true);
    } finally {
        await server.close();
        rmSync(directory, { recursive: true, force: true });
    }
});
