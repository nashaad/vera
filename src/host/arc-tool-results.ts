import type { ArcTaskSummary, Author, Comment } from "../../packages/arc/src/types.ts";

export function taskMetadata(task: ArcTaskSummary) {
    return {
        id: task.id,
        short_id: task.shortId,
        place: task.place,
        number: task.number,
        kind: task.kind,
        title: task.title,
        body_version: task.bodyVersion,
        status: task.status,
        priority: task.priority,
        topic: task.topic,
        project: task.project,
        project_name: task.projectName,
        epic: task.epic,
        epic_name: task.epicName,
        parent: task.parent,
        assignee: task.assignee,
        due_at: task.dueAt,
        created_at: task.createdAt,
        updated_at: task.updatedAt,
        created_session: task.createdSession,
        archived_at: task.archivedAt,
    };
}

export function taskListSummary(task: ArcTaskSummary) {
    return {
        id: task.id,
        short_id: task.shortId,
        title: task.title,
        status: task.status,
        priority: task.priority,
        project_name: task.projectName,
        epic: task.epic,
        epic_name: task.epicName,
        parent: task.parent,
        updated_at: task.updatedAt,
    };
}

function authorMetadata(author: Author) {
    return { kind: author.kind, session_id: author.sessionId };
}

export function commentMetadata(comment: Comment) {
    return {
        id: comment.id,
        task_id: comment.taskId,
        kind: comment.kind,
        comment_kind: comment.commentKind,
        created_at: comment.createdAt,
        author: authorMetadata(comment.author),
    };
}
