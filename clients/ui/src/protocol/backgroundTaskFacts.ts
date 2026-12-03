export interface BackgroundTaskCursor {
    readonly sessionId: string;
    readonly processId: string;
}

export interface BackgroundTaskRow extends BackgroundTaskCursor {
    readonly command: string;
    readonly pid: number;
    readonly startedAt: number;
    readonly finishedAt?: number;
    readonly exitCode?: number;
    readonly exitObservationFailed?: boolean;
    readonly terminationError?: string;
    readonly stopped?: true;
    readonly sessionName?: string;
    readonly workspace: string;
    readonly chat?: true;
}

export interface BackgroundTaskPage {
    readonly commands: readonly BackgroundTaskRow[];
    readonly runningCount: number;
    readonly oldestRunningStartedAt?: number;
    readonly hasMore: boolean;
    readonly nextCursor?: BackgroundTaskCursor;
    readonly unavailable: number;
}

export interface BackgroundTaskOutput {
    readonly processId: string;
    readonly command: string;
    readonly pid: number;
    readonly status: "running" | "exited";
    readonly elapsedMs: number;
    readonly output: string;
    readonly exitCode?: number;
    readonly exitObservationFailed?: boolean;
    readonly terminationError?: string;
}

export type BackgroundTaskRequest =
    | { readonly action: "list"; readonly limit: number; readonly after?: BackgroundTaskCursor }
    | { readonly action: "read" | "stop"; readonly sessionId: string; readonly processId: string };

export interface BackgroundTaskResponse {
    readonly result?: BackgroundTaskPage | BackgroundTaskOutput | null;
    readonly error?: string;
}

function object(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalNumber(value: unknown): boolean {
    return value === undefined || (typeof value === "number" && Number.isFinite(value));
}

function optionalString(value: unknown): boolean {
    return value === undefined || typeof value === "string";
}

export function isBackgroundTaskResponse(value: unknown): value is BackgroundTaskResponse {
    if (!object(value) || value.type !== "background_commands_result") return false;
    if (typeof value.error === "string") return true;
    if (value.result === null) return true;
    if (!object(value.result)) return false;
    const result = value.result;
    if (Array.isArray(result.commands)) {
        return result.commands.length <= 50 && typeof result.runningCount === "number" && Number.isSafeInteger(result.runningCount)
            && result.runningCount >= 0 && typeof result.hasMore === "boolean"
            && optionalNumber(result.oldestRunningStartedAt)
            && typeof result.unavailable === "number" && Number.isSafeInteger(result.unavailable) && result.unavailable >= 0
            && (result.nextCursor === undefined || (object(result.nextCursor) && typeof result.nextCursor.sessionId === "string" && typeof result.nextCursor.processId === "string"))
            && (!result.hasMore || result.nextCursor !== undefined)
            && result.commands.every((row: unknown) => object(row)
                && typeof row.sessionId === "string" && typeof row.processId === "string"
                && typeof row.command === "string" && typeof row.workspace === "string"
                && typeof row.pid === "number" && typeof row.startedAt === "number"
                && optionalNumber(row.finishedAt) && optionalNumber(row.exitCode)
                && optionalString(row.sessionName) && optionalString(row.terminationError)
                && (row.chat === undefined || row.chat === true)
                && (row.stopped === undefined || row.stopped === true)
                && (row.exitObservationFailed === undefined || typeof row.exitObservationFailed === "boolean"));
    }
    return typeof result.processId === "string" && typeof result.command === "string"
        && typeof result.pid === "number" && (result.status === "running" || result.status === "exited")
        && typeof result.elapsedMs === "number" && typeof result.output === "string"
        && optionalNumber(result.exitCode) && optionalString(result.terminationError)
        && (result.exitObservationFailed === undefined || typeof result.exitObservationFailed === "boolean");
}
