import type { HealthCounts } from "./health/facts.ts";
import type { HealthOutside, HealthRankedChain } from "./health/types.ts";
import type { HealthMark, HealthReport, HealthSources, NamedTaskState, SavedHealth } from "./health/report-types.ts";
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

const HEALTH_STATUSES: readonly string[] = ["needs_attention", "watch", "clear"];

function isArrayOf(value: unknown, valid: (item: unknown) => boolean): boolean {
    return Array.isArray(value) && value.every(valid);
}

function isStringArray(value: unknown): boolean {
    return isArrayOf(value, isString);
}

function isCount(value: unknown): boolean {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isHealthCounts(value: unknown): value is HealthCounts {
    const item = record(value);
    return item !== undefined && isCount(item.open) && isArrayOf(item.byPriority, isCount)
        && isCount(item.inProgress) && isCount(item.blocked) && isCount(item.queued);
}

function isOmitted(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && isCount(item.openTasks) && isCount(item.finishedTasks) && isCount(item.bodies)
        && isCount(item.shortenedBodies) && isStringArray(item.shortenedNotes) && isStringArray(item.omittedNotes);
}

function isHealthSources(value: unknown): value is HealthSources {
    const item = record(value);
    return item !== undefined && isCount(item.openTasks) && isCount(item.finishedTasks) && isStringArray(item.bodiesRead)
        && isOmitted(item.omitted)
        && isArrayOf(item.notes, note => isString(record(note)?.id) && isString(record(note)?.title))
        && isCount(item.eventSequence) && isCount(item.dropped);
}

function isHealthWarning(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && isString(item.key) && isString(item.kind) && (item.basis === "recorded" || item.basis === "inferred")
        && isString(item.title) && isString(item.explanation) && isStringArray(item.taskIds) && isCount(item.moreTasks);
}

function isRankedChain(value: unknown): value is HealthRankedChain {
    const item = record(value);
    return item !== undefined && isStringArray(item.tasks) && isStringArray(item.others) && isCount(item.waiting);
}

function isOutside(value: unknown): value is HealthOutside {
    const item = record(value);
    return item !== undefined && isString(item.id) && isStringArray(item.waiting);
}

function isReportedLink(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && isString(item.task) && isString(item.waitsOn) && isString(item.quote)
        && (item.verdict === "waits" || item.verdict === "unclear") && nullableString(item.reason);
}

function isRelated(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && isStringArray(item.taskIds) && isString(item.reason);
}

function isSuggestion(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && (item.taskId === null || isString(item.taskId)) && isString(item.title) && isString(item.reason);
}

function isProposedPriority(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && isString(item.taskId) && Number.isInteger(item.priority)
        && (item.priority as number) >= 1 && (item.priority as number) <= 5 && isString(item.reason);
}

export function isHealthReport(value: unknown): value is HealthReport {
    const item = record(value);
    return item !== undefined && isString(item.assessedAt) && isString(item.provider) && isString(item.model)
        && HEALTH_STATUSES.includes(String(item.status)) && isString(item.summary) && isHealthCounts(item.counts)
        && isArrayOf(item.warnings, isHealthWarning) && isArrayOf(item.chains, isRankedChain)
        && isArrayOf(item.outside, isOutside) && isArrayOf(item.possibleLinks, isReportedLink)
        && isArrayOf(item.related, isRelated) && isArrayOf(item.suggestions, isSuggestion)
        && isArrayOf(item.proposedPriorities, isProposedPriority) && isHealthSources(item.sources);
}

export function isHealthMark(value: unknown): value is HealthMark {
    const item = record(value);
    return item !== undefined && (item.kind === "warning" || item.kind === "task") && isString(item.key)
        && nullableString(item.until) && isString(item.createdAt);
}

function isLaterTask(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && isString(item.taskId) && isString(item.title) && nullableString(item.until)
        && isStringArray(item.waiting) && Number.isInteger(item.moreWaiting);
}

function isTaskTitle(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && isString(item.taskId) && isString(item.title);
}

const NAMED_TASK_STATES: readonly string[] = ["open", "started", "done", "dropped"] satisfies NamedTaskState[];

function isNamedTask(value: unknown): boolean {
    const item = record(value);
    return isTaskTitle(value) && NAMED_TASK_STATES.includes(String(item?.state));
}

export function isSavedHealth(value: unknown): value is SavedHealth {
    const item = record(value);
    return item !== undefined && (item.report === null || isHealthReport(item.report))
        && isArrayOf(item.marks, isHealthMark) && isArrayOf(item.later, isLaterTask) && isArrayOf(item.unrated, isTaskTitle)
        && isArrayOf(item.tasks, isNamedTask) && isStringArray(item.available);
}
