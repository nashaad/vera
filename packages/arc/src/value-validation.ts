import type { ArcTaskDetail, ArcTaskSummary, Epic, EpicProgress, TaskPrerequisite, TaskStatus } from "./types.ts";

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isString(value: unknown): value is string { return typeof value === "string"; }
function nullableString(value: unknown): boolean { return value === null || isString(value); }

export function taskFields(value: unknown): Record<string, unknown> | undefined {
    const item = record(value);
    if (item === undefined || !isString(item.id) || !isString(item.shortId) || !isString(item.place) || !/^[a-z][a-z0-9]{0,15}$/.test(item.place)
        || !Number.isSafeInteger(item.number) || (item.kind !== "task" && item.kind !== "todo")
        || !isString(item.title) || !["draft", "needs_breakdown", "ready", "in_progress", "review", "blocked", "done", "failed"].includes(String(item.status))
        || !Number.isInteger(item.priority) || !Number.isSafeInteger(item.bodyVersion) || !isString(item.topic)
        || !(item.project === null || Number.isSafeInteger(item.project)) || !nullableString(item.projectName)
        || !(item.epic === null || Number.isSafeInteger(item.epic)) || !nullableString(item.epicName) || !nullableString(item.parent)
        || !nullableString(item.assignee) || !nullableString(item.dueAt) || !isString(item.createdAt)
        || !isString(item.updatedAt) || !nullableString(item.createdSession) || !nullableString(item.archivedAt)) return undefined;
    return item;
}

export function isEpic(value: unknown): value is Epic {
    const item = record(value);
    return item !== undefined && Number.isSafeInteger(item.key) && (item.key as number) > 0
        && isString(item.place) && Number.isSafeInteger(item.project) && (item.project as number) > 0
        && isString(item.projectName) && isString(item.name) && isString(item.brief)
        && ["planned", "in_progress", "completed"].includes(String(item.status))
        && nullableString(item.targetDate) && isString(item.createdAt) && isString(item.updatedAt)
        && nullableString(item.archivedAt) && (item.briefTruncated === undefined || item.briefTruncated === true);
}

export function isEpicProgress(value: unknown): value is EpicProgress[] {
    return Array.isArray(value) && value.length <= 200 && value.every((entry: unknown) => {
        const item = record(entry);
        return item !== undefined && Number.isSafeInteger(item.epic) && (item.epic as number) > 0
            && Number.isSafeInteger(item.total) && (item.total as number) >= 0
            && Number.isSafeInteger(item.done) && (item.done as number) >= 0 && (item.done as number) <= (item.total as number)
            && Number.isSafeInteger(item.open) && (item.open as number) >= 0 && (item.open as number) <= (item.total as number) - (item.done as number)
            && Number.isSafeInteger(item.blocked) && (item.blocked as number) >= 0 && (item.blocked as number) <= (item.open as number)
            && item.percentDone === ((item.total as number) === 0 ? 0 : Math.round((item.done as number) * 100 / (item.total as number)));
    });
}

const TASK_STATUSES: readonly string[] = ["draft", "needs_breakdown", "ready", "in_progress", "blocked", "review", "done", "failed"] satisfies TaskStatus[];

export function isPrerequisite(value: unknown): value is TaskPrerequisite {
    const item = record(value);
    return item !== undefined && isString(item.id) && TASK_STATUSES.includes(String(item.status)) && typeof item.archived === "boolean";
}

export function isTaskDetail(value: unknown): value is ArcTaskDetail {
    const item = taskFields(value);
    return item !== undefined && isString(item.body) && isString(item.statusChangedAt)
        && (item.queuePosition === null || Number.isSafeInteger(item.queuePosition))
        && Array.isArray(item.waitsOn) && item.waitsOn.every(isPrerequisite);
}

export function isTaskSummary(value: unknown): value is ArcTaskSummary {
    const item = taskFields(value);
    return item !== undefined && !("body" in item);
}

function isAuthor(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && ["user", "session", "import"].includes(String(item.kind)) && nullableString(item.sessionId);
}

export function isComment(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && Number.isSafeInteger(item.id) && isString(item.taskId)
        && ["block", "comment", "unblock", "close", "edit"].includes(String(item.kind))
        && ["", "decided", "accepted", "sent_back", "finding", "status"].includes(String(item.commentKind))
        && isString(item.body) && isString(item.createdAt) && isAuthor(item.author);
}

export function isVersionSummary(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && Number.isSafeInteger(item.version) && isString(item.createdAt)
        && (item.author === null || isAuthor(item.author));
}

export function isVersion(value: unknown): boolean { return isVersionSummary(value) && isString(record(value)?.body); }

export function isEvent(value: unknown): boolean {
    const item = record(value);
    const payload = record(item?.payload);
    return item !== undefined && Number.isSafeInteger(item.seq)
        && ["create", "edit", "status", "dep_add", "dep_drop", "comment", "close", "archive", "publish", "breakdown", "start", "review", "done", "fail", "release", "block", "unblock"].includes(String(item.kind))
        && isString(item.taskId) && isString(item.topic) && isString(item.createdAt) && isAuthor(item.author)
        && payload !== undefined && isString(payload.taskId) && isString(payload.title)
        && (payload.excerpt === undefined || isString(payload.excerpt));
}
