import { expect, test } from "bun:test";

import type { HostLogEntry } from "../../src/host/host-log.ts";
import { receiveCommandReport, RunningCommandReports, type ReportPeer } from "../../src/host/pool/running-command-reports.ts";

interface Call {
    readonly method: string;
    readonly args: readonly unknown[];
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
}

function fakePeer(): { peer: ReportPeer; calls: Call[] } {
    const calls: Call[] = [];
    const peer: ReportPeer = {
        requestReconnecting(method, args) {
            return new Promise<never>((resolve, reject) => {
                calls.push({ method, args, resolve: () => resolve(undefined as never), reject });
            });
        },
    };
    return { peer, calls };
}

function report(processId: string) {
    return { processId, sessionId: "session-one", pid: 4321, startedAt: "2026-12-20T10:00:00.000Z" };
}

function pendingOf(reports: RunningCommandReports): number {
    return (reports as unknown as { pending: Map<string, unknown> }).pending.size;
}

test("a settled report waits for a slow started report", async () => {
    const { peer, calls } = fakePeer();
    const reports = new RunningCommandReports(peer, () => {});
    reports.started(report("p-slow"));
    reports.settled("p-slow");
    await Bun.sleep(5);
    expect(calls.map((call) => call.method)).toEqual(["process.commandStarted"]);

    calls[0]!.resolve();
    await Bun.sleep(5);
    expect(calls.map((call) => call.method)).toEqual(["process.commandStarted", "process.commandSettled"]);
    expect(calls[1]!.args).toEqual(["p-slow"]);
    calls[1]!.resolve();
    await Bun.sleep(5);
    expect(pendingOf(reports)).toBe(0);
});

test("a settled report is still sent when the started report fails, and the failure is logged", async () => {
    const { peer, calls } = fakePeer();
    const entries: HostLogEntry[] = [];
    const reports = new RunningCommandReports(peer, (entry) => entries.push(entry));
    reports.started(report("p-failed"));
    reports.settled("p-failed");

    calls[0]!.reject(new Error("worker link closed"));
    await Bun.sleep(5);
    expect(calls.map((call) => call.method)).toEqual(["process.commandStarted", "process.commandSettled"]);
    expect(entries).toContainEqual(expect.objectContaining({
        type: "running_command_report_failed", method: "process.commandStarted",
        process_id: "p-failed", message: "worker link closed",
    }));

    calls[1]!.resolve();
    await Bun.sleep(5);
    expect(pendingOf(reports)).toBe(0);
});

test("a failed settled report is logged and leaves nothing pending", async () => {
    const { peer, calls } = fakePeer();
    const entries: HostLogEntry[] = [];
    const reports = new RunningCommandReports(peer, (entry) => entries.push(entry));
    reports.started(report("p-last"));
    reports.settled("p-last");
    calls[0]!.resolve();
    await Bun.sleep(5);
    calls[1]!.reject(new Error("refused"));
    await Bun.sleep(5);
    expect(entries).toContainEqual(expect.objectContaining({
        type: "running_command_report_failed", method: "process.commandSettled", process_id: "p-last",
    }));
    expect(pendingOf(reports)).toBe(0);
});

interface StartedCall {
    readonly processId: string;
    readonly executorId: string;
    readonly sessionId: string;
    readonly pid: number;
    readonly startedAt: string;
}

function fakeTracker(): { tracker: { started(c: StartedCall): void; settled(e: string, p: string): void }; started: StartedCall[]; settled: Array<[string, string]> } {
    const started: StartedCall[] = [];
    const settled: Array<[string, string]> = [];
    return {
        tracker: {
            started(command) { started.push(command); },
            settled(executorId, processId) { settled.push([executorId, processId]); },
        },
        started,
        settled,
    };
}

const EXECUTOR = "worker:w0:4321:2026-12-20T10:00:00.000Z";

test("receiveCommandReport ignores methods it does not own", () => {
    const { tracker, started, settled } = fakeTracker();
    expect(receiveCommandReport("process.observationStart", report("p-other"), EXECUTOR, tracker)).toBe(false);
    expect(receiveCommandReport("process.observationSettled", "p-other", undefined, undefined)).toBe(false);
    expect(started).toEqual([]);
    expect(settled).toEqual([]);
});

test("receiveCommandReport passes a valid start to the tracker with the executor", () => {
    const { tracker, started } = fakeTracker();
    expect(receiveCommandReport("process.commandStarted", report("p-start"), EXECUTOR, tracker)).toBe(true);
    expect(started).toEqual([{ ...report("p-start"), executorId: EXECUTOR }]);
});

test("receiveCommandReport passes a valid settle to the tracker with the executor", () => {
    const { tracker, settled } = fakeTracker();
    expect(receiveCommandReport("process.commandSettled", "p-done", EXECUTOR, tracker)).toBe(true);
    expect(settled).toEqual([[EXECUTOR, "p-done"]]);
});

test("receiveCommandReport rejects malformed start and settle reports", () => {
    const { tracker } = fakeTracker();
    const missingPid = { processId: "p-bad", sessionId: "session-one", startedAt: "2026-12-20T10:00:00.000Z" };
    expect(() => receiveCommandReport("process.commandStarted", missingPid, EXECUTOR, tracker))
        .toThrow("Invalid running command report");
    expect(() => receiveCommandReport("process.commandStarted", { ...report("p-bad"), pid: 1.5 }, EXECUTOR, tracker))
        .toThrow("Invalid running command report");
    expect(() => receiveCommandReport("process.commandSettled", { processId: "p-bad" }, EXECUTOR, tracker))
        .toThrow("Invalid running command report");
});

test("receiveCommandReport refuses reports without an executor or a tracker", () => {
    const { tracker } = fakeTracker();
    expect(() => receiveCommandReport("process.commandStarted", report("p-lost"), undefined, tracker))
        .toThrow("Running commands are not recorded for this worker");
    expect(() => receiveCommandReport("process.commandSettled", "p-lost", EXECUTOR, undefined))
        .toThrow("Running commands are not recorded for this worker");
});
