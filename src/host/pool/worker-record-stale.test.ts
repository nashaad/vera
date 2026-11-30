import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { veraRuntimeDirectoryIn } from "../../profile-paths.ts";
import { windowsPipeName } from "../windows-pipe.ts";
import { inspectWorkerRecords, settleWorkerRecords } from "./worker-record.ts";
import { assertRecordedWorkersStopped, readRecordedWorkers } from "./worker-records.ts";
import { stopRecordedWorkers } from "./stop-worker.ts";

test("@core Windows stop ignores absent recorded pipes and fails closed on occupied or invalid pipes", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-stop-record-"));
    try {
        const socket = windowsPipeName(home, "w0");
        const control = windowsPipeName(home, "control");
        const directory = join(veraRuntimeDirectoryIn(home), "workers");
        mkdirSync(directory, { recursive: true });
        const path = join(directory, "w0.json");
        const record = { id: "w0", index: 0, pid: process.pid, started_at: new Date().toISOString(), socket_path: socket, control_path: control, build_id: "test", host_pid: process.pid };
        writeFileSync(path, JSON.stringify(record));
        const signals: number[] = [];
        const stopped: number[] = [];
        const kill = (pid: number) => { signals.push(pid); };
        const absent = async (value: string) => { expect(value).toBe(socket); return false; };
        expect(await stopRecordedWorkers(home, (pid) => stopped.push(pid), kill, "win32", absent)).toEqual([]);
        await assertRecordedWorkersStopped(home, "win32", absent);
        expect(existsSync(path)).toBe(true);
        await expect(stopRecordedWorkers(home, undefined, kill, "win32", async () => true)).rejects.toThrow("Could not confirm session process");
        await expect(assertRecordedWorkersStopped(home, "win32", async () => true)).rejects.toThrow("Could not confirm session process");
        writeFileSync(path, JSON.stringify({ ...record, socket_path: "untrusted" }));
        await expect(stopRecordedWorkers(home, undefined, kill, "win32", absent)).rejects.toThrow("Invalid session process record");
        expect(signals).toEqual([]);
        expect(stopped).toEqual([]);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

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

test("absent Windows pipes make live records stale during inspection and settlement", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-stale-pipe-"));
    try {
        const socket = windowsPipeName(home, "w0");
        const control = windowsPipeName(home, "control");
        const directory = join(veraRuntimeDirectoryIn(home), "workers");
        mkdirSync(directory, { recursive: true });
        const path = join(directory, "w0.json");
        const record = { id: "w0", index: 0, pid: process.pid, started_at: new Date().toISOString(), socket_path: socket, control_path: control, build_id: "test", host_pid: process.pid };
        const source = JSON.stringify(record);
        writeFileSync(path, source);
        const absent = async (value: string) => { expect(value).toBe(socket); return false; };
        const options = { platform: "win32" as const, pipeOccupied: absent };
        expect((await inspectWorkerRecords(home, "test", { ...options, removeStale: false })).stale).toEqual([record]);
        expect(existsSync(path)).toBe(true);
        expect((await inspectWorkerRecords(home, "test", options)).stale).toEqual([record]);
        expect(existsSync(path)).toBe(false);
        writeFileSync(path, source);
        const scan = await inspectWorkerRecords(home, "test", { platform: "win32", pipeOccupied: async () => true });
        expect(scan.pending).toHaveLength(1);
        const settled = await settleWorkerRecords(scan, "test", 0, undefined, "win32", absent);
        expect(settled.stopped).toEqual([record]);
        expect(existsSync(path)).toBe(false);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("old Windows namespaces are stale only when their recorded pipe is absent", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-old-pipe-"));
    try {
        const socket = windowsPipeName(home, "w0");
        const control = windowsPipeName(home, "control");
        const runtime = veraRuntimeDirectoryIn(home);
        rmSync(join(runtime, "pipe-key"));
        windowsPipeName(home, "w0");
        const directory = join(runtime, "workers");
        mkdirSync(directory, { recursive: true });
        const path = join(directory, "w0.json");
        const record = { id: "w0", index: 0, pid: process.pid, started_at: new Date().toISOString(), socket_path: socket, control_path: control, build_id: "test", host_pid: process.pid };
        writeFileSync(path, JSON.stringify(record));
        const options = { platform: "win32" as const };
        await expect(inspectWorkerRecords(home, "test", { ...options, pipeOccupied: async () => true })).rejects.toThrow("Invalid session process record");
        expect(existsSync(path)).toBe(true);
        expect((await inspectWorkerRecords(home, "test", { ...options, pipeOccupied: async () => false })).stale).toEqual([record]);
        expect(existsSync(path)).toBe(false);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("settlement probes again while waiting", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-wait-pipe-"));
    try {
        const socket = windowsPipeName(home, "w0");
        const control = windowsPipeName(home, "control");
        const directory = join(veraRuntimeDirectoryIn(home), "workers");
        mkdirSync(directory, { recursive: true });
        const path = join(directory, "w0.json");
        const record = { id: "w0", index: 0, pid: process.pid, started_at: new Date().toISOString(), socket_path: socket, control_path: control, build_id: "test", host_pid: process.pid };
        writeFileSync(path, JSON.stringify(record));
        const scan = await inspectWorkerRecords(home, "test", { platform: "win32", pipeOccupied: async () => true });
        let probes = 0;
        const settled = await settleWorkerRecords(scan, "test", 10_000, undefined, "win32", async () => ++probes === 1);
        expect(probes).toBe(2);
        expect(settled.stopped).toEqual([record]);
        expect(existsSync(path)).toBe(false);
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
        const valid = { id: "w0", index: 0, pid: 12345, started_at: new Date().toISOString(), socket_path: windowsPipeName(home, "w0"), control_path: windowsPipeName(home, "control"), build_id: "test", host_pid: 12346 };
        writeFileSync(path, JSON.stringify(valid));
        await expect(inspectWorkerRecords(home, "test", { platform: "win32", isProcessAlive: () => { throw new Error("liveness unavailable"); } })).rejects.toThrow("liveness unavailable");
        writeFileSync(path, source);
        expect(readFileSync(path, "utf8")).toBe(source);
        writeFileSync(path, "{}");
        await expect(inspectWorkerRecords(home, "test", { platform: "win32", isProcessAlive: () => false })).rejects.toThrow("Invalid session process record");
        expect(readFileSync(path, "utf8")).toBe("{}");
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
