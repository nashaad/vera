import type { SQLQueryBindings } from "bun:sqlite";
import { writeAuthor } from "./author.ts";
import { appendEvent } from "./events.ts";
import { ArcStoreError } from "./errors.ts";
import type { Context } from "./internal.ts";
import { fullId, requireKey } from "./ids.ts";
import { cursorClause, nextCursor, orderClause, paging } from "./paging.ts";
import { PROJECT_JOIN, SUMMARY_COLUMNS, fromSummaryRow, type TaskSummaryRow } from "./tasks.ts";
import type { ArcTaskSummary, Page, PageOptions, TaskListOrder, WriteOptions } from "./types.ts";

function dependencyId(context: Context, key: number): string {
    const row = context.db.query<{ number: number }, [number]>("SELECT number FROM tasks WHERE id = ?").get(key)!;
    return fullId(context, row.number);
}

export function addDependency(context: Context, ref: string, dependencyRef: string, options: WriteOptions = {}): void {
    const author = writeAuthor(options.author);
    context.db.transaction(() => {
        const task = requireKey(context, ref);
        const dependency = requireKey(context, dependencyRef, "Dependency task");
        if (task === dependency) throw new ArcStoreError("conflict", "A task cannot depend on itself");
        const cycle = context.db.query<{ found: number }, [number, number]>(
            `WITH RECURSIVE reachable(id) AS (
                SELECT dependency_id FROM task_dependencies WHERE task_id = ?
                UNION
                SELECT d.dependency_id FROM task_dependencies d JOIN reachable r ON d.task_id = r.id
            ) SELECT 1 AS found FROM reachable WHERE id = ? LIMIT 1`,
        ).get(dependency, task);
        if (cycle) throw new ArcStoreError("conflict", "Dependency cycle");
        const result = context.db.query(
            "INSERT INTO task_dependencies (task_id, dependency_id, created_at) VALUES (?, ?, ?) ON CONFLICT (task_id, dependency_id) DO NOTHING",
        ).run(task, dependency, new Date().toISOString());
        if (result.changes > 0) appendEvent(context, "dep_add", task, author, dependencyId(context, dependency));
    }).immediate();
}

export function removeDependency(context: Context, ref: string, dependencyRef: string, options: WriteOptions = {}): void {
    const author = writeAuthor(options.author);
    context.db.transaction(() => {
        const task = requireKey(context, ref);
        const dependency = requireKey(context, dependencyRef, "Dependency task");
        const result = context.db.query("DELETE FROM task_dependencies WHERE task_id = ? AND dependency_id = ?").run(task, dependency);
        if (result.changes > 0) appendEvent(context, "dep_drop", task, author, dependencyId(context, dependency));
    }).immediate();
}

function list(context: Context, ref: string, options: PageOptions<TaskListOrder>, direction: "dependencies" | "dependents"): Page<ArcTaskSummary> {
    const key = requireKey(context, ref);
    if (options.includeArchived !== undefined && typeof options.includeArchived !== "boolean") throw new ArcStoreError("invalid_request", "Invalid archive filter");
    const includeArchived = options.includeArchived ?? true;
    const page = paging(options, { direction, key, includeArchived });
    const args: SQLQueryBindings[] = [context.place, key];
    const selected = direction === "dependencies" ? "dependency_id" : "task_id";
    const matched = direction === "dependencies" ? "task_id" : "dependency_id";
    let where = ` WHERE place = ? AND id IN (SELECT ${selected} FROM task_dependencies WHERE ${matched} = ?)`;
    if (!includeArchived) where += " AND archived_at IS NULL";
    where += cursorClause(page, "id", args);
    args.push(page.limit + 1);
    const rows = context.db.query<TaskSummaryRow, SQLQueryBindings[]>(
        `SELECT ${SUMMARY_COLUMNS} FROM tasks${PROJECT_JOIN}${where} ORDER BY ${orderClause(page, "id")} LIMIT ?`,
    ).all(...args);
    const more = rows.length > page.limit;
    const last = rows[Math.min(rows.length, page.limit) - 1];
    return {
        items: rows.slice(0, page.limit).map(row => fromSummaryRow(context, row)),
        nextCursor: more && last ? nextCursor(page, page.field === "updated_at" ? last.updated_at : page.field === "due_at" ? last.due_at : last.created_at,
            last.id, undefined, last.priority || 6) : null,
    };
}

export function listDependencies(context: Context, ref: string, options: PageOptions<TaskListOrder> = {}): Page<ArcTaskSummary> {
    return list(context, ref, options, "dependencies");
}

export function listDependents(context: Context, ref: string, options: PageOptions<TaskListOrder> = {}): Page<ArcTaskSummary> {
    return list(context, ref, options, "dependents");
}
