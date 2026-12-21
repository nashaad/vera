import type { SQLQueryBindings } from "bun:sqlite";
import { createHash } from "node:crypto";
import { ArcStoreError } from "./errors.ts";
import type { Context } from "./internal.ts";
import { projectStatuses, taskStatuses } from "./internal.ts";
import { prepareTaskFilter } from "./task-filters.ts";
import type { CursorPageOptions, ProjectGroupBy, ProjectListOptions, ProjectProgress, ProjectRef, ProjectStatus, TaskGroupBy, TaskGroupPage, TaskListOptions, TaskStatus } from "./types.ts";

const TOPIC_CANDIDATE_LIMIT = 51;

interface GroupRow {
    key: string | number | null;
    count: number | null;
    project_ref: number | null;
    parent_ref: number | null;
    label: string | null;
}

interface ProgressRow {
    position: number;
    project: number | null;
    total: number;
    done: number;
}

interface GroupCursor {
    signature: string;
    key: string | number | null;
    snapshot?: string;
}

interface GroupSpec {
    column: string;
    order(column: string): string;
    validKey(key: unknown): boolean;
}

function statusOrder(column: string): string {
    return `CASE ${column} ${taskStatuses.map((status, index) => `WHEN '${status}' THEN ${index}`).join(" ")} END`;
}

const groupSpecs: Record<TaskGroupBy, GroupSpec> = {
    status: {
        column: "status",
        order: statusOrder,
        validKey: key => typeof key === "string" && taskStatuses.includes(key as TaskStatus),
    },
    project: {
        column: "project_id",
        order: column => column,
        validKey: key => key === null || (typeof key === "number" && Number.isSafeInteger(key) && key > 0),
    },
    epic: {
        column: "COALESCE(tasks.epic_id, (SELECT parent.epic_id FROM tasks parent WHERE parent.id = tasks.parent_id))",
        order: column => column,
        validKey: key => key === null || (typeof key === "number" && Number.isSafeInteger(key) && key > 0),
    },
    place: {
        column: "place",
        order: column => column,
        validKey: key => typeof key === "string" && key.length > 0,
    },
    priority: {
        column: "priority",
        order: priorityOrder,
        validKey: key => typeof key === "number" && Number.isInteger(key) && key >= 0 && key <= 5,
    },
};

function priorityOrder(column: string): string {
    return `CASE WHEN ${column} = 0 THEN 6 ELSE ${column} END`;
}

function priorityRank(key: number): number {
    return key === 0 ? 6 : key;
}

function groupCursor(options: CursorPageOptions, group: GroupSpec, signature: string): GroupCursor | null {
    if (options.cursor == null) return null;
    if (typeof options.cursor !== "string" || options.cursor.length > 2048) throw new ArcStoreError("invalid_request", "Invalid page cursor");
    try {
        const cursor = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")) as GroupCursor;
        if (!cursor || cursor.signature !== signature || !group.validKey(cursor.key)
            || (cursor.snapshot !== undefined && typeof cursor.snapshot !== "string")) throw new ArcStoreError("invalid_request", "Invalid page cursor");
        return cursor;
    } catch {
        throw new ArcStoreError("invalid_request", "Invalid page cursor");
    }
}

export function countTasks(context: Context, options: TaskListOptions, groupBy: TaskGroupBy): TaskGroupPage {
    if (!Object.hasOwn(groupSpecs, groupBy)) throw new ArcStoreError("invalid_request", "Invalid task grouping");
    if (groupBy === "priority" && options.kind !== undefined && options.kind !== "task") throw new ArcStoreError("invalid_request", "Invalid task grouping");
    const group = groupSpecs[groupBy];
    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1) throw new ArcStoreError("invalid_request", "Invalid page limit");
    const pageSize = Math.min(limit, 200);
    const filter = prepareTaskFilter(context, options, true);
    const signature = createHash("sha256").update(JSON.stringify({
        account: context.account, place: context.place, groupBy, filter: filter.signature,
    })).digest("hex");
    const cursor = groupCursor(options, group, signature);
    const query = filter.query(cursor?.snapshot, cursor !== null);
    let grouping = group.column;
    if (options.topic !== undefined && options.kind !== undefined && (groupBy === "status" || groupBy === "project")) {
        const candidates = context.db.query(`SELECT id FROM tasks WHERE place = ? AND kind = ?
            AND topic = ? COLLATE NOCASE LIMIT ?`)
            .all(context.place, options.kind, options.topic, TOPIC_CANDIDATE_LIMIT);
        if (candidates.length < TOPIC_CANDIDATE_LIMIT) grouping = `+${group.column}`;
    }
    const project = filter.projectRef;
    const parent = filter.parentRef;
    const refs = `SELECT ${project ? `(${project.sql})` : "NULL"} AS project_ref,
        ${parent ? `(${parent.sql})` : "NULL"} AS parent_ref`;
    const args: SQLQueryBindings[] = [...(project?.args ?? []), ...(parent?.args ?? []), ...query.args];
    let keyset = "";
    if (cursor) {
        if ((groupBy === "project" || groupBy === "epic") && cursor.key === null) keyset = ` AND ${group.column} IS NOT NULL`;
        else if (groupBy === "status") {
            keyset = ` AND ${group.order(group.column)} > ?`;
            args.push(taskStatuses.indexOf(cursor.key as TaskStatus));
        } else if (groupBy === "priority") {
            keyset = ` AND ${group.order(group.column)} > ?`;
            args.push(priorityRank(cursor.key as number));
        } else {
            keyset = ` AND ${group.column} > ?`;
            args.push(cursor.key);
        }
    }
    args.push(pageSize + 1);
    if (groupBy === "project" || groupBy === "epic") args.push(context.place);
    const order = group.order(group.column);
    const outputOrder = group.order("grouped.key");
    const rows = context.db.query<GroupRow, SQLQueryBindings[]>(
        `WITH refs AS (${refs}), grouped AS (
            SELECT ${group.column} AS key, COUNT(*) AS count FROM tasks CROSS JOIN refs${query.where}${keyset}
            GROUP BY ${grouping} ORDER BY ${order} LIMIT ?
        ) SELECT grouped.key, grouped.count, refs.project_ref, refs.parent_ref,
            ${groupBy === "project" ? "projects.name" : groupBy === "epic" ? "epics.name" : "NULL"} AS label
          FROM refs LEFT JOIN grouped ON 1 = 1
          ${groupBy === "project" ? "LEFT JOIN projects ON projects.number = grouped.key AND projects.place = ?"
        : groupBy === "epic" ? "LEFT JOIN epics ON epics.number = grouped.key AND epics.place = ?" : ""}
          ORDER BY ${outputOrder}`,
    ).all(...args);
    if (project && rows[0]?.project_ref == null) throw new ArcStoreError("not_found", `Project not found: ${options.project}`);
    if (parent && rows[0]?.parent_ref == null) throw new ArcStoreError("not_found", `Parent task not found: ${options.parent!.slice(0, 80)}. Check the ID or alias, or list tasks and retry.`);
    const present = rows.filter(row => row.count !== null);
    const groups = present.slice(0, pageSize).map(row => groupBy === "project" || groupBy === "epic"
        ? { key: row.key, count: row.count!, label: row.label }
        : { key: row.key, count: row.count! });
    const last = groups[groups.length - 1];
    const nextCursor = present.length > pageSize && last
        ? Buffer.from(JSON.stringify({ signature, key: last.key, snapshot: query.snapshot })).toString("base64url") : null;
    return { groups, nextCursor };
}

export function countProjects(context: Context, options: ProjectListOptions, groupBy: ProjectGroupBy): TaskGroupPage {
    if (groupBy !== "status") throw new ArcStoreError("invalid_request", "Invalid project grouping");
    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1) throw new ArcStoreError("invalid_request", "Invalid page limit");
    if (options.status !== undefined && !projectStatuses.includes(options.status)) throw new ArcStoreError("invalid_request", "Invalid project status");
    if (options.includeArchived !== undefined && typeof options.includeArchived !== "boolean") throw new ArcStoreError("invalid_request", "Invalid archive filter");
    if (options.order !== undefined && !["recently_updated", "newest", "oldest", "target_date"].includes(options.order)) throw new ArcStoreError("invalid_request", "Invalid page order");
    const pageSize = Math.min(limit, 200);
    const filter = { status: options.status ?? null, includeArchived: options.includeArchived ?? false };
    const signature = createHash("sha256").update(JSON.stringify({ account: context.account, place: context.place, groupBy, filter })).digest("hex");
    const group: GroupSpec = {
        column: "status",
        order: column => `CASE ${column} ${projectStatuses.map((status, index) => `WHEN '${status}' THEN ${index}`).join(" ")} END`,
        validKey: key => typeof key === "string" && projectStatuses.includes(key as ProjectStatus),
    };
    const cursor = groupCursor(options, group, signature);
    const args: SQLQueryBindings[] = [context.place];
    let where = " WHERE place = ?";
    if (!filter.includeArchived) where += " AND archived_at IS NULL";
    if (filter.status) { where += " AND status = ?"; args.push(filter.status); }
    if (cursor) { where += ` AND ${group.order("status")} > ?`; args.push(projectStatuses.indexOf(cursor.key as ProjectStatus)); }
    args.push(pageSize + 1);
    const rows = context.db.query<{ key: string; count: number }, SQLQueryBindings[]>(
        `SELECT status AS key, COUNT(*) AS count FROM projects${where} GROUP BY status ORDER BY ${group.order("status")} LIMIT ?`,
    ).all(...args);
    const groups = rows.slice(0, pageSize);
    const last = groups[groups.length - 1];
    const nextCursor = rows.length > pageSize && last
        ? Buffer.from(JSON.stringify({ signature, key: last.key })).toString("base64url") : null;
    return { groups, nextCursor };
}

export function projectProgress(context: Context, refs: ProjectRef[]): ProjectProgress[] {
    if (!Array.isArray(refs) || refs.length > 200) throw new ArcStoreError("invalid_request", "Invalid project references");
    for (const ref of refs) {
        if ((typeof ref !== "string" || !ref) && (typeof ref !== "number" || !Number.isSafeInteger(ref) || ref < 1)) {
            throw new ArcStoreError("invalid_request", "Invalid project reference");
        }
    }
    if (refs.length === 0) return [];
    const values = refs.map(() => "(?, ?)").join(", ");
    const args: SQLQueryBindings[] = [];
    refs.forEach((ref, index) => args.push(index, ref));
    args.push(context.place);
    const rows = context.db.query<ProgressRow, SQLQueryBindings[]>(
        `WITH requested(position, ref) AS (VALUES ${values})
         SELECT requested.position, projects.number AS project, COUNT(tasks.id) AS total,
             COUNT(CASE WHEN tasks.status = 'done' THEN 1 END) AS done
         FROM requested LEFT JOIN projects ON projects.place = ?
             AND ((typeof(requested.ref) = 'text' AND projects.name = requested.ref)
                 OR (typeof(requested.ref) = 'integer' AND projects.number = requested.ref))
         LEFT JOIN tasks ON tasks.project_id = projects.number AND tasks.place = projects.place
             AND tasks.kind = 'task' AND tasks.archived_at IS NULL
         GROUP BY requested.position ORDER BY requested.position`,
    ).all(...args);
    return rows.map(row => {
        if (row.project === null) throw new ArcStoreError("not_found", `Project not found: ${refs[row.position]}`);
        return { project: row.project, total: row.total, done: row.done };
    });
}
