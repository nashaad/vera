import { readdir, readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";

import { selectedVeraHome, veraHomeDirectory, veraRuntimeDirectoryIn } from "../profile-paths.ts";
import { liveProcessDirectoryIn } from "../live-process.ts";
import { RELEASE_HOST_NAME, RELEASE_SESSION_WORKER_NAME, RELEASE_WORKER_NAME } from "../release/layout.ts";
import { type LaunchVeraHome } from "./launch-environment.ts";
import { targetPidIsAncestor, type ProcessAncestryOptions } from "./process-ancestry.ts";
import { classifyVeraProcess, START_TIME_TOLERANCE_MS } from "./process-identity.ts";
import { defaultHostLockPath, inspectHostLockFile, type HostLockInspection } from "./lockfile.ts";
import { readRecordedWorkers, type RecordedWorker } from "./pool/worker-records.ts";
import type { HostIdentity } from "./protocol.ts";
import { existingWindowsPipeName, windowsPipeOccupied } from "./windows-pipe.ts";

export type ResetRole = "host" | "worker" | "annex" | "supervisor" | "watchdog" | "client";
export type ResetProof = "launch_home" | "default_home" | "host_socket" | "socket_holder";

export interface ResetProcessSample {
    readonly pid: number;
    readonly command: string;
}

// Every OS read the discovery makes. Tests pass fakes; nothing here sends a signal.
export interface ResetProcessSystem {
    listProcesses(): readonly ResetProcessSample[];
    launchHome(pid: number): LaunchVeraHome;
    startedAt(pid: number): number | undefined;
    unixSocketPaths(pid: number): readonly string[];
    hostIdentity(socketPath: string): Promise<HostIdentity | undefined>;
    isAlive(pid: number): boolean;
}

export interface ResetCandidate {
    readonly pid: number;
    readonly role: ResetRole;
    readonly startedAt: number;
    readonly command: string;
    readonly proof: ResetProof;
    readonly recorded: boolean;
    readonly build?: string;
}

export function clientOwnedWatchdog(
    candidate: ResetCandidate,
    clientPids: readonly number[],
    isAncestor: (pid: number, options: ProcessAncestryOptions) => boolean | undefined = targetPidIsAncestor,
): boolean {
    return candidate.role === "watchdog"
        && clientPids.some((pid) => isAncestor(pid, { currentPid: candidate.pid }) !== false);
}

export function stoppableResetCandidates(
    candidates: readonly ResetCandidate[],
    isAncestor?: Parameters<typeof clientOwnedWatchdog>[2],
): ResetCandidate[] {
    const clientPids = [process.pid, ...candidates.filter((candidate) => candidate.role === "client").map((candidate) => candidate.pid)];
    return candidates.filter((candidate) => candidate.role !== "client"
        && !clientOwnedWatchdog(candidate, clientPids, isAncestor));
}

export interface ResetRecordedProcess {
    readonly pid: number;
    readonly startedAt: string;
    readonly source: "worker record" | "annex record" | "host lock";
    readonly socketPath?: string;
}

export interface ResetDiscovery {
    readonly home: string;
    readonly runtime: string;
    readonly socketPath: string;
    readonly candidates: readonly ResetCandidate[];
    readonly hostAnswer?: HostIdentity;
    readonly lock: HostLockInspection;
    readonly records: readonly ResetRecordedProcess[];
    readonly workerRecords: readonly RecordedWorker[];
    readonly unproven: readonly { readonly pid: number; readonly reason: string }[];
}

// The home this run works on. Realpath when it exists so a symlinked home still compares equal.
export function normalizeResetHome(path: string): string {
    const absolute = resolve(path);
    try {
        return realpathSync(absolute);
    } catch {
        return absolute;
    }
}

// A Vera role is an exact argv token, a wrapper followed by its entry, or a Vera entry run under bun or node.
// Substring matches are not enough: a grep over the same text must not count.
export function veraRoleOf(command: string): ResetRole | undefined {
    const tokens = command.trim().split(/\s+/);
    const roleToken = tokens.find((token) => token.startsWith("--vera-role="));
    if (roleToken !== undefined) return roleFromArgument(roleToken.slice("--vera-role=".length));
    const executable = basename(tokens[0] ?? "");
    // Hosts and workers are spawned with these argv0 names; home proof is still required before any stop.
    const named = ARGV0_ROLE[executable];
    if (named !== undefined) return named;
    const wrapper = WRAPPER_ENTRIES.get(executable);
    const entry = tokens[1];
    if (wrapper && entry && wrapper.paths.some((path) => entry === path || entry.endsWith(`/${path}`))) {
        return wrapper.role;
    }
    if (executable === "bun" || executable === "node") {
        const kind = classifyVeraProcess(command);
        if (kind === "host" || kind === "worker" || kind === "supervisor" || kind === "watchdog") return kind;
        if (kind === "client") return "client";
    }
    return undefined;
}

const ARGV0_ROLE: Readonly<Record<string, ResetRole>> = {
    "vera-host": "host",
    "vera-worker": "worker",
    "vera-annex": "annex",
    "vera-supervisor": "supervisor",
    "vera-watchdog": "watchdog",
    "vera-tui": "client",
};

const WRAPPER_ENTRIES = new Map<string, { readonly role: ResetRole; readonly paths: readonly string[] }>([
    [RELEASE_HOST_NAME, { role: "host", paths: ["clients/host/main.ts", "bundle/clients/host/main.js"] }],
    [RELEASE_WORKER_NAME, { role: "worker", paths: ["src/host/worker/entry.ts", "bundle/src/host/worker/entry.js"] }],
    [RELEASE_SESSION_WORKER_NAME, {
        role: "worker",
        paths: ["clients/host/session-worker.ts", "bundle/clients/host/session-worker.js"],
    }],
]);

function roleFromArgument(value: string): ResetRole | undefined {
    if (value === "host") return "host";
    if (value === "worker" || value === "session-worker") return "worker";
    if (value === "annex") return "annex";
    if (value === "supervisor") return "supervisor";
    if (value === "watchdog") return "watchdog";
    if (value === "cli" || value === "tui") return "client";
    return undefined;
}

export function startsMatch(osStartedAt: number, recorded: string): boolean {
    const parsed = Date.parse(recorded);
    return !Number.isNaN(parsed) && Math.abs(osStartedAt - parsed) <= START_TIME_TOLERANCE_MS;
}

export async function discoverResetProcesses(
    system: ResetProcessSystem,
    options: { readonly home?: string; readonly selfPid?: number; readonly platform?: NodeJS.Platform; readonly pipeOccupied?: (socketPath: string) => Promise<boolean> } = {},
): Promise<ResetDiscovery> {
    if ((options.platform ?? process.platform) === "win32") return discoverWindowsResetProcesses(system, options);
    const home = normalizeResetHome(selectedVeraHome(options.home));
    const runtime = veraRuntimeDirectoryIn(home);
    const socketPath = join(runtime, "host.sock");
    const lock = await inspectHostLockFile(defaultHostLockPath(home));
    const hostAnswer = await system.hostIdentity(socketPath);
    const workerRecords = await readRecordedWorkers(home);
    const liveRecords = await readLiveRecords(home);
    const records: ResetRecordedProcess[] = [
        ...workerRecords.map((record) => ({ pid: record.pid, startedAt: record.started_at, source: "worker record" as const })),
        ...liveRecords.filter((record) => record.kind === "annex").map((record) => ({
            pid: record.pid, startedAt: record.started_at, source: "annex record" as const,
        })),
        ...(lock.state === "valid"
            ? [{ pid: lock.record.pid, startedAt: lock.record.started_at, source: "host lock" as const }]
            : []),
    ];
    const recordedPids = new Set(records.map((record) => record.pid));
    const candidates: ResetCandidate[] = [];
    const unproven: { pid: number; reason: string }[] = [];
    for (const sample of system.listProcesses()) {
        if (sample.pid === (options.selfPid ?? process.pid)) continue;
        const role = veraRoleOf(sample.command);
        if (role === undefined) continue;
        const launch = system.launchHome(sample.pid);
        let proof: ResetProof | undefined;
        if (launch.state === "set") {
            if (normalizeResetHome(launch.home) !== home) continue;
            proof = "launch_home";
        } else if (launch.state === "unset" && launch.userHome !== undefined && launch.userHome.length > 0
            && normalizeResetHome(veraHomeDirectory(launch.userHome)) === home) {
            proof = "default_home";
        } else if (hostAnswer !== undefined && hostAnswer.pid === sample.pid) {
            proof = "host_socket";
        } else if (system.unixSocketPaths(sample.pid).some((path) => path.startsWith(runtime + sep))) {
            proof = "socket_holder";
        }
        if (proof === undefined) continue;
        if (!system.isAlive(sample.pid)) continue;
        const startedAt = system.startedAt(sample.pid);
        if (startedAt === undefined) {
            unproven.push({ pid: sample.pid, reason: "its start time could not be read" });
            continue;
        }
        if (proof === "host_socket" && hostAnswer !== undefined && !startsMatch(startedAt, hostAnswer.started_at)) {
            unproven.push({ pid: sample.pid, reason: "its start time does not match the host's reply" });
            continue;
        }
        candidates.push({
            pid: sample.pid, role, startedAt, command: sample.command, proof,
            recorded: recordedPids.has(sample.pid),
            ...(hostAnswer?.pid === sample.pid && hostAnswer.build_id !== undefined ? { build: hostAnswer.build_id } : {}),
        });
    }
    if (hostAnswer !== undefined && !candidates.some((candidate) => candidate.pid === hostAnswer.pid)) {
        unproven.push({ pid: hostAnswer.pid, reason: "its host socket answers, but its command line has no Vera role" });
    }
    for (const record of records) {
        if (candidates.some((candidate) => candidate.pid === record.pid)) continue;
        if (!system.isAlive(record.pid)) continue;
        const startedAt = system.startedAt(record.pid);
        if (startedAt !== undefined && startsMatch(startedAt, record.startedAt)) {
            unproven.push({ pid: record.pid, reason: `recorded as the ${record.source} but no Vera identity proof matched` });
        }
    }
    return {
        home, runtime, socketPath, candidates, hostAnswer, lock, records,
        workerRecords,
        unproven,
    };
}

async function discoverWindowsResetProcesses(
    system: ResetProcessSystem,
    options: { readonly home?: string; readonly selfPid?: number; readonly pipeOccupied?: (socketPath: string) => Promise<boolean> },
): Promise<ResetDiscovery> {
    const home = normalizeResetHome(selectedVeraHome(options.home));
    const runtime = veraRuntimeDirectoryIn(home);
    const hostPipe = existingWindowsPipeName(home, "host");
    const socketPath = hostPipe ?? "";
    const lock = await inspectHostLockFile(defaultHostLockPath(home));
    const hostAnswer = hostPipe === undefined ? undefined : await system.hostIdentity(hostPipe);
    const workerRecords = await readRecordedWorkers(home, "win32");
    const liveRecords = await readLiveRecords(home);
    const records: ResetRecordedProcess[] = [
        ...workerRecords.map((record) => ({ pid: record.pid, startedAt: record.started_at, source: "worker record" as const,
            ...(record.socketPath !== undefined && isWindowsResetPipe(record.socketPath, record.id) ? { socketPath: record.socketPath } : {}) })),
        ...liveRecords.filter((record) => record.kind === "annex").map((record) => ({
            pid: record.pid, startedAt: record.started_at, source: "annex record" as const,
        })),
        ...(lock.state === "valid" ? [{ pid: lock.record.pid, startedAt: lock.record.started_at, source: "host lock" as const,
            ...(isWindowsResetPipe(lock.record.socket_path, "host") ? { socketPath: lock.record.socket_path } : {}) }] : []),
    ];
    const candidates: ResetCandidate[] = [];
    const unproven: { pid: number; reason: string }[] = [];
    if (hostAnswer !== undefined && system.isAlive(hostAnswer.pid)) {
        if (lock.state === "valid" && lock.record.pid === hostAnswer.pid && lock.record.socket_path === socketPath
            && lock.record.started_at === hostAnswer.started_at && hostAnswer.pid !== (options.selfPid ?? process.pid)) {
            candidates.push({ pid: hostAnswer.pid, role: "host", startedAt: Date.parse(hostAnswer.started_at), command: "",
                proof: "host_socket", recorded: true, ...(hostAnswer.build_id === undefined ? {} : { build: hostAnswer.build_id }) });
        } else {
            unproven.push({ pid: hostAnswer.pid, reason: "its pipe identity does not match the host lock" });
        }
    }
    for (const record of records) {
        if (candidates.some((candidate) => candidate.pid === record.pid)) continue;
        if (!system.isAlive(record.pid)) continue;
        if (hostPipe !== undefined && record.socketPath !== undefined && !await (options.pipeOccupied ?? windowsPipeOccupied)(record.socketPath)) continue;
        unproven.push({ pid: record.pid, reason: `recorded as the ${record.source} but its identity cannot be verified` });
    }
    if (lock.state === "damaged" && (lock.pid === undefined || system.isAlive(lock.pid))) {
        unproven.push({ pid: lock.pid ?? 0, reason: "the host lock is damaged" });
    }
    return { home, runtime, socketPath, candidates, hostAnswer, lock, records, workerRecords, unproven };
}

function isWindowsResetPipe(path: string, name: string): boolean {
    const match = /^\\\\\.\\pipe\\vera-([a-f0-9]{64})-(host|w(?:0|[1-9][0-9]*))$/.exec(path);
    return match !== null && match[2] === name;
}

async function readLiveRecords(home: string): Promise<{ pid: number; kind: string; started_at: string }[]> {
    const directory = liveProcessDirectoryIn(home);
    const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
    });
    const records: { pid: number; kind: string; started_at: string }[] = [];
    for (const name of names.filter((value) => /^\d+\.json$/.test(value))) {
        try {
            const value = JSON.parse(await readFile(join(directory, name), "utf8")) as Record<string, unknown>;
            if (typeof value.pid === "number" && typeof value.kind === "string" && typeof value.started_at === "string") {
                records.push({ pid: value.pid, kind: value.kind, started_at: value.started_at });
            }
        } catch {
            continue;
        }
    }
    return records;
}
