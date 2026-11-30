import { join } from "node:path";

import { selectedVeraHome } from "../../../../src/profile-paths.ts";
import { ExtensionLogs, extensionLogsDir } from "../extension-logs.ts";

export const TASK_LOG_ID = "tasks";

export function createTaskDiagnosticStore(home: string): ExtensionLogs {
    return new ExtensionLogs(join(extensionLogsDir(home), "tasks"));
}

let store: ExtensionLogs | undefined;
let closed = false;

export function writeTaskDiagnostic(message: string): void {
    try {
        if (closed) return;
        store ??= createTaskDiagnosticStore(selectedVeraHome());
        store.append(TASK_LOG_ID, "error", message);
    } catch {}
}

export async function closeTaskDiagnostics(): Promise<void> {
    closed = true;
    await store?.close();
}
