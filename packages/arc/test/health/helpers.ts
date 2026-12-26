import type { HealthFinished, HealthInput, HealthLink, HealthTask } from "../../src/health/types.ts";
import type { ArcTaskDetail } from "../../src/types.ts";

export const now = "2026-12-19T10:00:00.000Z";

export function task(id: string, patch: Partial<HealthTask> = {}): HealthTask {
    return {
        id,
        title: `Title ${id}`,
        body: "Details.",
        status: "ready",
        priority: 3,
        project: "Arc",
        epic: null,
        createdAt: now,
        updatedAt: now,
        statusChangedAt: now,
        queuePosition: null,
        waitsOn: [],
        ...patch,
    };
}

export function waitsOn(id: string, patch: Partial<HealthLink> = {}): HealthLink {
    return { id, status: "ready", archived: false, ...patch };
}

export function finishedTask(id: string, finishedAt: string, project: string | null = "Arc"): HealthFinished {
    return { id, title: `Done ${id}`, project, epic: null, finishedAt };
}

export function healthInput(tasks: HealthTask[], finished: HealthFinished[] = []): HealthInput {
    return { now, tasks, finished };
}

export function detail(number: number, overrides: Partial<ArcTaskDetail> = {}): ArcTaskDetail {
    return {
        id: `nash/mbp/${number}`,
        shortId: `mbp-${number}`,
        place: "mbp",
        number,
        kind: "task",
        title: `Task ${number}`,
        bodyVersion: 1,
        status: "ready",
        priority: 3,
        topic: "",
        project: 1,
        projectName: "General",
        epic: null,
        epicName: null,
        parent: null,
        assignee: null,
        dueAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        createdSession: null,
        archivedAt: null,
        body: `body ${number}`,
        statusChangedAt: "2026-12-01T00:00:00.000Z",
        queuePosition: null,
        waitsOn: [],
        ...overrides,
    };
}
