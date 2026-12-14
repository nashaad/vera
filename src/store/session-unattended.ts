/** The longest answer wait a session may record. It is below the 2^31 - 1 ms limit of setTimeout. */
export const MAX_UNATTENDED_ANSWER_TIMEOUT_MS = 86_400_000;

/** Present on a session that runs with nobody to answer. Fixed when the session is created. */
export interface SessionUnattended {
    readonly answerTimeoutMs?: number;
}

export function isAnswerTimeoutMs(value: unknown): value is number {
    return typeof value === "number"
        && Number.isSafeInteger(value)
        && value > 0
        && value <= MAX_UNATTENDED_ANSWER_TIMEOUT_MS;
}

export function isSessionUnattended(value: unknown): value is SessionUnattended {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    if (Object.keys(record).some((key) => key !== "answerTimeoutMs")) return false;
    return record.answerTimeoutMs === undefined || isAnswerTimeoutMs(record.answerTimeoutMs);
}

export function copySessionUnattended(value: SessionUnattended): SessionUnattended {
    return value.answerTimeoutMs === undefined ? {} : { answerTimeoutMs: value.answerTimeoutMs };
}
