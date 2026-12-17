import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { EXPORT_MARKER } from "./export.ts";
import { DEFAULT_PROJECT_NAME } from "./default-project.ts";
import { ArcStoreError } from "./errors.ts";
import type { SQLQueryBindings } from "bun:sqlite";
import { checkFieldCap } from "./field-caps.ts";
import { rebuildImageRefs } from "./image-refs.ts";
import { contextOf, nullableText, optionalTimestamp, taskStatuses, text, timestamp } from "./internal.ts";
import { copyImportSource } from "./import-copy.ts";
import { importCounts, skipImport } from "./import-counts.ts";
import { ensureImportedCreate } from "./import-events.ts";
import { importLegacyFilters } from "./import-filters.ts";
import { importArcExport } from "./import-file.ts";
import { readHead } from "./import-lines.ts";
import { bindLegacySource } from "./import-identity.ts";
import { importLegacyRelations } from "./import-relations.ts";
import { ImportSource } from "./import-source.ts";
import { importLegacyVersions } from "./import-versions.ts";
import { localNumber, nextNumber } from "./ids.ts";
import { getProject } from "./projects.ts";
import type { ArcStore, ImportResult, TaskStatus } from "./types.ts";

interface OldProject {
    id: string;
    name: string;
    created_at: string;
    archived_at: string | null;
}

interface OldIssue {
    id: string;
    title: string;
    body: string;
    body_version: number;
    topic: string;
    ref: string;
    type: string;
    project_id: string | null;
    assigned_to: string | null;
    status: string;
    priority: number;
    due_at: string | null;
    claimed_by: string | null;
    workdir: string | null;
    created_at: string;
    updated_at: string;
    created_by: number | null;
    created_session: string;
    created_from: string | null;
    archived_at: string | null;
}

const SUFFIX = "substr(id, length(rtrim(id, '0123456789')) + 1)";
const SEQUENTIAL = "length(id) > length(rtrim(id, '0123456789')) AND substr(rtrim(id, '0123456789'), -1) = '-'";
const ZONE = "CASE WHEN instr(substr(created_at, 20), ' +') > 0 THEN instr(substr(created_at, 20), ' +') ELSE instr(substr(created_at, 20), ' -') END";
const ZONE_START = `(20 + (${ZONE}))`;
const GO_DATE = `substr(created_at, 1, 18 + (${ZONE})) || substr(created_at, ${ZONE_START}, 3) || ':' || substr(created_at, ${ZONE_START} + 3, 2)`;
const CREATED_TIME = `COALESCE(julianday(created_at), CASE WHEN (${ZONE}) > 0 THEN julianday(${GO_DATE}) END)`;

export function importArcDatabase(store: ArcStore, sourcePath: string): ImportResult {
    const context = contextOf(store);
    text(sourcePath, "source path", true);
    try {
        if (!statSync(sourcePath).isFile()) throw new ArcStoreError("invalid_request", `Invalid Arc source file: ${sourcePath}`);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ArcStoreError("not_found", `Arc source not found: ${sourcePath}`);
        if (["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new ArcStoreError("invalid_request", `Cannot read Arc source: ${sourcePath}`);
        throw error;
    }
    const head = readHead(sourcePath, 16);
    if (head.startsWith(EXPORT_MARKER)) return importArcExport(context, sourcePath);
    const destination = context.db.filename;
    const directory = mkdtempSync(join(destination && destination !== ":memory:" ? dirname(destination) : tmpdir(), ".arc-import-"));
    let sourceDatabase: Database | undefined;
    try {
        const copy = join(directory, "source.sqlite");
        let resolved: string;
        try {
            resolved = realpathSync(sourcePath);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ArcStoreError("not_found", `Arc source not found: ${sourcePath}`);
            if (["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new ArcStoreError("invalid_request", `Cannot read Arc source: ${sourcePath}`);
            throw error;
        }
        copyImportSource(resolved, copy, undefined, sourcePath);
        try {
            sourceDatabase = new Database(copy);
        } catch (error) {
            if ((error as { code?: string }).code === "SQLITE_CANTOPEN") {
                throw new ArcStoreError("invalid_request", `Cannot open Arc source: ${sourcePath}`);
            }
            throw error;
        }
        const source = new ImportSource(sourceDatabase, sourcePath);
        source.exec("PRAGMA query_only = ON");
        source.exec("BEGIN");
        const marker = source.query<{ value: number }, [string]>("SELECT value FROM counters WHERE name = ?");
        if (marker.get("priority_scale")?.value !== 2 || marker.get("status_ready")?.value !== 1) {
            throw new ArcStoreError("invalid_request", "Unsupported Arc source: run the current Arc database migrations first");
        }
        const hasHistoricalIds = !!source.query(`SELECT 1 FROM issues WHERE NOT (${SEQUENTIAL}) LIMIT 1`).get();
        const invalidCreation = source.query<{ id: string }, []>(`SELECT id FROM issues WHERE ${CREATED_TIME} IS NULL LIMIT 1`).get();
        if (invalidCreation) {
            throw new ArcStoreError("invalid_request", `Unsupported source task creation time: ${invalidCreation.id}`);
        }
        const order = hasHistoricalIds ? `${CREATED_TIME}, id` : `CAST(${SUFFIX} AS INTEGER), ${CREATED_TIME}, id`;
        const oldProjects = source.query<OldProject, []>("SELECT id, name, created_at, archived_at FROM projects ORDER BY name, id");
        const oldProjectName = source.query<{ name: string }, [string]>("SELECT name FROM projects WHERE id = ?");
        const oldIssues = source.query<OldIssue, []>(
            `SELECT id, title, body, body_version, topic, ref, type, project_id, assigned_to, status, priority,
                due_at, claimed_by, workdir, created_at, updated_at, created_by, created_session, created_from, archived_at
             FROM issues ORDER BY ${order}`,
        );
        const result: ImportResult = importCounts();
        context.db.transaction(() => {
            bindLegacySource(context, source);
            for (const old of oldProjects.iterate()) {
                text(old.id, "source project ID", true);
                const name = text(old.name, "source project name", true).trim();
                checkFieldCap("project name", name, old.id);
                if (name !== old.name) throw new ArcStoreError("invalid_request", `Unsupported source project name: ${old.name}`);
                const created = timestamp(old.created_at, "project creation time");
                const archived = optionalTimestamp(old.archived_at, "project archive time");
                if (getProject(context, name)) {
                    skipImport(result.projects, "already_present");
                    continue;
                }
                context.db.query(
                    `INSERT INTO projects (place, name, brief, status, target_date, created_at, updated_at, archived_at, legacy)
                     VALUES (?, ?, '', ?, NULL, ?, ?, ?, ?)`,
                ).run(context.place, name, archived ? "completed" : "in_progress", created, archived ?? created, archived,
                    JSON.stringify({ id: old.id, created_at: old.created_at, archived_at: old.archived_at }));
                result.projects.imported++;
            }
            for (const old of oldIssues.iterate()) {
                const id = text(old.id, "source task ID", true);
                const title = text(old.title, "source title", true);
                const body = text(old.body, "source body");
                const topic = text(old.topic, "source topic");
                text(old.ref, "source ref");
                const createdSession = text(old.created_session, "source session");
                const assignee = nullableText(old.assigned_to, "source assignee");
                checkFieldCap("title", title, id);
                checkFieldCap("body", body, id);
                checkFieldCap("topic", topic, id);
                checkFieldCap("assignee", assignee, id);
                checkFieldCap("created session", createdSession, id);
                nullableText(old.workdir, "source workdir");
                nullableText(old.created_from, "source origin");
                if (!Number.isSafeInteger(old.body_version) || old.body_version < 1
                    || (old.created_by !== null && !Number.isSafeInteger(old.created_by))) throw new ArcStoreError("invalid_request", `Unsupported source metadata: ${id}`);
                if (old.type !== "work" && old.type !== "todo") throw new ArcStoreError("invalid_request", `Unsupported source type: ${old.type} (${id})`);
                if (!taskStatuses.includes(old.status as TaskStatus)) throw new ArcStoreError("invalid_request", `Unsupported source status: ${old.status} (${id})`);
                if (!Number.isInteger(old.priority) || old.priority < 0 || old.priority > 5) throw new ArcStoreError("invalid_request", `Unsupported source priority: ${old.priority} (${id})`);
                if (old.type === "todo" && (/[\r\n]/.test(title) || old.claimed_by)) throw new ArcStoreError("invalid_request", `Unsupported source todo: ${id}`);
                if (!hasHistoricalIds) {
                    const number = Number(id.slice(id.lastIndexOf("-") + 1));
                    if (!Number.isSafeInteger(number)) throw new ArcStoreError("invalid_request", `Unsupported source ID: ${id}`);
                }
                const created = timestamp(old.created_at, "task creation time");
                const updated = timestamp(old.updated_at, `task update time (${id})`);
                const due = optionalTimestamp(old.due_at, `task due date (${id})`);
                const archived = optionalTimestamp(old.archived_at, "task archive time");
                let project: number | null = null;
                if (old.project_id !== null) {
                    const sourceProject = oldProjectName.get(old.project_id);
                    if (!sourceProject) throw new ArcStoreError("invalid_request", `Source project not found: ${old.project_id} (${id})`);
                    const destinationProject = getProject(context, sourceProject.name.trim());
                    if (!destinationProject) throw new ArcStoreError("not_found", `Imported project not found: ${old.project_id}`);
                    if (old.type === "work") project = destinationProject.key;
                }
                if (old.type === "work" && project === null) project = getProject(context, DEFAULT_PROJECT_NAME)!.key;
                const count = old.type === "todo" ? result.todos : result.tasks;
                const existing = context.db.query<{ task_id: number }, [string]>("SELECT task_id FROM aliases WHERE old_id = ?").get(id);
                if (existing) {
                    skipImport(count, "already_imported");
                    importLegacyVersions(context, source, existing.task_id, id, result);
                    ensureImportedCreate(context, existing.task_id, body, result);
                    continue;
                }
                const number = nextNumber(context);
                const local = localNumber(context, id);
                if (local !== null && local !== number) throw new ArcStoreError("conflict", `Source task ${id} collides with local task ${context.account}/${context.place}/${local}`);
                const status = old.type === "todo" ? (old.status === "done" ? "done" : "ready")
                    : old.status === "ready" && old.claimed_by ? "in_progress" : old.status;
                const legacy = JSON.stringify({
                    status: old.status, project_id: old.project_id, ref: old.ref, workdir: old.workdir,
                    created_by: old.created_by, created_from: old.created_from, body_version: old.body_version,
                    created_at: old.created_at, updated_at: old.updated_at, due_at: old.due_at, archived_at: old.archived_at,
                });
                const inserted = context.db.query<{ id: number }, SQLQueryBindings[]>(
                    `INSERT INTO tasks (place, number, kind, title, body, status, priority, topic, project_id, parent_id,
                        assignee, due_at, created_at, updated_at, created_session, archived_at, legacy)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
                ).get(context.place, number, old.type === "work" ? "task" : "todo", title, body, status, old.priority,
                    topic, project, old.assigned_to, due, created, updated, old.created_session, archived, legacy)!;
                context.db.query("INSERT INTO aliases (old_id, task_id) VALUES (?, ?)").run(id, inserted.id);
                count.imported++;
                importLegacyVersions(context, source, inserted.id, id, result);
                ensureImportedCreate(context, inserted.id, body, result);
            }
            importLegacyRelations(context, source, result);
            importLegacyFilters(context, source, result.savedFilters);
            rebuildImageRefs(context.db, new Date().toISOString());
        }).immediate();
        source.exec("COMMIT");
        return result;
    } finally {
        try {
            sourceDatabase?.close();
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    }
}
