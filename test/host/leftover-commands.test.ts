import { afterEach, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stopLeftoverCommands, type LeftoverCommandReads } from "../../src/host/leftover-commands.ts";
import { readProcessGroupSnapshot, type ProcessGroupMember } from "../../src/process-group.ts";
import type { RunningCommand } from "../../src/store/running-commands.ts";

const unix = process.platform !== "win32";
const HOUR_MS = 60 * 60 * 1000;

const groupsToKill: number[] = [];
const directories: string[] = [];

afterEach(() => {
    for (const pid of groupsToKill.splice(0)) {
        try {
            process.kill(-pid, "SIGKILL");
        } catch {
            // Already gone.
        }
    }
    for (const directory of directories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function scratch(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-leftover-commands-"));
    directories.push(directory);
    return directory;
}

function commandFor(pid: number, startedAt: string): RunningCommand {
    return { processId: `p-test-${pid}`, executorId: "host-one", sessionId: "session-one", pid, startedAt };
}

function isoOf(member: ProcessGroupMember): string {
    return new Date(member.startedAt).toISOString();
}

function spawnDetached(script: string, directory: string): ChildProcess {
    const child = spawn("/bin/sh", ["-c", script], { cwd: directory, detached: true, stdio: "ignore" });
    groupsToKill.push(child.pid!);
    return child;
}

async function untilSnapshot(
    ready: (members: readonly ProcessGroupMember[]) => boolean,
): Promise<readonly ProcessGroupMember[]> {
    const deadline = Date.now() + 3_000;
    for (;;) {
        const members = readProcessGroupSnapshot() ?? [];
        if (ready(members) || Date.now() > deadline) return members;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

async function untilFile(path: string): Promise<string> {
    const deadline = Date.now() + 3_000;
    while (!existsSync(path) || readFileSync(path, "utf8").trim() === "") {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${path}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return readFileSync(path, "utf8").trim();
}

async function untilExited(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await once(child, "exit");
}

function liveMembersOf(pid: number, members: readonly ProcessGroupMember[]): ProcessGroupMember[] {
    return members.filter((member) => member.group === pid && !/^[ZX]/.test(member.state));
}

test.skipIf(!unix)("@core a running group with a child is stopped entirely", async () => {
    const directory = scratch();
    const leader = spawnDetached("sleep 60 </dev/null >/dev/null 2>&1 & echo $! > child.pid; wait", directory);
    const childPid = Number(await untilFile(join(directory, "child.pid")));
    const members = await untilSnapshot((all) => all.some((member) => member.pid === leader.pid));
    const leaderMember = members.find((member) => member.pid === leader.pid)!;

    const result = await stopLeftoverCommands([commandFor(leader.pid!, isoOf(leaderMember))], {
        groupWithoutLeader: "keep",
    });
    await untilExited(leader);

    expect(result.failures).toEqual([]);
    expect(result.finished).toHaveLength(1);
    expect(liveMembersOf(leader.pid!, readProcessGroupSnapshot() ?? [])).toEqual([]);
    expect(childPid).toBeGreaterThan(1);
});

test.skipIf(!unix)("@core a pid whose recorded start time does not match is finished and the real process survives", async () => {
    const directory = scratch();
    const sleeper = spawnDetached("exec sleep 60 </dev/null >/dev/null 2>&1", directory);
    await untilSnapshot((all) => liveMembersOf(sleeper.pid!, all).length > 0);

    const startedAt = new Date(Date.now() - HOUR_MS).toISOString();
    const result = await stopLeftoverCommands([commandFor(sleeper.pid!, startedAt)], {
        groupWithoutLeader: "stop",
        reads: { bootTimeMs: Date.now() - 2 * HOUR_MS },
    });

    expect(result.finished).toHaveLength(1);
    expect(result.failures).toEqual([]);
    expect(liveMembersOf(sleeper.pid!, readProcessGroupSnapshot() ?? [])).toHaveLength(1);
});

test.skipIf(!unix)("a group whose leader exited is kept with keep and stopped with stop", async () => {
    const directory = scratch();
    const leader = spawnDetached("sleep 60 </dev/null >/dev/null 2>&1 & echo $! > child.pid", directory);
    const childPid = Number(await untilFile(join(directory, "child.pid")));
    await untilExited(leader);
    await untilSnapshot((all) => liveMembersOf(leader.pid!, all).length > 0);
    const command = commandFor(leader.pid!, new Date().toISOString());

    const kept = await stopLeftoverCommands([command], { groupWithoutLeader: "keep" });
    expect(kept.finished).toEqual([]);
    expect(kept.failures).toHaveLength(1);
    expect(kept.failures[0]!.reason).toContain("leader exited");
    expect(() => process.kill(childPid, 0)).not.toThrow();

    const stopped = await stopLeftoverCommands([command], { groupWithoutLeader: "stop" });
    expect(stopped.failures).toEqual([]);
    expect(stopped.finished).toEqual([command]);
    expect(liveMembersOf(leader.pid!, readProcessGroupSnapshot() ?? [])).toEqual([]);
});

test("a command started before the boot time is finished and nothing is signalled", async () => {
    const signals: number[] = [];
    const startedAt = new Date(Date.now() - HOUR_MS).toISOString();
    const reads: LeftoverCommandReads = {
        bootTimeMs: Date.now(),
        groupExists: () => true,
        readProcessGroupSnapshot: () => {
            throw new Error("the process list must not be read");
        },
        kill: (pid) => signals.push(pid),
    };

    const result = await stopLeftoverCommands([commandFor(4242, startedAt)], { groupWithoutLeader: "stop", reads });

    expect(result.finished).toHaveLength(1);
    expect(result.failures).toEqual([]);
    expect(signals).toEqual([]);
});

test("ten commands read the process list once before signalling", async () => {
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    const commands = Array.from({ length: 10 }, (_, index) => commandFor(4000 + index, startedAt));
    let reads = 0;
    let readsBeforeFirstSignal: number | undefined;
    let stopped = false;
    const signals: number[] = [];

    const result = await stopLeftoverCommands(commands, {
        groupWithoutLeader: "stop",
        reads: {
            bootTimeMs: 0,
            groupExists: () => true,
            readProcessGroupSnapshot: () => {
                reads += 1;
                if (stopped) return [];
                return commands.map((command) => ({
                    pid: command.pid,
                    group: command.pid,
                    state: "S",
                    startedAt: Date.parse(command.startedAt),
                }));
            },
            kill: (pid) => {
                readsBeforeFirstSignal ??= reads;
                signals.push(pid);
                stopped = true;
            },
        },
    });

    expect(readsBeforeFirstSignal).toBe(1);
    expect(signals).toHaveLength(10);
    expect(result.finished).toHaveLength(10);
    expect(result.failures).toEqual([]);
});

test("one failing command does not stop the rest", async () => {
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    const broken = commandFor(4100, "not a time");
    const good = commandFor(4101, startedAt);
    const signals: number[] = [];
    let stopped = false;

    const result = await stopLeftoverCommands([broken, good], {
        groupWithoutLeader: "stop",
        reads: {
            bootTimeMs: 0,
            groupExists: () => true,
            readProcessGroupSnapshot: () => {
                if (stopped) return [];
                return [broken, good].map((command) => ({
                    pid: command.pid,
                    group: command.pid,
                    state: "S",
                    startedAt: Date.parse(command.startedAt),
                }));
            },
            kill: (pid) => {
                signals.push(pid);
                stopped = true;
            },
        },
    });

    expect(signals).toEqual([4101 * -1]);
    expect(result.finished).toEqual([good]);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.command).toEqual(broken);
});

test("an unreadable process list fails every command that needs it", async () => {
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    const commands = [commandFor(4200, startedAt), commandFor(4201, startedAt)];

    const result = await stopLeftoverCommands(commands, {
        groupWithoutLeader: "stop",
        reads: { bootTimeMs: 0, groupExists: () => true, readProcessGroupSnapshot: () => undefined },
    });

    expect(result.finished).toEqual([]);
    expect(result.failures.map((failure) => failure.reason)).toEqual([
        "Could not read the process list",
        "Could not read the process list",
    ]);
});
