import type { ArcTaskSummary, TodoStatus } from "../../../../../../packages/arc/src/types.ts";
import { ARC_TASK_LIST_MAX_ITEMS } from "../../../state/frameBudget.ts";

export function visibleTodoRows(rows: readonly ArcTaskSummary[], status: TodoStatus, place: string): ArcTaskSummary[] {
    return rows.filter((row) => row.status === status && (!place || row.place === place)).slice(0, ARC_TASK_LIST_MAX_ITEMS);
}
