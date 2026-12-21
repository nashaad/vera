import type { SQLQueryBindings } from "bun:sqlite";
import { ArcStoreError } from "./errors.ts";
import type { Context } from "./internal.ts";
import { paging } from "./paging.ts";
import { PROJECT_JOIN, SUMMARY_COLUMNS, fromSummaryRow, type TaskSummaryRow } from "./tasks.ts";
import type { ArcTaskDetail, Page, TaskDetailListOptions, TaskPrerequisite, TaskStatus } from "./types.ts";

// A page stops before its bodies pass this many UTF-8 bytes, unless it holds only one task.
export const TASK_DETAIL_BODY_BYTES = 1024 * 1024;

interface DetailRow extends TaskSummaryRow {
    status_changed_at: string;
    queue_position: number | null;
    body_bytes: number;
}

interface PrerequisiteRow {
    owner: number;
    short_id: string;
    status: TaskStatus;
    archived: number;
}

interface DetailCursor {
    scope: string;
    key: number;
    changedAt?: string;
}

interface DetailRequest {
    finished: boolean;
    since: string | null;
    scope: string;
}

const DETAIL_COLUMNS = `${SUMMARY_COLUMNS}, status_changed_at, length(CAST(body AS BLOB)) AS body_bytes,
    (SELECT position FROM task_queue WHERE task_id = tasks.id) AS queue_position`;

function invalid(message: string): ArcStoreError {
    return new ArcStoreError("invalid_request", message);
}

function detailRequest(context: Context, options: TaskDetailListOptions): DetailRequest {
    if (options.state !== "open" && options.state !== "finished") throw invalid("Invalid task state");
    if (options.state === "open" && options.since !== undefined) throw invalid("since applies only to finished tasks");
    const since = options.since === undefined ? null : sinceText(options.since);
    const finished = options.state === "finished";
    const scope = JSON.stringify([context.account, context.place, options.state, since]);
    return { finished, since, scope };
}

function sinceText(value: unknown): string {
    const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
    if (Number.isNaN(time)) throw invalid("Invalid since timestamp");
    return new Date(time).toISOString();
}

function readCursor(value: string | null | undefined, request: DetailRequest): DetailCursor | null {
    if (value == null) return null;
    try {
        if (typeof value !== "string" || value.length > 2048) throw new Error("cursor");
        const cursor = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as DetailCursor;
        if (cursor.scope !== request.scope || !Number.isSafeInteger(cursor.key) || cursor.key < 1) throw new Error("cursor");
        if (request.finished && typeof cursor.changedAt !== "string") throw new Error("cursor");
        return cursor;
    } catch {
        throw invalid("Invalid page cursor");
    }
}

function encodeCursor(request: DetailRequest, row: DetailRow): string {
    const cursor: DetailCursor = request.finished
        ? { scope: request.scope, key: row.id, changedAt: row.status_changed_at }
        : { scope: request.scope, key: row.id };
    return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function candidateRows(context: Context, request: DetailRequest, cursor: DetailCursor | null, fetch: number): DetailRow[] {
    const args: SQLQueryBindings[] = [context.place];
    let where = "place = ? AND kind = 'task' AND archived_at IS NULL";
    let order = "id";
    if (request.finished) {
        where += " AND status = 'done'";
        order = "status_changed_at, id";
        if (request.since !== null) {
            where += " AND status_changed_at >= ?";
            args.push(request.since);
        }
        if (cursor) {
            where += " AND (status_changed_at, id) > (?, ?)";
            args.push(cursor.changedAt!, cursor.key);
        }
    } else {
        where += " AND status NOT IN ('done', 'failed')";
        if (cursor) {
            where += " AND id > ?";
            args.push(cursor.key);
        }
    }
    args.push(fetch);
    return context.db.query<DetailRow, SQLQueryBindings[]>(
        `SELECT ${DETAIL_COLUMNS} FROM tasks${PROJECT_JOIN} WHERE ${where} ORDER BY ${order} LIMIT ?`,
    ).all(...args);
}

// Takes rows in order until the page is full or the next body would pass the byte cap.
function fitPage(rows: DetailRow[], limit: number): { chosen: DetailRow[]; more: boolean } {
    const chosen: DetailRow[] = [];
    let bytes = 0;
    for (const row of rows) {
        if (chosen.length === limit) return { chosen, more: true };
        if (chosen.length > 0 && bytes + row.body_bytes > TASK_DETAIL_BODY_BYTES) return { chosen, more: true };
        bytes += row.body_bytes;
        chosen.push(row);
    }
    return { chosen, more: false };
}

function bodies(context: Context, ids: number[]): Map<number, string> {
    const rows = context.db.query<{ id: number; body: string }, [string]>(
        "SELECT id, body FROM tasks WHERE id IN (SELECT value FROM json_each(?))",
    ).all(JSON.stringify(ids));
    return new Map(rows.map(row => [row.id, row.body]));
}

function prerequisites(context: Context, ids: number[]): Map<number, TaskPrerequisite[]> {
    const rows = context.db.query<PrerequisiteRow, [string]>(
        `SELECT d.task_id AS owner, t.place || '-' || t.number AS short_id, t.status AS status,
            (t.archived_at IS NOT NULL) AS archived
         FROM task_dependencies d JOIN tasks t ON t.id = d.dependency_id
         WHERE d.task_id IN (SELECT value FROM json_each(?)) ORDER BY d.task_id, t.id`,
    ).all(JSON.stringify(ids));
    const byOwner = new Map<number, TaskPrerequisite[]>();
    for (const row of rows) {
        const list = byOwner.get(row.owner) ?? [];
        list.push({ id: row.short_id, status: row.status, archived: row.archived === 1 });
        byOwner.set(row.owner, list);
    }
    return byOwner;
}

export function listTaskDetails(context: Context, options: TaskDetailListOptions): Page<ArcTaskDetail> {
    const request = detailRequest(context, options);
    const limit = paging({ limit: options.limit }, {}).limit;
    const cursor = readCursor(options.cursor, request);
    return context.db.transaction(() => {
        const { chosen, more } = fitPage(candidateRows(context, request, cursor, limit + 1), limit);
        if (chosen.length === 0) return { items: [], nextCursor: null };
        const ids = chosen.map(row => row.id);
        const bodyById = bodies(context, ids);
        const waitsById = prerequisites(context, ids);
        const items = chosen.map((row): ArcTaskDetail => ({
            ...fromSummaryRow(context, row),
            body: bodyById.get(row.id) ?? "",
            statusChangedAt: row.status_changed_at,
            queuePosition: row.queue_position,
            waitsOn: waitsById.get(row.id) ?? [],
        }));
        const last = chosen[chosen.length - 1]!;
        return { items, nextCursor: more ? encodeCursor(request, last) : null };
    })();
}
