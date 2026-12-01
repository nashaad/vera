import type { SQLQueryBindings } from "bun:sqlite";
import { ArcStoreError } from "./errors.ts";
import type { PageOptions, ProjectListOrder, TaskListOrder } from "./types.ts";

type PagingOrder = TaskListOrder | ProjectListOrder;

interface Cursor {
    order: PagingOrder;
    filter: string;
    value: string | null;
    key: number;
    snapshot?: string;
    priority?: number;
}

export interface Paging {
    limit: number;
    order: PagingOrder;
    field: string;
    direction: "ASC" | "DESC";
    filter: string;
    cursor: Cursor | null;
}

export function paging(options: PageOptions<PagingOrder>, filter: object, scope: "task" | "project" = "task"): Paging {
    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1) throw new ArcStoreError("invalid_request", "Invalid page limit");
    const order = options.order ?? "recently_updated";
    if (order !== "recently_updated" && order !== "newest" && order !== "oldest" && order !== "priority"
        && order !== "due" && order !== "target_date") throw new ArcStoreError("invalid_request", "Invalid page order");
    if ((scope === "task" && order === "target_date") || (scope === "project" && (order === "due" || order === "priority"))) {
        throw new ArcStoreError("invalid_request", "Invalid page order");
    }
    const signature = JSON.stringify(filter);
    let cursor: Cursor | null = null;
    if (options.cursor != null) {
        if (typeof options.cursor !== "string" || options.cursor.length > 2048) throw new ArcStoreError("invalid_request", "Invalid page cursor");
        try {
            cursor = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")) as Cursor;
            if (!cursor || cursor.order !== order || cursor.filter !== signature
                || (typeof cursor.value !== "string" && !((order === "due" || order === "target_date") && cursor.value === null))
                || !Number.isSafeInteger(cursor.key) || cursor.key < 1
                || (cursor.snapshot !== undefined && typeof cursor.snapshot !== "string")
                || (order === "priority" && (!Number.isInteger(cursor.priority) || cursor.priority! < 1 || cursor.priority! > 6))) throw new ArcStoreError("invalid_request", "");
        } catch {
            throw new ArcStoreError("invalid_request", "Invalid page cursor");
        }
    }
    const field = order === "recently_updated" ? "updated_at" : order === "due" ? "due_at"
        : order === "target_date" ? "target_date" : "created_at";
    const direction = order === "oldest" || order === "priority" || order === "due" || order === "target_date" ? "ASC" : "DESC";
    return { limit: Math.min(limit, 200), order, field, direction, filter: signature, cursor };
}

export function cursorClause(page: Paging, key: string, args: SQLQueryBindings[]): string {
    if (!page.cursor) return "";
    if (page.order === "due" || page.order === "target_date") {
        if (page.cursor.value === null) {
            args.push(page.cursor.key);
            return ` AND (${page.field} IS NULL) >= 1 AND ${key} > ?`;
        }
        args.push(page.cursor.value, page.cursor.key);
        return ` AND (${page.field} IS NULL OR (${page.field}, ${key}) > (?, ?))`;
    }
    if (page.order === "priority") {
        args.push(page.cursor.priority!, page.cursor.value, page.cursor.key);
        return ` AND (CASE WHEN priority = 0 THEN 6 ELSE priority END, created_at, ${key}) > (?, ?, ?)`;
    }
    args.push(page.cursor.value, page.cursor.key);
    return ` AND (${page.field}, ${key}) ${page.direction === "ASC" ? ">" : "<"} (?, ?)`;
}

export function orderClause(page: Paging, key: string): string {
    if (page.order === "due" || page.order === "target_date") return `${page.field} IS NULL, ${page.field}, ${key}`;
    return page.order === "priority" ? `CASE WHEN priority = 0 THEN 6 ELSE priority END, created_at, ${key}`
        : `${page.field} ${page.direction}, ${key} ${page.direction}`;
}

export function nextCursor(page: Paging, value: string | null, key: number, snapshot?: string, priority?: number): string {
    return Buffer.from(JSON.stringify({ order: page.order, filter: page.filter, value, key, snapshot,
        priority: page.order === "priority" ? priority : undefined })).toString("base64url");
}
