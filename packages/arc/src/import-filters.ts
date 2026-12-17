import { DEFAULT_PROJECT_NAME } from "./default-project.ts";
import { ArcStoreError } from "./errors.ts";
import type { ImportSource } from "./import-source.ts";
import { skipImport } from "./import-counts.ts";
import { taskStatuses, timestamp } from "./internal.ts";
import type { Context } from "./internal.ts";
import type { ImportCount, JsonObject, SavedFilterView, TaskStatus } from "./types.ts";

interface LegacyFilter {
    id: number;
    name: string;
    path: string;
    created_at: string;
}

interface Translation {
    filter: JsonObject;
    view: SavedFilterView;
    reason?: string;
}

function translate(context: Context, source: ImportSource, path: string): Translation {
    const filter: JsonObject = {};
    const view: SavedFilterView = {
        layout: "list", groupBy: "status", order: "priority",
        properties: ["id", "priority", "project", "topic", "assignee", "sessions", "place", "age"],
    };
    const result: Translation = { filter, view };
    const parts = path.split("?");
    if (parts.length > 2 || (parts[0] !== "/ui" && parts[0] !== "/ui/issues") || path.includes("#")) {
        result.reason = "invalid:path";
        return result;
    }
    const todo = parts[0] === "/ui";
    if (todo) {
        filter.kind = "todo";
        filter.status = "ready";
        view.properties = ["place"];
    }
    const params = new URLSearchParams(parts[1] ?? "");
    const seen = new Set<string>();
    for (const [key] of params) {
        if (seen.has(key)) {
            result.reason = `duplicate:${key}`;
            return result;
        }
        seen.add(key);
    }
    const type = params.get("type");
    if (type) {
        if ((type !== "work" && type !== "todo") || (todo && type !== "todo")) {
            result.reason = "unsupported:type";
            return result;
        }
        filter.kind = type === "work" ? "task" : "todo";
    }
    for (const [key, value] of params) {
        if (todo && !["project", "q", "due", "priority", "notes", "open", "showDone", "type", "includeArchived"].includes(key)) {
            result.reason = `unsupported:${key}`;
            return result;
        }
        switch (key) {
            case "type":
                break;
            case "q":
                if (value.trim()) result.reason = "unsupported:q";
                break;
            case "topic":
            case "assigned_to":
                if (value) result.reason = `unsupported:${key}`;
                break;
            case "project": {
                if (!value) break;
                if (filter.kind !== "task") {
                    result.reason = "unsupported:project";
                    break;
                }
                if (value === "none") {
                    filter.project = context.db.query<{ number: number }, [string, string]>(
                        "SELECT number FROM projects WHERE place = ? AND name = ?",
                    ).get(context.place, DEFAULT_PROJECT_NAME)!.number;
                    break;
                }
                const old = source.query<{ name: string }, [string]>("SELECT name FROM projects WHERE id = ?").get(value);
                const project = old && context.db.query<{ number: number }, [string, string]>(
                    "SELECT number FROM projects WHERE place = ? AND name = ?",
                ).get(context.place, old.name);
                if (!project) result.reason = "unsupported:project";
                else filter.project = project.number;
                break;
            }
            case "status":
                if (value && !taskStatuses.includes(value as TaskStatus)) result.reason = "unsupported:status";
                else if (value) filter.status = value;
                break;
            case "priority":
                if (value && !/^[1-5]$/.test(value)) result.reason = "unsupported:priority";
                else if (value) filter.maxPriority = Number(value);
                break;
            case "kind":
                if (value && !["decided", "accepted", "sent_back", "finding", "status"].includes(value)) result.reason = "unsupported:kind";
                else if (value) filter.commentKind = value;
                break;
            case "open":
                if (value !== "true" && value !== "false") result.reason = "unsupported:open";
                else if (value === "true" && filter.kind !== "todo") result.reason = "unsupported:open";
                break;
            case "showDone":
                if ((value !== "true" && value !== "false") || filter.kind !== "todo") result.reason = "unsupported:showDone";
                break;
            case "includeArchived":
                result.reason = "unsupported:includeArchived";
                break;
            case "archived":
                if (value !== "false") result.reason = "unsupported:archived";
                break;
            case "sort":
                if (!value) break;
                if (value === "priority") view.order = "priority";
                else if (value === "newest" || value === "oldest") view.order = value;
                else if (value === "updated") view.order = "updated";
                else result.reason = "unsupported:sort";
                break;
            default:
                result.reason = `unsupported:${key}`;
        }
        if (result.reason) return result;
    }
    if (todo && params.get("showDone") === "true") delete filter.status;
    if (params.get("open") === "true" || params.get("showDone") === "false") {
        if (filter.status !== undefined && filter.status !== "ready") result.reason = "unsupported:open";
        else filter.status = "ready";
    }
    return result;
}

export function importLegacyFilters(context: Context, source: ImportSource, count: ImportCount): void {
    const rows = source.query<LegacyFilter, []>("SELECT id, name, path, created_at FROM saved_filters ORDER BY id");
    const existing = context.db.query<{ found: number }, [number]>(
        "SELECT 1 AS found FROM saved_filters WHERE json_valid(legacy) AND json_extract(legacy, '$.id') = ? LIMIT 1",
    );
    const insert = context.db.query(
        "INSERT INTO saved_filters (name, filter_json, view_json, created_at, updated_at, legacy) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const row of rows.iterate()) {
        if (!Number.isSafeInteger(row.id) || row.id < 1) throw new ArcStoreError("invalid_request", `Invalid source saved filter ID: ${row.id}`);
        if (existing.get(row.id)) {
            skipImport(count, "already_imported");
            continue;
        }
        if (typeof row.path !== "string" || Buffer.byteLength(row.path) > 65536
            || typeof row.name !== "string" || !row.name.trim() || Buffer.byteLength(row.name.trim()) > 256) {
            skipImport(count, "invalid:filter");
            continue;
        }
        let created: string;
        try {
            created = timestamp(row.created_at, "filter creation time");
        } catch {
            skipImport(count, "invalid:created_at");
            continue;
        }
        const translated = translate(context, source, row.path);
        if (translated.reason) {
            skipImport(count, translated.reason);
            continue;
        }
        insert.run(row.name.trim(), JSON.stringify(translated.filter), JSON.stringify(translated.view), created, created,
            JSON.stringify({ id: row.id, path: row.path }));
        count.imported++;
    }
}
