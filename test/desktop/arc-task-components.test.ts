import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { Task, TaskStatus, TaskTransition } from "../../packages/arc/src/types.ts";
import { ARC_TASK_LIST_MAX_ITEMS, ARC_TASK_LIST_PAGE_SIZE } from "../../clients/ui/src/state/frameBudget.ts";
import { ListStatus } from "../../clients/ui/src/pages/arc/task/ListStatus.tsx";
import { TaskActivity } from "../../clients/ui/src/pages/arc/task/TaskActivity.tsx";
import { TaskFields } from "../../clients/ui/src/pages/arc/task/TaskFields.tsx";
import { TaskHistory } from "../../clients/ui/src/pages/arc/task/TaskHistory.tsx";
import { TaskPageList } from "../../clients/ui/src/pages/arc/task/paged-list.ts";
import { TaskActions } from "../../clients/ui/src/pages/arc/task/task-actions.ts";
import type { ArcTaskPageSource } from "../../clients/ui/src/pages/arc/types.ts";

const task: Task = {
    id: "crow/ship/12",
    shortId: "ship-12",
    place: "ship",
    number: 12,
    kind: "task",
    title: "Find the map",
    body: "Follow the stars",
    bodyVersion: 1,
    status: "ready",
    priority: 2,
    topic: "",
    project: null,
    projectName: null,
    epic: null,
    epicName: null,
    parent: null,
    assignee: null,
    dueAt: null,
    createdAt: "2026-11-29T00:00:00Z",
    updatedAt: "2026-11-29T00:00:00Z",
    createdSession: null,
    archivedAt: null,
};

function source(): ArcTaskPageSource {
    const unused = async (): Promise<never> => { throw new Error("Unexpected call"); };
    return {
        getTask: unused,
        updateTask: unused,
        archiveTask: unused,
        transitionTask: unused,
        listDependencies: unused,
        addDependency: unused,
        removeDependency: unused,
        listTasks: unused,
        listTaskSessions: unused,
        listProjects: unused,
        listComments: unused,
        addComment: unused,
        listEvents: unused,
        listBodyVersions: unused,
        getBodyVersion: unused,
    };
}

test("task status chip contains only transitions allowed from its status", () => {
    const expected: Record<TaskStatus, TaskTransition[]> = {
        draft: ["publish", "breakdown"],
        needs_breakdown: ["publish"],
        ready: ["start", "breakdown"],
        in_progress: ["review", "done", "fail", "release", "block", "breakdown"],
        blocked: ["fail", "release", "unblock"],
        review: ["done", "fail", "release"],
        done: [],
        failed: [],
    };
    const transitions: TaskTransition[] = ["publish", "breakdown", "start", "review", "done", "fail", "release", "block", "unblock"];
    const data = source();
    const actions = new TaskActions(task.id, data);
    for (const status of Object.keys(expected) as TaskStatus[]) {
        const html = renderToStaticMarkup(createElement(TaskFields, {
            task: { ...task, status },
            source: data,
            actions,
            busy: false,
            place: "Crow's ship",
        }));
        const select = html.match(/<select aria-label="Status"[\s\S]*?<\/select>/)?.[0];
        expect(select).toBeDefined();
        for (const transition of transitions) {
            expect(select!.includes(`value="${transition}"`)).toBe(expected[status].includes(transition));
        }
        expect(html).toContain("Stored on: Crow&#x27;s ship");
    }
});

test("activity and history start with independent loading controls", () => {
    const data = source();
    const activity = renderToStaticMarkup(createElement(TaskActivity, { taskId: task.id, source: data }));
    expect(activity).toContain("Loading comments");
    expect(activity).toContain("Loading events");
    expect(activity).toContain("Comment kind");
    for (const kind of ["decided", "accepted", "sent_back", "finding", "status"]) {
        expect(activity).toContain(`value="${kind}"`);
    }
    const history = renderToStaticMarkup(createElement(TaskHistory, { taskId: task.id, source: data }));
    expect(history).toContain("<summary>History</summary>");
    expect(history).not.toContain("No body history.");
});

test("section status distinguishes empty, failed, and capped lists", async () => {
    const empty = new TaskPageList<number>(async () => ({ items: [], nextCursor: null }), 50, 200);
    await empty.load();
    const emptyHtml = renderToStaticMarkup(createElement(ListStatus<number>, {
        label: "Dependencies", empty: "No dependencies.", list: empty, state: empty.snapshot(),
    }));
    expect(emptyHtml).toContain("No dependencies.");
    expect(emptyHtml).not.toContain("could not be loaded");

    const failed = new TaskPageList<number>(async () => { throw new Error("offline"); }, 50, 200);
    await failed.load();
    const failedHtml = renderToStaticMarkup(createElement(ListStatus<number>, {
        label: "Sessions", empty: "No sessions.", list: failed, state: failed.snapshot(),
    }));
    expect(failedHtml).toContain("Sessions could not be loaded: offline");
    expect(failedHtml).toContain("Retry sessions");
    expect(failedHtml).not.toContain("No sessions.");

    const capped = new TaskPageList<number>(async () => ({
        items: Array.from({ length: ARC_TASK_LIST_MAX_ITEMS }, (_, index) => index),
        nextCursor: "next",
    }), ARC_TASK_LIST_PAGE_SIZE, ARC_TASK_LIST_MAX_ITEMS);
    await capped.load();
    const cappedHtml = renderToStaticMarkup(createElement(ListStatus<number>, {
        label: "Sub-tasks", empty: "No sub-tasks.", list: capped, state: capped.snapshot(),
    }));
    expect(cappedHtml).toContain("Showing the first 200 sub-tasks.");
    expect(cappedHtml).not.toContain("Show more");
    const singularHtml = renderToStaticMarkup(createElement(ListStatus<number>, {
        label: "Dependencies", empty: "No dependencies.", list: capped,
        state: { ...capped.snapshot(), items: [1] },
    }));
    expect(singularHtml).toContain("Showing the first 1 dependency.");
    for (const [items, expected] of [[[1], "1 body version"], [[1, 2], "2 body versions"]] as const) {
        const historyHtml = renderToStaticMarkup(createElement(ListStatus<number>, {
            label: "History", countLabels: { singular: "body version", plural: "body versions" },
            empty: "No body history.", list: capped,
            state: { ...capped.snapshot(), items: [...items] },
        }));
        expect(historyHtml).toContain(`Showing the first ${expected}.`);
    }
});
