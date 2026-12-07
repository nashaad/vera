import type { SQLQueryBindings } from "bun:sqlite";
import { ArcStoreError } from "./errors.ts";
import { requireKey } from "./ids.ts";
import type { Context } from "./internal.ts";
import { paging } from "./paging.ts";
import { requireProject } from "./projects.ts";
import { fromSummaryRow, PROJECT_JOIN, SUMMARY_COLUMNS, type TaskSummaryRow } from "./tasks.ts";
import type { ArcTaskSummary, Page, ProjectRef, QueueDirection, QueueListOptions, QueuePlacement } from "./types.ts";

interface QueueRow {
    task_id: number;
    project_id: number;
    position: number;
}

function taskKey(context: Context, ref: string): number {
    const key = requireKey(context, ref);
    const row = context.db.query<{ kind: string }, [number]>("SELECT kind FROM tasks WHERE id = ?").get(key);
    if (row?.kind !== "task") throw new ArcStoreError("invalid_request", "Only tasks can be queued");
    return key;
}

export function isQueued(context: Context, ref: string): boolean {
    const key = taskKey(context, ref);
    return context.db.query("SELECT 1 FROM task_queue WHERE task_id = ?").get(key) !== null;
}

export function enqueueTask(context: Context, ref: string): void {
    context.db.transaction(() => {
        const key = taskKey(context, ref);
        if (context.db.query("SELECT 1 FROM task_queue WHERE task_id = ?").get(key)) return;
        const last = context.db.query<{ position: number }, []>("SELECT position FROM task_queue ORDER BY position DESC LIMIT 1").get();
        const position = (last?.position ?? 0) + 1;
        if (!Number.isSafeInteger(position)) throw new ArcStoreError("conflict", "Queue order is exhausted");
        context.db.query("INSERT INTO task_queue (task_id, project_id, position) SELECT id, project_id, ? FROM tasks WHERE id = ?")
            .run(position, key);
    }).immediate();
}

export function dequeueTask(context: Context, ref: string): void {
    context.db.transaction(() => {
        context.db.query("DELETE FROM task_queue WHERE task_id = ?").run(taskKey(context, ref));
    }).immediate();
}

export function moveQueuedTask(context: Context, ref: string, direction: QueueDirection, project?: ProjectRef): void {
    if (direction !== "up" && direction !== "down") throw new ArcStoreError("invalid_request", "Invalid queue direction");
    context.db.transaction(() => {
        const key = taskKey(context, ref);
        const projectKey = project === undefined ? undefined : requireProject(context, project).key;
        const row = context.db.query<QueueRow, [number]>("SELECT task_id, project_id, position FROM task_queue WHERE task_id = ?").get(key);
        if (!row) throw new ArcStoreError("not_found", "Task is not in the queue");
        if (projectKey !== undefined && row.project_id !== projectKey) throw new ArcStoreError("invalid_request", "Task is not in the selected project");
        const operator = direction === "up" ? "<" : ">";
        const order = direction === "up" ? "DESC" : "ASC";
        const args: SQLQueryBindings[] = projectKey === undefined ? [row.position] : [projectKey, row.position];
        const where = projectKey === undefined ? "position" : "project_id = ? AND position";
        const neighbor = context.db.query<QueueRow, SQLQueryBindings[]>(
            `SELECT task_id, project_id, position FROM task_queue WHERE ${where} ${operator} ? ORDER BY position ${order} LIMIT 1`,
        ).get(...args);
        if (!neighbor) return;
        const last = context.db.query<{ position: number }, []>("SELECT position FROM task_queue ORDER BY position DESC LIMIT 1").get();
        const temporary = (last?.position ?? 0) + 1;
        if (!Number.isSafeInteger(temporary)) throw new ArcStoreError("conflict", "Queue order is exhausted");
        const update = context.db.query("UPDATE task_queue SET position = ? WHERE task_id = ?");
        update.run(temporary, key);
        update.run(row.position, neighbor.task_id);
        update.run(neighbor.position, key);
    }).immediate();
}

const QUEUE_MOVE_LIMIT = 25;

function queuedRow(context: Context, key: number, projectKey: number | undefined, target = false): QueueRow {
    const row = context.db.query<QueueRow, [number]>("SELECT task_id, project_id, position FROM task_queue WHERE task_id = ?").get(key);
    const label = target ? "Target task is not in the queue" : "Task is not in the queue";
    if (!row) throw new ArcStoreError("not_found", label);
    if (projectKey !== undefined && row.project_id !== projectKey) {
        throw new ArcStoreError("invalid_request", target ? "Target task is not in the selected project" : "Task is not in the selected project");
    }
    return row;
}

interface QueueRotation {
    // Rows between the moved task and its destination, in ascending position order.
    rows: QueueRow[];
    // Each row takes the next-higher position, and the moved task takes the lowest.
    upward: boolean;
    // The position the moved task takes; every row in the rotation held a position before it.
    destination: number;
}

export function moveQueuedTaskTo(context: Context, ref: string, targetRef: string, placement: QueuePlacement, project?: ProjectRef): void {
    if (placement !== "before" && placement !== "after") throw new ArcStoreError("invalid_request", "Invalid queue placement");
    context.db.transaction(() => {
        const key = taskKey(context, ref);
        const targetKey = taskKey(context, targetRef);
        if (key === targetKey) throw new ArcStoreError("invalid_request", "A task cannot be placed relative to itself");
        const projectKey = project === undefined ? undefined : requireProject(context, project).key;
        const row = queuedRow(context, key, projectKey);
        const target = queuedRow(context, targetKey, projectKey, true);
        const scope = projectKey === undefined ? "" : "project_id = ? AND ";
        const scopeArgs: SQLQueryBindings[] = projectKey === undefined ? [] : [projectKey];
        const nearest = (operator: "<" | ">", order: "ASC" | "DESC", position: number): QueueRow | undefined =>
            context.db.query<QueueRow, SQLQueryBindings[]>(
                `SELECT task_id, project_id, position FROM task_queue WHERE ${scope}position ${operator} ? ORDER BY position ${order} LIMIT 1`,
            ).get(...scopeArgs, position) ?? undefined;
        let rotation: QueueRotation;
        if (placement === "before" && row.position > target.position) {
            rotation = { rows: [], upward: true, destination: target.position };
        } else if (placement === "before") {
            const previous = nearest("<", "DESC", target.position);
            if (!previous || previous.position === row.position) return;
            rotation = { rows: [], upward: false, destination: previous.position };
        } else if (row.position < target.position) {
            rotation = { rows: [], upward: false, destination: target.position };
        } else {
            const next = nearest(">", "ASC", target.position);
            if (!next || next.position === row.position) return;
            rotation = { rows: [], upward: true, destination: next.position };
        }
        const lower = rotation.upward ? rotation.destination : row.position;
        const upper = rotation.upward ? row.position : rotation.destination;
        const range = rotation.upward ? "position >= ? AND position < ?" : "position > ? AND position <= ?";
        rotation.rows = context.db.query<QueueRow, SQLQueryBindings[]>(
            `SELECT task_id, project_id, position FROM task_queue WHERE ${scope}${range} ORDER BY position LIMIT ${QUEUE_MOVE_LIMIT}`,
        ).all(...scopeArgs, lower, upper);
        if (rotation.rows.length >= QUEUE_MOVE_LIMIT) {
            throw new ArcStoreError("invalid_request", `A queue move touches at most ${QUEUE_MOVE_LIMIT} tasks`);
        }
        const last = context.db.query<{ position: number }, []>("SELECT position FROM task_queue ORDER BY position DESC LIMIT 1").get();
        const temporary = (last?.position ?? 0) + 1;
        if (!Number.isSafeInteger(temporary)) throw new ArcStoreError("conflict", "Queue order is exhausted");
        const update = context.db.query("UPDATE task_queue SET position = ? WHERE task_id = ?");
        update.run(temporary, key);
        if (rotation.upward) {
            for (let index = rotation.rows.length - 1; index >= 0; index--) {
                const next = index === rotation.rows.length - 1 ? row.position : rotation.rows[index + 1]!.position;
                update.run(next, rotation.rows[index]!.task_id);
            }
            update.run(rotation.destination, key);
        } else {
            for (let index = 0; index < rotation.rows.length; index++) {
                const previous = index === 0 ? row.position : rotation.rows[index - 1]!.position;
                update.run(previous, rotation.rows[index]!.task_id);
            }
            update.run(rotation.destination, key);
        }
    }).immediate();
}

export function listQueue(context: Context, options: QueueListOptions = {}): Page<ArcTaskSummary> {
    const limit = paging({ limit: options.limit }, {}).limit;
    const project = options.project === undefined ? undefined : requireProject(context, options.project).key;
    const scope = `queue:${context.account}:${context.place}:${project ?? "all"}`;
    let position = 0;
    if (options.cursor != null) {
        try {
            if (typeof options.cursor !== "string" || options.cursor.length > 2048) throw new Error();
            const cursor = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")) as { scope: string; position: number };
            if (!cursor || cursor.scope !== scope || !Number.isSafeInteger(cursor.position) || cursor.position < 1) throw new Error();
            position = cursor.position;
        } catch {
            throw new ArcStoreError("invalid_request", "Invalid page cursor");
        }
    }
    return context.db.transaction(() => {
        const args: SQLQueryBindings[] = project === undefined ? [position, limit + 1] : [project, position, limit + 1];
        const where = project === undefined ? "position > ?" : "project_id = ? AND position > ?";
        const rows = context.db.query<QueueRow, SQLQueryBindings[]>(
            `SELECT task_id, project_id, position FROM task_queue WHERE ${where} ORDER BY position LIMIT ?`,
        ).all(...args);
        const page = rows.slice(0, limit);
        if (page.length === 0) return { items: [], nextCursor: null };
        const summaries = context.db.query<TaskSummaryRow, [string]>(
            `SELECT ${SUMMARY_COLUMNS} FROM tasks${PROJECT_JOIN} WHERE id IN (SELECT value FROM json_each(?))`,
        ).all(JSON.stringify(page.map(row => row.task_id)));
        const byId = new Map(summaries.map(row => [row.id, fromSummaryRow(context, row)]));
        const last = page[page.length - 1]!;
        return {
            items: page.map(row => byId.get(row.task_id)!),
            nextCursor: rows.length > limit ? Buffer.from(JSON.stringify({ scope, position: last.position })).toString("base64url") : null,
        };
    })();
}
