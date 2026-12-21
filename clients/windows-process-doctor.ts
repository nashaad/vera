import { opendirSync } from "node:fs";
import { join } from "node:path";
import { discoverResetProcesses, type ResetProcessSystem } from "../src/host/reset-discovery.ts";
import { inspectHostLockFile, type HostLockRecord } from "../src/host/lockfile.ts";
import { requestHostIdentity, type HostIdentity } from "../src/host/protocol.ts";
import { classifyVeraProcess, START_TIME_TOLERANCE_MS } from "../src/host/process-identity.ts";
import { liveProcessDirectoryIn, readLiveProcessFile, type LiveProcessRecord } from "../src/live-process.ts";
import { isOldPageServerCommand } from "../src/page-server/older-releases.ts";
import { readWindowsProcessTable, windowsFiletimeToEpochMs, type WindowsProcessEntry } from "../src/windows-process-table.ts";

export interface WindowsDoctorRecord {
    readonly pid: number;
    readonly kind: string;
    readonly status: "host" | "running" | "unverified" | "stale";
    readonly record?: LiveProcessRecord;
}

export interface WindowsProcessDoctorReport {
    readonly available: boolean;
    readonly hostPid?: number;
    readonly hostRecord?: HostLockRecord;
    readonly records: readonly WindowsDoctorRecord[];
    readonly issues: readonly string[];
}

export interface WindowsProcessDoctorOptions {
    readonly table?: () => readonly WindowsProcessEntry[] | undefined;
    readonly hostIdentity?: (path: string) => Promise<HostIdentity | undefined>;
    readonly pipeOccupied?: (path: string) => Promise<boolean>;
    readonly selfPid?: number;
}

const fileTimeMs = windowsFiletimeToEpochMs;

function processStatus(
    entry: WindowsProcessEntry | undefined,
    startedAt: string,
    kind: string,
    isHost: boolean,
): WindowsDoctorRecord["status"] {
    if (isHost) return "host";
    if (entry === undefined) return "stale";
    const started = fileTimeMs(entry.createdAt);
    if (started === undefined) return "unverified";
    if (Math.abs(started - Date.parse(startedAt)) > START_TIME_TOLERANCE_MS) return "stale";
    if (kind === "host" || kind === "host lock") return "unverified";
    if (entry.commandLine === undefined) return "running";
    const command = entry.commandLine.replaceAll("\\", "/").replaceAll('"', "");
    const expected = kind === "tui" ? "client" : kind === "worker record" ? "worker" : kind === "page server record" ? "page_server" : kind;
    const isPageServer = /(?:^|\s)(?:\S*\/)?(?:src\/page-server\/main\.ts|bundle\/src\/page-server\/main\.js|vera-page-server(?:\.exe|\.cmd)?)(?:\s|$)/i.test(command)
        || isOldPageServerCommand(command);
    const actual = isPageServer ? "page_server" : classifyVeraProcess(command);
    return actual === expected ? "running" : "unverified";
}

function liveRecords(home: string): { records: LiveProcessRecord[]; issues: string[] } {
    const directory = liveProcessDirectoryIn(home);
    let handle;
    try {
        handle = opendirSync(directory);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { records: [], issues: [] };
        return { records: [], issues: ["Live process records could not be read."] };
    }
    const records: LiveProcessRecord[] = [];
    const issues: string[] = [];
    let count = 0;
    try {
        for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
            if (++count > 10_000) {
                issues.push("Live process record listing exceeded its limit.");
                break;
            }
            const name = entry.name;
            if (!/^\d+\.json$/.test(name)) continue;
            const record = readLiveProcessFile(join(directory, name));
            if (record !== undefined && name === `${record.pid}.json`) records.push(record);
            else issues.push(`Live process record ${name} could not be read.`);
        }
    } catch {
        issues.push("Live process records could not be read.");
    } finally {
        handle.closeSync();
    }
    return { records, issues };
}

export async function inspectWindowsProcesses(
    home: string,
    options: WindowsProcessDoctorOptions = {},
): Promise<WindowsProcessDoctorReport> {
    const table = (options.table ?? (() => readWindowsProcessTable("win32")))();
    if (table === undefined) {
        return { available: false, records: [], issues: ["Windows process table could not be read; process ownership is unknown."] };
    }
    const byPid = new Map(table.map((entry) => [entry.pid, entry]));
    const system: ResetProcessSystem = {
        listProcesses: () => [],
        launchHome: () => ({ state: "unreadable" }),
        startedAt: (pid) => {
            const entry = byPid.get(pid);
            return entry === undefined ? undefined : fileTimeMs(entry.createdAt);
        },
        unixSocketPaths: () => [],
        hostIdentity: options.hostIdentity ?? requestHostIdentity,
        isAlive: (pid) => byPid.has(pid),
    };
    const lockPath = join(home, "runtime", "host.json");
    const before = await inspectHostLockFile(lockPath);
    let discovery;
    try {
        discovery = await discoverResetProcesses(system, {
            home, platform: "win32", selfPid: options.selfPid ?? process.pid,
            ...(options.pipeOccupied === undefined ? {} : { pipeOccupied: options.pipeOccupied }),
        });
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return { available: false, records: [], issues: [`Windows process records could not be inspected: ${reason}`] };
    }
    const after = await inspectHostLockFile(lockPath);
    const candidate = discovery.candidates.find((entry) => entry.role === "host");
    const hostRecord = before.state === "valid" && after.state === "valid"
        && before.record.pid === candidate?.pid
        && after.record.pid === before.record.pid
        && after.record.started_at === before.record.started_at
        && after.record.socket_path === before.record.socket_path
        ? after.record : undefined;
    const hostPid = hostRecord?.pid;
    const rows = new Map<number, WindowsDoctorRecord>();
    const live = liveRecords(home);
    for (const record of live.records) {
        if (record.pid === (options.selfPid ?? process.pid)) continue;
        rows.set(record.pid, {
            pid: record.pid, kind: record.kind,
            status: processStatus(byPid.get(record.pid), record.started_at, record.kind, record.pid === hostPid),
            record,
        });
    }
    for (const record of discovery.records) {
        if (record.pid === (options.selfPid ?? process.pid) || rows.has(record.pid)) continue;
        rows.set(record.pid, {
            pid: record.pid, kind: record.source,
            status: processStatus(byPid.get(record.pid), record.startedAt, record.source, record.pid === hostPid),
        });
    }
    if (hostPid !== undefined && !rows.has(hostPid)) rows.set(hostPid, { pid: hostPid, kind: "host", status: "host" });
    const issues = [...live.issues, ...discovery.unproven
        .filter((entry) => !entry.reason.startsWith("recorded as the ")
            || !["running", "stale"].includes(rows.get(entry.pid)?.status ?? ""))
        .map((entry) => `PID ${entry.pid}: ${entry.reason}.`)];
    if (before.state === "damaged" || after.state === "damaged") issues.push("Resident host lock could not be read.");
    if (candidate !== undefined && hostRecord === undefined) issues.push("Resident host identity changed during inspection.");
    for (const record of live.records) {
        const command = byPid.get(record.pid)?.commandLine;
        const row = rows.get(record.pid);
        if (command === undefined || row?.status !== "unverified" || record.kind === "host") continue;
        const entry = byPid.get(record.pid);
        const started = entry === undefined ? undefined : fileTimeMs(entry.createdAt);
        if (started !== undefined && Math.abs(started - Date.parse(record.started_at)) <= START_TIME_TOLERANCE_MS) {
            issues.push(`PID ${record.pid}: command line does not confirm the recorded role.`);
        }
    }
    for (const row of rows.values()) {
        if (row.status === "unverified" && !issues.some((issue) => issue.startsWith(`PID ${row.pid}:`))) {
            issues.push(`PID ${row.pid}: recorded process identity is unverified.`);
        }
    }
    return { available: true, ...(hostRecord === undefined ? {} : { hostPid: hostRecord.pid, hostRecord }), records: [...rows.values()], issues };
}

export function renderWindowsProcessDoctor(report: WindowsProcessDoctorReport): string {
    const lines = ["Vera doctor", "", "Process summary", `  Resident host: ${report.hostPid === undefined ? "not verified" : `PID ${report.hostPid}`}`];
    for (const record of report.records) lines.push(`  PID ${record.pid}  ${record.kind}  ${record.status}`);
    if (report.issues.length > 0) lines.push("", "Issues", ...report.issues.map((issue) => `  ${issue}`));
    lines.push(report.issues.length === 0 ? "Result: healthy" : "Result: issues found");
    lines.push("CPU and orphan checks are not available on Windows.");
    lines.push("Unverified processes are left running on Windows.");
    return `${lines.join("\n")}\n`;
}
