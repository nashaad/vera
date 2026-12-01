import { ArcStoreError } from "./errors.ts";
import { appendEvent } from "./events.ts";
import { fullId } from "./ids.ts";
import { skipImport } from "./import-counts.ts";
import type { Context } from "./internal.ts";
import type { ImportResult } from "./types.ts";

export function ensureImportedCreate(context: Context, taskId: number, body: string, result: ImportResult): void {
    const task = context.db.query<{ number: number }, [number]>("SELECT number FROM tasks WHERE id = ?").get(taskId);
    if (!task) throw new ArcStoreError("not_found", `Imported task not found for create event: ${taskId}`);
    const ref = fullId(context, task.number);
    if (context.db.query("SELECT 1 FROM events WHERE task_ref = ? AND kind = 'create' LIMIT 1").get(ref)) {
        skipImport(result.events, "already_present");
        return;
    }
    appendEvent(context, "create", taskId, { kind: "import", sessionId: null }, body);
    result.events.imported++;
}
