import { runAssessment } from "../../../../packages/arc/src/index.ts";
import { createArcHostClient } from "../../../../src/host/arc-client.ts";
import { readNote, readNotes } from "../../../../src/page-server/read-note.ts";
import type { ArcAssessResult } from "../../../ui/src/protocol/bridge.ts";
import type { TaskReport } from "../tasks/serve.ts";
import type { ArcAssessTask } from "./task-protocol.ts";

const CANCELLED = "Assessment cancelled.";
const FAILED = "The assessment failed.";

// The saved report is written by runAssessment itself; the reply carries only the outcome.
export async function runArcAssessTask(task: ArcAssessTask, report: TaskReport): Promise<ArcAssessResult> {
    const controller = new AbortController();
    report.onCancel(() => controller.abort());
    try {
        const notes = await readNotes(task.noteIds, (id) => {
            controller.signal.throwIfAborted();
            return readNote(task.socketPath, id);
        });
        const client = createArcHostClient(task.socketPath, { signal: controller.signal });
        await runAssessment(client, notes, new Date());
        return { ok: true };
    } catch (error) {
        if (controller.signal.aborted) return { ok: false, message: CANCELLED };
        return { ok: false, message: error instanceof Error ? error.message : FAILED };
    }
}
