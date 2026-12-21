import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { processStartedAt } from "../../src/host/process-identity.ts";
import { readProcessGroupSnapshot } from "../../src/process-group.ts";
import { RunningCommandTracker } from "../../src/host/running-commands.ts";
import type { HostLogEntry } from "../../src/host/host-log.ts";
import { Inbox } from "../../src/store/inbox.ts";
import { RunningCommandStore, type RunningCommand } from "../../src/store/running-commands.ts";

const unix = process.platform !== "win32";
const BIG_BATCH = 150;
const LIVE_HOST = "local:live-host";
const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function scratchInbox(): { inbox: Inbox; path: string } {
    const directory = mkdtempSync(join(tmpdir(), "vera-running-commands-host-"));
    const path = join(directory, "inbox.db");
    const inbox = Inbox.open(path);
    cleanups.push(() => {
        inbox.close();
        rmSync(directory, { recursive: true, force: true });
    });
    return { inbox, path };
}

function logSink(): { entries: HostLogEntry[]; log: (entry: HostLogEntry) => void } {
    const entries: HostLogEntry[] = [];
    return { entries, log: (entry) => entries.push(entry) };
}

function startedAtOf(pid: number): string {
    return new Date(processStartedAt(pid)!).toISOString();
}

function commandFor(pid: number, executorId: string, processId: string): RunningCommand {
    return { processId, executorId, sessionId: "session-one", pid, startedAt: startedAtOf(pid) };
}

function spawnGroup(): ChildProcess {
    const child = spawn("/bin/sh", ["-c", "sleep 60 & wait"], { detached: true, stdio: "ignore" });
    cleanups.push(() => killGroup(child.pid!));
    return child;
}

function killGroup(pid: number): void {
    try {
        process.kill(-pid, "SIGKILL");
    } catch {
        // Already gone.
    }
}

async function untilGroupHasChild(pid: number): Promise<void> {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
        const members = readProcessGroupSnapshot() ?? [];
        if (members.filter((member) => member.group === pid).length >= 2) return;
        await Bun.sleep(25);
    }
    throw new Error(`group ${pid} did not start its child`);
}

function groupIsGone(pid: number): boolean {
    try {
        process.kill(-pid, 0);
        return false;
    } catch {
        return true;
    }
}

async function untilGone(pid: number): Promise<boolean> {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
        if (groupIsGone(pid)) return true;
        await Bun.sleep(25);
    }
    return false;
}

function recordFor(processId: string, executorId: string, pid = 2_000_000): RunningCommand {
    return { processId, executorId, sessionId: "session-one", pid, startedAt: new Date().toISOString() };
}

test("@core started then settled leaves no running command row", () => {
    const { inbox } = scratchInbox();
    const sink = logSink();
    const tracker = new RunningCommandTracker(inbox.runningCommands, sink.log);
    tracker.started(recordFor("p-one", "host-one"));
    expect(inbox.runningCommands.ofExecutor("host-one", "", 10)).toHaveLength(1);
    tracker.settled("host-one", "p-one");
    expect(inbox.runningCommands.ofExecutor("host-one", "", 10)).toHaveLength(0);
    expect(sink.entries).toEqual([]);
});

test.skipIf(!unix)("@core stopLost stops a running group with a child and leaves another executor alone", async () => {
    const { inbox } = scratchInbox();
    const sink = logSink();
    const tracker = new RunningCommandTracker(inbox.runningCommands, sink.log);
    const lost = spawnGroup();
    const other = spawnGroup();
    await untilGroupHasChild(lost.pid!);
    await untilGroupHasChild(other.pid!);
    inbox.runningCommands.add(commandFor(lost.pid!, "host-one", "p-lost"));
    inbox.runningCommands.add(commandFor(other.pid!, "host-two", "p-other"));

    expect(await tracker.stopLost("host-one")).toBe(0);

    expect(await untilGone(lost.pid!)).toBe(true);
    expect(groupIsGone(other.pid!)).toBe(false);
    expect(inbox.runningCommands.ofExecutor("host-one", "", 10)).toEqual([]);
    expect(inbox.runningCommands.ofExecutor("host-two", "", 10)).toHaveLength(1);
    expect(sink.entries).toContainEqual({ type: "leftover_commands_cleaned", count: 1 });
});

test.skipIf(!unix)("@core stopAbandoned stops a dead local executor and leaves live executors alone", async () => {
    const { inbox } = scratchInbox();
    const sink = logSink();
    const tracker = new RunningCommandTracker(inbox.runningCommands, sink.log);
    const dead = spawnGroup();
    const live = spawnGroup();
    await untilGroupHasChild(dead.pid!);
    await untilGroupHasChild(live.pid!);
    inbox.runningCommands.add(commandFor(dead.pid!, "local:dead-host", "p-dead"));
    inbox.runningCommands.add(commandFor(live.pid!, LIVE_HOST, "p-live"));
    const ownerRow = recordFor("p-owner", `worker:w0:${process.pid}:${startedAtOf(process.pid)}`);
    inbox.runningCommands.add(ownerRow);

    expect(await tracker.stopAbandoned(LIVE_HOST)).toBe(0);

    expect(await untilGone(dead.pid!)).toBe(true);
    expect(groupIsGone(live.pid!)).toBe(false);
    expect(inbox.runningCommands.ofExecutor("local:dead-host", "", 10)).toEqual([]);
    expect(inbox.runningCommands.ofExecutor(LIVE_HOST, "", 10)).toHaveLength(1);
    expect(inbox.runningCommands.ofExecutor(ownerRow.executorId, "", 10)).toHaveLength(1);
});

test("@core stopLost and stopAbandoned handle more rows than one page", async () => {
    const { inbox } = scratchInbox();
    const tracker = new RunningCommandTracker(inbox.runningCommands, logSink().log);
    for (let index = 0; index < BIG_BATCH; index += 1) {
        inbox.runningCommands.add(recordFor(`p-big-${String(index).padStart(3, "0")}`, "local:dead-host", 2_000_000 + index));
    }

    expect(await tracker.stopAbandoned(LIVE_HOST)).toBe(0);
    expect(inbox.runningCommands.all("", 100)).toEqual([]);
});

test("a row that cannot be removed stays, is logged, and does not stop the others", async () => {
    const { inbox, path } = scratchInbox();
    const sink = logSink();
    class RefusingStore extends RunningCommandStore {
        override remove(executorId: string, processId: string): void {
            if (processId === "p-stuck") throw new Error("disk full");
            super.remove(executorId, processId);
        }
    }
    const database = new Database(path);
    cleanups.push(() => database.close());
    const store = new RefusingStore(database);
    const tracker = new RunningCommandTracker(store, sink.log);
    inbox.runningCommands.add(recordFor("p-stuck", "host-one"));
    inbox.runningCommands.add(recordFor("p-fine", "host-one"));

    expect(await tracker.stopLost("host-one")).toBe(1);

    expect(inbox.runningCommands.ofExecutor("host-one", "", 10).map((row) => row.processId)).toEqual(["p-stuck"]);
    expect(sink.entries).toContainEqual(expect.objectContaining({
        type: "leftover_command_cleanup_failed", process_id: "p-stuck", message: "disk full",
    }));
});

test("a store that throws never makes started, settled or the sweeps throw", async () => {
    const sink = logSink();
    const failing = {
        add() { throw new Error("database locked"); },
        remove() { throw new Error("database locked"); },
        ofExecutor() { throw new Error("database locked"); },
        all() { throw new Error("database locked"); },
    } as unknown as RunningCommandStore;
    const tracker = new RunningCommandTracker(failing, sink.log);

    expect(() => tracker.started(recordFor("p-one", "host-one"))).not.toThrow();
    expect(() => tracker.settled("host-one", "p-one")).not.toThrow();
    expect(await tracker.stopLost("host-one")).toBe(0);
    expect(await tracker.stopAbandoned(LIVE_HOST)).toBe(0);
    expect(sink.entries).toContainEqual(expect.objectContaining({
        type: "running_command_record_failed", process_id: "p-one", message: "database locked",
    }));
});

test("win32 does nothing", async () => {
    const { inbox } = scratchInbox();
    const sink = logSink();
    const tracker = new RunningCommandTracker(inbox.runningCommands, sink.log, "win32");
    tracker.started(recordFor("p-one", "host-one"));
    expect(inbox.runningCommands.ofExecutor("host-one", "", 10)).toEqual([]);
    expect(await tracker.stopLost("host-one")).toBe(0);
    expect(await tracker.stopAbandoned(LIVE_HOST)).toBe(0);
    expect(sink.entries).toEqual([]);
});
