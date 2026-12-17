import type { Database, SQLQueryBindings } from "bun:sqlite";
import { DEFAULT_PROJECT_NAME } from "./default-project.ts";
import { ArcStoreError } from "./errors.ts";
import { EXPORT_TABLES } from "./export.ts";
import { importCounts, skipImport } from "./import-counts.ts";
import { forEachLine } from "./import-lines.ts";
import { rebuildImageRefs } from "./image-refs.ts";
import { nextNumber, validateShortName } from "./ids.ts";
import type { Context } from "./internal.ts";
import { renameDefaultProject, VERSION } from "./schema.ts";
import type { ImportCount, ImportResult } from "./types.ts";

type ExportTable = (typeof EXPORT_TABLES)[number];
type Row = Record<string, SQLQueryBindings>;

interface ExportHeader {
    schema: number;
    account: string;
    place: string;
}

interface LoadState {
    header?: ExportHeader;
    restored: boolean;
    columns: Map<ExportTable, Set<string>>;
}

const DEPENDENCY_EVENTS = new Set(["dep_add", "dep_drop"]);

export function importArcExport(context: Context, sourcePath: string): ImportResult {
    const { db } = context;
    const result = importCounts();
    const state: LoadState = { restored: false, columns: new Map() };
    const known = new Map<string, Set<string>>();
    try {
        db.transaction(() => {
            db.exec("PRAGMA defer_foreign_keys = ON");
            for (const table of EXPORT_TABLES) db.exec(`CREATE TEMP TABLE in_${table} AS SELECT * FROM main.${table} WHERE 0`);
            forEachLine(sourcePath, (line, index) => {
                const value = parseLine(line, index);
                if (index === 0) {
                    state.header = readHeader(value);
                    return;
                }
                const [table, row] = readRow(value, index);
                loadRow(db, known, state, table, row, index);
            });
            const header = state.header;
            if (!header) throw new ArcStoreError("invalid_request", "Arc export has no header");
            if (!db.query("SELECT 1 FROM in_counters WHERE place = ?").get(header.place)) {
                throw new ArcStoreError("invalid_request", "Arc export is incomplete; the file may be cut off");
            }
            const trigger = db.query<{ sql: string }, []>(
                "SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'tasks_initial_metadata'",
            ).get();
            if (trigger) db.exec("DROP TRIGGER tasks_initial_metadata");
            if (storeIsEmpty(db)) {
                restore(db, header, state, result);
                state.restored = true;
            } else {
                add(db, context, header, state, result);
            }
            if (db.query(`SELECT 1 FROM task_queue q JOIN tasks t ON t.id = q.task_id
                WHERE t.kind != 'task' OR t.project_id IS NOT q.project_id OR typeof(q.position) != 'integer'
                    OR q.position < 1 OR q.position > 9007199254740991 LIMIT 1`).get()) {
                throw new ArcStoreError("invalid_request", "Invalid queue in Arc export");
            }
            rebuildImageRefs(db, new Date().toISOString());
            if (trigger) db.exec(trigger.sql);
        }).immediate();
    } finally {
        for (const table of EXPORT_TABLES) db.exec(`DROP TABLE IF EXISTS temp.in_${table}`);
    }
    if (state.restored) {
        context.account = state.header!.account;
        context.place = state.header!.place;
    }
    return result;
}

function invalidLine(index: number): ArcStoreError {
    return new ArcStoreError("invalid_request", `Invalid Arc export line ${index + 1}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLine(line: string, index: number): unknown {
    try {
        return JSON.parse(line);
    } catch {
        throw invalidLine(index);
    }
}

function readHeader(value: unknown): ExportHeader {
    if (!isRecord(value) || value.arcExport !== 1 || typeof value.schema !== "number" || !Number.isSafeInteger(value.schema)
        || value.schema < 1 || typeof value.account !== "string" || typeof value.place !== "string") {
        throw new ArcStoreError("invalid_request", "Unsupported Arc export header");
    }
    if (value.schema > VERSION) throw new ArcStoreError("conflict", `Arc export schema ${value.schema} is newer than supported version ${VERSION}`);
    validateShortName(value.account, "account");
    validateShortName(value.place, "place");
    return { schema: value.schema, account: value.account, place: value.place };
}

function readRow(value: unknown, index: number): [ExportTable, Row] {
    if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== "string" || !isRecord(value[1])) throw invalidLine(index);
    const table = value[0];
    if (!(EXPORT_TABLES as readonly string[]).includes(table)) throw invalidLine(index);
    for (const cell of Object.values(value[1])) {
        if (cell !== null && typeof cell !== "string" && typeof cell !== "number") throw invalidLine(index);
    }
    return [table as ExportTable, value[1] as Row];
}

function loadRow(db: Database, known: Map<string, Set<string>>, state: LoadState, table: ExportTable, row: Row, index: number): void {
    const keys = Object.keys(row);
    if (keys.length === 0) throw invalidLine(index);
    let names = known.get(table);
    if (!names) {
        names = new Set(db.query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?)").all(table).map(column => column.name));
        known.set(table, names);
    }
    for (const key of keys) {
        if (!names.has(key)) throw new ArcStoreError("invalid_request", `Unknown column ${key} in ${table}`);
    }
    db.query(`INSERT INTO in_${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
        .run(...keys.map(key => row[key]!));
    const columns = state.columns.get(table) ?? new Set<string>();
    for (const key of keys) columns.add(key);
    state.columns.set(table, columns);
}

function rows(db: Database, table: ExportTable, state: LoadState): Iterable<Row> {
    const columns = state.columns.get(table);
    if (!columns) return [];
    return db.query<Row, []>(`SELECT ${[...columns].join(", ")} FROM in_${table} ORDER BY rowid`).iterate();
}

function insert(db: Database, table: string, row: Row): number {
    const keys = Object.keys(row);
    const sql = `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`;
    return Number(db.query(sql).run(...keys.map(key => row[key]!)).lastInsertRowid);
}

function without(row: Row, ...keys: string[]): Row {
    const copy = { ...row };
    for (const key of keys) delete copy[key];
    return copy;
}

function lookup(map: Map<number, number>, value: SQLQueryBindings | undefined, what: string): number {
    const mapped = map.get(Number(value));
    if (mapped === undefined) throw new ArcStoreError("invalid_request", `Arc export ${what} ${String(value)} is missing from the export`);
    return mapped;
}

function remap(row: Row, key: string, map: Map<number, number>, what: string): void {
    const value = row[key];
    if (value === undefined || value === null) return;
    row[key] = lookup(map, value, what);
}

function storeIsEmpty(db: Database): boolean {
    const records = db.query("SELECT 1 FROM tasks UNION ALL SELECT 1 FROM epics UNION ALL SELECT 1 FROM aliases UNION ALL SELECT 1 FROM saved_filters UNION ALL SELECT 1 FROM events UNION ALL SELECT 1 FROM legacy_import_sources LIMIT 1").get();
    const projects = db.query("SELECT 1 FROM projects WHERE NOT (name = ? AND archived_at IS NULL AND brief = '' AND status = 'in_progress' AND target_date IS NULL) LIMIT 1").get(DEFAULT_PROJECT_NAME);
    return !records && !projects;
}

function countFor(result: ImportResult, table: ExportTable, row: Row): ImportCount | undefined {
    switch (table) {
        case "projects": return result.projects;
        case "tasks": return row.kind === "todo" ? result.todos : result.tasks;
        case "task_dependencies": return result.dependencies;
        case "comments": return result.comments;
        case "body_versions": return result.bodyVersions;
        case "saved_filters": return result.savedFilters;
        case "events": return result.events;
        default: return undefined;
    }
}

function restore(db: Database, header: ExportHeader, state: LoadState, result: ImportResult): void {
    db.exec("DELETE FROM projects");
    db.exec("DELETE FROM counters");
    db.query("UPDATE meta SET account = ?, place = ? WHERE id = 1").run(header.account, header.place);
    for (const table of EXPORT_TABLES) {
        for (const row of rows(db, table, state)) {
            if ("place" in row && row.place !== header.place) throw new ArcStoreError("invalid_request", `Arc export row in ${table} belongs to another place`);
            insert(db, table, row);
            const count = countFor(result, table, row);
            if (count) count.imported++;
        }
    }
    if (header.schema < 11) renameDefaultProject(db, header.place);
}

function add(db: Database, context: Context, header: ExportHeader, state: LoadState, result: ImportResult): void {
    const place = context.place;
    const projects = new Map<number, number>();
    const epics = new Map<number, number>();
    const tasks = new Map<number, number>();
    const refs = new Map<string, string>();
    const taskRefs = new Map<number, string>();
    const parents: [number, number][] = [];
    const sourceProjects = [...rows(db, "projects", state)];
    const builtInWasPersonal = header.schema < 11 && !sourceProjects.some(source => source.name === DEFAULT_PROJECT_NAME);
    for (const source of sourceProjects) {
        const name = builtInWasPersonal && source.name === "Personal" ? DEFAULT_PROJECT_NAME : String(source.name);
        const existing = db.query<{ number: number }, [string, string]>("SELECT number FROM projects WHERE place = ? AND name = ?")
            .get(place, name);
        if (existing) {
            projects.set(Number(source.number), existing.number);
            skipImport(result.projects, "already_present");
            continue;
        }
        projects.set(Number(source.number), insert(db, "projects", { ...without(source, "number"), place, legacy: null }));
        result.projects.imported++;
    }
    for (const source of rows(db, "epics", state)) {
        const project = lookup(projects, source.project_id, "epic project");
        const existing = db.query<{ number: number }, [string, number, string]>("SELECT number FROM epics WHERE place = ? AND project_id = ? AND name = ?")
            .get(place, project, String(source.name));
        epics.set(Number(source.number), existing?.number ?? insert(db, "epics", { ...without(source, "number"), place, project_id: project }));
    }
    for (const source of rows(db, "tasks", state)) {
        const row = without(source, "id", "parent_id");
        const oldNumber = Number(source.number);
        const oldPlace = String(source.place);
        remap(row, "project_id", projects, "task project");
        remap(row, "epic_id", epics, "task epic");
        const number = nextNumber(context);
        row.place = place;
        row.number = number;
        row.legacy = null;
        const id = insert(db, "tasks", row);
        tasks.set(Number(source.id), id);
        if (source.parent_id !== null && source.parent_id !== undefined) parents.push([id, Number(source.parent_id)]);
        const ref = `${context.account}/${place}/${number}`;
        taskRefs.set(Number(source.id), ref);
        refs.set(`${header.account}/${oldPlace}/${oldNumber}`, ref);
        refs.set(`${oldPlace}-${oldNumber}`, ref);
        if (source.kind === "todo") result.todos.imported++;
        else result.tasks.imported++;
        insert(db, "comments", {
            task_id: id, kind: "comment", comment_kind: "", body: importNote(oldPlace, oldNumber), created_at: new Date().toISOString(),
            author_kind: "import", author_session_id: null, legacy: null,
        });
    }
    for (const [id, parent] of parents) db.query("UPDATE tasks SET parent_id = ? WHERE id = ?").run(lookup(tasks, parent, "parent task"), id);
    let position = db.query<{ position: number }, []>("SELECT position FROM task_queue ORDER BY position DESC LIMIT 1").get()?.position ?? 0;
    for (const source of db.query<Row, []>("SELECT * FROM in_task_queue ORDER BY position").iterate()) {
        const id = lookup(tasks, source.task_id, "queue task");
        const project = lookup(projects, source.project_id, "queue project");
        const task = db.query<{ kind: string; project_id: number | null }, [number]>("SELECT kind, project_id FROM tasks WHERE id = ?").get(id);
        if (!Number.isSafeInteger(source.position) || Number(source.position) < 1 || task?.kind !== "task" || task.project_id !== project) {
            throw new ArcStoreError("invalid_request", "Invalid queue in Arc export");
        }
        if (!Number.isSafeInteger(++position)) throw new ArcStoreError("conflict", "Queue order is exhausted");
        insert(db, "task_queue", { task_id: id, project_id: project, position });
    }
    for (const row of rows(db, "task_sessions", state)) {
        remap(row, "task_id", tasks, "session task");
        insert(db, "task_sessions", row);
    }
    for (const row of rows(db, "aliases", state)) {
        const ref = taskRefs.get(Number(row.task_id));
        if (ref === undefined) throw new ArcStoreError("invalid_request", `Arc export alias task ${String(row.task_id)} is missing from the export`);
        refs.set(String(row.old_id), ref);
        if (db.query("SELECT 1 FROM aliases WHERE old_id = ?").get(String(row.old_id))) continue;
        remap(row, "task_id", tasks, "alias task");
        insert(db, "aliases", row);
    }
    for (const source of rows(db, "task_dependencies", state)) {
        const row = { ...source };
        remap(row, "task_id", tasks, "dependency task");
        remap(row, "dependency_id", tasks, "dependency");
        row.legacy = null;
        insert(db, "task_dependencies", row);
        result.dependencies.imported++;
    }
    for (const source of rows(db, "comments", state)) {
        const row = without(source, "id");
        remap(row, "task_id", tasks, "comment task");
        row.legacy = null;
        insert(db, "comments", row);
        result.comments.imported++;
    }
    for (const source of rows(db, "body_versions", state)) {
        const row = { ...source };
        remap(row, "task_id", tasks, "body task");
        row.legacy = null;
        insert(db, "body_versions", row);
        result.bodyVersions.imported++;
    }
    for (const source of rows(db, "saved_filters", state)) {
        const filter = remapFilter(String(source.filter_json), projects, epics, refs);
        if (filter === null) {
            skipImport(result.savedFilters, "missing_reference");
            continue;
        }
        if (db.query("SELECT 1 FROM saved_filters WHERE name = ? AND filter_json = ? AND view_json = ?")
            .get(String(source.name), filter, String(source.view_json))) {
            skipImport(result.savedFilters, "already_present");
            continue;
        }
        insert(db, "saved_filters", { ...without(source, "id"), filter_json: filter, legacy: null });
        result.savedFilters.imported++;
    }
    for (const source of rows(db, "events", state)) {
        const event = remapEvent(source, refs);
        if (event === null) {
            skipImport(result.events, "missing_reference");
            continue;
        }
        insert(db, "events", event);
        result.events.imported++;
    }
    for (const row of rows(db, "legacy_import_empty_histories", state)) {
        remap(row, "task_id", tasks, "empty history task");
        insert(db, "legacy_import_empty_histories", row);
    }
}

function parseObject(text: string, what: string): Record<string, unknown> {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new ArcStoreError("invalid_request", `Invalid ${what} in Arc export`);
    }
    if (!isRecord(value)) throw new ArcStoreError("invalid_request", `Invalid ${what} in Arc export`);
    return value;
}

function remapFilter(json: string, projects: Map<number, number>, epics: Map<number, number>, refs: Map<string, string>): string | null {
    const filter = parseObject(json, "saved filter");
    if (typeof filter.project === "number") {
        const project = projects.get(filter.project);
        if (project === undefined) return null;
        filter.project = project;
    }
    if (typeof filter.epic === "number") {
        const epic = epics.get(filter.epic);
        if (epic === undefined) return null;
        filter.epic = epic;
    }
    if (filter.parent !== undefined && filter.parent !== null) {
        const ref = typeof filter.parent === "string" ? refs.get(filter.parent) : undefined;
        if (ref === undefined) return null;
        filter.parent = ref;
    }
    return JSON.stringify(filter);
}

function remapEvent(source: Row, refs: Map<string, string>): Row | null {
    const ref = refs.get(String(source.task_ref));
    const payload = parseObject(String(source.payload), "event payload");
    const taskId = typeof payload.taskId === "string" ? refs.get(payload.taskId) : undefined;
    if (ref === undefined || taskId === undefined) return null;
    payload.taskId = taskId;
    if (DEPENDENCY_EVENTS.has(String(source.kind)) && typeof payload.excerpt === "string") {
        const excerpt = refs.get(payload.excerpt);
        if (excerpt === undefined) return null;
        payload.excerpt = excerpt;
    }
    return { ...without(source, "seq"), task_ref: ref, payload: JSON.stringify(payload) };
}

function importNote(place: string, number: number): string {
    const day = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    return `Imported ${day}, was ${place}-${number}.`;
}
