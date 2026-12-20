import { ArcStoreError } from "./errors.ts";
import type { HealthMark, HealthMarkInput, HealthReport, SavedHealth } from "./health/report-types.ts";
import type { Context } from "./internal.ts";
import { timestamp } from "./internal.ts";
import * as tasks from "./tasks.ts";
import { isHealthReport } from "./value-validation.ts";

const MAX_REPORT_BYTES = 1024 * 1024;
const MAX_MARKS = 2000;
const MAX_KEY_LENGTH = 200;
const WARNING_KEY = /^[a-zA-Z_]+:[0-9a-f]{16}$/;

interface ReportRow {
    report_json: string;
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

export function getHealth(context: Context): SavedHealth {
    const row = context.db.query<ReportRow, []>("SELECT report_json FROM health_report WHERE id = 1").get();
    return {
        report: row ? JSON.parse(row.report_json) as HealthReport : null,
        marks: liveMarks(context, now()),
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
