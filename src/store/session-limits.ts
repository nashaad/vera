/** The longest turn deadline a session may record. It is below the 2^31 - 1 ms limit of setTimeout. */
export const MAX_TURN_DEADLINE_MS = 86_400_000;

/** Work limits fixed when the session is created. Each absent field means no limit of that kind. */
export interface SessionLimits {
    readonly turnDeadlineMs?: number;
    readonly maxToolCalls?: number;
    readonly maxSpendUsd?: number;
}

/** The session-wide limits. The deadline is per turn, so it never stays reached. */
export type SessionTotalLimit = "max_tool_calls" | "max_spend";

/** What a limited session has used, its subagents included. */
export interface SessionLimitUsage {
    readonly toolCalls: number;
    readonly spendUsd: number;
    /** Model calls that used tokens and have no known price. Their cost is missing from spendUsd. */
    readonly unpricedCalls: number;
    readonly reached?: SessionTotalLimit;
}

export interface SessionLimitUsageEntry {
    readonly type: "limit_usage";
    readonly timestamp: string;
    readonly usage: SessionLimitUsage;
}

const LIMIT_FIELDS: ReadonlySet<string> = new Set(["turnDeadlineMs", "maxToolCalls", "maxSpendUsd"]);

export function isTurnDeadlineMs(value: unknown): value is number {
    return isPositiveInteger(value) && value <= MAX_TURN_DEADLINE_MS;
}

export function isMaxToolCalls(value: unknown): value is number {
    return isPositiveInteger(value);
}

export function isMaxSpendUsd(value: unknown): value is number {
    return isAmount(value) && value > 0;
}

export function isSessionLimits(value: unknown): value is SessionLimits {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    return keys.length > 0
        && keys.every((key) => LIMIT_FIELDS.has(key))
        && (record.turnDeadlineMs === undefined || isTurnDeadlineMs(record.turnDeadlineMs))
        && (record.maxToolCalls === undefined || isMaxToolCalls(record.maxToolCalls))
        && (record.maxSpendUsd === undefined || isMaxSpendUsd(record.maxSpendUsd));
}

export function copySessionLimits(value: SessionLimits): SessionLimits {
    return {
        ...(value.turnDeadlineMs === undefined ? {} : { turnDeadlineMs: value.turnDeadlineMs }),
        ...(value.maxToolCalls === undefined ? {} : { maxToolCalls: value.maxToolCalls }),
        ...(value.maxSpendUsd === undefined ? {} : { maxSpendUsd: value.maxSpendUsd }),
    };
}

export function isSessionLimitUsage(value: unknown): value is SessionLimitUsage {
    if (typeof value !== "object" || value === null) return false;
    const usage = value as Record<string, unknown>;
    return isCount(usage.toolCalls)
        && isAmount(usage.spendUsd)
        && isCount(usage.unpricedCalls)
        && (usage.reached === undefined || usage.reached === "max_tool_calls" || usage.reached === "max_spend");
}

export function copySessionLimitUsage(value: SessionLimitUsage): SessionLimitUsage {
    return {
        toolCalls: value.toolCalls,
        spendUsd: value.spendUsd,
        unpricedCalls: value.unpricedCalls,
        ...(value.reached === undefined ? {} : { reached: value.reached }),
    };
}

function isCount(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
    return isCount(value) && value > 0;
}

function isAmount(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
