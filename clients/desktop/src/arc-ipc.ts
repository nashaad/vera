import { isEpic, isEpicProgress } from "../../../packages/arc/src/value-validation.ts";
import { desktopArcOperations } from "../../ui/src/protocol/arc-operations.ts";
import type { DesktopArcOperation, DesktopArcResult } from "../../ui/src/protocol/bridge.ts";
import type { HostArcOperationResults } from "../../../src/host/arc-result-types.ts";

interface ArcArgument {
    name: DesktopArcOperation;
    params: Record<string, unknown>;
}
const codes = ["invalid_request", "not_found", "conflict", "unavailable", "too_large", "result_too_large", "transport"];
const MAX_BYTES = 64 * 1024 * 1024;

type NullAnswer = { [N in DesktopArcOperation]: [HostArcOperationResults[N]] extends [null] ? N : never }[DesktopArcOperation];

// Every operation whose only answer is null. A missing or extra name is a type error.
const nullAnswers: Record<NullAnswer, true> = {
    enqueue_task: true,
    dequeue_task: true,
    move_queue_task: true,
    move_queue_task_to: true,
    record_session: true,
    add_dependency: true,
    remove_dependency: true,
    delete_saved_filter: true,
    save_health_report: true,
    clear_health_mark: true,
};

function plain(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function count(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

function groupPage(value: unknown): boolean {
    return plain(value) && Array.isArray(value.groups) && value.groups.length <= 200
        && (value.nextCursor === null || typeof value.nextCursor === "string")
        && value.groups.every((group: unknown) => plain(group)
            && (group.key === null || typeof group.key === "string" || count(group.key))
            && count(group.count)
            && (!Object.hasOwn(group, "label") || group.label === null || typeof group.label === "string"));
}

function projectProgress(value: unknown): boolean {
    return Array.isArray(value) && value.length <= 200 && value.every((item: unknown) => plain(item)
        && count(item.project) && item.project > 0 && count(item.total) && count(item.done) && item.done <= item.total);
}

function taskSessionPage(value: unknown): boolean {
    return plain(value) && Array.isArray(value.items) && value.items.length <= 200
        && (value.nextCursor === null || typeof value.nextCursor === "string")
        && value.items.every((item: unknown) => plain(item)
            && typeof item.sessionId === "string"
            && typeof item.firstAt === "string"
            && typeof item.lastAt === "string"
            && (item.title === null || typeof item.title === "string"));
}

function isImageName(value: unknown): value is string {
    return typeof value === "string" && /^[0-9a-f]{64}\.(png|jpg|webp|gif)$/.test(value);
}

function bounded(value: unknown): boolean {
    try {
        const text = JSON.stringify(value);
        return typeof text === "string" && text.length <= MAX_BYTES && new TextEncoder().encode(text).byteLength <= MAX_BYTES;
    } catch {
        return false;
    }
}

export function isArcArgument(value: { name: unknown; params: unknown }): value is ArcArgument {
    return typeof value.name === "string" && (desktopArcOperations as readonly string[]).includes(value.name)
        && plain(value.params) && bounded(value.params);
}

export function parseArcReply<N extends DesktopArcOperation>(name: N, value: unknown): DesktopArcResult<N> {
    const invalid: DesktopArcResult<N> = { ok: false, code: "transport", message: "Invalid Arc reply" };
    if (!plain(value) || !bounded(value)) return invalid;
    if (value.ok === false && typeof value.code === "string" && codes.includes(value.code) && typeof value.message === "string") {
        return value as unknown as DesktopArcResult<N>;
    }
    if (value.ok !== true || !Object.hasOwn(value, "result")) return invalid;
    const result = value.result;
    if (name === "status") {
        if (!plain(result) || (result.state !== "ready" && result.state !== "unavailable")) return invalid;
        if (result.state === "ready" && (typeof result.account !== "string" || typeof result.place !== "string")) return invalid;
        if (result.state === "unavailable" && (typeof result.reason !== "string" || !result.reason.trim() || result.reason.length > 1024)) return invalid;
        if (Object.hasOwn(result, "recreatedAt") && result.recreatedAt !== null
            && !(typeof result.recreatedAt === "string" && !Number.isNaN(Date.parse(result.recreatedAt)))) return invalid;
        if (Object.hasOwn(result, "recreatedThisRun") && typeof result.recreatedThisRun !== "boolean") return invalid;
    } else if (name === "list_epics") {
        if (!plain(result) || !Array.isArray(result.items) || result.items.length > 200
            || !result.items.every(isEpic) || !(result.nextCursor === null || typeof result.nextCursor === "string")) return invalid;
    } else if (name === "get_epic" || name === "create_epic" || name === "update_epic" || name === "archive_epic" || name === "unarchive_epic") {
        if (!(name === "get_epic" && result === null) && !isEpic(result)) return invalid;
    } else if (name === "epic_progress") {
        if (!isEpicProgress(result)) return invalid;
    } else if (name === "list_task_sessions") {
        if (!taskSessionPage(result)) return invalid;
    } else if (name === "get_recent_task_session") {
        if (result !== null && (!plain(result) || (result.source !== "task" && result.source !== "project")
            || typeof result.sessionId !== "string" || typeof result.lastAt !== "string"
            || !(result.workspace === null || typeof result.workspace === "string"))) return invalid;
    } else if (name.startsWith("list_")) {
        if (!plain(result) || !Array.isArray(result.items) || result.items.length > 200
            || !(result.nextCursor === null || typeof result.nextCursor === "string")) return invalid;
    } else if (name === "put_image") {
        if (!plain(result) || !isImageName(result.name) || typeof result.mime !== "string" || !count(result.size) || result.size === 0) return invalid;
    } else if (name === "get_image") {
        if (result !== null && (!plain(result) || !isImageName(result.name) || typeof result.mime !== "string"
            || typeof result.dataUrl !== "string" || !result.dataUrl.startsWith(`data:${result.mime};base64,`))) return invalid;
    } else if (name === "is_queued") {
        if (typeof result !== "boolean") return invalid;
    } else if (Object.hasOwn(nullAnswers, name)) {
        if (result !== null) return invalid;
    } else if (name === "count_tasks" || name === "count_todos" || name === "count_projects") {
        if (!groupPage(result)) return invalid;
    } else if (name === "project_progress") {
        if (!projectProgress(result)) return invalid;
    } else if (!(result === null && name.startsWith("get_")) && !plain(result)) return invalid;
    return value as unknown as DesktopArcResult<N>;
}
