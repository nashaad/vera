import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { veraRuntimeDirectoryIn } from "../../profile-paths.ts";
import { controlSocketPath } from "./control-server.ts";
import { inProcessWorkerSocket } from "./in-process.ts";
import { inspectWorkerRecords, settleWorkerRecords } from "./worker-record.ts";
import { occupiedWorkerSockets, verifiedWorkerHello } from "./worker-sockets.ts";
import { readRecordedWorkers } from "./worker-records.ts";

test("pool endpoints select Windows pipes and preserve Unix paths", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-pool-pipe-"));
    try {
        const control = controlSocketPath(home, "win32");
        const worker = inProcessWorkerSocket(home, 2, "win32");
        expect(control).toMatch(/^\\\\\.\\pipe\\vera-[a-f0-9]{64}-control$/);
        expect(worker).toBe(control.replace(/-control$/, "-w2"));
        for (const platform of ["darwin", "linux"] as const) {
            expect(controlSocketPath(home, platform)).toBe(join(veraRuntimeDirectoryIn(home), "control.sock"));
            expect(inProcessWorkerSocket(home, 2, platform)).toBe(join(veraRuntimeDirectoryIn(home), "w2.sock"));
        }
        expect(() => inProcessWorkerSocket(home, -1, "win32")).toThrow();
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("Windows records use runtime and unresponsive live workers fail closed", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-pool-record-"));
    try {
        const socket = inProcessWorkerSocket(home, 3, "win32");
        const control = controlSocketPath(home, "win32");
        const directory = join(veraRuntimeDirectoryIn(home), "workers");
        mkdirSync(directory, { recursive: true });
        const record = { id: "w3", index: 3, pid: process.pid, started_at: new Date().toISOString(), socket_path: socket, control_path: control, build_id: "test", host_pid: process.pid, count: 4 };
        const path = join(directory, "w3.json");
        writeFileSync(path, JSON.stringify(record));
        expect((await readRecordedWorkers(home, "win32"))[0]?.path).toBe(path);
        const occupied = async () => true;
        const scan = await inspectWorkerRecords(home, "test", { platform: "win32", pipeOccupied: occupied });
        expect(scan.pending).toHaveLength(1);
        await expect(settleWorkerRecords(scan, "test", 0, undefined, "win32", occupied)).rejects.toThrow("Could not verify session process");
        expect((await readRecordedWorkers(home, "win32"))).toHaveLength(1);
        expect(await occupiedWorkerSockets(home, 1, "win32")).toEqual([]);
        const hello = { id: "w3", index: 3, pid: process.pid, started_at: record.started_at, socket, build_id: "test", count: 4 };
        const identity = { pid: process.pid, started_at: record.started_at, role: "worker" as const, worker_id: "w3", worker_index: 3, worker_count: 4, worker_generation: 1, build_id: "test" };
        expect(verifiedWorkerHello({ index: 3, path: socket, identity }, hello, "test", "win32")).toBe(true);
        expect(verifiedWorkerHello({ index: 3, path: socket, identity: { ...identity, pid: process.pid + 1 } }, hello, "test", "win32")).toBe(false);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
