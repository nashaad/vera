import type { ArcAssessResult } from "../../ui/src/protocol/bridge.ts";
import type { ArcAssessTask } from "./arc-assessment/task-protocol.ts";
import type { TaskRunner } from "./tasks/runner.ts";

const ALREADY_RUNNING = "An assessment is already running.";
const NOT_RUNNING = "The host is not running.";

// One assessment at a time; a second request is refused rather than queued behind the first.
export class ArcAssessments {
    private active: AbortController | undefined;

    constructor(private readonly tasks: TaskRunner<ArcAssessTask, ArcAssessResult>) {}

    async assess(socketPath: string | undefined, noteIds: readonly string[]): Promise<ArcAssessResult> {
        if (this.active !== undefined) return { ok: false, message: ALREADY_RUNNING };
        if (socketPath === undefined) return { ok: false, message: NOT_RUNNING };
        const controller = new AbortController();
        this.active = controller;
        try {
            return await this.tasks.run({ kind: "assess", socketPath, noteIds: [...noteIds] }, { signal: controller.signal });
        } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : "The assessment failed." };
        } finally {
            if (this.active === controller) this.active = undefined;
        }
    }

    cancel(): void {
        this.active?.abort();
    }
}
