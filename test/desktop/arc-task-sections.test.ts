import { describe, expect, test } from "bun:test";
import { TaskPageList } from "../../clients/ui/src/pages/arc/task/paged-list.ts";
import { addTaskDependency, createTaskPageRequests, postTaskComment, removeTaskDependency } from "../../clients/ui/src/pages/arc/task/section-requests.ts";
import type { ArcTaskPageSource } from "../../clients/ui/src/pages/arc/types.ts";
import { ARC_TASK_LIST_MAX_ITEMS, ARC_TASK_LIST_PAGE_SIZE } from "../../clients/ui/src/state/frameBudget.ts";
import type { Page } from "../../packages/arc/src/types.ts";

interface Call {
    method: string;
    args: unknown[];
}

const sections = [
    { name: "dependencies", method: "listDependencies", scoped: true, filters: {} },
    { name: "subtasks", method: "listTasks", scoped: false, filters: { parent: "task-1", kind: "task" } },
    { name: "sessions", method: "listTaskSessions", scoped: true, filters: {} },
    { name: "projects", method: "listProjects", scoped: false, filters: {} },
    { name: "comments", method: "listComments", scoped: true, filters: {} },
    { name: "events", method: "listEvents", scoped: false, filters: { task: "task-1" } },
    { name: "versions", method: "listBodyVersions", scoped: true, filters: {} },
] as const;

function sourceFor(method: string, handler: (...args: unknown[]) => Promise<unknown>): ArcTaskPageSource {
    return { [method]: handler } as unknown as ArcTaskPageSource;
}

describe("task section requests", () => {
    for (const section of sections) {
        test(`${section.name} pages independently with task scope and cap`, async () => {
            const calls: Call[] = [];
            const source = sourceFor(section.method, async (...args) => {
                calls.push({ method: section.method, args });
                const options = args[section.scoped ? 1 : 0] as { cursor: string | null; limit: number };
                const page = options.cursor === null ? 0 : Number(options.cursor.split(":")[1]);
                return { items: Array.from({ length: options.limit }, (_, index) => `${section.name}-${page}-${index}`), nextCursor: `${section.name}:${page + 1}` };
            });
            const request = createTaskPageRequests(source, "task-1")[section.name] as (cursor: string | null, limit: number) => Promise<Page<unknown>>;
            const list = new TaskPageList(request, ARC_TASK_LIST_PAGE_SIZE, ARC_TASK_LIST_MAX_ITEMS);
            await list.load();
            for (let i = 0; i < ARC_TASK_LIST_MAX_ITEMS / ARC_TASK_LIST_PAGE_SIZE + 1; i++) await list.loadMore();
            expect(ARC_TASK_LIST_PAGE_SIZE).toBe(50);
            expect(list.snapshot().items).toHaveLength(ARC_TASK_LIST_MAX_ITEMS);
            expect(list.snapshot().capped).toBe(true);
            expect(list.snapshot().nextCursor).toBeNull();
            expect(calls).toEqual(Array.from({ length: ARC_TASK_LIST_MAX_ITEMS / 50 }, (_, index) => {
                const options = { ...section.filters, cursor: index === 0 ? null : `${section.name}:${index}`, limit: 50 };
                return { method: section.method, args: section.scoped ? ["task-1", options] : [options] };
            }));
        });

        test(`${section.name} reports empty and failed loads`, async () => {
            let fail = false;
            const source = sourceFor(section.method, async () => {
                if (fail) throw new Error("unavailable");
                return { items: [], nextCursor: null };
            });
            const request = createTaskPageRequests(source, "task-1")[section.name] as (cursor: string | null, limit: number) => Promise<Page<unknown>>;
            const list = new TaskPageList(request, ARC_TASK_LIST_PAGE_SIZE, ARC_TASK_LIST_MAX_ITEMS);
            await list.load();
            expect(list.snapshot()).toEqual({ items: [], nextCursor: null, status: "ready", error: null, loadingMore: false, capped: false });
            fail = true;
            await list.refresh();
            expect(list.snapshot().status).toBe("failed");
            expect(list.snapshot().error).toBe("unavailable");
            expect(list.snapshot().items).toEqual([]);
        });
    }
});

describe("task section writes", () => {
    for (const action of [
        { name: "add", method: "addDependency", run: addTaskDependency },
        { name: "remove", method: "removeDependency", run: removeTaskDependency },
    ] as const) {
        test(`${action.name} refreshes dependencies only after a successful write`, async () => {
            const calls: unknown[][] = [];
            let fail = false;
            const source = sourceFor(action.method, async (...args) => {
                calls.push([action.method, ...args]);
                if (fail) throw new Error("write failed");
            });
            const refresh = async () => { calls.push(["dependencies"]); };
            await action.run(source, "task-1", "task-2", refresh);
            expect(calls).toEqual([[action.method, "task-1", "task-2"], ["dependencies"]]);
            calls.length = 0;
            fail = true;
            await expect(action.run(source, "task-1", "task-2", refresh)).rejects.toThrow("write failed");
            expect(calls).toEqual([[action.method, "task-1", "task-2"]]);
        });
    }

    test("posting refreshes comments and events only after a successful write", async () => {
        const calls: unknown[][] = [];
        let fail = false;
        const source = sourceFor("addComment", async (...args) => {
            calls.push(["addComment", ...args]);
            if (fail) throw new Error("write failed");
            return {};
        });
        const input = { body: "  note  ", commentKind: "finding" as const };
        const comments = async () => { calls.push(["comments"]); };
        const events = async () => { calls.push(["events"]); };
        await postTaskComment(source, "task-1", input, comments, events);
        expect(calls).toEqual([["addComment", "task-1", input], ["comments"], ["events"]]);
        calls.length = 0;
        fail = true;
        await expect(postTaskComment(source, "task-1", input, comments, events)).rejects.toThrow("write failed");
        expect(calls).toEqual([["addComment", "task-1", input]]);
    });

    test("refresh failures propagate", async () => {
        const source = { addDependency: async () => {}, addComment: async () => ({}) } as unknown as ArcTaskPageSource;
        const failure = async () => { throw new Error("refresh failed"); };
        const success = async () => {};
        await expect(addTaskDependency(source, "task-1", "task-2", failure)).rejects.toThrow("refresh failed");
        await expect(postTaskComment(source, "task-1", { body: "note" }, failure, success)).rejects.toThrow("refresh failed");
        await expect(postTaskComment(source, "task-1", { body: "note" }, success, failure)).rejects.toThrow("refresh failed");
    });
});
