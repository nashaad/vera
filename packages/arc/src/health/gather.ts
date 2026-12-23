import type { ArcTaskDetail, Page, TaskDetailListOptions } from "../types.ts";
import type { HealthFinished, HealthInput, HealthTask } from "./types.ts";

export interface HealthTaskSource {
    listTaskDetails(options: TaskDetailListOptions): Page<ArcTaskDetail> | Promise<Page<ArcTaskDetail>>;
}

const PAGE_LIMIT = 200;
const FINISHED_WINDOW_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

// Runs in the calling process. It pages through the host's read operation and never asks the host to analyse.
export async function gatherHealthInput(source: HealthTaskSource, now: Date): Promise<HealthInput> {
    const windowStart = new Date(now.getTime() - FINISHED_WINDOW_DAYS * DAY_MS).toISOString();
    const open = await readAllPages(source, { state: "open" }, toHealthTask);
    const finished = await readAllPages(source, { state: "finished", since: windowStart }, toHealthFinished);
    // A task that finished between the two reads is in both. It stays open in this report.
    const openIds = new Set(open.map(task => task.id));
    return {
        now: now.toISOString(),
        tasks: open,
        finished: finished.filter(task => !openIds.has(task.id)),
    };
}

// Converts each page as it arrives, so a caller that drops the bodies never holds more than one page of them.
export async function readAllPages<Row>(
    source: HealthTaskSource,
    options: Omit<TaskDetailListOptions, "limit" | "cursor">,
    convert: (task: ArcTaskDetail) => Row,
): Promise<Row[]> {
    const rows: Row[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    for (;;) {
        const page = await source.listTaskDetails({ ...options, limit: PAGE_LIMIT, cursor });
        rows.push(...page.items.map(convert));
        if (page.nextCursor === null) return rows;
        if (seenCursors.has(page.nextCursor)) throw new Error("Arc repeated a task page cursor");
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
    }
}

export function toHealthTask(task: ArcTaskDetail): HealthTask {
    return {
        id: task.shortId,
        title: task.title,
        body: task.body,
        status: task.status,
        priority: task.priority,
        project: task.projectName,
        epic: task.epicName,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        statusChangedAt: task.statusChangedAt,
        queuePosition: task.queuePosition,
        waitsOn: task.waitsOn.map(link => ({ id: link.id, status: link.status, archived: link.archived })),
    };
}

function toHealthFinished(task: ArcTaskDetail): HealthFinished {
    return {
        id: task.shortId,
        title: task.title,
        project: task.projectName,
        epic: task.epicName,
        finishedAt: task.statusChangedAt,
    };
}
