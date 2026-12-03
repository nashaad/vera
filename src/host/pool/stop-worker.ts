import { defaultKill, forceStopHostProcess } from "../force-stop.ts";
import { processIsAlive } from "../process-identity.ts";
import { assertRecordedWorkersStopped, assertWindowsWorkerStopped, readRecordedWorkers, recordedWorkerState } from "./worker-records.ts";
import { windowsPipeOccupied } from "../windows-pipe.ts";
import type { WorkerStopIdentity } from "./worker-records.ts";

export type { WorkerStopIdentity } from "./worker-records.ts";

export const WORKER_SIGTERM_GRACE_MS = 400;
export const WORKER_SIGKILL_GRACE_MS = 1_000;

export async function stopRecordedWorkers(
    home: string,
    onStopped?: (pid: number) => void,
    kill?: (pid: number, signal: NodeJS.Signals) => void,
    platform: NodeJS.Platform = process.platform,
    pipeOccupied: (path: string) => Promise<boolean> = windowsPipeOccupied,
): Promise<readonly number[]> {
    const records = await readRecordedWorkers(home, platform);
    const outcomes = await Promise.allSettled(records.map(async (record) => {
        if (platform === "win32") {
            await assertWindowsWorkerStopped(record, pipeOccupied);
            return { pid: record.pid, stopped: false };
        }
        const stopped = await stopVerifiedWorker(record, kill);
        if (stopped) onStopped?.(record.pid);
        return { pid: record.pid, stopped };
    }));
    const failure = outcomes.find((outcome) => outcome.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    await assertRecordedWorkersStopped(home, platform, pipeOccupied);
    return outcomes.flatMap((outcome) => outcome.status === "fulfilled" && outcome.value.stopped ? [outcome.value.pid] : []);
}

export async function stopWorkerProcess(record: WorkerStopIdentity): Promise<void> {
    if (process.platform === "win32") throw new Error(`Could not confirm session process PID ${record.pid} stopped.`);
    await stopVerifiedWorker(record);
}

async function stopVerifiedWorker(record: WorkerStopIdentity, kill?: (pid: number, signal: NodeJS.Signals) => void): Promise<boolean> {
    const outcome = await forceStopHostProcess(record, {
        kill,
        sigtermGraceMs: WORKER_SIGTERM_GRACE_MS,
        sigkillGraceMs: WORKER_SIGKILL_GRACE_MS,
        pollIntervalMs: 25,
    });
    // A worker that exits while its start time is read comes back unverified.
    if (outcome.endedBy === "unverified" && processIsAlive(record.pid)) {
        throw new Error(`Could not confirm session process PID ${record.pid} stopped.`);
    }
    if (outcome.endedBy === "survived") {
        throw new Error(`Session process PID ${record.pid} is still running.`);
    }
    return outcome.endedBy === "sigterm" || outcome.endedBy === "sigkill";
}

export function killWorkerProcess(record: WorkerStopIdentity): void {
    if (process.platform === "win32") throw new Error(`Could not confirm session process PID ${record.pid}.`);
    const state = recordedWorkerState(record);
    if (state === "stopped") return;
    if (state !== "match") throw new Error(`Could not confirm session process PID ${record.pid}.`);
    defaultKill(record.pid, "SIGKILL");
}
