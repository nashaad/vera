import { uptime } from "node:os";

import {
    readProcessGroupSnapshot,
    signalVerifiedProcessGroup,
    type ProcessGroupMember,
} from "../process-group.ts";
import type { RunningCommand } from "../store/running-commands.ts";

export interface CleanupFailure {
    readonly command: RunningCommand;
    readonly reason: string;
}

export interface LeftoverCommandReads {
    readonly bootTimeMs?: number;
    readonly groupExists?: (pid: number) => boolean;
    readonly readProcessGroupSnapshot?: () => readonly ProcessGroupMember[] | undefined;
    readonly kill?: (pid: number, signal: NodeJS.Signals) => void;
}

export interface LeftoverCommandOptions {
    readonly groupWithoutLeader: "stop" | "keep";
    readonly reads?: LeftoverCommandReads;
}

export interface LeftoverCommandResult {
    readonly finished: readonly RunningCommand[];
    readonly failures: readonly CleanupFailure[];
}

type Judgement =
    | { readonly kind: "finished" }
    | { readonly kind: "failed"; readonly reason: string }
    | { readonly kind: "signalled" };

const BOOT_MARGIN_MS = 5_000;
const WAIT_MS = 2_000;
const POLL_MS = 50;
const WINDOWS_REASON = "Stopping leftover commands is not supported on Windows";

export async function stopLeftoverCommands(
    commands: readonly RunningCommand[],
    options: LeftoverCommandOptions,
): Promise<LeftoverCommandResult> {
    if (process.platform === "win32") {
        return { finished: [], failures: commands.map((command) => ({ command, reason: WINDOWS_REASON })) };
    }
    return stopGroups(commands, options.groupWithoutLeader, options.reads ?? {});
}

async function stopGroups(
    commands: readonly RunningCommand[],
    policy: "stop" | "keep",
    reads: LeftoverCommandReads,
): Promise<LeftoverCommandResult> {
    const finished: RunningCommand[] = [];
    const candidates = withoutFinishedGroups(commands, reads, finished);
    if (candidates.length === 0) return { finished, failures: [] };

    const snapshot = readSnapshot(reads);
    if (snapshot === undefined) {
        return { finished, failures: candidates.map((command) => failure(command, "Could not read the process list")) };
    }

    const failures: CleanupFailure[] = [];
    const signalled: RunningCommand[] = [];
    for (const command of candidates) {
        const judgement = stopCommand(command, snapshot, policy, reads);
        if (judgement.kind === "finished") finished.push(command);
        else if (judgement.kind === "failed") failures.push(failure(command, judgement.reason));
        else signalled.push(command);
    }

    const stillRunning = await waitForGroupsToEnd(signalled, reads);
    for (const command of signalled) {
        if (stillRunning.includes(command)) {
            failures.push(failure(command, "still running 2 seconds after it was stopped"));
        } else {
            finished.push(command);
        }
    }
    return { finished, failures };
}

function withoutFinishedGroups(
    commands: readonly RunningCommand[],
    reads: LeftoverCommandReads,
    finished: RunningCommand[],
): RunningCommand[] {
    const bootTime = reads.bootTimeMs ?? defaultBootTimeMs();
    const candidates: RunningCommand[] = [];
    for (const command of commands) {
        if (Date.parse(command.startedAt) < bootTime || !groupExists(command.pid, reads)) {
            finished.push(command);
        } else {
            candidates.push(command);
        }
    }
    return candidates;
}

function stopCommand(
    command: RunningCommand,
    snapshot: readonly ProcessGroupMember[],
    policy: "stop" | "keep",
    reads: LeftoverCommandReads,
): Judgement {
    const members = liveGroupMembers(command.pid, snapshot);
    if (members.length === 0) return { kind: "finished" };
    const leaderLive = members.some((member) => member.pid === command.pid);
    if (!leaderLive && policy === "keep") {
        return { kind: "failed", reason: "The group leader exited, so the group cannot be verified" };
    }
    const result = signalVerifiedProcessGroup(
        { pid: command.pid, started_at: command.startedAt },
        "SIGKILL",
        { reads: { readProcessGroupSnapshot: () => snapshot, kill: reads.kill } },
    );
    if (result === "sent") return { kind: "signalled" };
    if (result === "gone" || result === "replaced") return { kind: "finished" };
    return { kind: "failed", reason: `Signal not sent: ${result}` };
}

async function waitForGroupsToEnd(
    commands: readonly RunningCommand[],
    reads: LeftoverCommandReads,
): Promise<readonly RunningCommand[]> {
    const deadline = Date.now() + WAIT_MS;
    let remaining = commands.filter((command) => groupExists(command.pid, reads));
    while (remaining.length > 0 && Date.now() < deadline) {
        await sleep(POLL_MS);
        remaining = remaining.filter((command) => groupExists(command.pid, reads));
    }
    return remaining.length === 0 ? [] : withLiveMembers(remaining, reads);
}

/** An exited process nobody has collected still counts as a group, so the process list decides. */
function withLiveMembers(commands: readonly RunningCommand[], reads: LeftoverCommandReads): readonly RunningCommand[] {
    const snapshot = readSnapshot(reads);
    if (snapshot === undefined) return commands;
    return commands.filter((command) => liveGroupMembers(command.pid, snapshot).length > 0);
}

function readSnapshot(reads: LeftoverCommandReads): readonly ProcessGroupMember[] | undefined {
    try {
        return (reads.readProcessGroupSnapshot ?? readProcessGroupSnapshot)();
    } catch {
        return undefined;
    }
}

function groupExists(pid: number, reads: LeftoverCommandReads): boolean {
    if (reads.groupExists !== undefined) return reads.groupExists(pid);
    try {
        process.kill(-pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException | undefined)?.code !== "ESRCH";
    }
}

function liveGroupMembers(pid: number, snapshot: readonly ProcessGroupMember[]): ProcessGroupMember[] {
    return snapshot.filter((member) => member.group === pid && !/^[ZX]/.test(member.state));
}

function defaultBootTimeMs(): number {
    return Date.now() - uptime() * 1000 - BOOT_MARGIN_MS;
}

function failure(command: RunningCommand, reason: string): CleanupFailure {
    return { command, reason };
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
