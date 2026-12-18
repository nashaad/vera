import type { ArcProjectSummary, ArcTaskSummary, Task } from "../../../../../packages/arc/src/types.ts";
import type { HostArcTaskSession } from "../../../../../src/host/arc-result-types.ts";
import type { ArcProgress, ArcProjectCard, ArcSession, ArcTaskRow, ArcTodoRow } from "./types.ts";
import { shortSessionId } from "../../../../../src/session-id.ts";

function date(value: string): number {
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) throw new Error("Arc returned an invalid date.");
    return timestamp;
}

function optionalDate(value: string | null | undefined): number | undefined {
    return value == null ? undefined : date(value);
}

export function mapArcTaskRow(task: ArcTaskSummary & { sessionCount?: number }): ArcTaskRow {
    const dueAt = optionalDate(task.dueAt);
    return {
        id: task.id,
        shortId: task.shortId,
        ...(task.sessionCount !== undefined && { sessionCount: task.sessionCount }),
        ...(task.project == null ? {} : { projectKey: task.project }),
        ...(task.epic == null ? {} : { epicKey: task.epic }),
        title: task.title,
        status: task.status,
        place: task.place,
        ...(task.projectName == null ? {} : { project: task.projectName }),
        ...(task.epicName == null ? {} : { epic: task.epicName }),
        priority: task.priority,
        ...(dueAt === undefined ? {} : { dueAt }),
        createdAt: date(task.createdAt),
        updatedAt: date(task.updatedAt),
        ...(task.topic ? { topic: task.topic } : {}),
        ...(task.assignee == null ? {} : { assignee: task.assignee }),
        sessions: { state: "unknown" },
        commentKinds: { state: "unknown" },
        stale: { state: "unknown" },
        hasFiles: { state: "unknown" },
        createdByMe: { state: "unknown" },
    };
}

export function mapArcTodoRow(todo: ArcTaskSummary): ArcTodoRow {
    const dueAt = optionalDate(todo.dueAt);
    return {
        id: todo.id,
        title: todo.title,
        status: todo.status,
        place: todo.place,
        priority: todo.priority,
        ...(dueAt === undefined ? {} : { dueAt }),
        createdAt: date(todo.createdAt),
        updatedAt: date(todo.updatedAt),
        done: todo.status === "done",
    };
}

export function mapArcProjectCard(project: ArcProjectSummary, progress?: ArcProgress): ArcProjectCard {
    const targetAt = project.targetDate == null ? undefined : date(`${project.targetDate}T00:00:00`);
    return {
        id: String(project.key),
        title: project.name,
        status: project.status,
        place: project.place,
        summary: project.brief,
        ...(targetAt === undefined ? {} : { targetAt }),
        createdAt: date(project.createdAt),
        updatedAt: date(project.updatedAt),
        progress: progress === undefined ? { state: "unknown" } : { state: "ready", value: progress },
    };
}

export function mapArcSession(session: HostArcTaskSession): ArcSession {
    return { id: session.sessionId, title: session.title ?? shortSessionId(session.sessionId) };
}

export function mapArcTaskDetail(task: Task): ArcTaskRow {
    return mapArcTaskRow(task);
}
