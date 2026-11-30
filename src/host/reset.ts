import { existsSync } from "node:fs";
import { readFile, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

import { dropLiveProcessIn } from "../live-process.ts";
import { inspectHostLockFile, defaultHostLockPath } from "./lockfile.ts";
import { windowsPipeOccupied } from "./windows-pipe.ts";
import { checkWindowsResetPipes, type WindowsPipeLister } from "./windows-reset-pipes.ts";
import { requestHostStop, type HostIdentity, type HostRequester, type HostStopResult } from "./protocol.ts";
import { cliHostRequester } from "./requester.ts";
import { listAgentsThroughHost } from "./agent-list-client.ts";
import { removeUnusedSocketFile, socketFileIdentity } from "./socket-file.ts";
import { backUpResetRecords } from "./reset-backup.ts";
import {
    discoverResetProcesses,
    startsMatch,
    stoppableResetCandidates,
    veraRoleOf,
    type ResetCandidate,
    type ResetDiscovery,
    type ResetProcessSystem,
} from "./reset-discovery.ts";
import type { StopWaitTarget } from "./stop-when-idle.ts";

export const RESET_CONFIRM_QUESTION = "Back up and reset? [y/N] ";

export interface ResetSystem extends ResetProcessSystem {
    signal(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
    commandOf(pid: number): string | undefined;
    wait(ms: number): Promise<void>;
}

export interface ResetOptions {
    readonly home?: string;
    readonly assumeYes: boolean;
    readonly requester?: HostRequester;
}

export interface ResetDependencies {
    readonly platform?: NodeJS.Platform;
    readonly pipeOccupied?: (socketPath: string) => Promise<boolean>;
    readonly listWindowsPipes?: WindowsPipeLister;
    readonly system: ResetSystem;
    readonly confirm: (question: string) => Promise<boolean>;
    readonly output: (text: string) => void;
    readonly errorOutput: (text: string) => void;
    readonly now?: () => Date;
    readonly requestStop?: (
        socketPath: string,
        identity: Pick<HostIdentity, "pid" | "started_at">,
        onWaiting: (waiting: readonly StopWaitTarget[]) => void,
        requester?: HostRequester,
    ) => Promise<HostStopResult>;
    readonly listTurns?: (socketPath: string) => Promise<readonly { readonly name: string; readonly status: string }[]>;
    readonly termPolls?: number;
    readonly killPolls?: number;
    readonly gracefulDeadlineMs?: number;
    readonly pollMs?: number;
    readonly isAncestor?: Parameters<typeof stoppableResetCandidates>[1];
}

export const GRACEFUL_STOP_DEADLINE_MS = 30_000;
const DEFAULT_TERM_POLLS = 60;
const DEFAULT_KILL_POLLS = 40;
const DEFAULT_POLL_MS = 50;

const ROLE_LABEL: Record<ResetCandidate["role"], string> = {
    host: "host",
    worker: "session process",
    annex: "annex",
    supervisor: "supervisor",
    watchdog: "watchdog",
    client: "client",
};

const PROOF_LABEL: Record<ResetCandidate["proof"], string> = {
    launch_home: "launch environment names this home",
    default_home: "default home, no VERA_HOME in its environment",
    host_socket: "answers on this home's host socket",
    socket_holder: "holds a socket in this home's runtime directory",
};

export async function runHostReset(options: ResetOptions, dependencies: ResetDependencies): Promise<number> {
    const { system, output, errorOutput } = dependencies;
    const discovery = await discoverResetProcesses(system, { home: options.home, platform: dependencies.platform, pipeOccupied: dependencies.pipeOccupied });
    const stoppable = stoppableResetCandidates(discovery.candidates, dependencies.isAncestor);
    if (stoppable.length === 0 && discovery.candidates.length === 0 && discovery.records.length === 0
        && discovery.lock.state === "absent" && discovery.unproven.length === 0 && !hasStaleRuntimeFiles(discovery)) {
        if ((dependencies.platform ?? process.platform) === "win32" && !await windowsResetPipesClear(discovery, dependencies)) return 1;
        output(`Nothing to reset: no Vera process or record belongs to ${discovery.home}.\n`);
        return 0;
    }
    output(renderPlan(discovery, stoppable));
    if (discovery.unproven.length > 0) {
        for (const item of discovery.unproven) {
            errorOutput(`PID ${item.pid} could not be proven to belong to this home (${item.reason}).\n`);
        }
        errorOutput("Nothing was stopped or changed. Check those processes by hand before you reset.\n");
        return 1;
    }
    output(await renderTurns(discovery, dependencies));
    if (!options.assumeYes && !(await dependencies.confirm(RESET_CONFIRM_QUESTION))) {
        output("Vera host reset was not run.\n");
        return 0;
    }
    const backup = await backUpResetRecords(discovery, discovery.candidates, (dependencies.now ?? (() => new Date()))());
    output(`Backup: ${backup}\n`);
    const failures: string[] = [];
    const stopped = await stopProcesses(discovery, stoppable, dependencies, failures, options.requester ?? cliHostRequester("host reset"));
    if (failures.length > 0) {
        for (const failure of failures) errorOutput(`${failure}\n`);
        errorOutput("Stopped records and sockets were left in place. Run 'vera host reset' again after the process above exits.\n");
        return 1;
    }
    for (const candidate of stopped) output(`Stopped ${ROLE_LABEL[candidate.role]} PID ${candidate.pid}.\n`);
    if ((dependencies.platform ?? process.platform) === "win32" && !await windowsResetPipesClear(discovery, dependencies)) return 1;
    await clearRuntime(discovery, stopped, dependencies);
    output("Removed stale sockets, session process records and the host lock. The next vera starts a fresh host.\n");
    return 0;
}

async function windowsResetPipesClear(discovery: ResetDiscovery, dependencies: ResetDependencies): Promise<boolean> {
    try {
        const holder = await checkWindowsResetPipes(discovery.home, dependencies.listWindowsPipes, dependencies.pipeOccupied);
        if (holder === undefined) return true;
        dependencies.errorOutput(`A pipe is still occupied: ${holder}.\n`);
    } catch (error) {
        dependencies.errorOutput(`Windows pipe listing failed: ${error instanceof Error ? error.message : String(error)}.\n`);
    }
    dependencies.errorOutput("Stopped records and sockets were left in place. Run 'vera host reset' again after the process above exits.\n");
    return false;
}

function hasStaleRuntimeFiles(discovery: ResetDiscovery): boolean {
    return existsSync(discovery.socketPath) || existsSync(join(discovery.runtime, "control.sock"));
}

function renderPlan(discovery: ResetDiscovery, stoppable: readonly ResetCandidate[]): string {
    const lines = [`Vera home: ${discovery.home}`];
    if (discovery.candidates.length === 0) {
        lines.push("No running Vera process belongs to this home.");
    } else {
        lines.push(`Found ${discovery.candidates.length} Vera process${discovery.candidates.length === 1 ? "" : "es"} for this home:`);
        for (const candidate of discovery.candidates) {
            const build = candidate.build === undefined ? "" : `, build ${candidate.build}`;
            let note = "";
            if (!stoppable.includes(candidate)) {
                note = candidate.role === "watchdog"
                    ? " (watchdog of an attached TUI, left running)"
                    : " (attached client, left running)";
            }
            lines.push(`  ${ROLE_LABEL[candidate.role]} PID ${candidate.pid}, started ${new Date(candidate.startedAt).toISOString()}${build}${note}`);
            lines.push(`    proof: ${PROOF_LABEL[candidate.proof]}`);
        }
    }
    if (discovery.records.length > 0) {
        lines.push(`Records: ${discovery.records.map((record) => `${record.source} PID ${record.pid}`).join(", ")}`);
    }
    return `${lines.join("\n")}\n`;
}

async function renderTurns(discovery: ResetDiscovery, dependencies: ResetDependencies): Promise<string> {
    if (discovery.hostAnswer === undefined) {
        return "Running turns: the host did not answer, so none can be read.\n";
    }
    try {
        const agents = await (dependencies.listTurns ?? defaultListTurns)(discovery.socketPath);
        const running = agents.filter((agent) => agent.status === "working" || agent.status === "waiting");
        if (running.length === 0) return "Running turns: none.\n";
        return `Running turns:\n${running.map((agent) => `  ${agent.name} (${agent.status})\n`).join("")}`;
    } catch {
        return "Running turns: could not be read from the host.\n";
    }
}

async function defaultListTurns(socketPath: string): Promise<readonly { name: string; status: string }[]> {
    return (await listAgentsThroughHost(socketPath)).map((agent) => ({ name: agent.name ?? agent.id, status: agent.status }));
}

function stillVerified(system: ResetSystem, candidate: ResetCandidate): boolean {
    if (!system.isAlive(candidate.pid)) return false;
    const startedAt = system.startedAt(candidate.pid);
    if (startedAt === undefined || !startsMatch(startedAt, new Date(candidate.startedAt).toISOString())) return false;
    const command = system.commandOf(candidate.pid);
    return command !== undefined && veraRoleOf(command) !== undefined;
}

// Returns the candidates this run ended. A candidate whose identity changed is not signalled and not counted as stopped.
async function stopProcesses(
    discovery: ResetDiscovery,
    stoppable: readonly ResetCandidate[],
    dependencies: ResetDependencies,
    failures: string[],
    requester: HostRequester,
): Promise<ResetCandidate[]> {
    const { system } = dependencies;
    if ((dependencies.platform ?? process.platform) === "win32") {
        return stopWindowsProcesses(discovery, stoppable, dependencies, failures, requester);
    }
    const ended: ResetCandidate[] = [];
    const host = stoppable.find((candidate) => candidate.role === "host");
    if (host !== undefined && discovery.hostAnswer !== undefined && stillVerified(system, host)) {
        const deadlineMs = dependencies.gracefulDeadlineMs ?? GRACEFUL_STOP_DEADLINE_MS;
        const outcome = await gracefulHostStop(discovery, host, dependencies, deadlineMs, requester);
        if (outcome.type === "exited") {
            ended.push(host);
        } else {
            dependencies.output(`${outcome.reason} Falling back to SIGTERM and SIGKILL.\n`);
        }
    }
    const live = stoppable.filter((candidate) => !ended.includes(candidate) && system.isAlive(candidate.pid));
    if (live.length === 0) return ended;
    await signalAndWait(system, live, "SIGTERM", dependencies.termPolls ?? DEFAULT_TERM_POLLS, dependencies);
    const survivors = live.filter((candidate) => system.isAlive(candidate.pid) && stillVerified(system, candidate));
    await signalAndWait(system, survivors, "SIGKILL", dependencies.killPolls ?? DEFAULT_KILL_POLLS, dependencies);
    for (const candidate of live) {
        if (stillVerified(system, candidate)) failures.push(`Could not stop ${ROLE_LABEL[candidate.role]} PID ${candidate.pid}.`);
        else if (!system.isAlive(candidate.pid)) ended.push(candidate);
    }
    return ended;
}

async function stopWindowsProcesses(
    discovery: ResetDiscovery,
    stoppable: readonly ResetCandidate[],
    dependencies: ResetDependencies,
    failures: string[],
    requester: HostRequester,
): Promise<ResetCandidate[]> {
    const ended: ResetCandidate[] = [];
    for (const candidate of stoppable) {
        if (!dependencies.system.isAlive(candidate.pid)) continue;
        const identity = await dependencies.system.hostIdentity(discovery.socketPath);
        if (candidate.role !== "host" || identity?.pid !== candidate.pid
            || identity.started_at !== discovery.hostAnswer?.started_at) {
            failures.push(`Could not verify ${ROLE_LABEL[candidate.role]} PID ${candidate.pid}.`);
            continue;
        }
        const outcome = await gracefulHostStop(discovery, candidate, dependencies,
            dependencies.gracefulDeadlineMs ?? GRACEFUL_STOP_DEADLINE_MS, requester);
        if (outcome.type === "exited") ended.push(candidate);
        else failures.push(`${outcome.reason} The process was not stopped by force.`);
    }
    return ended;
}

type GracefulOutcome =
    | { readonly type: "exited" }
    | { readonly type: "fallback"; readonly reason: string };

// Anything short of the host exiting within the deadline falls back to signals.
async function gracefulHostStop(
    discovery: ResetDiscovery,
    host: ResetCandidate,
    dependencies: ResetDependencies,
    deadlineMs: number,
    requester: HostRequester,
): Promise<GracefulOutcome> {
    const { system } = dependencies;
    const pollMs = dependencies.pollMs ?? DEFAULT_POLL_MS;
    const seconds = Math.round(deadlineMs / 1000);
    let settled: HostStopResult | Error | undefined;
    void (dependencies.requestStop ?? defaultRequestStop)(
        discovery.socketPath,
        { pid: host.pid, started_at: discovery.hostAnswer?.started_at ?? new Date(host.startedAt).toISOString() },
        renderWaiting(dependencies),
        requester,
    ).then((result) => { settled = result; }, (error: unknown) => {
        settled = error instanceof Error ? error : new Error(String(error));
    });
    for (let waited = 0; waited < deadlineMs; waited += pollMs) {
        if (!system.isAlive(host.pid)) return { type: "exited" };
        if (settled instanceof Error) {
            return { type: "fallback", reason: `The host stop request failed: ${settled.message}.` };
        }
        if (settled !== undefined && (settled.type === "refused" || settled.type === "abandoned" || settled.type === "unsupported")) {
            return { type: "fallback", reason: `The host refused the stop: ${"message" in settled ? settled.message : "it does not support stop requests"}.` };
        }
        if (settled !== undefined && (settled.type === "no_answer" || settled.type === "timed_out")) {
            return { type: "fallback", reason: "The host did not answer the stop request." };
        }
        await system.wait(pollMs);
    }
    if (!system.isAlive(host.pid)) return { type: "exited" };
    return { type: "fallback", reason: `The host did not stop within ${seconds} s.` };
}

// Re-checks identity before each signal. A candidate whose identity changed is skipped.
async function signalAndWait(
    system: ResetSystem,
    candidates: readonly ResetCandidate[],
    signal: "SIGTERM" | "SIGKILL",
    polls: number,
    dependencies: ResetDependencies,
): Promise<ResetCandidate[]> {
    for (const candidate of candidates) {
        if (!stillVerified(system, candidate)) continue;
        system.signal(candidate.pid, signal);
    }
    const pollMs = dependencies.pollMs ?? DEFAULT_POLL_MS;
    for (let poll = 0; poll < polls; poll++) {
        if (candidates.every((candidate) => !system.isAlive(candidate.pid))) break;
        await system.wait(pollMs);
    }
    return [...candidates];
}

function renderWaiting(dependencies: ResetDependencies): (waiting: readonly StopWaitTarget[]) => void {
    return (waiting) => {
        for (const target of waiting) {
            dependencies.output(target.name === null
                ? `Waiting on ${target.session_id} (${target.status})\n`
                : `Waiting on ${target.name} (${target.session_id}, ${target.status})\n`);
        }
    };
}

function defaultRequestStop(
    socketPath: string,
    identity: Pick<HostIdentity, "pid" | "started_at">,
    onWaiting: (waiting: readonly StopWaitTarget[]) => void,
    requester?: HostRequester,
): Promise<HostStopResult> {
    return requestHostStop(socketPath, identity, onWaiting, { requester });
}

// A record stays while its process is still alive, so a reused pid keeps its own record.
async function clearRuntime(
    discovery: ResetDiscovery,
    stopped: readonly ResetCandidate[],
    dependencies: ResetDependencies,
): Promise<void> {
    const { system } = dependencies;
    for (const candidate of stopped) dropLiveProcessIn(discovery.home, candidate.pid);
    if ((dependencies.platform ?? process.platform) === "win32") {
        await clearWindowsResetRecords(discovery, dependencies);
        return;
    }
    for (const record of discovery.workerRecords) {
        if (system.isAlive(record.pid)) continue;
        await unlink(record.path).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
        });
    }
    const lock = await inspectHostLockFile(defaultHostLockPath(discovery.home));
    if (lock.state !== "absent") {
        const pid = lock.state === "valid" ? lock.record.pid : lock.pid;
        if (pid === undefined || !system.isAlive(pid)) {
            await unlink(defaultHostLockPath(discovery.home)).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== "ENOENT") throw error;
            });
        }
    }
    if ((dependencies.platform ?? process.platform) === "win32") return;
    const names = await readdir(discovery.runtime).catch(() => [] as string[]);
    for (const name of names.filter((value) => value.endsWith(".sock"))) {
        const path = join(discovery.runtime, name);
        await removeUnusedSocketFile(path, await socketFileIdentity(path));
    }
}

async function clearWindowsResetRecords(discovery: ResetDiscovery, dependencies: ResetDependencies): Promise<void> {
    const occupied = dependencies.pipeOccupied ?? windowsPipeOccupied;
    for (const record of discovery.workerRecords) {
        const source = await readFile(record.path, "utf8").catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
        });
        if (source === undefined) continue;
        let current: Record<string, unknown>;
        try { current = JSON.parse(source) as Record<string, unknown>; }
        catch { throw new Error(`Session process record changed during reset: ${record.path}`); }
        const currentSocket = typeof current?.socket_path === "string" && current.socket_path.length > 0 ? current.socket_path : undefined;
        if (current === null || typeof current !== "object" || current.id !== record.id || current.pid !== record.pid
            || current.started_at !== record.started_at || currentSocket !== record.socketPath) {
            throw new Error(`Session process record changed during reset: ${record.path}`);
        }
        if (dependencies.system.isAlive(record.pid)) {
            const known = discovery.records.some((item) => item.source === "worker record" && item.pid === record.pid
                && item.startedAt === record.started_at && item.socketPath !== undefined && item.socketPath === record.socketPath);
            if (!known || await occupied(record.socketPath!)) throw new Error(`Could not verify session process PID ${record.pid} during reset.`);
        }
        const after = await readFile(record.path, "utf8").catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
        });
        if (after === undefined) continue;
        if (after !== source) throw new Error(`Session process record changed during reset: ${record.path}`);
        await unlink(record.path).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
    }
    const path = defaultHostLockPath(discovery.home);
    const lock = await inspectHostLockFile(path);
    if (lock.state === "absent") return;
    if (JSON.stringify(lock) !== JSON.stringify(discovery.lock)) throw new Error(`Host lock changed during reset: ${path}`);
    const pid = lock.state === "valid" ? lock.record.pid : lock.pid;
    if (pid !== undefined && dependencies.system.isAlive(pid)) {
        if (lock.state !== "valid") throw new Error(`Could not verify host PID ${pid} during reset.`);
        const host = lock.record;
        const known = discovery.records.some((item) => item.source === "host lock"
            && item.pid === pid && item.startedAt === host.started_at && item.socketPath === host.socket_path);
        if (!known || await occupied(host.socket_path)) {
            throw new Error(`Could not verify host PID ${pid} during reset.`);
        }
    }
    const current = await inspectHostLockFile(path);
    if (current.state === "absent") return;
    if (JSON.stringify(current) !== JSON.stringify(lock)) throw new Error(`Host lock changed during reset: ${path}`);
    await unlink(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
}

