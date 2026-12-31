import type { ArcTaskSummary, Page, TaskGroupBy, TaskGroupCount, TaskGroupPage, TaskListOptions } from "../../../../../packages/arc/src/types.ts";
import { ArcSourceError } from "./arc-source-operations.ts";
import type { ArcGroupBy } from "./types.ts";

export interface TaskCollectionOptions extends Omit<TaskListOptions, "order"> {
    order?: NonNullable<TaskListOptions["order"]> | "title";
}

type List = (options: TaskListOptions) => Promise<Page<ArcTaskSummary>>;
const prefix = "desktop/";
const sqlLower = (value: string) => value.replace(/[A-Z]/g, letter => letter.toLowerCase());

// A cleared priority or place stays behind as an undefined value, which the host rejects.
function hostCriteria({ priority, place, ...rest }: TaskListOptions): TaskListOptions {
    return { ...rest, ...(priority !== undefined && { priority }), ...(place !== undefined && { place }) };
}

// A host without the priority and place criteria rejects any request that carries them.
function rejectsCriteria(error: unknown, { priority, place }: TaskListOptions) {
    return (priority !== undefined || place !== undefined)
        && error instanceof ArcSourceError && error.code === "invalid_request" && error.message === "Invalid request";
}

// Every match, for what the host cannot order or group. The criteria are checked here too for a host that lacks them.
async function* matching(fetch: List, options: TaskCollectionOptions, signal: AbortSignal) {
    const { place, priority, cursor: _cursor, order: _order, ...query } = options;
    let criteria = hostCriteria({ ...query, priority, place });
    let cursor: string | null = null;
    for (;;) {
        signal.throwIfAborted();
        let page: Page<ArcTaskSummary>;
        try {
            page = await fetch({ ...criteria, cursor, limit: 100, order: "oldest" });
        } catch (error) {
            if (!rejectsCriteria(error, criteria)) throw error;
            criteria = query;
            continue;
        }
        for (const item of page.items) {
            if ((place === undefined || item.place === place) && (priority === undefined || item.priority === priority)) yield item;
        }
        cursor = page.nextCursor;
        if (!cursor) return;
    }
}

interface Position {
    rank: number;
    value: string;
    number: number;
}

function position(task: ArcTaskSummary, order: TaskCollectionOptions["order"]): Position {
    const rank = order === "priority" ? task.priority || 6 : Number(order === "due" && !task.dueAt);
    let value = task.createdAt;
    if (order === "title") value = sqlLower(task.title);
    else if (order === "due") value = task.dueAt ?? "";
    else if (!order || order === "recently_updated") value = task.updatedAt;
    return { rank, value, number: task.number };
}

function compare(left: Position, right: Position) {
    return left.rank - right.rank || (left.value < right.value ? -1 : left.value > right.value ? 1 : left.number - right.number);
}

export async function taskPage(fetch: List, options: TaskCollectionOptions, signal: AbortSignal) {
    const { cursor, order, limit = 50, ...rest } = options;
    const criteria = hostCriteria(rest);
    if (order !== "title" && !cursor?.startsWith(prefix)) {
        try {
            return await fetch({ ...criteria, ...(order && { order }), cursor, limit });
        } catch (error) {
            if (!rejectsCriteria(error, criteria)) throw error;
        }
    }
    const after: Position | undefined = cursor ? JSON.parse(cursor.slice(prefix.length)) : undefined;
    const direction = !order || order === "recently_updated" || order === "newest" ? -1 : 1;
    const rows: { item: ArcTaskSummary; pos: Position }[] = [];
    for await (const item of matching(fetch, options, signal)) {
        const pos = position(item, order);
        if (after && direction * compare(pos, after) <= 0) continue;
        if (rows.length > limit && direction * compare(pos, rows[limit]!.pos) >= 0) continue;
        rows.push({ item, pos });
        rows.sort((a, b) => direction * compare(a.pos, b.pos));
        rows.splice(limit + 1);
    }
    const last = rows[limit - 1];
    return {
        items: rows.slice(0, limit).map(row => row.item),
        nextCursor: rows.length > limit && last ? prefix + JSON.stringify(last.pos) : null,
    };
}

const statuses = ["draft", "needs_breakdown", "ready", "in_progress", "blocked", "review", "done", "failed"];
function groupPosition(group: ArcGroupBy, key: TaskGroupCount["key"]): Position {
    if (group === "status") return {rank: statuses.indexOf(String(key)), value: "", number: 0};
    if (typeof key === "number") return {rank: group === "priority" && !key ? 6 : key, value: "", number: 0};
    return {rank: key === null ? -1 : 0, value: key ?? "", number: 0};
}

export async function taskGroups(
    count: (options: TaskListOptions, group: TaskGroupBy) => Promise<TaskGroupPage>, fetch: List, options: TaskCollectionOptions, group: ArcGroupBy, signal: AbortSignal,
): Promise<TaskGroupPage> {
    const { cursor, limit = 50, order: _order, ...rest } = options;
    const criteria = hostCriteria(rest);
    if (!cursor?.startsWith(prefix)) {
        try {
            if (group === "none") {
                const page = await count({ ...criteria, cursor: null, limit: statuses.length }, "status");
                const total = page.groups.reduce((sum, row) => sum + row.count, 0);
                return { groups: total ? [{ key: "Tasks", count: total }] : [], nextCursor: null };
            }
            if (group !== "priority" && group !== "assignee") return await count({ ...criteria, cursor, limit }, group);
        } catch (error) {
            if (!rejectsCriteria(error, criteria)) throw error;
        }
    }
    const after: Position | undefined = cursor ? JSON.parse(cursor.slice(prefix.length)) : undefined;
    const rows = new Map<TaskGroupCount["key"], TaskGroupCount>();
    const order = (a: TaskGroupCount, b: TaskGroupCount) => compare(groupPosition(group, a.key), groupPosition(group, b.key));
    let more = false;
    for await (const task of matching(fetch, options, signal)) {
        const key = group === "none" ? "Tasks" : task[group];
        if (after && compare(groupPosition(group, key), after) <= 0) continue;
        const row = rows.get(key);
        if (row) row.count++;
        else {
            const label = group === "project" ? task.projectName : group === "epic" ? task.epicName : undefined;
            rows.set(key, { key, count: 1, ...(label !== undefined && { label }) });
            if (rows.size > limit) {
                const largest = [...rows.values()].sort(order).at(-1)!;
                rows.delete(largest.key);
                more = true;
            }
        }
    }
    const groups = [...rows.values()].sort(order);
    const last = groups.at(-1);
    return { groups, nextCursor: more && last ? prefix + JSON.stringify(groupPosition(group, last.key)) : null };
}
