import { transferAnnexFile } from "../annex-file-transfer.ts";
import type { TaskReport } from "../tasks/serve.ts";
import type { AnnexFileSaveTask, AnnexFileSaveTaskReply } from "./task-protocol.ts";

export function runAnnexFileSaveTask(task: AnnexFileSaveTask, report: TaskReport): Promise<AnnexFileSaveTaskReply> {
    return transferAnnexFile(task, report);
}
