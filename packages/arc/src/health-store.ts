import { ArcStoreError } from "./errors.ts";
import type { HealthMark, HealthMarkInput, HealthReport, LaterTask, NamedTask, NamedTaskState, SavedHealth, UnratedTask } from "./health/report-types.ts";
import { localNumber } from "./ids.ts";
import type { Context } from "./internal.ts";
import { timestamp } from "./internal.ts";
import { isOpenStatus, OPEN_TASK_CONDITION } from "./task-filters.ts";
import * as tasks from "./tasks.ts";
import { isHealthReport } from "./value-validation.ts";

const MAX_REPORT_BYTES = 1024 * 1024;
const MAX_MARKS = 2000;
const MAX_KEY_LENGTH = 200;
const WARNING_KEY = /^[a-zA-Z_]+:[0-9a-f]{16}$/;
const MAX_WAITING = 20;
const MAX_NEWEST_UNRATED = 100;

interface ReportRow {
    report_json: string;
}

interface TaskRow {
    id: number;
    number: number;
    title: string;
    status: string;
    priority: number;
    archived_at: string | null;
    queued: number;
}

interface MarkRow {
    kind: HealthMark["kind"];
    key: string;
    until: string | null;
    created_at: string;
}

const MARK_COLUMNS = "kind, key, until, created_at";

function now(): string {
    return new Date().toISOString();
}

function markFromRow(row: MarkRow): HealthMark {
    return { kind: row.kind, key: row.key, until: row.until, createdAt: row.created_at };
}

function deleteExpired(context: Context, at: string): void {
    context.db.query("DELETE FROM health_marks WHERE until IS NOT NULL AND until <= ?").run(at);
}

function liveMarks(context: Context, at: string): HealthMark[] {
    return context.db.query<MarkRow, [string]>(
        `SELECT ${MARK_COLUMNS} FROM health_marks WHERE until IS NULL OR until > ? ORDER BY created_at, kind, key`,
    ).all(at).map(markFromRow);
}

// A report saved in an older shape reads as none, so Home asks for a new assessment.
function savedReport(context: Context): HealthReport | null {
    const row = context.db.query<ReportRow, []>("SELECT report_json FROM health_report WHERE id = 1").get();
    if (!row) return null;
    const report: unknown = JSON.parse(row.report_json);
    return isHealthReport(report) ? report : null;
}

function isOpenTask(row: TaskRow): boolean {
    return row.archived_at === null && isOpenStatus(row.status);
}

function isStartable(row: TaskRow): boolean {
    return isOpenTask(row) && row.queued === 0 && row.status !== "in_progress" && row.status !== "review";
}

function numbersOf(context: Context, shortIds: string[]): number[] {
    return shortIds.map(shortId => localNumber(context, shortId)).filter((number): number is number => number !== null);
}

// One query per list, so the cost does not grow with the number of tasks listed.
export const TASK_ROWS_SQL = `SELECT t.id, t.number, t.title, t.status, t.priority, t.archived_at, q.task_id IS NOT NULL AS queued
    FROM tasks t LEFT JOIN task_queue q ON q.task_id = t.id
    WHERE t.place = ? AND t.number IN (SELECT value FROM json_each(?))`;

function taskRowsByNumber(context: Context, numbers: number[]): Map<number, TaskRow> {
    const rows = context.db.query<TaskRow, [string, string]>(TASK_ROWS_SQL).all(context.place, JSON.stringify(numbers));
    return new Map(rows.map(row => [row.number, row]));
}

interface WaitingRow {
    owner: number;
    number: number;
    total: number;
}

interface Waiting {
    waiting: string[];
    moreWaiting: number;
}

// CROSS JOIN keeps the planner on the dependency index; a plain JOIN scans every task in the place.
function waitingByOwner(context: Context, ownerIds: number[], at: string): Map<number, Waiting> {
    const rows = context.db.query<WaitingRow, [string, string, string]>(
        `SELECT owner, number, total FROM (
            SELECT d.dependency_id AS owner, t.number AS number,
                COUNT(*) OVER (PARTITION BY d.dependency_id) AS total,
                ROW_NUMBER() OVER (PARTITION BY d.dependency_id ORDER BY t.number) AS position
            FROM task_dependencies d CROSS JOIN tasks t
            WHERE t.id = d.task_id AND d.dependency_id IN (SELECT value FROM json_each(?)) AND t.place = ?
                AND t.archived_at IS NULL AND ${OPEN_TASK_CONDITION}
                AND NOT EXISTS (SELECT 1 FROM health_marks m WHERE m.kind = 'task' AND m.key = t.place || '-' || t.number
                    AND (m.until IS NULL OR m.until > ?))
        ) WHERE position <= ${MAX_WAITING} ORDER BY owner, number`,
    ).all(JSON.stringify(ownerIds), context.place, at);
    const byOwner = new Map<number, Waiting>();
    for (const row of rows) {
        const entry = byOwner.get(row.owner) ?? { waiting: [], moreWaiting: 0 };
        entry.waiting.push(`${context.place}-${row.number}`);
        entry.moreWaiting = row.total - entry.waiting.length;
        byOwner.set(row.owner, entry);
    }
    return byOwner;
}

function laterTasks(context: Context, marks: HealthMark[], at: string): LaterTask[] {
    const setAside = marks.filter(mark => mark.kind === "task");
    const rows = taskRowsByNumber(context, numbersOf(context, setAside.map(mark => mark.key)));
    const open = setAside.flatMap(mark => {
        const row = rowFor(context, rows, mark.key);
        return row && isOpenTask(row) ? [{ mark, row }] : [];
    });
    const waiting = waitingByOwner(context, open.map(item => item.row.id), at);
    return open.map(({ mark, row }) => ({
        taskId: mark.key,
        title: row.title,
        until: mark.until,
        waiting: waiting.get(row.id)?.waiting ?? [],
        moreWaiting: waiting.get(row.id)?.moreWaiting ?? 0,
    }));
}

function rowFor(context: Context, rows: Map<number, TaskRow>, shortId: string): TaskRow | undefined {
    const number = localNumber(context, shortId);
    return number === null ? undefined : rows.get(number);
}

// The priority expression is the one tasks_priority_order is built on. "+kind" keeps the planner on that index.
export const NEWEST_UNRATED_SQL = `SELECT number, title FROM tasks
    WHERE place = ? AND CASE WHEN priority = 0 THEN 6 ELSE priority END = 6
        AND +kind = 'task' AND archived_at IS NULL AND ${OPEN_TASK_CONDITION}
    ORDER BY created_at DESC, id DESC LIMIT ${MAX_NEWEST_UNRATED}`;

// Tasks the report proposes a priority for come first, in its order. The newest other unrated tasks follow.
function unratedTasks(context: Context, report: HealthReport | null): UnratedTask[] {
    const proposed = proposedUnrated(context, report);
    const listed = new Set(proposed.map(task => task.taskId));
    const newest = context.db.query<Pick<TaskRow, "number" | "title">, [string]>(NEWEST_UNRATED_SQL).all(context.place)
        .map(row => ({ taskId: `${context.place}-${row.number}`, title: row.title }));
    return [...proposed, ...newest.filter(task => !listed.has(task.taskId))];
}

function proposedUnrated(context: Context, report: HealthReport | null): UnratedTask[] {
    if (!report) return [];
    const taskIds = [...new Set(report.proposedPriorities.map(proposal => proposal.taskId))];
    const rows = taskRowsByNumber(context, numbersOf(context, taskIds));
    return taskIds.flatMap(taskId => {
        const row = rowFor(context, rows, taskId);
        return row && isOpenTask(row) && row.priority === 0 ? [{ taskId, title: row.title }] : [];
    });
}

// The tasks a report names, in the order the report lists them.
function reportTaskIds(report: HealthReport): string[] {
    const ids = [
        ...report.warnings.flatMap(warning => warning.taskIds),
        ...report.chains.flatMap(chain => [...chain.tasks, ...chain.others]),
        ...report.possibleLinks.flatMap(link => [link.task, link.waitsOn]),
        ...report.related.flatMap(item => item.taskIds),
    ];
    return [...new Set(ids)];
}

// Done wins over archived, so a finished task that was archived still reads as done.
function namedTaskState(row: TaskRow): NamedTaskState {
    if (row.status === "done") return "done";
    if (row.archived_at !== null || row.status === "failed") return "dropped";
    if (row.status === "in_progress" || row.status === "review") return "started";
    return "open";
}

function namedTasks(context: Context, report: HealthReport | null): NamedTask[] {
    if (!report) return [];
    const taskIds = reportTaskIds(report);
    const rows = taskRowsByNumber(context, numbersOf(context, taskIds));
    return taskIds.flatMap(taskId => {
        const row = rowFor(context, rows, taskId);
        return row ? [{ taskId, title: row.title, state: namedTaskState(row) }] : [];
    });
}

function availableSuggestions(context: Context, report: HealthReport | null): string[] {
    if (!report) return [];
    const taskIds = [...new Set(report.suggestions.flatMap(suggestion => suggestion.taskId === null ? [] : [suggestion.taskId]))];
    const rows = taskRowsByNumber(context, numbersOf(context, taskIds));
    return taskIds.filter(taskId => {
        const row = rowFor(context, rows, taskId);
        return row !== undefined && isStartable(row);
    });
}

export function getHealth(context: Context): SavedHealth {
    const at = now();
    const report = savedReport(context);
    const marks = liveMarks(context, at);
    return {
        report,
        marks,
        later: laterTasks(context, marks, at),
        unrated: unratedTasks(context, report),
        tasks: namedTasks(context, report),
        available: availableSuggestions(context, report),
    };
}

export function saveHealthReport(context: Context, report: unknown): void {
    if (!isHealthReport(report)) throw new ArcStoreError("invalid_request", "Invalid health report");
    const json = JSON.stringify(report);
    if (Buffer.byteLength(json) > MAX_REPORT_BYTES) throw new ArcStoreError("too_large", "Health report is larger than 1 MiB");
    context.db.query(`INSERT INTO health_report (id, report_json, saved_at) VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET report_json = excluded.report_json, saved_at = excluded.saved_at`).run(json, now());
}

function checkKey(kind: HealthMark["kind"], key: unknown): string {
    if (typeof key !== "string" || key.length === 0 || key.length > MAX_KEY_LENGTH) {
        throw new ArcStoreError("invalid_request", "Invalid health mark key");
    }
    if (kind === "warning" && !WARNING_KEY.test(key)) throw new ArcStoreError("invalid_request", "Invalid warning key");
    return key;
}

function checkKind(kind: unknown): HealthMark["kind"] {
    if (kind !== "warning" && kind !== "task") throw new ArcStoreError("invalid_request", "Invalid health mark kind");
    return kind;
}

function checkUntil(until: unknown, at: string): string | null {
    if (until === null) return null;
    if (typeof until !== "string") throw new ArcStoreError("invalid_request", "Invalid health mark until");
    const iso = timestamp(until, "until");
    if (iso <= at) throw new ArcStoreError("invalid_request", "Health mark until must be in the future");
    return iso;
}

function checkTaskExists(context: Context, key: string): void {
    const task = tasks.getTask(context, key);
    if (!task || task.shortId !== key) throw new ArcStoreError("not_found", "Task not found");
}

function markInput(context: Context, input: unknown, at: string): HealthMarkInput {
    if (input === null || typeof input !== "object" || Array.isArray(input)) throw new ArcStoreError("invalid_request", "Invalid health mark");
    const item = input as Record<string, unknown>;
    const kind = checkKind(item.kind);
    const key = checkKey(kind, item.key);
    if (kind === "task") checkTaskExists(context, key);
    return { kind, key, until: checkUntil(item.until, at) };
}

function countAllMarks(context: Context): number {
    return context.db.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM health_marks").get()!.count;
}

function hasMark(context: Context, kind: HealthMark["kind"], key: string): boolean {
    return context.db.query("SELECT 1 FROM health_marks WHERE kind = ? AND key = ?").get(kind, key) !== null;
}

export function setHealthMark(context: Context, input: unknown): HealthMark {
    const at = now();
    const values = markInput(context, input, at);
    return context.db.transaction((): HealthMark => {
        deleteExpired(context, at);
        if (!hasMark(context, values.kind, values.key) && countAllMarks(context) >= MAX_MARKS) {
            throw new ArcStoreError("too_large", `Arc keeps at most ${MAX_MARKS} health marks. Restore some first.`);
        }
        const row = context.db.query<MarkRow, [string, string, string | null, string]>(
            `INSERT INTO health_marks (kind, key, until, created_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(kind, key) DO UPDATE SET until = excluded.until, created_at = excluded.created_at
             RETURNING ${MARK_COLUMNS}`,
        ).get(values.kind, values.key, values.until, at)!;
        return markFromRow(row);
    }).immediate();
}

export function clearHealthMark(context: Context, kind: unknown, key: unknown): void {
    const checkedKind = checkKind(kind);
    const checkedKey = checkKey(checkedKind, key);
    context.db.transaction(() => {
        deleteExpired(context, now());
        context.db.query("DELETE FROM health_marks WHERE kind = ? AND key = ?").run(checkedKind, checkedKey);
    }).immediate();
}
