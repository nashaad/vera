import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { veraRuntimeDirectoryIn } from "../../profile-paths.ts";
import { windowsPipeName } from "../windows-pipe.ts";
import { inspectWorkerRecords } from "./worker-record.ts";
import { readRecordedWorkers } from "./worker-records.ts";

test("dead Windows records with an old pipe namespace are removable", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-stale-record-"));
    try {
        const oldSocket = windowsPipeName(home, "w0", () => false);
        const oldControl = windowsPipeName(home, "control", () => false);
        const runtime = veraRuntimeDirectoryIn(home);
        const directory = join(runtime, "workers");
        mkdirSync(directory, { recursive: true });
        const path = join(directory, "w0.json");
        const record = { id: "w0", index: 0, pid: 12345, started_at: new Date().toISOString(), socket_path: oldSocket, control_path: oldControl, build_id: "test", host_pid: 12346 };
        writeFileSync(path, JSON.stringify(record));
        rmSync(join(runtime, "pipe-key"));
        expect(windowsPipeName(home, "w0", () => false)).not.toBe(oldSocket);
        expect(await readRecordedWorkers(home, "win32")).toHaveLength(1);
        const options = { platform: "win32" as const, isProcessAlive: () => false };
        expect((await inspectWorkerRecords(home, "test", { ...options, removeStale: false })).stale).toEqual([record]);
        expect(existsSync(path)).toBe(true);
        expect((await inspectWorkerRecords(home, "test", options)).stale).toEqual([record]);
        expect(existsSync(path)).toBe(false);
        expect(await readRecordedWorkers(home, "win32")).toEqual([]);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("live or unverifiable Windows records with old endpoints fail closed", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-live-record-"));
    try {
        const runtime = veraRuntimeDirectoryIn(home);
        const directory = join(runtime, "workers");
        mkdirSync(directory, { recursive: true });
        windowsPipeName(home, "w0", () => false);
        const path = join(directory, "w0.json");
        const source = JSON.stringify({ id: "w0", index: 0, pid: 12345, started_at: new Date().toISOString(), socket_path: "old", control_path: "old", build_id: "test", host_pid: 12346 });
        writeFileSync(path, source);
        await expect(inspectWorkerRecords(home, "test", { platform: "win32", isProcessAlive: () => true })).rejects.toThrow("Invalid session process record");
        await expect(inspectWorkerRecords(home, "test", { platform: "win32", isProcessAlive: () => { throw new Error("liveness unavailable"); } })).rejects.toThrow("liveness unavailable");
        expect(readFileSync(path, "utf8")).toBe(source);
        writeFileSync(path, "{}");
        await expect(inspectWorkerRecords(home, "test", { platform: "win32", isProcessAlive: () => false })).rejects.toThrow("Invalid session process record");
        expect(readFileSync(path, "utf8")).toBe("{}");
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
