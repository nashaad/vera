import type { SQLQueryBindings } from "bun:sqlite";
import { ArcStoreError } from "./errors.ts";
import { checkFilterTextCaps, checkSavedFilterNameSize } from "./field-caps.ts";
import type { Context } from "./internal.ts";
import { text } from "./internal.ts";
import { paging } from "./paging.ts";
import type { CursorPageOptions, JsonObject, Page, SavedFilter, SavedFilterInput, SavedFilterView } from "./types.ts";

interface SavedFilterRow {
    id: number;
    name: string;
    filter_json: string;
    view_json: string;
    created_at: string;
    updated_at: string;
}

interface NameCursor {
    name: string;
    id: number;
    scope: string;
}

const COLUMNS = "id, name, filter_json, view_json, created_at, updated_at";

function json(value: unknown, maxBytes: number): string {
    let result: string;
    try {
        result = JSON.stringify(value, (_key, item: unknown) => {
            if (typeof item === "number" && !Number.isFinite(item)) throw new ArcStoreError("invalid_request", "");
            if (["undefined", "function", "symbol", "bigint"].includes(typeof item)) throw new ArcStoreError("invalid_request", "");
            if (item && typeof item === "object" && !Array.isArray(item)) {
                const prototype = Object.getPrototypeOf(item);
                if (prototype !== Object.prototype && prototype !== null) throw new ArcStoreError("invalid_request", "");
            }
            return item;
        });
    } catch {
        throw new ArcStoreError("invalid_request", "Invalid saved filter JSON");
    }
    if (typeof result !== "string" || Buffer.byteLength(result) > maxBytes) throw new ArcStoreError("too_large", "Saved filter is too large");
    return result;
}

function validated(input: SavedFilterInput): { name: string; filter: string; view: string } {
    if (!input || typeof input !== "object") throw new ArcStoreError("invalid_request", "Invalid saved filter");
    const name = text(input.name, "filter name", true).trim();
    checkSavedFilterNameSize(name);
    if (!input.filter || typeof input.filter !== "object" || Array.isArray(input.filter)) throw new ArcStoreError("invalid_request", "Invalid saved filter criteria");
    checkFilterTextCaps(input.filter);
    const view = input.view;
    if (!view || typeof view !== "object" || (view.layout !== "list" && view.layout !== "board")
        || (view.groupBy !== null && (typeof view.groupBy !== "string" || !view.groupBy.trim()))
        || typeof view.order !== "string" || !view.order.trim() || !Array.isArray(view.properties)
        || view.properties.length > 128 || view.properties.some(property => typeof property !== "string" || !property.trim())) {
        throw new ArcStoreError("invalid_request", "Invalid saved filter view");
    }
    return { name, filter: json(input.filter, 65536), view: json(view, 16384) };
}

function fromRow(row: SavedFilterRow): SavedFilter {
    return {
        id: row.id, name: row.name, filter: JSON.parse(row.filter_json) as JsonObject,
        view: JSON.parse(row.view_json) as SavedFilterView, createdAt: row.created_at, updatedAt: row.updated_at,
    };
}

function validateId(id: number): void {
    if (!Number.isSafeInteger(id) || id < 1) throw new ArcStoreError("invalid_request", "Invalid saved filter ID");
}

export function createSavedFilter(context: Context, input: SavedFilterInput): SavedFilter {
    const values = validated(input);
    const now = new Date().toISOString();
    const row = context.db.query<SavedFilterRow, [string, string, string, string, string]>(
        `INSERT INTO saved_filters (name, filter_json, view_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?) RETURNING ${COLUMNS}`,
    ).get(values.name, values.filter, values.view, now, now)!;
    return fromRow(row);
}

export function getSavedFilter(context: Context, id: number): SavedFilter | null {
    validateId(id);
    const row = context.db.query<SavedFilterRow, [number]>(`SELECT ${COLUMNS} FROM saved_filters WHERE id = ?`).get(id);
    return row ? fromRow(row) : null;
}

export function updateSavedFilter(context: Context, id: number, input: SavedFilterInput): SavedFilter {
    validateId(id);
    const values = validated(input);
    const row = context.db.query<SavedFilterRow, [string, string, string, string, number]>(
        `UPDATE saved_filters SET name = ?, filter_json = ?, view_json = ?, updated_at = ? WHERE id = ? RETURNING ${COLUMNS}`,
    ).get(values.name, values.filter, values.view, new Date().toISOString(), id);
    if (!row) throw new ArcStoreError("not_found", "Saved filter not found");
    return fromRow(row);
}

export function deleteSavedFilter(context: Context, id: number): void {
    validateId(id);
    if (context.db.query("DELETE FROM saved_filters WHERE id = ?").run(id).changes === 0) throw new ArcStoreError("not_found", "Saved filter not found");
}

export function listSavedFilters(context: Context, options: CursorPageOptions = {}): Page<SavedFilter> {
    const limit = paging({ limit: options.limit }, {}).limit;
    let cursor: NameCursor | null = null;
    if (options.cursor != null) {
        if (typeof options.cursor !== "string" || options.cursor.length > 2048) throw new ArcStoreError("invalid_request", "Invalid page cursor");
        try {
            cursor = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")) as NameCursor;
            if (!cursor || cursor.scope !== "saved_filters" || typeof cursor.name !== "string"
                || !Number.isSafeInteger(cursor.id) || cursor.id < 1) throw new ArcStoreError("invalid_request", "");
        } catch {
            throw new ArcStoreError("invalid_request", "Invalid page cursor");
        }
    }
    const args: SQLQueryBindings[] = [];
    let where = "";
    if (cursor) {
        where = " WHERE (name COLLATE NOCASE > ? COLLATE NOCASE OR (name COLLATE NOCASE = ? COLLATE NOCASE AND id > ?))";
        args.push(cursor.name, cursor.name, cursor.id);
    }
    args.push(limit + 1);
    const rows = context.db.query<SavedFilterRow, SQLQueryBindings[]>(
        `SELECT ${COLUMNS} FROM saved_filters${where} ORDER BY name COLLATE NOCASE, id LIMIT ?`,
    ).all(...args);
    const more = rows.length > limit;
    const last = rows[Math.min(rows.length, limit) - 1];
    return {
        items: rows.slice(0, limit).map(fromRow),
        nextCursor: more && last ? Buffer.from(JSON.stringify({ name: last.name, id: last.id, scope: "saved_filters" })).toString("base64url") : null,
    };
}
