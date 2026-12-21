import { hostErrorFields, type HostLog } from "../host-log.ts";
import type { RunningCommandTracker } from "../running-commands.ts";

const REPORT_TIMEOUT_MS = 30_000;

export interface CommandStartReport {
    readonly processId: string;
    readonly sessionId: string;
    readonly pid: number;
    readonly startedAt: string;
}

export interface ReportPeer {
    requestReconnecting<T>(method: string, args: readonly unknown[], signal: AbortSignal): Promise<T>;
}

/** The host's side of a worker's report. Returns false when the method is not one. */
export function receiveCommandReport(
    method: string,
    report: unknown,
    executorId: string | undefined,
    commands: Pick<RunningCommandTracker, "started" | "settled"> | undefined,
): boolean {
    if (method !== "process.commandStarted" && method !== "process.commandSettled") return false;
    if (executorId === undefined || commands === undefined) {
        throw new Error("Running commands are not recorded for this worker");
    }
    if (method === "process.commandStarted" && isCommandStartReport(report)) {
        const { processId, sessionId, pid, startedAt } = report;
        commands.started({ processId, executorId, sessionId, pid, startedAt });
    } else if (method === "process.commandSettled" && typeof report === "string") {
        commands.settled(executorId, report);
    } else {
        throw new Error("Invalid running command report");
    }
    return true;
}

function isCommandStartReport(value: unknown): value is CommandStartReport {
    if (typeof value !== "object" || value === null) return false;
    const report = value as Partial<CommandStartReport>;
    return typeof report.processId === "string" && typeof report.sessionId === "string"
        && Number.isSafeInteger(report.pid) && typeof report.startedAt === "string";
}

export class RunningCommandReports {
    private readonly pending = new Map<string, Promise<void>>();

    constructor(private readonly peer: ReportPeer, private readonly log: HostLog) {}

    started(report: CommandStartReport): void {
        this.pending.set(report.processId, this.send("process.commandStarted", [report], report.processId));
    }

    settled(processId: string): void {
        const started = this.pending.get(processId) ?? Promise.resolve();
        const done = started.then(() => this.send("process.commandSettled", [processId], processId));
        this.pending.set(processId, done);
        void done.then(() => this.forget(processId, done));
    }

    private forget(processId: string, done: Promise<void>): void {
        if (this.pending.get(processId) === done) this.pending.delete(processId);
    }

    private async send(method: string, args: readonly unknown[], processId: string): Promise<void> {
        try {
            await this.peer.requestReconnecting(method, args, AbortSignal.timeout(REPORT_TIMEOUT_MS));
        } catch (error) {
            this.log({ type: "running_command_report_failed", method, process_id: processId, ...hostErrorFields(error) });
        }
    }
}
