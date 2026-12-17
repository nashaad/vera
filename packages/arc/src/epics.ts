import type { SQLQueryBindings } from "bun:sqlite";
import { ArcStoreError } from "./errors.ts";
import { checkFieldCap } from "./field-caps.ts";
import type { Context } from "./internal.ts";
import { dateOnly, projectStatuses, text } from "./internal.ts";
import { cursorClause, nextCursor, orderClause, paging } from "./paging.ts";
import { epicOwner, syncImageRefs } from "./image-refs.ts";
import { requireProject } from "./projects.ts";
import type { ArcEpicSummary, Epic, EpicInput, EpicListOptions, EpicProgress, EpicRef, Page, ProjectInput, ProjectStatus } from "./types.ts";

interface EpicRow {
    number: number;
    place: string;
    project_id: number;
    project_name: string;
    name: string;
    brief: string;
    status: ProjectStatus;
    target_date: string | null;
    created_at: string;
    updated_at: string;
    archived_at: string | null;
}

const COLUMNS = `epics.number, epics.place, epics.project_id, projects.name AS project_name,
    epics.name, epics.brief, epics.status, epics.target_date, epics.created_at, epics.updated_at, epics.archived_at`;

function fromRow(row: EpicRow): Epic {
    return {
        key: row.number, place: row.place, project: row.project_id, projectName: row.project_name,
        name: row.name, brief: row.brief, status: row.status, targetDate: row.target_date,
        createdAt: row.created_at, updatedAt: row.updated_at, archivedAt: row.archived_at,
    };
}

export function getEpic(context: Context, ref: EpicRef): Epic | null {
    if ((typeof ref !== "string" || !ref) && (typeof ref !== "number" || !Number.isSafeInteger(ref) || ref < 1)) {
        throw new ArcStoreError("invalid_request", "Invalid epic reference");
    }
    const column = typeof ref === "number" ? "number" : "name";
    const rows = context.db.query<{ number: number; project_name: string }, [string, EpicRef]>(
        `SELECT epics.number, projects.name AS project_name FROM epics JOIN projects ON projects.number = epics.project_id
         WHERE epics.place = ? AND epics.${column} = ? ORDER BY epics.number LIMIT 201`,
    ).all(context.place, ref);
    if (rows.length > 1) {
        const matches: string[] = [];
        let length = 0;
        for (const row of rows) {
            const match = `${row.number} (${row.project_name.slice(0, 80)}${row.project_name.length > 80 ? "..." : ""})`;
            if (length + match.length + 2 > 400) break;
            matches.push(match);
            length += match.length + 2;
        }
        throw new ArcStoreError("conflict", `Epic name is ambiguous: ${matches.join(", ")}${matches.length < rows.length ? ", more matches" : ""}. Pass the epic's number.`);
    }
    if (!rows[0]) return null;
    const row = context.db.query<EpicRow, [number]>(
        `SELECT ${COLUMNS} FROM epics JOIN projects ON projects.number = epics.project_id WHERE epics.number = ?`,
    ).get(rows[0].number);
    return row ? fromRow(row) : null;
}

export function requireEpic(context: Context, ref: EpicRef): Epic {
    const epic = getEpic(context, ref);
    if (!epic) {
        if (typeof ref === "string" && /^\d+$/.test(ref)) throw new ArcStoreError("not_found", `Epic not found by name: ${ref}. For epic number ${ref}, pass a number.`);
        throw new ArcStoreError("not_found", `Epic not found: ${ref}`);
    }
    return epic;
}

function fields(input: ProjectInput): { name: string; brief: string; status: ProjectStatus; targetDate: string | null } {
    const name = text(input.name, "epic name", true).trim();
    const brief = text(input.brief ?? "", "epic brief");
    checkFieldCap("project name", name);
    checkFieldCap("project brief", brief);
    const status = input.status ?? "planned";
    if (!projectStatuses.includes(status)) throw new ArcStoreError("invalid_request", "Invalid epic status");
    return { name, brief, status, targetDate: dateOnly(input.targetDate ?? null, "target date") };
}

export function createEpic(context: Context, input: EpicInput): Epic {
    const values = fields(input);
    return context.db.transaction(() => {
        const project = requireProject(context, input.project);
        const now = new Date().toISOString();
        const row = context.db.query<{ number: number }, SQLQueryBindings[]>(
            `INSERT INTO epics (place, project_id, name, brief, status, target_date, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING number`,
        ).get(context.place, project.key, values.name, values.brief, values.status, values.targetDate, now, now)!;
        syncImageRefs(context.db, epicOwner(row.number), values.brief, now);
        return requireEpic(context, row.number);
    }).immediate();
}

export function updateEpic(context: Context, ref: EpicRef, patch: Partial<ProjectInput>): Epic {
    return context.db.transaction(() => {
        const existing = requireEpic(context, ref);
        const values = fields({ ...existing, ...patch });
        const now = new Date().toISOString();
        context.db.query("UPDATE epics SET name = ?, brief = ?, status = ?, target_date = ?, updated_at = ? WHERE number = ?")
            .run(values.name, values.brief, values.status, values.targetDate, now, existing.key);
        syncImageRefs(context.db, epicOwner(existing.key), values.brief, now);
        return requireEpic(context, existing.key);
    }).immediate();
}

export function archiveEpic(context: Context, ref: EpicRef): Epic {
    return context.db.transaction(() => {
        const existing = requireEpic(context, ref);
        if (!existing.archivedAt) {
            const now = new Date().toISOString();
            context.db.query("UPDATE epics SET archived_at = ?, updated_at = ? WHERE number = ?").run(now, now, existing.key);
        }
        return requireEpic(context, existing.key);
    }).immediate();
}

export function unarchiveEpic(context: Context, ref: EpicRef): Epic {
    return context.db.transaction(() => {
        const existing = requireEpic(context, ref);
        if (existing.archivedAt) {
            context.db.query("UPDATE epics SET archived_at = NULL WHERE number = ?").run(existing.key);
        }
        return requireEpic(context, existing.key);
    }).immediate();
}

export function listEpics(context: Context, options: EpicListOptions = {}): Page<ArcEpicSummary> {
    if (options.status !== undefined && !projectStatuses.includes(options.status)) throw new ArcStoreError("invalid_request", "Invalid epic status");
    if (options.includeArchived !== undefined && typeof options.includeArchived !== "boolean") throw new ArcStoreError("invalid_request", "Invalid archive filter");
    const project = options.project === undefined ? null : requireProject(context, options.project).key;
    const filter = { place: context.place, project, status: options.status ?? null, includeArchived: options.includeArchived ?? false };
    const page = paging(options, filter, "project");
    const args: SQLQueryBindings[] = [context.place];
    let where = " WHERE place = ?";
    if (!filter.includeArchived) where += " AND archived_at IS NULL";
    if (project !== null) { where += " AND project_id = ?"; args.push(project); }
    if (filter.status) { where += " AND status = ?"; args.push(filter.status); }
    where += cursorClause(page, "number", args);
    args.push(page.limit + 1);
    const columns = COLUMNS.replace("epics.brief", "substr(CAST(epics.brief AS BLOB), 1, 1124) AS brief");
    const rows = context.db.query<Omit<EpicRow, "brief"> & { brief: Uint8Array | null }, SQLQueryBindings[]>(
        `SELECT * FROM (SELECT ${columns} FROM epics JOIN projects ON projects.number = epics.project_id)${where}
         ORDER BY ${orderClause(page, "number")} LIMIT ?`,
    ).all(...args);
    const items = rows.slice(0, page.limit).map(row => {
        const brief = Array.from(Buffer.from(row.brief ?? []).toString("utf8"));
        const epic = fromRow({ ...row, brief: brief.slice(0, 280).join("") });
        return brief.length > 280 ? { ...epic, briefTruncated: true as const } : epic;
    });
    const last = rows[Math.min(rows.length, page.limit) - 1];
    return { items, nextCursor: rows.length > page.limit && last
        ? nextCursor(page, page.field === "updated_at" ? last.updated_at : page.field === "target_date" ? last.target_date : last.created_at, last.number)
        : null };
}

export function epicProgress(context: Context, refs: EpicRef[]): EpicProgress[] {
    if (!Array.isArray(refs) || refs.length > 200) throw new ArcStoreError("invalid_request", "Invalid epic references");
    if (refs.length === 0) return [];
    const keys = refs.map(ref => requireEpic(context, ref).key);
    const values = keys.map(() => "(?, ?)").join(", ");
    const args: SQLQueryBindings[] = [];
    keys.forEach((key, index) => args.push(index, key));
    const rows = context.db.query<{ epic: number; total: number; done: number; open: number; blocked: number }, SQLQueryBindings[]>(
        `WITH requested(position, epic) AS (VALUES ${values}), relevant AS (
            SELECT epic_id AS epic, status FROM tasks WHERE epic_id IN (SELECT epic FROM requested)
                AND kind = 'task' AND archived_at IS NULL
            UNION ALL
            SELECT parent.epic_id AS epic, child.status FROM tasks parent JOIN tasks child ON child.parent_id = parent.id
                WHERE parent.epic_id IN (SELECT epic FROM requested) AND child.kind = 'task' AND child.archived_at IS NULL
        ) SELECT requested.epic, COUNT(relevant.status) AS total,
            COUNT(CASE WHEN relevant.status = 'done' THEN 1 END) AS done,
            COUNT(CASE WHEN relevant.status NOT IN ('done', 'failed') THEN 1 END) AS open,
            COUNT(CASE WHEN relevant.status = 'blocked' THEN 1 END) AS blocked
          FROM requested LEFT JOIN relevant ON relevant.epic = requested.epic
          GROUP BY requested.position ORDER BY requested.position`,
    ).all(...args);
    return rows.map(row => ({ ...row, percentDone: row.total === 0 ? 0 : Math.round(row.done * 100 / row.total) }));
}
