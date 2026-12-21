import type { Database } from "bun:sqlite";

export interface RunningCommand {
    readonly processId: string;
    readonly executorId: string;
    readonly sessionId: string;
    readonly pid: number;
    readonly startedAt: string;
}

interface RunningCommandRow {
    readonly process_id: string;
    readonly executor_id: string;
    readonly session_id: string;
    readonly pid: number;
    readonly started_at: string;
}

const PAGE_LIMIT = 100;
const MAX_ID_BYTES = 256;
const MAX_STARTED_AT_LENGTH = 64;

export function createRunningCommandsTable(database: Database): void {
    database.exec(`
        CREATE TABLE IF NOT EXISTS running_commands (
            process_id TEXT NOT NULL PRIMARY KEY,
            executor_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            pid INTEGER NOT NULL,
            started_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS running_commands_executor
            ON running_commands (executor_id, process_id);
    `);
}

export class RunningCommandStore {
    constructor(private readonly database: Database) {}

    add(command: RunningCommand): void {
        validateRunningCommand(command);
        this.database.transaction(() => {
            const existing = this.get(command.processId);
            if (existing !== undefined) {
                if (!sameCommand(existing, command)) {
                    throw new Error("Running command conflicts with the recorded command");
                }
                return;
            }
            this.database.query<null, [string, string, string, number, string]>(
                `INSERT INTO running_commands (process_id, executor_id, session_id, pid, started_at)
                 VALUES (?, ?, ?, ?, ?)`,
            ).run(command.processId, command.executorId, command.sessionId, command.pid, command.startedAt);
        }).immediate();
    }

    remove(executorId: string, processId: string): void {
        this.database.query<null, [string, string]>(
            "DELETE FROM running_commands WHERE executor_id = ? AND process_id = ?",
        ).run(executorId, processId);
    }

    ofExecutor(executorId: string, after: string, limit: number): RunningCommand[] {
        return this.database.query<RunningCommandRow, [string, string, number]>(
            `SELECT * FROM running_commands WHERE executor_id = ? AND process_id > ?
             ORDER BY process_id LIMIT ?`,
        ).all(executorId, after, pageLimit(limit)).map(commandFrom);
    }

    all(after: string, limit: number): RunningCommand[] {
        return this.database.query<RunningCommandRow, [string, number]>(
            `SELECT * FROM running_commands WHERE process_id > ?
             ORDER BY process_id LIMIT ?`,
        ).all(after, pageLimit(limit)).map(commandFrom);
    }

    private get(processId: string): RunningCommand | undefined {
        const row = this.database.query<RunningCommandRow, [string]>(
            "SELECT * FROM running_commands WHERE process_id = ?",
        ).get(processId);
        return row === null ? undefined : commandFrom(row);
    }
}

function validateRunningCommand(command: RunningCommand): void {
    if (!isBoundedText(command.processId) || !isBoundedText(command.executorId)
        || !isBoundedText(command.sessionId)
        || !Number.isSafeInteger(command.pid) || command.pid < 2
        || typeof command.startedAt !== "string" || command.startedAt.length > MAX_STARTED_AT_LENGTH
        || !Number.isFinite(Date.parse(command.startedAt))) {
        throw new Error("Invalid running command");
    }
}

function isBoundedText(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") <= MAX_ID_BYTES;
}

function sameCommand(left: RunningCommand, right: RunningCommand): boolean {
    return left.executorId === right.executorId && left.sessionId === right.sessionId
        && left.pid === right.pid && left.startedAt === right.startedAt;
}

function commandFrom(row: RunningCommandRow): RunningCommand {
    return {
        processId: row.process_id,
        executorId: row.executor_id,
        sessionId: row.session_id,
        pid: row.pid,
        startedAt: row.started_at,
    };
}

function pageLimit(limit: number): number {
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > PAGE_LIMIT) {
        throw new Error(`Running command page size must be between 1 and ${PAGE_LIMIT}`);
    }
    return limit;
}
