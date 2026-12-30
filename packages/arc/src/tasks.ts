import type { SQLQueryBindings } from "bun:sqlite";
import { writeAuthor } from "./author.ts";
import { appendEvent } from "./events.ts";
import { DEFAULT_PROJECT_NAME } from "./default-project.ts";
import { ArcStoreError } from "./errors.ts";
import { requireEpic } from "./epics.ts";
import { checkFieldCap } from "./field-caps.ts";
import type { Context } from "./internal.ts";
import { nullableText, optionalTimestamp, taskStatuses, text } from "./internal.ts";
import { fullId, nextNumber, requireKey, resolveKey } from "./ids.ts";
import { cursorClause, nextCursor, orderClause, paging } from "./paging.ts";
import type { Paging } from "./paging.ts";
import { requireProject } from "./projects.ts";
import { syncImageRefs, taskOwner } from "./image-refs.ts";
import { isOpenStatus, prepareTaskFilter } from "./task-filters.ts";
import type { PreparedTaskFilter } from "./task-filters.ts";
import type { ArcTaskSummary, CursorPageOptions, Page, RecentTaskSession, Task, TaskInput, TaskKind, TaskListOptions, TaskSession, TaskStatus, TaskUpdateOptions, WriteOptions } from "./types.ts";

export interface TaskSummaryRow {
    id: number;
    place: string;
    number: number;
    kind: TaskKind;
    title: string;
    body_version: number;
    status: TaskStatus;
    priority: number;
    topic: string;
    project_id: number | null;
    project_name: string | null;
    epic_id: number | null;
    epic_name: string | null;
    parent_id: number | null;
    parent_number: number | null;
    assignee: string | null;
    due_at: string | null;
    created_at: string;
    updated_at: string;
    created_session: string | null;
    archived_at: string | null;
}

export interface TaskRow extends TaskSummaryRow {
    body: string;
}

export const PROJECT_JOIN = ` LEFT JOIN (SELECT number AS task_project_key, name AS task_project_name FROM projects) task_project
    ON task_project.task_project_key = tasks.project_id
    LEFT JOIN (SELECT number AS task_epic_key, name AS task_epic_name FROM epics) task_epic
    ON task_epic.task_epic_key = COALESCE(tasks.epic_id, (SELECT parent.epic_id FROM tasks parent WHERE parent.id = tasks.parent_id))`;
export const SUMMARY_COLUMNS = `id, place, number, kind, title, body_version, status, priority, topic,
    project_id, task_project.task_project_name AS project_name,
    COALESCE(tasks.epic_id, (SELECT parent.epic_id FROM tasks parent WHERE parent.id = tasks.parent_id)) AS epic_id,
    task_epic.task_epic_name AS epic_name,
    parent_id, (SELECT number FROM tasks parent WHERE parent.id = tasks.parent_id) AS parent_number,
    assignee, due_at, created_at, updated_at, created_session, archived_at`;
export const COLUMNS = `${SUMMARY_COLUMNS}, body`;

export function fromSummaryRow(context: Context, row: TaskSummaryRow): ArcTaskSummary {
    return {
        id: fullId(context, row.number), shortId: `${row.place}-${row.number}`, place: row.place,
        number: row.number, kind: row.kind, title: row.title, bodyVersion: row.body_version, status: row.status,
        priority: row.priority, topic: row.topic, project: row.project_id, projectName: row.project_name,
        epic: row.epic_id, epicName: row.epic_name,
        parent: row.parent_number === null ? null : fullId(context, row.parent_number),
        assignee: row.assignee, dueAt: row.due_at, createdAt: row.created_at,
        updatedAt: row.updated_at, createdSession: row.created_session, archivedAt: row.archived_at,
    };
}

export function fromRow(context: Context, row: TaskRow): Task {
    return { ...fromSummaryRow(context, row), body: row.body };
}

function rowByKey(context: Context, key: number): TaskRow | null {
    return context.db.query<TaskRow, [number]>(`SELECT ${COLUMNS} FROM tasks${PROJECT_JOIN} WHERE id = ?`).get(key);
}

export function getTask(context: Context, ref: string): Task | null {
    const key = resolveKey(context, ref);
    const row = key === null ? null : rowByKey(context, key);
    return row ? fromRow(context, row) : null;
}

function requireRow(context: Context, ref: string): TaskRow {
    const row = rowByKey(context, requireKey(context, ref));
    if (!row) throw new ArcStoreError("not_found", `Task not found: ${ref}`);
    return row;
}

interface Fields {
    title: string;
    body: string;
    status: TaskStatus;
    priority: number;
    topic: string;
    project: number | null;
    epic: number | null;
    parent: number | null;
    assignee: string | null;
    dueAt: string | null;
    createdSession: string | null;
}

function taskDueTimestamp(value: unknown): string | null {
    if (typeof value === "string" && !/[Tt\s]\d{1,2}:\d{2}/.test(value)) {
        throw new ArcStoreError("invalid_request", "Due date needs a time");
    }
    return optionalTimestamp(value, "due date");
}

function fields(context: Context, kind: TaskKind, input: TaskInput, currentKey: number | null, changes: Partial<TaskInput>): Fields {
    const title = text(input.title, "title", true);
    if (kind === "todo" && /[\r\n]/.test(title)) throw new ArcStoreError("invalid_request", "Todo title must be one line");
    const body = text(input.body ?? "", "body");
    const status = input.status ?? (kind === "todo" ? "ready" : "draft");
    if (!taskStatuses.includes(status) || (kind === "todo" && status !== "ready" && status !== "done")) {
        throw new ArcStoreError("invalid_request", `Invalid status. Allowed: ${kind === "todo" ? "ready, done" : taskStatuses.join(", ")}.`);
    }
    const priority = input.priority ?? 0;
    if (!Number.isInteger(priority) || priority < 0 || priority > 5) throw new ArcStoreError("invalid_request", "Invalid priority. Use an integer from 0 to 5.");
    const topic = text(input.topic ?? "", "topic");
    const assignee = nullableText(input.assignee ?? null, "assignee");
    const createdSession = nullableText(input.createdSession ?? null, "created session");
    checkFieldCap("title", title);
    checkFieldCap("body", body);
    checkFieldCap("topic", topic);
    checkFieldCap("assignee", assignee);
    checkFieldCap("created session", createdSession);
    if (kind === "todo" && (input.project != null || input.epic != null || input.parent != null)) throw new ArcStoreError("invalid_request", "A todo cannot have a project, epic or parent");
    const parent = input.parent == null ? null : requireKey(context, input.parent, "Parent task");
    let project = parent === null && input.project != null ? requireProject(context, input.project).key : null;
    let epic: number | null = null;
    if (parent !== null) {
        const parentRow = rowByKey(context, parent);
        if (!parentRow || parentRow.kind !== "task" || parentRow.parent_id !== null || parent === currentKey) {
            throw new ArcStoreError("invalid_request", "A parent must be a top-level task");
        }
        if (changes.project !== undefined) throw new ArcStoreError("invalid_request", "Move the parent or make the sub-task top-level before setting its project");
        if (changes.epic !== undefined) throw new ArcStoreError("invalid_request", "A sub-task cannot set an epic");
        project = parentRow.project_id;
        if (currentKey !== null && context.db.query("SELECT 1 FROM tasks WHERE parent_id = ? LIMIT 1").get(currentKey)) {
            throw new ArcStoreError("invalid_request", "A task with sub-tasks cannot have a parent");
        }
    } else if (kind === "task") {
        project ??= requireProject(context, DEFAULT_PROJECT_NAME).key;
        if (input.epic != null) {
            const selected = requireEpic(context, input.epic);
            if (changes.epic !== undefined) project = selected.project;
            if (selected.project === project) epic = selected.key;
        }
    }
    return {
        title, body, status, priority, topic, project, epic, parent,
        assignee,
        dueAt: taskDueTimestamp(input.dueAt ?? null),
        createdSession,
    };
}

export function createTask(context: Context, input: TaskInput, kind: TaskKind, options: WriteOptions = {}): Task {
    const author = writeAuthor(options.author);
    return context.db.transaction(() => {
        const values = fields(context, kind, input, null, input);
        const number = nextNumber(context);
        const now = new Date().toISOString();
        const row = context.db.query<{ id: number }, SQLQueryBindings[]>(
            `INSERT INTO tasks (place, number, kind, title, body, status, priority, topic, project_id, epic_id, parent_id,
                assignee, due_at, created_at, updated_at, created_session)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        ).get(context.place, number, kind, values.title, values.body, values.status, values.priority, values.topic,
            values.project, values.epic, values.parent, values.assignee, values.dueAt, now, now, values.createdSession)!;
        context.db.query("UPDATE body_versions SET author_kind = ?, author_session_id = ? WHERE task_id = ? AND version = 1")
            .run(author.kind, author.sessionId, row.id);
        syncImageRefs(context.db, taskOwner(row.id), values.body, now);
        appendEvent(context, "create", row.id, author, values.body);
        return fromRow(context, rowByKey(context, row.id)!);
    }).immediate();
}

function checkExpectedPriority(row: { status: string; priority: number }, expected: unknown): void {
    if (!Number.isInteger(expected) || (expected as number) < 0 || (expected as number) > 5) {
        throw new ArcStoreError("invalid_request", "Invalid expected priority");
    }
    if (!isOpenStatus(row.status)) throw new ArcStoreError("conflict", "The task is no longer open.");
    if (row.priority === expected) return;
    const now = row.priority === 0 ? "It now has none." : `It is now P${row.priority}.`;
    throw new ArcStoreError("conflict", `Priority changed. ${now} Read the task again.`);
}

export function updateTask(
    context: Context, ref: string, patch: Partial<TaskInput>, expectedKind?: TaskKind, options: TaskUpdateOptions = {},
): Task {
    const author = writeAuthor(options.author);
    return context.db.transaction(() => {
        const row = requireRow(context, ref);
        if (expectedKind && row.kind !== expectedKind) throw new ArcStoreError("not_found", `Not a ${expectedKind}: ${ref}`);
        const changes = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<TaskInput>;
        const bodyEdit = changes.body !== undefined && changes.body !== row.body;
        if (options.baseVersion !== undefined) {
            if (!Number.isSafeInteger(options.baseVersion) || options.baseVersion < 1) throw new ArcStoreError("invalid_request", "Invalid body base version");
            if (options.baseVersion !== row.body_version) throw new ArcStoreError("conflict", `Stale body version. Current body_version: ${row.body_version}. Read the task again and retry.`);
        }
        if (options.expectedPriority !== undefined) checkExpectedPriority(row, options.expectedPriority);
        if (bodyEdit) {
            text(changes.body, "body");
            if (row.body_version >= Number.MAX_SAFE_INTEGER) throw new ArcStoreError("conflict", "Body version exhausted");
        }
        const previous = fromRow(context, row);
        const values = fields(context, row.kind, { ...previous, ...changes }, row.id, changes);
        const statusChanged = values.status !== row.status;
        const edited = bodyEdit || values.title !== row.title || values.priority !== row.priority || values.topic !== row.topic
            || values.project !== row.project_id || values.epic !== (row.parent_id === null ? row.epic_id : null)
            || values.parent !== row.parent_id || values.assignee !== row.assignee
            || values.dueAt !== row.due_at || values.createdSession !== row.created_session;
        if (!statusChanged && !edited) return previous;
        const now = new Date().toISOString();
        const version = row.body_version + (bodyEdit ? 1 : 0);
        context.db.query(
            `UPDATE tasks SET title = ?, body = ?, body_version = ?,
                status_changed_at = CASE WHEN status != ? THEN ? ELSE status_changed_at END,
                status = ?, priority = ?, topic = ?, project_id = ?, epic_id = ?, parent_id = ?,
                assignee = ?, due_at = ?, created_session = ?, updated_at = ? WHERE id = ?`,
        ).run(values.title, values.body, version, values.status, now, values.status, values.priority, values.topic,
            values.project, values.epic, values.parent, values.assignee, values.dueAt, values.createdSession, now, row.id);
        syncImageRefs(context.db, taskOwner(row.id), values.body, now);
        if (row.parent_id === null && (values.project !== row.project_id || values.epic !== row.epic_id)) {
            context.db.query("UPDATE tasks SET project_id = ?, updated_at = ? WHERE parent_id = ?").run(values.project, now, row.id);
            for (const child of context.db.query<{ id: number }, [number]>("SELECT id FROM tasks WHERE parent_id = ?").iterate(row.id)) {
                appendEvent(context, "edit", child.id, author);
            }
        }
        if (bodyEdit) {
            context.db.query("INSERT INTO body_versions (task_id, version, body, created_at, author_kind, author_session_id) VALUES (?, ?, ?, ?, ?, ?)")
                .run(row.id, version, values.body, now, author.kind, author.sessionId);
            context.db.query("INSERT INTO comments (task_id, kind, comment_kind, body, created_at, author_kind, author_session_id) VALUES (?, 'edit', '', ?, ?, ?, ?)")
                .run(row.id, `body v${row.body_version}->v${version}`, now, author.kind, author.sessionId);
        }
        if (statusChanged) appendEvent(context, "status", row.id, author, values.status);
        if (edited) appendEvent(context, "edit", row.id, author, bodyEdit ? values.body : undefined);
        return fromRow(context, rowByKey(context, row.id)!);
    }).immediate();
}

export function archiveTask(context: Context, ref: string, expectedKind?: TaskKind, options: WriteOptions = {}): Task {
    const author = writeAuthor(options.author);
    return context.db.transaction(() => {
        const row = requireRow(context, ref);
        if (expectedKind && row.kind !== expectedKind) throw new ArcStoreError("not_found", `Not a ${expectedKind}: ${ref}`);
        if (!row.archived_at) {
            const now = new Date().toISOString();
            context.db.query("UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?").run(now, now, row.id);
            appendEvent(context, "archive", row.id, author);
        }
        return fromRow(context, rowByKey(context, row.id)!);
    }).immediate();
}

const TASK_CANDIDATE_LIMIT = 500;

function listTaskPage(context: Context, options: TaskListOptions, filter: PreparedTaskFilter, page: Paging, probe: boolean): Page<ArcTaskSummary> {
    const initial = filter.query(page.cursor?.snapshot, page.cursor !== null);
    const result = (rows: TaskSummaryRow[]): Page<ArcTaskSummary> => {
        const more = rows.length > page.limit;
        const items = rows.slice(0, page.limit).map(row => fromSummaryRow(context, row));
        const last = rows[Math.min(rows.length, page.limit) - 1];
        return { items, nextCursor: more && last ? nextCursor(page, page.field === "updated_at" ? last.updated_at : page.field === "due_at" ? last.due_at : last.created_at,
            last.id, initial.snapshot, last.priority || 6) : null };
    };
    let broadCandidates = false;
    if (probe && filter.selectiveAssociations(TASK_CANDIDATE_LIMIT)) {
        const association = options.epic != null || options.parent !== undefined || options.session !== undefined || options.commentKind !== undefined;
        const otherIndex = Boolean(options.priority !== undefined || options.maxPriority || options.overdue || options.createdByMe);
        const candidates = filter.query(initial.snapshot, page.cursor !== null, {
            selectiveAssociations: true,
            unindexedPlace: association,
            unindexedKind: association || otherIndex,
            unindexedArchived: otherIndex,
        });
        candidates.args.push(TASK_CANDIDATE_LIMIT + 1);
        const ids = context.db.query<{ id: number }, SQLQueryBindings[]>(
            `SELECT id FROM tasks${candidates.where} LIMIT ?`,
        ).all(...candidates.args);
        if (ids.length <= TASK_CANDIDATE_LIMIT) {
            if (ids.length === 0) return { items: [], nextCursor: null };
            const args: SQLQueryBindings[] = [JSON.stringify(ids.map(row => row.id))];
            const cursor = cursorClause(page, "id", args);
            args.push(page.limit + 1);
            const rows = context.db.query<TaskSummaryRow, SQLQueryBindings[]>(
                `SELECT ${SUMMARY_COLUMNS} FROM tasks${PROJECT_JOIN}
                 WHERE id IN (SELECT value FROM json_each(?))${cursor} ORDER BY ${orderClause(page, "id")} LIMIT ?`,
            ).all(...args);
            return result(rows);
        }
        broadCandidates = true;
    }
    // In priority order an exact priority can seek in the index that already sorts the rows.
    const seekPriority = broadCandidates && options.priority !== undefined && page.order === "priority";
    const query = filter.query(initial.snapshot, page.cursor !== null, {
        unindexedPriority: broadCandidates && !seekPriority && (options.priority !== undefined || Boolean(options.maxPriority)),
        unindexedArchived: seekPriority,
        unindexedDue: broadCandidates && options.overdue === true,
    });
    const where = query.where + cursorClause(page, "id", query.args);
    query.args.push(page.limit + 1);
    if (!probe && options.staleAfterMs !== undefined) {
        const ids = context.db.query<{ id: number }, SQLQueryBindings[]>(
            `SELECT id FROM tasks${where} ORDER BY ${orderClause(page, "id")} LIMIT ?`,
        ).all(...query.args);
        if (ids.length === 0) return { items: [], nextCursor: null };
        const rows = context.db.query<TaskSummaryRow, SQLQueryBindings[]>(
            `SELECT ${SUMMARY_COLUMNS} FROM tasks${PROJECT_JOIN}
             WHERE id IN (SELECT value FROM json_each(?)) ORDER BY ${orderClause(page, "id")}`,
        ).all(JSON.stringify(ids.map(row => row.id)));
        return result(rows);
    }
    const rows = context.db.query<TaskSummaryRow, SQLQueryBindings[]>(
        `SELECT ${SUMMARY_COLUMNS} FROM tasks${PROJECT_JOIN}${where} ORDER BY ${orderClause(page, "id")} LIMIT ?`,
    ).all(...query.args);
    return result(rows);
}

export function listTasks(context: Context, options: TaskListOptions = {}): Page<ArcTaskSummary> {
    const filter = prepareTaskFilter(context, options);
    const page = paging(options, filter.signature);
    const probe = options.kind === "todo" || options.status !== undefined || options.project !== undefined
        || options.epic !== undefined || options.parent !== undefined || options.session !== undefined
        || options.topic !== undefined || options.assignee !== undefined || options.commentKind !== undefined
        || Boolean(options.q) || options.priority !== undefined || Boolean(options.maxPriority) || options.overdue === true
        || options.createdByMe === true || options.openOnly === true;
    const list = () => listTaskPage(context, options, filter, page, probe);
    return probe || options.staleAfterMs !== undefined ? context.db.transaction(list)() : list();
}

interface RecentSessionRow {
    session_id: string;
    last_at: string;
}

export function getRecentTaskSession(context: Context, ref: string): RecentTaskSession | null {
    const key = requireKey(context, ref);
    const own = context.db.query<RecentSessionRow, [number]>(
        "SELECT session_id, last_at FROM task_sessions WHERE task_id = ? ORDER BY last_at DESC, session_id ASC LIMIT 1",
    ).get(key);
    if (own) return { source: "task", sessionId: own.session_id, lastAt: own.last_at };
    const task = context.db.query<{ project_id: number | null }, [number]>("SELECT project_id FROM tasks WHERE id = ?").get(key);
    if (!task || task.project_id === null) return null;
    const project = context.db.query<RecentSessionRow, [number]>(
        `SELECT task_sessions.session_id, task_sessions.last_at FROM task_sessions
         JOIN tasks ON tasks.id = task_sessions.task_id WHERE tasks.project_id = ?
         ORDER BY task_sessions.last_at DESC, tasks.id ASC, task_sessions.session_id ASC LIMIT 1`,
    ).get(task.project_id);
    return project ? { source: "project", sessionId: project.session_id, lastAt: project.last_at } : null;
}

interface SessionRow {
    row_id: number;
    session_id: string;
    first_at: string;
    last_at: string;
}

interface SessionCursor {
    scope: string;
    rowId: number;
}

export function listTaskSessions(context: Context, ref: string, options: CursorPageOptions = {}): Page<TaskSession> {
    const key = requireKey(context, ref);
    const limit = paging({ limit: options.limit }, {}).limit;
    const scope = `task_sessions:${context.account}:${context.place}:${key}`;
    let cursor: SessionCursor | null = null;
    if (options.cursor != null) {
        if (typeof options.cursor !== "string" || options.cursor.length > 2048) throw new ArcStoreError("invalid_request", "Invalid page cursor");
        try {
            cursor = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")) as SessionCursor;
            if (!cursor || cursor.scope !== scope || !Number.isSafeInteger(cursor.rowId) || cursor.rowId < 1) {
                throw new ArcStoreError("invalid_request", "Invalid page cursor");
            }
        } catch {
            throw new ArcStoreError("invalid_request", "Invalid page cursor");
        }
    }
    const args: SQLQueryBindings[] = [key];
    const after = cursor ? " AND session_id > (SELECT session_id FROM task_sessions WHERE task_id = ? AND rowid = ?)" : "";
    if (cursor) args.push(key, cursor.rowId);
    args.push(limit + 1);
    const rows = context.db.query<SessionRow, SQLQueryBindings[]>(
        `SELECT rowid AS row_id, session_id, first_at, last_at FROM task_sessions
         WHERE task_id = ?${after} ORDER BY session_id ASC LIMIT ?`,
    ).all(...args);
    const last = rows[Math.min(rows.length, limit) - 1];
    return {
        items: rows.slice(0, limit).map(row => ({ sessionId: row.session_id, firstAt: row.first_at, lastAt: row.last_at })),
        nextCursor: rows.length > limit && last
            ? Buffer.from(JSON.stringify({ scope, rowId: last.row_id })).toString("base64url") : null,
    };
}

export function recordSession(context: Context, ref: string, sessionId: string): void {
    const session = text(sessionId, "session ID", true);
    const key = requireKey(context, ref);
    const now = new Date().toISOString();
    context.db.query(
        `INSERT INTO task_sessions (task_id, session_id, first_at, last_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (task_id, session_id) DO UPDATE SET last_at = excluded.last_at`,
    ).run(key, session, now, now);
}
