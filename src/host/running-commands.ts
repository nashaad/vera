import { hostErrorFields, type HostLog } from "./host-log.ts";
import { observationExecutorAlive } from "./process-observation-recovery.ts";
import { stopLeftoverCommands } from "./leftover-commands.ts";
import type { RunningCommand, RunningCommandStore } from "../store/running-commands.ts";

const PAGE_SIZE = 100;

type Policy = "stop" | "keep";
type Page = (after: string) => RunningCommand[];

interface SweepTally {
    failed: number;
    cleaned: number;
}

export class RunningCommandTracker {
    constructor(
        private readonly store: RunningCommandStore,
        private readonly log: HostLog,
        private readonly platform: NodeJS.Platform = process.platform,
    ) {}

    started(command: RunningCommand): void {
        if (this.platform === "win32") return;
        try {
            this.store.add(command);
        } catch (error) {
            this.log({
                type: "running_command_record_failed",
                process_id: command.processId,
                session_id: command.sessionId,
                ...hostErrorFields(error),
            });
        }
    }

    settled(executorId: string, processId: string): void {
        if (this.platform === "win32") return;
        try {
            this.store.remove(executorId, processId);
        } catch (error) {
            this.log({ type: "running_command_record_failed", process_id: processId, ...hostErrorFields(error) });
        }
    }

    async stopLost(executorId: string): Promise<number> {
        if (this.platform === "win32") return 0;
        const page: Page = (after) => this.store.ofExecutor(executorId, after, PAGE_SIZE);
        return await this.sweep(page, () => true, "stop");
    }

    async stopAbandoned(localExecutorId: string): Promise<number> {
        if (this.platform === "win32") return 0;
        const alive = new Map<string, boolean>();
        const isAbandoned = (command: RunningCommand): boolean => {
            if (!alive.has(command.executorId)) {
                alive.set(command.executorId, observationExecutorAlive(command.executorId, localExecutorId));
            }
            return alive.get(command.executorId) === false;
        };
        const page: Page = (after) => this.store.all(after, PAGE_SIZE);
        return await this.sweep(page, isAbandoned, "keep");
    }

    private async sweep(page: Page, include: (command: RunningCommand) => boolean, policy: Policy): Promise<number> {
        const tally: SweepTally = { failed: 0, cleaned: 0 };
        try {
            await this.sweepPages(page, include, policy, tally);
        } catch (error) {
            this.log({ type: "leftover_commands_cleanup_aborted", ...hostErrorFields(error) });
        }
        if (tally.cleaned > 0) this.log({ type: "leftover_commands_cleaned", count: tally.cleaned });
        return tally.failed;
    }

    private async sweepPages(
        page: Page,
        include: (command: RunningCommand) => boolean,
        policy: Policy,
        tally: SweepTally,
    ): Promise<void> {
        let after = "";
        let rows = page(after);
        while (rows.length > 0) {
            after = rows[rows.length - 1]!.processId;
            await this.cleanBatch(rows.filter(include), policy, tally);
            rows = page(after);
        }
    }

    private async cleanBatch(commands: RunningCommand[], policy: Policy, tally: SweepTally): Promise<void> {
        if (commands.length === 0) return;
        const result = await stopLeftoverCommands(commands, { groupWithoutLeader: policy });
        for (const command of result.finished) this.removeFinished(command, tally);
        for (const failure of result.failures) {
            tally.failed += 1;
            this.log({
                type: "leftover_command_cleanup_failed",
                process_id: failure.command.processId,
                session_id: failure.command.sessionId,
                pid: failure.command.pid,
                message: failure.reason,
            });
        }
    }

    private removeFinished(command: RunningCommand, tally: SweepTally): void {
        try {
            this.store.remove(command.executorId, command.processId);
            tally.cleaned += 1;
        } catch (error) {
            tally.failed += 1;
            this.log({
                type: "leftover_command_cleanup_failed",
                process_id: command.processId,
                session_id: command.sessionId,
                pid: command.pid,
                ...hostErrorFields(error),
            });
        }
    }
}
