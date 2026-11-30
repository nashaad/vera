import type { CommentInput } from "../../../../../../packages/arc/src/types.ts";
import type { ArcTaskPageSource } from "../types.ts";

export function createTaskPageRequests(source: ArcTaskPageSource, taskId: string) {
    return {
        dependencies: (cursor: string | null, limit: number) => source.listDependencies(taskId, { cursor, limit }),
        subtasks: (cursor: string | null, limit: number) => source.listTasks({ parent: taskId, kind: "task", cursor, limit }),
        sessions: (cursor: string | null, limit: number) => source.listTaskSessions(taskId, { cursor, limit }),
        projects: (cursor: string | null, limit: number) => source.listProjects({ cursor, limit }),
        comments: (cursor: string | null, limit: number) => source.listComments(taskId, { cursor, limit }),
        events: (cursor: string | null, limit: number) => source.listEvents({ task: taskId, cursor, limit }),
        versions: (cursor: string | null, limit: number) => source.listBodyVersions(taskId, { cursor, limit }),
    };
}

export async function addTaskDependency(source: ArcTaskPageSource, taskId: string, dependencyId: string, refresh: () => Promise<void>): Promise<void> {
    await source.addDependency(taskId, dependencyId);
    await refresh();
}

export async function removeTaskDependency(source: ArcTaskPageSource, taskId: string, dependencyId: string, refresh: () => Promise<void>): Promise<void> {
    await source.removeDependency(taskId, dependencyId);
    await refresh();
}

export async function postTaskComment(source: ArcTaskPageSource, taskId: string, input: CommentInput, refreshComments: () => Promise<void>, refreshEvents: () => Promise<void>): Promise<void> {
    await source.addComment(taskId, input);
    await Promise.all([refreshComments(), refreshEvents()]);
}
