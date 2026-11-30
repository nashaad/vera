import { readdir, readFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

import { veraRuntimeDirectoryIn } from "../../profile-paths.ts";
import { defaultHostSocketPath, readHostLockRecordFile } from "../lockfile.ts";
import { checkRecordIdentity, processIsAlive, type RecordIdentity } from "../process-identity.ts";
import { windowsPipeOccupied } from "../windows-pipe.ts";
import { windowsProcessIdentity } from "../windows-process-identity.ts";
import { readWindowsProcessTableAsync, type WindowsProcessEntry } from "../../windows-process-table.ts";

export type WindowsTableReader = () => Promise<readonly WindowsProcessEntry[] | undefined>;

export interface WorkerStopIdentity {
    readonly pid: number;
    readonly started_at: string;
    readonly start_stamp?: string;
}

export interface RecordedWorker extends WorkerStopIdentity {
    readonly id: string;
    readonly path: string;
    readonly hostPid?: number;
    readonly socketPath?: string;
    readonly controlPath?: string;
    readonly index?: number;
}

export async function readRecordedWorkers(home: string, platform: NodeJS.Platform = process.platform): Promise<readonly RecordedWorker[]> {
    const directory = join(platform === "win32" ? veraRuntimeDirectoryIn(home) : dirname(defaultHostSocketPath(home)), "workers");
    let names: string[];
    try {
        names = await readdir(directory);
    } catch (error) {
        if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
        throw error;
    }
    const records: RecordedWorker[] = [];
    for (const name of names.filter((value) => value.endsWith(".json")).sort()) {
        const path = join(directory, name);
        let value: unknown;
        try {
            value = JSON.parse(await readFile(path, "utf8"));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
            throw new Error(`Could not read session process record ${path}.`);
        }
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            throw new Error(`Could not read session process record ${path}.`);
        }
        const record = value as Record<string, unknown>;
        if (typeof record.id !== "string" || record.id.length === 0
            || typeof record.pid !== "number" || !Number.isSafeInteger(record.pid) || record.pid <= 0
            || typeof record.started_at !== "string" || Number.isNaN(Date.parse(record.started_at))) {
            throw new Error(`Could not read session process record ${path}.`);
        }
        records.push({
            id: record.id, pid: record.pid, started_at: record.started_at, path,
            ...(platform === "win32" && typeof record.socket_path === "string" && record.socket_path.length > 0
                ? { socketPath: record.socket_path } : {}),
            ...(platform === "win32" && typeof record.control_path === "string" ? { controlPath: record.control_path } : {}),
            ...(platform === "win32" && typeof record.index === "number" ? { index: record.index } : {}),
            ...(typeof record.start_stamp === "string" ? { start_stamp: record.start_stamp } : {}),
            ...(typeof record.host_pid === "number" && Number.isSafeInteger(record.host_pid) && record.host_pid > 0
                ? { hostPid: record.host_pid } : {}),
        });
    }
    return records;
}

export type RecordedWorkerState = RecordIdentity | "stopped";

export function recordedWorkerState(record: WorkerStopIdentity): RecordedWorkerState {
    if (!processIsAlive(record.pid)) return "stopped";
    const identity = checkRecordIdentity(record);
    // ps cannot read a process that exits after the liveness check.
    return identity === "unknown" && !processIsAlive(record.pid) ? "stopped" : identity;
}

export function assertWorkerStopped(record: WorkerStopIdentity): void {
    const state = recordedWorkerState(record);
    if (state === "match") throw new Error(`Session process PID ${record.pid} is still running.`);
    if (state === "unknown") throw new Error(`Could not confirm session process PID ${record.pid} stopped.`);
}

export async function assertWindowsWorkerStopped(
    record: RecordedWorker,
    pipeOccupied: (path: string) => Promise<boolean> = windowsPipeOccupied,
    readTable: WindowsTableReader = readWindowsProcessTableAsync,
): Promise<void> {
    const match = /^\\\\\.\\pipe\\vera-([a-f0-9]{64})-w(0|[1-9][0-9]*)$/.exec(record.socketPath ?? "");
    if (match === null || !Number.isSafeInteger(record.index) || String(record.index) !== match[2]
        || record.id !== `w${match[2]}` || record.path !== join(dirname(record.path), `${record.id}.json`)
        || record.controlPath !== `\\\\.\\pipe\\vera-${match[1]}-control`) {
        throw new Error(`Invalid session process record: ${record.path}`);
    }
    const state = windowsProcessIdentity(record, await readTable());
    if (state === "match" || state === "unknown" || await pipeOccupied(record.socketPath!)) {
        throw new Error(`Could not confirm session process PID ${record.pid} stopped.`);
    }
}

export async function assertRecordedWorkersStopped(
    home: string,
    platform: NodeJS.Platform = process.platform,
    pipeOccupied: (path: string) => Promise<boolean> = windowsPipeOccupied,
    readTable: WindowsTableReader = readWindowsProcessTableAsync,
): Promise<void> {
    const records = await readRecordedWorkers(home, platform);
    const table = platform === "win32" && records.length > 0 ? await readTable() : undefined;
    for (const record of records) {
        if (platform === "win32") await assertWindowsWorkerStopped(record, pipeOccupied, async () => table);
        else assertWorkerStopped(record);
    }
}

export async function removeStoppedPoolLock(
    home: string,
    path: string,
    host: WorkerStopIdentity,
): Promise<void> {
    await assertRecordedWorkersStopped(home);
    const record = await readHostLockRecordFile(path);
    if (record === undefined || record.pid !== host.pid || record.started_at !== host.started_at) return;
    try {
        await unlink(path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
}
