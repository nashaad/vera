import type { SQLQueryBindings } from "bun:sqlite";
import { ArcStoreError } from "./errors.ts";
import { DEFAULT_PROJECT_NAME } from "./default-project.ts";
import { checkFieldCap } from "./field-caps.ts";
import type { Context } from "./internal.ts";
import { projectOwner, syncImageRefs } from "./image-refs.ts";
import { dateOnly, projectStatuses, text } from "./internal.ts";
import { cursorClause, nextCursor, orderClause, paging } from "./paging.ts";
import type { ArcProjectSummary, Page, Project, ProjectInput, ProjectListOptions, ProjectRef, ProjectStatus } from "./types.ts";

interface ProjectRow {
    number: number;
    place: string;
    name: string;
    brief: string;
    status: ProjectStatus;
    target_date: string | null;
    created_at: string;
    updated_at: string;
    archived_at: string | null;
}

interface ProjectSummaryRow extends Omit<ProjectRow, "brief"> {
    brief: Uint8Array | null;
}

const COLUMNS = "number, place, name, brief, status, target_date, created_at, updated_at, archived_at";
const SUMMARY_BRIEF_LENGTH = 280;
// A code point uses at most four UTF-8 bytes; BLOB substrings retain NULs.
const SUMMARY_BRIEF_BYTES = (SUMMARY_BRIEF_LENGTH + 1) * 4;
const SUMMARY_COLUMNS = `number, place, name, substr(CAST(brief AS BLOB), 1, ${SUMMARY_BRIEF_BYTES}) AS brief,
    status, target_date, created_at, updated_at, archived_at`;

function fromRow(row: ProjectRow): Project {
    return {
        key: row.number, place: row.place, name: row.name, brief: row.brief,
        status: row.status, targetDate: row.target_date, createdAt: row.created_at,
        updatedAt: row.updated_at, archivedAt: row.archived_at,
    };
}

function fromSummaryRow(row: ProjectSummaryRow): ArcProjectSummary {
    const brief = row.brief === null ? "" : Buffer.from(row.brief).toString("utf8");
    let end = 0;
    let count = 0;
    for (const char of brief) {
        if (count === SUMMARY_BRIEF_LENGTH) {
            return { ...fromRow({ ...row, brief: brief.slice(0, end) }), briefTruncated: true };
        }
        end += char.length;
        count++;
    }
    return fromRow({ ...row, brief });
}

export function getProject(context: Context, ref: ProjectRef): Project | null {
    if ((typeof ref !== "string" || !ref) && (typeof ref !== "number" || !Number.isSafeInteger(ref) || ref < 1)) {
        throw new ArcStoreError("invalid_request", "Invalid project reference");
    }
    const column = typeof ref === "number" ? "number" : "name";
    const row = context.db.query<ProjectRow, [string, ProjectRef]>(
        `SELECT ${COLUMNS} FROM projects WHERE place = ? AND ${column} = ?`,
    ).get(context.place, ref);
    return row ? fromRow(row) : null;
}

export function requireProject(context: Context, ref: ProjectRef): Project {
    const project = getProject(context, ref);
    if (!project) throw new ArcStoreError("not_found", `Project not found: ${ref}`);
    return project;
}

function fields(input: ProjectInput): { name: string; brief: string; status: ProjectStatus; targetDate: string | null } {
    const name = text(input.name, "project name", true).trim();
    const brief = text(input.brief ?? "", "project brief");
    checkFieldCap("project name", name);
    checkFieldCap("project brief", brief);
    const status = input.status ?? "planned";
    if (!projectStatuses.includes(status)) throw new ArcStoreError("invalid_request", "Invalid project status");
    return { name, brief, status, targetDate: dateOnly(input.targetDate ?? null, "target date") };
}

export function createProject(context: Context, input: ProjectInput): Project {
    const values = fields(input);
    return context.db.transaction(() => {
        const now = new Date().toISOString();
        const row = context.db.query<{ number: number }, SQLQueryBindings[]>(
            `INSERT INTO projects (place, name, brief, status, target_date, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING number`,
        ).get(context.place, values.name, values.brief, values.status, values.targetDate, now, now)!;
        syncImageRefs(context.db, projectOwner(row.number), values.brief, now);
        return requireProject(context, row.number);
    }).immediate();
}

export function updateProject(context: Context, ref: ProjectRef, patch: Partial<ProjectInput>): Project {
    return context.db.transaction(() => {
        const existing = requireProject(context, ref);
        const values = fields({ ...existing, ...patch });
        if (existing.name === DEFAULT_PROJECT_NAME && (values.name !== DEFAULT_PROJECT_NAME || values.status === "completed")) {
            throw new ArcStoreError("conflict", `${DEFAULT_PROJECT_NAME} cannot be renamed or completed`);
        }
        const now = new Date().toISOString();
        context.db.query(
            "UPDATE projects SET name = ?, brief = ?, status = ?, target_date = ?, updated_at = ? WHERE number = ?",
        ).run(values.name, values.brief, values.status, values.targetDate, now, existing.key);
        syncImageRefs(context.db, projectOwner(existing.key), values.brief, now);
        return requireProject(context, existing.key);
    }).immediate();
}

export function archiveProject(context: Context, ref: ProjectRef): Project {
    return context.db.transaction(() => {
        const existing = requireProject(context, ref);
        if (existing.name === DEFAULT_PROJECT_NAME) throw new ArcStoreError("conflict", `${DEFAULT_PROJECT_NAME} cannot be archived`);
        if (!existing.archivedAt) {
            const now = new Date().toISOString();
            context.db.query("UPDATE projects SET archived_at = ?, updated_at = ? WHERE number = ?").run(now, now, existing.key);
        }
        return requireProject(context, existing.key);
    }).immediate();
}

export function listProjects(context: Context, options: ProjectListOptions = {}): Page<ArcProjectSummary> {
    if ((options.order as string | undefined) === "priority" || (options.order as string | undefined) === "due") throw new ArcStoreError("invalid_request", "Invalid project page order");
    if (options.status !== undefined && !projectStatuses.includes(options.status)) throw new ArcStoreError("invalid_request", "Invalid project status");
    if (options.includeArchived !== undefined && typeof options.includeArchived !== "boolean") throw new ArcStoreError("invalid_request", "Invalid archive filter");
    const filter = { status: options.status ?? null, includeArchived: options.includeArchived ?? false };
    const page = paging(options, filter, "project");
    const args: SQLQueryBindings[] = [context.place];
    let where = " WHERE place = ?";
    if (!filter.includeArchived) where += " AND archived_at IS NULL";
    if (filter.status) { where += " AND status = ?"; args.push(filter.status); }
    where += cursorClause(page, "number", args);
    args.push(page.limit + 1);
    const rows = context.db.query<ProjectSummaryRow, SQLQueryBindings[]>(
        `SELECT ${SUMMARY_COLUMNS} FROM projects${where} ORDER BY ${orderClause(page, "number")} LIMIT ?`,
    ).all(...args);
    const more = rows.length > page.limit;
    const items = rows.slice(0, page.limit).map(fromSummaryRow);
    const last = rows[Math.min(rows.length, page.limit) - 1];
    return { items, nextCursor: more && last ? nextCursor(page, page.field === "updated_at" ? last.updated_at : page.field === "target_date" ? last.target_date : last.created_at, last.number) : null };
}
