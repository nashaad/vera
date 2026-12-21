import { transferPageServerFile } from "../page-server-file-transfer.ts";
import type { TaskReport } from "../tasks/serve.ts";
import type { PageServerFileSaveTask, PageServerFileSaveTaskReply } from "./task-protocol.ts";

export function runPageServerFileSaveTask(task: PageServerFileSaveTask, report: TaskReport): Promise<PageServerFileSaveTaskReply> {
    return transferPageServerFile(task, report);
}
