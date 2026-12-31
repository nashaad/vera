import type { SQLQueryBindings } from "bun:sqlite";
import { createHash } from "node:crypto";
import { ArcStoreError } from "./errors.ts";
import { requireEpic } from "./epics.ts";
import { checkFilterTextCaps } from "./field-caps.ts";
import type { Context } from "./internal.ts";
import { taskStatuses, text, timestamp } from "./internal.ts";
import { localNumber, requireKey } from "./ids.ts";
import { requireProject } from "./projects.ts";
import type { TaskListOptions } from "./types.ts";

const CLOSED_STATUSES = ["done", "failed"];

// The condition for an open task. Every open-only list and guard shares it.
export const OPEN_TASK_CONDITION = `status NOT IN (${CLOSED_STATUSES.map(status => `'${status}'`).join(", ")})`;

export function isOpenStatus(status: string): boolean {
    return !CLOSED_STATUSES.includes(status);
}

interface Reference {
    sql: string;
    args: SQLQueryBindings[];
}

interface FilterQuery {
    where: string;
    args: SQLQueryBindings[];
    snapshot?: string;
}

interface FilterQueryOptions {
    selectiveAssociations?: boolean;
    unindexedPlace?: boolean;
    unindexedKind?: boolean;
    unindexedArchived?: boolean;
    unindexedPriority?: boolean;
    unindexedDue?: boolean;
}

export interface PreparedTaskFilter {
    signature: object;
    projectRef: Reference | null;
    parentRef: Reference | null;
    query(snapshot?: string, hasCursor?: boolean, options?: FilterQueryOptions): FilterQuery;
    selectiveAssociations(limit: number): boolean;
}

function projectReference(context: Context, ref: string | number): Reference {
    if ((typeof ref !== "string" || !ref) && (typeof ref !== "number" || !Number.isSafeInteger(ref) || ref < 1)) {
        throw new ArcStoreError("invalid_request", "Invalid project reference");
    }
    return { sql: `SELECT number FROM projects WHERE place = ? AND ${typeof ref === "number" ? "number" : "name"} = ?`, args: [context.place, ref] };
}

function parentReference(context: Context, ref: string): Reference {
    if (typeof ref !== "string" || !ref) throw new ArcStoreError("invalid_request", "Invalid task reference");
    const number = localNumber(context, ref);
    return number === null
        ? { sql: "SELECT task_id FROM aliases WHERE old_id = ?", args: [ref] }
        : { sql: "SELECT id FROM tasks WHERE place = ? AND number = ?", args: [context.place, number] };
}

function cutoffs(options: TaskListOptions, snapshot?: string, hasCursor = false): { stale?: string; overdue?: string; snapshot?: string } {
    const stale = options.staleAfterMs !== undefined;
    const overdue = options.overdue === true;
    if (!stale && !overdue) return {};
    if (hasCursor && !snapshot) throw new ArcStoreError("invalid_request", "Invalid page cursor");
    if (snapshot) {
        let staleAt: string | undefined;
        let overdueAt: string | undefined;
        if (stale && overdue) {
            try {
                const parsed: unknown = JSON.parse(snapshot);
                if (!parsed || typeof parsed !== "object") throw new ArcStoreError("invalid_request", "Invalid page cursor");
                const value = parsed as { stale?: unknown; overdue?: unknown };
                if (typeof value.stale !== "string" || !value.stale || typeof value.overdue !== "string" || !value.overdue) throw new ArcStoreError("invalid_request", "Invalid page cursor");
                staleAt = value.stale;
                overdueAt = value.overdue;
            } catch {
                throw new ArcStoreError("invalid_request", "Invalid page cursor");
            }
        } else if (stale) staleAt = snapshot;
        else overdueAt = snapshot;
        try {
            if ((staleAt && timestamp(staleAt, "stale cursor") !== staleAt)
                || (overdueAt && timestamp(overdueAt, "overdue cursor") !== overdueAt)) throw new ArcStoreError("invalid_request", "Invalid page cursor");
        } catch {
            throw new ArcStoreError("invalid_request", "Invalid page cursor");
        }
        return { stale: staleAt, overdue: overdueAt, snapshot };
    }
    const now = Date.now();
    const staleAt = stale ? new Date(Math.max(-8640000000000000, now - options.staleAfterMs!)).toISOString() : undefined;
    const overdueAt = overdue ? new Date(now).toISOString() : undefined;
    const saved = staleAt && overdueAt ? JSON.stringify({ stale: staleAt, overdue: overdueAt }) : staleAt ?? overdueAt;
    return { stale: staleAt, overdue: overdueAt, snapshot: saved };
}

export function prepareTaskFilter(context: Context, options: TaskListOptions, deferred = false): PreparedTaskFilter {
    if (options.status !== undefined && !taskStatuses.includes(options.status)) throw new ArcStoreError("invalid_request", `Invalid status. Allowed: ${taskStatuses.join(", ")}.`);
    if (options.kind !== undefined && options.kind !== "task" && options.kind !== "todo") throw new ArcStoreError("invalid_request", "Invalid kind");
    if (options.includeArchived !== undefined && typeof options.includeArchived !== "boolean") throw new ArcStoreError("invalid_request", "Invalid archive filter");
    if (options.overdue !== undefined && typeof options.overdue !== "boolean") throw new ArcStoreError("invalid_request", "Invalid overdue filter");
    if (options.createdByMe !== undefined && typeof options.createdByMe !== "boolean") throw new ArcStoreError("invalid_request", "Invalid author filter");
    if (options.openOnly !== undefined && typeof options.openOnly !== "boolean") throw new ArcStoreError("invalid_request", "Invalid open filter");
    if (options.session !== undefined) {
        text(options.session, "session");
        let length = 0;
        for (const _ of options.session) {
            if (++length > 200) throw new ArcStoreError("too_large", "session exceeds 200 characters");
        }
    }
    const search = options.q === undefined ? "" : text(options.q, "search text");
    if (options.topic !== undefined) text(options.topic, "topic");
    checkFilterTextCaps(options);
    const projectRef = deferred && options.project != null ? projectReference(context, options.project) : null;
    const parentRef = deferred && options.parent != null ? parentReference(context, options.parent) : null;
    const project = options.project == null ? options.project : deferred ? options.project : requireProject(context, options.project).key;
    const epic = options.epic == null ? options.epic : requireEpic(context, options.epic).key;
    const parent = options.parent == null ? options.parent : deferred ? options.parent : requireKey(context, options.parent, "Parent task");
    if (options.assignee != null) text(options.assignee, "assignee");
    if (options.commentKind !== undefined && !["", "decided", "accepted", "sent_back", "finding", "status"].includes(options.commentKind)) {
        throw new ArcStoreError("invalid_request", "Invalid comment kind. Allowed: empty, decided, accepted, sent_back, finding, status.");
    }
    if (options.priority !== undefined && ![0, 1, 2, 3, 4, 5].includes(options.priority)) {
        throw new ArcStoreError("invalid_request", "Invalid priority. Use an integer from 0 to 5.");
    }
    if (options.place !== undefined) text(options.place, "place");
    if (options.maxPriority !== undefined && (!Number.isInteger(options.maxPriority) || options.maxPriority < 0 || options.maxPriority > 5)) {
        throw new ArcStoreError("invalid_request", "Invalid maximum priority. Use an integer from 0 to 5.");
    }
    if (options.staleAfterMs !== undefined && (!Number.isInteger(options.staleAfterMs) || options.staleAfterMs < 1)) {
        throw new ArcStoreError("invalid_request", "Invalid stale threshold");
    }
    const filter = { project: project === undefined ? "any" : project, epic: epic === undefined ? "any" : epic, parent: parent === undefined ? "any" : parent,
        status: options.status ?? null, kind: options.kind ?? null, includeArchived: options.includeArchived ?? false,
        ...(search ? { q: createHash("sha256").update(search).digest("hex") } : {}),
        ...(options.topic === undefined ? {} : { topic: createHash("sha256").update(options.topic).digest("hex") }),
        ...(options.assignee === undefined ? {} : { assignee: options.assignee === null ? null : createHash("sha256").update(options.assignee).digest("hex") }),
        ...(options.commentKind === undefined ? {} : { commentKind: options.commentKind }),
        ...(options.priority === undefined ? {} : { priority: options.priority }),
        ...(options.maxPriority ? { maxPriority: options.maxPriority } : {}),
        ...(options.place === undefined ? {} : { ownPlace: options.place === context.place }),
        ...(options.staleAfterMs === undefined ? {} : { staleAfterMs: options.staleAfterMs }),
        ...(options.overdue ? { overdue: true } : {}), ...(options.createdByMe ? { createdByMe: true } : {}),
        ...(options.openOnly ? { openOnly: true } : {}),
        ...(options.session === undefined ? {} : { session: createHash("sha256").update(options.session).digest("hex") }) };
    return {
        signature: filter, projectRef, parentRef,
        selectiveAssociations(limit: number): boolean {
            const cap = limit + 1;
            if (options.createdByMe) {
                const prefix = `${context.account}/${context.place}/`;
                const rows = context.db.query(`SELECT task_ref FROM events WHERE kind = 'create' AND author_kind = 'user'
                    AND task_ref >= ? AND task_ref < ? LIMIT ?`).all(prefix, `${prefix.slice(0, -1)}0`, cap);
                if (rows.length === cap) return false;
            }
            if (options.session !== undefined) {
                const rows = context.db.query("SELECT task_id FROM task_sessions WHERE session_id = ? LIMIT ?").all(options.session, cap);
                if (rows.length === cap) return false;
            }
            if (options.commentKind !== undefined) {
                const rows = context.db.query("SELECT task_id FROM comments WHERE kind = 'comment' AND comment_kind = ? LIMIT ?")
                    .all(options.commentKind, cap);
                if (rows.length === cap) return false;
            }
            if (epic !== undefined && epic !== null) {
                const rows = context.db.query(`SELECT own.id FROM tasks own WHERE own.place = ? AND own.epic_id = ?
                    UNION ALL SELECT child.id FROM tasks parent CROSS JOIN tasks child
                    WHERE parent.epic_id = ? AND child.parent_id = parent.id AND child.place = ? AND child.epic_id IS NULL LIMIT ?`)
                    .all(context.place, epic, epic, context.place, cap);
                if (rows.length === cap) return false;
            }
            return true;
        },
        query(snapshot?: string, hasCursor = false, queryOptions: FilterQueryOptions = {}): FilterQuery {
            const { selectiveAssociations = false } = queryOptions;
            const time = cutoffs(options, snapshot, hasCursor);
            const args: SQLQueryBindings[] = [context.place];
            let where = ` WHERE ${queryOptions.unindexedPlace ? "+" : ""}place = ?`;
            if (!filter.includeArchived) where += ` AND ${queryOptions.unindexedArchived ? "+" : ""}archived_at IS NULL`;
            if (project === null) where += " AND project_id IS NULL";
            else if (projectRef) where += " AND project_id = refs.project_ref";
            else if (project !== undefined) { where += " AND project_id = ?"; args.push(project); }
            const epicColumn = "COALESCE(tasks.epic_id, (SELECT parent.epic_id FROM tasks parent WHERE parent.id = tasks.parent_id))";
            if (epic === null) where += ` AND ${epicColumn} IS NULL`;
            else if (epic !== undefined && !selectiveAssociations) { where += ` AND ${epicColumn} = ?`; args.push(epic); }
            else if (epic !== undefined) {
                where += ` AND tasks.id IN (
                    SELECT own.id FROM tasks own WHERE own.place = ? AND own.epic_id = ?
                    UNION ALL
                    SELECT child.id FROM tasks parent CROSS JOIN tasks child
                    WHERE parent.epic_id = ? AND child.parent_id = parent.id AND child.place = ? AND child.epic_id IS NULL
                )`;
                args.push(context.place, epic, epic, context.place);
            }
            if (parent === null) where += " AND parent_id IS NULL";
            else if (parentRef) where += " AND parent_id = refs.parent_ref";
            else if (parent !== undefined) { where += " AND parent_id = ?"; args.push(parent); }
            if (filter.status) { where += " AND status = ?"; args.push(filter.status); }
            if (options.openOnly) {
                where += selectiveAssociations
                    ? ` AND status IN (${taskStatuses.filter(status => status !== "done" && status !== "failed").map(status => `'${status}'`).join(", ")})`
                    : ` AND ${OPEN_TASK_CONDITION}`;
            }
            if (options.session !== undefined) {
                where += selectiveAssociations
                    ? " AND tasks.id IN (SELECT task_id FROM task_sessions WHERE session_id = ?)"
                    : " AND EXISTS (SELECT 1 FROM task_sessions s WHERE s.task_id = tasks.id AND s.session_id = ?)";
                args.push(options.session);
            }
            if (filter.kind) { where += ` AND ${queryOptions.unindexedKind ? "+" : ""}kind = ?`; args.push(filter.kind); }
            if (options.topic !== undefined) {
                where += " AND topic = ? COLLATE NOCASE";
                args.push(options.topic);
                if (options.topic.includes("\0")) {
                    where += " AND topic = ? COLLATE BINARY";
                    args.push(options.topic);
                }
            }
            if (options.assignee === null) where += " AND (assignee IS NULL OR assignee = '')";
            else if (options.assignee !== undefined) { where += " AND assignee = ?"; args.push(options.assignee); }
            if (options.commentKind !== undefined) {
                where += selectiveAssociations
                    ? " AND tasks.id IN (SELECT task_id FROM comments WHERE kind = 'comment' AND comment_kind = ?)"
                    : " AND EXISTS (SELECT 1 FROM comments c WHERE c.task_id = tasks.id AND c.kind = 'comment' AND c.comment_kind = ?)";
                args.push(options.commentKind);
            }
            if (options.place !== undefined && options.place !== context.place) where += " AND 0";
            if (options.priority !== undefined) {
                // The expression is the indexed form. The plain column leaves the choice of index to other criteria.
                if (queryOptions.unindexedPriority) where += " AND priority = ?";
                else where += " AND (CASE WHEN priority = 0 THEN 6 ELSE priority END) = ?";
                args.push(queryOptions.unindexedPriority ? options.priority : options.priority || 6);
            }
            if (options.maxPriority) {
                where += selectiveAssociations
                    ? " AND (CASE WHEN priority = 0 THEN 6 ELSE priority END) <= ?"
                    : ` AND ${queryOptions.unindexedPriority ? "+" : ""}priority > 0 AND ${queryOptions.unindexedPriority ? "+" : ""}priority <= ?`;
                args.push(options.maxPriority);
            }
            if (search) {
                const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
                where += ` AND (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR topic LIKE ? ESCAPE '\\' OR assignee LIKE ? ESCAPE '\\'
                    OR EXISTS (SELECT 1 FROM projects p WHERE p.number = tasks.project_id AND p.name LIKE ? ESCAPE '\\')
                    OR (place || '-' || number) LIKE ? ESCAPE '\\' OR (? || '/' || place || '/' || number) LIKE ? ESCAPE '\\'
                    OR EXISTS (SELECT 1 FROM comments c WHERE c.task_id = tasks.id AND (c.body LIKE ? ESCAPE '\\' OR c.kind LIKE ? ESCAPE '\\')))`;
                args.push(pattern, pattern, pattern, pattern, pattern, pattern, context.account, pattern, pattern, pattern);
            }
            if (time.stale !== undefined) {
                where += ` AND status = 'in_progress' AND status_changed_at < ?
                    AND NOT EXISTS (SELECT 1 FROM task_sessions s WHERE s.task_id = tasks.id AND s.last_at >= ?)`;
                args.push(time.stale, time.stale);
            }
            if (time.overdue !== undefined) {
                where += selectiveAssociations
                    ? " AND (due_at IS NULL) = 0 AND due_at < ? AND status != 'done' AND archived_at IS NULL"
                    : ` AND ${queryOptions.unindexedDue ? "+" : ""}due_at IS NOT NULL AND ${queryOptions.unindexedDue ? "+" : ""}due_at < ? AND status != 'done' AND archived_at IS NULL`;
                args.push(time.overdue);
            }
            if (options.createdByMe && selectiveAssociations) {
                const prefix = `${context.account}/${context.place}/`;
                const position = prefix.length + 1;
                where += ` AND tasks.number IN (SELECT CAST(substr(task_ref, ?) AS INTEGER) FROM events
                    WHERE kind = 'create' AND author_kind = 'user' AND task_ref >= ? AND task_ref < ?
                    AND task_ref = ? || CAST(substr(task_ref, ?) AS INTEGER))`;
                args.push(position, prefix, `${prefix.slice(0, -1)}0`, prefix, position);
            } else if (options.createdByMe) {
                where += ` AND EXISTS (SELECT 1 FROM events e WHERE e.task_ref = (? || '/' || tasks.place || '/' || tasks.number)
                    AND e.kind = 'create' AND e.author_kind = 'user')`;
                args.push(context.account);
            }
            return { where, args, snapshot: time.snapshot };
        },
    };
}
