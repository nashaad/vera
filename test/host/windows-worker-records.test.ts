import { expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { windowsPipeName } from "../../src/host/windows-pipe.ts";
import { veraRuntimeDirectoryIn } from "../../src/profile-paths.ts";
import { inspectWorkerRecords, settleWorkerRecords } from "../../src/host/pool/worker-record.ts";
import { assertRecordedWorkersStopped } from "../../src/host/pool/worker-records.ts";
import type { WindowsProcessEntry } from "../../src/windows-process-table.ts";

const started = "2026-11-27T12:00:00.000Z";
const ticks = (date: string) => String((BigInt(Date.parse(date)) + 11644473600000n) * 10000n);
const matching: WindowsProcessEntry[] = [{ pid: 12345, parentPid: 1, createdAt: ticks(started) }];

async function fixture() {
    const home = await mkdtemp(join(tmpdir(), "vera-worker-record-"));
    const directory = join(veraRuntimeDirectoryIn(home), "workers");
    const path = join(directory, "w0.json");
    const record = { id: "w0", index: 0, pid: 12345, started_at: started,
        socket_path: windowsPipeName(home, "w0"), control_path: windowsPipeName(home, "control"),
        build_id: "build", host_pid: 123, count: 1 };
    const source = JSON.stringify(record);
    await mkdir(directory, { recursive: true });
    await writeFile(path, source);
    return { home, path, record, source };
}

test("@core Windows worker records fence absent pipes for live and unknown processes", async () => {
    for (const table of [matching, undefined, [{ pid: 12345, parentPid: 1 }]]) {
        const f = await fixture();
        try {
            const options = { platform: "win32" as const, pipeOccupied: async () => false, readWindowsTable: async () => table };
            if (table === matching) {
                const scan = await inspectWorkerRecords(f.home, "build", options);
                expect(scan.pending).toHaveLength(1);
                await expect(settleWorkerRecords(scan, "build", 0, undefined, "win32", async () => false, async () => table)).rejects.toThrow("Could not verify");
            } else {
                await expect(inspectWorkerRecords(f.home, "build", options)).rejects.toThrow("Could not verify");
            }
            await expect(assertRecordedWorkersStopped(f.home, "win32", async () => false, async () => table)).rejects.toThrow("Could not confirm");
            expect(await readFile(f.path, "utf8")).toBe(f.source);
        } finally { await rm(f.home, { recursive: true, force: true }); }
    }
});

test("@core Windows stale records require a fresh process check and an unoccupied pipe", async () => {
    for (const mode of ["gone", "mismatch", "occupied", "revived"] as const) {
        const f = await fixture();
        let reads = 0;
        const mismatch = [{ pid: 12345, parentPid: 1, createdAt: ticks("2026-11-27T11:00:00.000Z") }];
        try {
            const options = { platform: "win32" as const, pipeOccupied: async () => mode === "occupied",
                readWindowsTable: async () => { reads++; return mode === "revived" && reads > 1 ? matching : mode === "mismatch" ? mismatch : []; } };
            if (mode === "occupied" || mode === "revived") {
                await expect(inspectWorkerRecords(f.home, "build", options)).rejects.toThrow("Could not verify");
                expect(await readFile(f.path, "utf8")).toBe(f.source);
            } else {
                expect((await inspectWorkerRecords(f.home, "build", options)).stale).toHaveLength(1);
                await expect(readFile(f.path, "utf8")).rejects.toThrow();
            }
            expect(reads).toBe(2);
        } finally { await rm(f.home, { recursive: true, force: true }); }
    }
});
