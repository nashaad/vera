import { ArcStoreError } from "../../packages/arc/src/errors.ts";
import type { ArcStore, CommentKind, Task, TaskInput, TaskListOptions, TaskTransition } from "../../packages/arc/src/types.ts";
import { ArcStoreUnavailableError } from "./arc-lifecycle.ts";
import type { HostArcOwner } from "./arc-operations.ts";
import { commentPage } from "./arc-tool-comments.ts";
import { commentMetadata, taskListSummary, taskMetadata } from "./arc-tool-results.ts";

const statuses = ["draft", "needs_breakdown", "ready", "in_progress", "blocked", "review", "done", "failed"];
const transitions = ["publish", "breakdown", "start", "review", "done", "fail", "release", "block", "unblock"];
const kinds = ["decided", "accepted", "sent_back", "finding", "status"];
const fields: Record<string, string[]> = {
    arc_task_list: ["query", "status", "project", "epic", "parent", "include_archived", "limit", "cursor"],
    arc_task_get: ["ref", "body_offset", "body_limit", "body_version"],
    arc_task_comments: ["ref", "cursor", "body_offset"],
    arc_task_create: ["title", "body", "project", "epic", "parent", "priority", "topic", "assignee", "due_at"],
    arc_task_update: ["ref", "title", "body", "base_version", "project", "epic", "parent", "priority", "topic", "assignee", "due_at"],
    arc_task_transition: ["ref", "transition", "reason"],
    arc_task_comment: ["ref", "body", "comment_kind"],
    arc_task_record_session: ["ref"],
    arc_queue_list: ["project", "limit", "cursor"],
    arc_queue_add: ["ref"],
    arc_queue_remove: ["ref"],
    arc_queue_move: ["ref", "direction", "project"],
};

function invalid(message: string): never {
    throw new ArcStoreError("invalid_request", message);
}

function validKey(value: unknown): value is string | number {
    return (typeof value === "string" && value.trim().length > 0)
        || (typeof value === "number" && Number.isSafeInteger(value) && value > 0);
}

function stringRequirement(key: string): string {
    if (key === "title") return "title must be 1 to 500 Unicode characters and not blank";
    if (key === "topic" || key === "assignee") return `${key} must be a string of at most 200 Unicode characters`;
    if (key === "status") return `status must be one of: ${statuses.join(", ")}`;
    if (key === "transition") return `transition must be one of: ${transitions.join(", ")}`;
    if (key === "comment_kind") return `comment_kind must be one of: ${kinds.join(", ")}`;
    return `${key} must be a string`;
}

function validate(name: string, input: Readonly<Record<string, unknown>>): void {
    const allowed = fields[name];
    if (!allowed) invalid("Unknown Arc tool");
    for (const key of Object.keys(input)) {
        if (!allowed.includes(key)) invalid(name === "arc_task_update" && key === "status" ? "Unexpected field: status. Use arc_task_transition." : `Unexpected field: ${key}`);
    }
    for (const key of ["title", "body", "query", "cursor", "status", "topic", "assignee", "due_at", "transition", "reason", "comment_kind"]) {
        const value = input[key];
        if (value === undefined) continue;
        if (value === null && name === "arc_task_update" && ["topic", "assignee", "due_at"].includes(key)) continue;
        if (typeof value !== "string") invalid(stringRequirement(key));
    }
    if ((name.startsWith("arc_task_") && !["arc_task_list", "arc_task_create"].includes(name))
        || (name.startsWith("arc_queue_") && name !== "arc_queue_list")) {
        if (typeof input.ref !== "string" || !input.ref.trim()) invalid("ref must be a nonblank task ID or alias");
    }
    if (name === "arc_task_create" && (typeof input.title !== "string" || !input.title.trim())) invalid(stringRequirement("title"));
    if (input.title !== undefined && (typeof input.title !== "string" || !input.title.trim() || Array.from(input.title).length > 500)) invalid(stringRequirement("title"));
    for (const key of ["topic", "assignee"]) if (typeof input[key] === "string" && Array.from(input[key] as string).length > 200) invalid(stringRequirement(key));
    for (const key of ["body", "reason"]) {
        if (typeof input[key] !== "string") continue;
        const size = Buffer.byteLength(input[key] as string);
        const maximum = key === "reason" || name === "arc_task_comment" ? 65536 : 262144;
        if (size > maximum) invalid(`${key} is too large: ${size} bytes; maximum ${maximum} bytes`);
    }
    if (name === "arc_task_comment" && (typeof input.body !== "string" || input.body.length === 0)) invalid("body is required and must not be empty");
    if (typeof input.due_at === "string" && !/(?:Z|[+-]\d\d:\d\d)$/i.test(input.due_at)) invalid("due_at must include a time zone");
    if (input.project !== undefined && !validKey(input.project)) invalid("project must be a nonblank name or positive integer key");
    if (input.epic !== undefined && !validKey(input.epic) && !(input.epic === null && ["arc_task_list", "arc_task_update"].includes(name))) {
        invalid(name === "arc_task_list" || name === "arc_task_update" ? "epic must be a nonblank name, positive integer key, or null" : "epic must be a nonblank name or positive integer key");
    }
    if (input.parent !== undefined && !(typeof input.parent === "string" && input.parent.trim()) && !(input.parent === null && name !== "arc_task_create")) {
        invalid(name === "arc_task_create" ? "parent must be a nonblank task ID or alias" : "parent must be a nonblank task ID, alias, or null");
    }
    if (input.include_archived !== undefined && typeof input.include_archived !== "boolean") invalid("include_archived must be true or false");
    for (const [key, min, max] of [["limit", 1, 25], ["priority", 0, 5], ["body_offset", 0, Number.MAX_SAFE_INTEGER], ["body_limit", 1, 8192], ["body_version", 1, Number.MAX_SAFE_INTEGER], ["base_version", 1, Number.MAX_SAFE_INTEGER]] as const) {
        const value = input[key];
        if (value === null && name === "arc_task_update" && key === "priority") continue;
        if (value !== undefined && (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max)) invalid(`${key} must be an integer from ${min} to ${max}`);
    }
    if (input.status !== undefined && !statuses.includes(input.status as string)) invalid(stringRequirement("status"));
    if (name === "arc_task_transition" && !transitions.includes(input.transition as string)) invalid(stringRequirement("transition"));
    if (name === "arc_queue_move" && input.direction !== "up" && input.direction !== "down") invalid("direction must be up or down");
    if (input.reason !== undefined && !["block", "unblock", "fail"].includes(input.transition as string)) invalid("Transition does not accept a reason");
    if (input.comment_kind !== undefined && !kinds.includes(input.comment_kind as string)) invalid(stringRequirement("comment_kind"));
    if (name === "arc_task_get" && (input.body_offset as number ?? 0) > 0 && input.body_version === undefined) invalid("body_version is required with body_offset");
    if (name === "arc_task_update") {
        if (input.body !== undefined && input.base_version === undefined) invalid("base_version is required with body");
        if (input.base_version !== undefined && input.body === undefined) invalid("body is required with base_version");
        if (!Object.keys(input).some(key => key !== "ref" && key !== "base_version")) invalid("No fields to update");
    }
}

function taskFor(store: ArcStore, ref: string, label = "Arc task"): Task {
    const task = store.getTask(ref);
    if (!task || task.kind !== "task") throw new ArcStoreError("not_found", `${label} not found: ${ref.slice(0, 80)}. Check the task ID or alias, or use arc_task_list to find it.`);
    return task;
}

function patch(input: Readonly<Record<string, unknown>>): Partial<TaskInput> {
    const result: Record<string, unknown> = {};
    for (const key of ["title", "body", "project", "epic", "parent", "priority", "topic", "assignee"]) if (input[key] !== undefined) result[key] = key === "topic" && input[key] === null ? "" : input[key];
    if (input.due_at !== undefined) result.dueAt = input.due_at;
    return result as Partial<TaskInput>;
}

function ensureActive(signal: AbortSignal): void {
    if (signal.aborted) invalid("Call cancelled before mutation");
}

export async function executeArcTool(owner: HostArcOwner, name: string, input: Readonly<Record<string, unknown>>, sessionId: string | undefined, signal: AbortSignal): Promise<{ output: string; isError?: boolean }> {
    try {
        if (!input || typeof input !== "object" || Array.isArray(input)) invalid("Invalid input");
        validate(name, input);
        if (typeof input.cursor === "string" && input.cursor.trim() === "") input = { ...input, cursor: undefined };
        const write = !["arc_task_list", "arc_task_get", "arc_task_comments", "arc_queue_list"].includes(name);
        if (write && (typeof sessionId !== "string" || !sessionId.trim() || Array.from(sessionId).length > 200)) invalid("A valid host session is required for writes");
        ensureActive(signal);
        const store = (await owner.get()).store;
        ensureActive(signal);
        const author = { kind: "session" as const, sessionId: sessionId! };
        let result: unknown;
        if (name === "arc_queue_list") {
            const page = store.listQueue({ project: input.project as string | number | undefined, limit: (input.limit as number | undefined) ?? 20, cursor: input.cursor as string | undefined });
            result = { items: page.items.map(taskListSummary), next_cursor: page.nextCursor };
        } else if (name === "arc_task_list") {
            if (typeof input.parent === "string") taskFor(store, input.parent, "Parent task");
            const options = { kind: "task", q: input.query, status: input.status, project: input.project, epic: input.epic, parent: input.parent, includeArchived: input.include_archived, limit: input.limit ?? 20, cursor: input.cursor } as TaskListOptions;
            const page = store.listTasks(options);
            result = { items: page.items.map(taskListSummary), next_cursor: page.nextCursor };
        } else if (name === "arc_task_create") {
            if (typeof input.parent === "string") taskFor(store, input.parent, "Parent task");
            ensureActive(signal);
            const task = store.createTask({ ...patch(input), title: input.title as string, createdSession: sessionId }, { author });
            result = linked(store, task.id, sessionId!, taskMetadata(task));
        } else {
            const task = taskFor(store, input.ref as string);
            if (name === "arc_task_get") {
                if (input.body_version !== undefined && input.body_version !== task.bodyVersion) throw new ArcStoreError("conflict", "Body version changed. Read the current body_version at offset 0 and retry.");
                const chars = Array.from(task.body);
                const offset = (input.body_offset as number | undefined) ?? 0;
                const end = Math.min(offset + ((input.body_limit as number | undefined) ?? 4096), chars.length);
                result = { ...taskMetadata(task), body_chunk: chars.slice(offset, end).join(""), next_body_offset: end < chars.length ? end : null };
            } else if (name === "arc_task_comments") {
                result = commentPage(store, task.id, input);
            } else if (name === "arc_task_record_session") {
                ensureActive(signal);
                store.recordSession(task.id, sessionId!);
                result = { id: task.id, session_linked: true };
            } else if (name === "arc_queue_add" || name === "arc_queue_remove" || name === "arc_queue_move") {
                ensureActive(signal);
                if (name === "arc_queue_add") store.enqueueTask(task.id);
                else if (name === "arc_queue_remove") store.dequeueTask(task.id);
                else store.moveQueuedTask(task.id, input.direction as "up" | "down", input.project as string | number | undefined);
                result = linked(store, task.id, sessionId!, { id: task.id });
            } else if (name === "arc_task_update") {
                if (typeof input.parent === "string") taskFor(store, input.parent, "Parent task");
                ensureActive(signal);
                const updated = store.updateTask(task.id, patch(input), { author, baseVersion: input.base_version as number | undefined });
                result = linked(store, task.id, sessionId!, taskMetadata(updated));
            } else if (name === "arc_task_transition") {
                ensureActive(signal);
                const updated = store.transitionTask(task.id, input.transition as TaskTransition, { author, reason: input.reason as string | undefined });
                result = linked(store, task.id, sessionId!, taskMetadata(updated));
            } else {
                ensureActive(signal);
                const comment = store.addComment(task.id, { body: input.body as string, commentKind: input.comment_kind as CommentKind | undefined }, { author });
                result = linked(store, task.id, sessionId!, commentMetadata(comment));
            }
        }
        return { output: JSON.stringify(result) };
    } catch (error) {
        let code = "invalid_request";
        let message = "Invalid Arc tool input.";
        if (error instanceof ArcStoreUnavailableError) {
            code = "unavailable";
            message = "Arc store is unavailable. Tell the user that vera arc status shows the reason.";
        } else if (error instanceof ArcStoreError) {
            code = error.code;
            message = error.message.slice(0, 512);
            if (code === "not_found" && message.startsWith("Project not found:")) message += ". The name or number may be wrong. arc_task_list rows show project names.";
            if (code === "not_found" && message.startsWith("Epic not found:")) message += ". Check the epic name or number and try again.";
            if (message === "Invalid page cursor") message = name === "arc_task_comments"
                ? "Invalid comments cursor for this task. Start again without a cursor."
                : "Invalid page cursor. Start again without a cursor.";
        } else if (error instanceof Error && error.message.startsWith("Invalid comments cursor")) {
            message = `${error.message}. Start again without a cursor.`;
        } else if (error instanceof Error && error.message === "Invalid body_offset") {
            message = error.message;
        } else {
            const mapped = (await import("../../packages/arc/src/sqlite-errors.ts")).arcUnavailableError(error);
            code = mapped.code;
            message = mapped.message === "Arc operation failed" ? "Arc operation failed. Check the host and try again." : mapped.message;
        }
        return { output: JSON.stringify({ error: code, message }), isError: true };
    }
}

function linked(store: ArcStore, ref: string, sessionId: string, value: object) {
    try {
        store.recordSession(ref, sessionId);
        return { ...value, session_linked: true };
    } catch {
        return { ...value, session_linked: false, warning: "The mutation committed, but the session link failed. Retry arc_task_record_session." };
    }
}
