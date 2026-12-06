import { closeSync, fsyncSync, lstatSync, openSync, readSync, realpathSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { isAbsolute } from "node:path";
import { ArcStoreError } from "./errors.ts";
import type { Context } from "./internal.ts";
import { VERSION } from "./schema.ts";
import type { ArcExportResult } from "./types.ts";

export const EXPORT_MARKER = '{"arcExport":';

export const EXPORT_TABLES = [
    "projects", "epics", "tasks", "task_queue", "task_sessions", "aliases", "task_dependencies", "comments", "body_versions",
    "saved_filters", "events", "legacy_import_sources", "legacy_import_empty_histories", "counters",
] as const;

const CHUNK_CHARS = 1 << 20;

export function fileError(error: unknown, path: string, action: string): ArcStoreError {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    return new ArcStoreError("invalid_request", `Cannot ${action} ${path}: ${code}`);
}

export function exportArcFile(context: Context, requested: string): ArcExportResult {
    if (!isAbsolute(requested)) throw new ArcStoreError("invalid_request", "Export path must be absolute");
    const destination = resolveDestination(requested);
    refuseForeignFile(destination);
    const temp = `${destination}.${process.pid}.tmp`;
    let fd: number;
    try {
        fd = openSync(temp, "wx", 0o600);
    } catch (error) {
        throw createError(error, destination);
    }
    let open = true;
    try {
        const result = writeExport(context, fd);
        fsyncSync(fd);
        closeSync(fd);
        open = false;
        renameSync(temp, destination);
        return result;
    } catch (error) {
        if (open) closeSync(fd);
        rmSync(temp, { force: true });
        if (error instanceof ArcStoreError) throw error;
        throw fileError(error, destination, "write Arc export");
    }
}

function createError(error: unknown, destination: string): ArcStoreError {
    const code = (error as NodeJS.ErrnoException).code;
    const reason = code === "ENOENT" ? "the folder does not exist"
        : code === "EACCES" || code === "EPERM" || code === "EROFS" ? "the folder is not writable"
        : code ?? "unknown error";
    return new ArcStoreError("invalid_request", `Cannot create Arc export ${destination}: ${reason}`);
}

function resolveDestination(path: string): string {
    try {
        return realpathSync(path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw fileError(error, path, "resolve export destination");
    }
    try {
        lstatSync(path);
    } catch {
        return path;
    }
    throw new ArcStoreError("invalid_request", `Export destination is a dangling link: ${path}`);
}

function refuseForeignFile(destination: string): void {
    try {
        if (!statSync(destination).isFile()) {
            throw new ArcStoreError("invalid_request", `Export destination is not a regular file: ${destination}`);
        }
    } catch (error) {
        if (error instanceof ArcStoreError) throw error;
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw fileError(error, destination, "read export destination");
        return;
    }
    let fd: number;
    try {
        fd = openSync(destination, "r");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw fileError(error, destination, "read export destination");
    }
    try {
        const head = Buffer.alloc(EXPORT_MARKER.length);
        let read: number;
        try {
            read = readSync(fd, head, 0, head.length, 0);
        } catch (error) {
            throw fileError(error, destination, "read export destination");
        }
        if (head.toString("utf8", 0, read) !== EXPORT_MARKER) {
            throw new ArcStoreError("conflict", `Export destination exists and is not an Arc export: ${destination}`);
        }
    } finally {
        closeSync(fd);
    }
}

function writeExport(context: Context, fd: number): ArcExportResult {
    const { db } = context;
    const result: ArcExportResult = { projects: 0, tasks: 0, todos: 0 };
    const countRows = (from: string): number => db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${from}`).get()!.n;
    let pending = JSON.stringify({ arcExport: 1, schema: VERSION, account: context.account, place: context.place }) + "\n";
    db.transaction(() => {
        result.projects = countRows("projects");
        result.tasks = countRows("tasks WHERE kind = 'task'");
        result.todos = countRows("tasks WHERE kind = 'todo'");
        for (const table of EXPORT_TABLES) {
            for (const row of db.query(`SELECT * FROM ${table} ORDER BY rowid`).iterate()) {
                pending += JSON.stringify([table, row]) + "\n";
                if (pending.length >= CHUNK_CHARS) {
                    writeAll(fd, pending);
                    pending = "";
                }
            }
        }
    }).deferred();
    writeAll(fd, pending);
    return result;
}

function writeAll(fd: number, text: string): void {
    const bytes = Buffer.from(text, "utf8");
    let offset = 0;
    while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset);
}
