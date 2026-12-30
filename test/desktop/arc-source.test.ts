import { expect, test } from "bun:test";
import type { Comment as ArcComment, SavedFilterInput, Task } from "../../packages/arc/src/types.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { createArcSource, ArcSourceError } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { mapArcProjectCard, mapArcSession, mapArcTaskRow } from "../../clients/ui/src/pages/arc/arc-source-map.ts";

interface Call {
    name: string;
    params: unknown;
}

function fakeBridge(reply: (name: string, params: unknown) => unknown | Promise<unknown>) {
    const calls: Call[] = [];
    const arc = async (name: string, params: unknown) => {
        calls.push({ name, params });
        return await reply(name, params);
    };
    return { calls, bridge: { arc: arc as DesktopBridge["arc"] } };
}

const timestamp = "2026-11-29T12:00:00.000Z";
const task: Task & { projectName: string | null } = {
    id: "nash/mbp/12", shortId: "mbp-12", place: "mbp", number: 12, kind: "task",
    title: "Find the chart", body: "A chart", bodyVersion: 2, status: "ready", priority: 2,
    topic: "voyage", project: 4, projectName: "Vera", epic: null, epicName: null, parent: null, assignee: "crow",
    dueAt: "2026-12-01T00:00:00.000Z", createdAt: timestamp, updatedAt: timestamp,
    createdSession: null, archivedAt: null,
};
const { body: _body, ...summary } = task;
const project = {
    key: 4, place: "mbp", name: "Vera", brief: "Chart the work", status: "planned" as const,
    targetDate: null, createdAt: timestamp, updatedAt: timestamp, archivedAt: null,
};
const savedInput: SavedFilterInput = {
    name: "Crow work", filter: { topic: "crow" },
    view: { layout: "board", groupBy: "status", order: "priority", properties: ["id"] },
};

const ok = (result: unknown) => ({ ok: true, result });

function request<Query>(query: Query, cursor: string | null = null, limit = 2) {
    return { query, cursor, limit, signal: new AbortController().signal };
}

test("@core Arc source maps paged summaries without extra record calls", async () => {
    const { bridge, calls } = fakeBridge((name) => {
        if (name === "list_projects") return ok({ items: [project], nextCursor: null });
        if (name === "project_progress") return ok([{ project: 4, total: 3, done: 2 }]);
        return ok({ items: [summary], nextCursor: "next" });
    });
    const source = createArcSource(bridge);
    const tasks = await source.loadTasks(request({ q: "chart", project: 4 }, "old", 2));
    expect(tasks.nextCursor).toBe("next");
    expect(tasks.items[0]).toMatchObject({
        id: "nash/mbp/12", shortId: "mbp-12", title: "Find the chart", project: "Vera",
        dueAt: Date.parse(task.dueAt!), createdAt: Date.parse(timestamp), updatedAt: Date.parse(timestamp),
        sessions: { state: "unknown" }, commentKinds: { state: "unknown" },
        stale: { state: "unknown" }, hasFiles: { state: "unknown" }, createdByMe: { state: "unknown" },
    });
    expect(calls).toEqual([{ name: "list_tasks", params: { options: { q: "chart", project: 4, cursor: "old", limit: 2 } } }]);
    const todos = await source.loadTodos(request({ status: "done" as const }));
    expect(todos.items[0]?.done).toBe(false);
    const ready = await source.loadReady(request({}));
    expect(ready.items[0]?.shortId).toBe("mbp-12");
    const projects = await source.loadProjects(request({}));
    expect(projects.items[0]).toMatchObject({
        id: "4", title: "Vera", summary: "Chart the work",
        progress: { state: "ready", value: { totalTasks: 3, doneTasks: 2 } },
    });
    expect(calls.map((call) => call.name)).toEqual(["list_tasks", "list_todos", "list_ready", "list_projects", "project_progress"]);
});

test("@core Arc source maps names, nullable dates and session title fallback", () => {
    expect(mapArcTaskRow({ ...summary, projectName: null, dueAt: null, assignee: null }).project).toBeUndefined();
    expect(mapArcTaskRow({ ...summary, epic: 7, epicName: "Voyage" }).epic).toBe("Voyage");
    expect(mapArcTaskRow(summary).epic).toBeUndefined();
    expect(mapArcTaskRow({ ...summary, projectName: null, dueAt: null, assignee: null }).dueAt).toBeUndefined();
    const noDates = mapArcTaskRow({ ...summary, dueAt: undefined, assignee: undefined } as unknown as typeof summary);
    expect(Object.hasOwn(noDates, "dueAt")).toBe(false);
    expect(Object.hasOwn(noDates, "assignee")).toBe(false);
    expect(Object.hasOwn(mapArcProjectCard({ ...project, targetDate: undefined } as unknown as typeof project), "targetAt")).toBe(false);
    expect(mapArcProjectCard(project, { totalTasks: 3, doneTasks: 2 }).progress)
        .toEqual({ state: "ready", value: { totalTasks: 3, doneTasks: 2 } });
    expect(mapArcSession({ sessionId: "abcdefgh-rest", firstAt: timestamp, lastAt: timestamp, title: " Crow " }))
        .toEqual({ id: "abcdefgh-rest", title: " Crow " });
    expect(mapArcSession({ sessionId: "abcdefgh-rest", firstAt: timestamp, lastAt: timestamp, title: null }))
        .toEqual({ id: "abcdefgh-rest", title: "abcdefgh" });
    expect(mapArcSession({ sessionId: "sable-delta-5e6dd43d8a1f4c2e", firstAt: timestamp, lastAt: timestamp, title: null }))
        .toEqual({ id: "sable-delta-5e6dd43d8a1f4c2e", title: "sable-delta-5e6d" });
    expect(() => mapArcTaskRow({ ...summary, createdAt: "invalid" })).toThrow("invalid date");
});

test("@core Arc source batches project progress and preserves missing results", async () => {
    const second = { ...project, key: 5, name: "Charts" };
    const { bridge, calls } = fakeBridge((name) => name === "list_projects"
        ? ok({ items: [project, second], nextCursor: "next" })
        : ok([{ project: 4, total: 3, done: 2 }]));
    const source = createArcSource(bridge);
    const page = await source.loadProjects(request({}, "earlier", 2));
    expect(page.nextCursor).toBe("next");
    expect(page.items.map((item) => item.progress)).toEqual([
        { state: "ready", value: { totalTasks: 3, doneTasks: 2 } },
        { state: "unknown" },
    ]);
    expect(calls).toEqual([
        { name: "list_projects", params: { options: { cursor: "earlier", limit: 2 } } },
        { name: "project_progress", params: { refs: [4, 5] } },
    ]);
    expect(await source.projectProgress([4])).toEqual([{ project: 4, total: 3, done: 2 }]);
    expect(calls[2]).toEqual({ name: "project_progress", params: { refs: [4] } });

    const empty = fakeBridge(() => ok({ items: [], nextCursor: null }));
    expect(await createArcSource(empty.bridge).loadProjects(request({}))).toEqual({ items: [], nextCursor: null });
    expect(empty.calls.map((call) => call.name)).toEqual(["list_projects"]);
});

test("@core Arc source caps and deduplicates project progress batches", async () => {
    const projects = Array.from({ length: 200 }, (_, index) => ({ ...project, key: index + 1 }));
    projects[199] = { ...project, key: 1 };
    const { bridge, calls } = fakeBridge((name) => name === "list_projects"
        ? ok({ items: projects, nextCursor: null })
        : ok([]));
    expect((await createArcSource(bridge).loadProjects(request({}, null, 200))).items).toHaveLength(200);
    const batch = calls[1]?.params as { refs: number[] };
    expect(batch.refs).toHaveLength(199);
    expect(new Set(batch.refs).size).toBe(batch.refs.length);

    const oversized = fakeBridge(() => ok({ items: [...projects, project], nextCursor: null }));
    await expect(createArcSource(oversized.bridge).loadProjects(request({}, null, 200)))
        .rejects.toThrow("project page exceeds the limit");
    expect(oversized.calls).toHaveLength(1);
});

test("@core Arc source drops cancelled project progress and surfaces batch errors", async () => {
    let finish!: (value: unknown) => void;
    let start!: () => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    const pending = fakeBridge((name) => name === "list_projects"
        ? ok({ items: [project], nextCursor: null })
        : new Promise((resolve) => { finish = resolve; start(); }));
    const abort = new AbortController();
    const loading = createArcSource(pending.bridge).loadProjects({ ...request({}), signal: abort.signal });
    await started;
    expect(pending.calls.map((call) => call.name)).toEqual(["list_projects", "project_progress"]);
    abort.abort();
    await expect(loading).rejects.toMatchObject({ name: "AbortError" });
    finish(ok([{ project: 4, total: 1, done: 1 }]));
    await Promise.resolve();

    const failed = fakeBridge((name) => name === "list_projects"
        ? ok({ items: [project], nextCursor: null })
        : { ok: false, code: "unavailable", message: "Arc is unavailable." });
    await expect(createArcSource(failed.bridge).loadProjects(request({})))
        .rejects.toMatchObject({ code: "unavailable", message: "Arc is unavailable." });
});

test("@core Arc source forwards grouped counts and pagination unchanged", async () => {
    const page = { groups: [{ key: 4, count: 3, label: "Vera" }], nextCursor: "next" };
    const { bridge, calls } = fakeBridge(() => ok(page));
    const source = createArcSource(bridge);
    const result = await source.countTasks(request({ groupBy: "project" as const, options: { q: "chart" } }, "earlier", 2));
    expect(result).toEqual(page);
    await source.countTodos(request({ groupBy: "status" as const, options: { status: "ready" as const } }));
    expect(calls).toEqual([
        { name: "count_tasks", params: { options: { q: "chart", cursor: "earlier", limit: 2 }, groupBy: "project" } },
        { name: "count_todos", params: { options: { status: "ready", cursor: null, limit: 2 }, groupBy: "status" } },
    ]);

    let finish!: (value: unknown) => void;
    const pending = fakeBridge(() => new Promise((resolve) => { finish = resolve; }));
    const abort = new AbortController();
    const loading = createArcSource(pending.bridge).countTasks({
        ...request({ groupBy: "project", options: {} }), signal: abort.signal,
    });
    abort.abort();
    await expect(loading).rejects.toMatchObject({ name: "AbortError" });
    finish(ok(page));
    await Promise.resolve();
    expect(pending.calls).toHaveLength(1);
});

test("@core Arc detail source forwards arc-core parameters and maps session titles", async () => {
    const sessions = [{ sessionId: "12345678-abcd", firstAt: timestamp, lastAt: timestamp, title: null }];
    const comment: ArcComment = {
        id: 1, taskId: task.id, kind: "comment", commentKind: "finding", body: "Check the chart",
        createdAt: timestamp, author: { kind: "user", sessionId: null },
    };
    const { bridge, calls } = fakeBridge((name) => {
        if (name === "list_task_sessions") return ok({ items: sessions, nextCursor: "more" });
        if (name.startsWith("list_")) return ok({ items: [], nextCursor: null });
        if (name === "get_body_version") return ok(null);
        if (name === "add_comment") return ok(comment);
        if (name === "add_dependency" || name === "remove_dependency") return ok(null);
        return ok(task);
    });
    const source = createArcSource(bridge);
    await source.getTask("mbp-12");
    await source.updateTask("mbp-12", { body: "Revised" }, { baseVersion: 2 });
    await source.transitionTask("mbp-12", "block", { reason: "Weather" });
    await source.addDependency("mbp-12", "mbp-10");
    await source.removeDependency("mbp-12", "mbp-10");
    await source.listDependencies("mbp-12", { cursor: "next", limit: 2 });
    await source.listDependents("mbp-12", { limit: 2 });
    await source.listComments("mbp-12", { commentKind: "finding" });
    expect(await source.addComment("mbp-12", { body: "Check the chart", commentKind: "finding" })).toEqual(comment);
    await source.listBodyVersions("mbp-12", { limit: 2 });
    await source.getBodyVersion("mbp-12", 2);
    await source.listEvents({ task: "mbp-12", limit: 2 });
    expect(await source.listTaskSessions("mbp-12", { limit: 2 })).toEqual({
        items: [{ id: "12345678-abcd", title: "12345678" }], nextCursor: "more",
    });
    expect(calls).toContainEqual({ name: "update_task", params: { ref: "mbp-12", patch: { body: "Revised" }, options: { baseVersion: 2 } } });
    expect(calls).toContainEqual({ name: "transition_task", params: { ref: "mbp-12", transition: "block", reason: "Weather" } });
    expect(calls).toContainEqual({ name: "add_dependency", params: { ref: "mbp-12", dependency: "mbp-10" } });
    expect(calls).toContainEqual({ name: "remove_dependency", params: { ref: "mbp-12", dependency: "mbp-10" } });
    expect(calls).toContainEqual({ name: "add_comment", params: { ref: "mbp-12", input: { body: "Check the chart", commentKind: "finding" } } });
    expect(calls).toContainEqual({ name: "list_events", params: { options: { task: "mbp-12", limit: 2 } } });
});

test("@core Arc source uses saved filter delete and writes without retry", async () => {
    const saved = { ...savedInput, id: 7, createdAt: timestamp, updatedAt: timestamp };
    const { bridge, calls } = fakeBridge((name) => {
        if (name === "list_saved_filters") return ok({ items: [saved], nextCursor: null });
        if (name === "delete_saved_filter") return ok(null);
        return ok(saved);
    });
    const source = createArcSource(bridge);
    expect(await source.createSavedFilter(savedInput)).toEqual(saved);
    await source.getSavedFilter(7);
    await source.updateSavedFilter(7, savedInput);
    await source.listSavedFilters({ cursor: "old", limit: 2 });
    await source.deleteSavedFilter(7);
    expect(calls).toEqual([
        { name: "create_saved_filter", params: { input: savedInput } },
        { name: "get_saved_filter", params: { id: 7 } },
        { name: "update_saved_filter", params: { id: 7, input: savedInput } },
        { name: "list_saved_filters", params: { options: { cursor: "old", limit: 2 } } },
        { name: "delete_saved_filter", params: { id: 7 } },
    ]);
});

test("@core Arc source keeps failure codes and treats a lost write reply as unknown", async () => {
    for (const code of ["unavailable", "not_found", "conflict", "too_large", "result_too_large"] as const) {
        const { bridge, calls } = fakeBridge(() => ({ ok: false, code, message: `Failure: ${code}` }));
        const source = createArcSource(bridge);
        try {
            await source.getTask("missing");
            throw new Error("request unexpectedly succeeded");
        } catch (error) {
            expect(error).toBeInstanceOf(ArcSourceError);
            expect((error as ArcSourceError).code).toBe(code);
            expect((error as ArcSourceError).message).toBe(`Failure: ${code}`);
        }
        expect(calls).toHaveLength(1);
    }
    const { bridge, calls } = fakeBridge(() => ({ ok: false, code: "transport", message: "Connection lost." }));
    const source = createArcSource(bridge);
    try {
        await source.updateTask("mbp-12", { body: "Maybe saved" }, { baseVersion: 2 });
        throw new Error("write unexpectedly succeeded");
    } catch (error) {
        expect(error).toBeInstanceOf(ArcSourceError);
        expect((error as ArcSourceError).code).toBe("transport");
        expect((error as ArcSourceError).outcomeUnknown).toBe(true);
        expect((error as ArcSourceError).message).toContain("outcome of this write is unknown");
    }
    expect(calls).toHaveLength(1);
    const disconnected = fakeBridge(() => { throw new Error("connection closed"); });
    await expect(createArcSource(disconnected.bridge).createTask({ title: "Maybe saved" }))
        .rejects.toMatchObject({ code: "transport", outcomeUnknown: true });
    expect(disconnected.calls).toHaveLength(1);
    for (const message of ["Arc request failed", "Arc request failed.", ""]) {
        const genericFailure = fakeBridge(() => ({ ok: false, code: "transport", message }));
        await expect(createArcSource(genericFailure.bridge).updateTask("mbp-12", { title: "Maybe" }, {}))
            .rejects.toMatchObject({
                outcomeUnknown: true,
                message: "The outcome of this write is unknown. Check the task, then try again if the change is missing.",
            });
    }
    const informativeFailure = fakeBridge(() => ({ ok: false, code: "transport", message: "Connection lost" }));
    await expect(createArcSource(informativeFailure.bridge).updateTask("mbp-12", { title: "Maybe" }, {}))
        .rejects.toMatchObject({
            outcomeUnknown: true,
            message: "Connection lost. The outcome of this write is unknown. Check the task, then try again if the change is missing.",
        });
    const oversized = fakeBridge(() => ({ ok: false, code: "result_too_large", message: "Response too large" }));
    await expect(createArcSource(oversized.bridge).createTodo({ title: "Maybe" }))
        .rejects.toMatchObject({ outcomeUnknown: true, message: expect.stringContaining("Check the todo") });
});

test("@core Arc queue operations forward filters and surface unknown writes", async () => {
    const { bridge, calls } = fakeBridge((name) => name === "list_queue"
        ? ok({ items: [summary], nextCursor: "next" }) : name === "is_queued" ? ok(true) : ok(null));
    const source = createArcSource(bridge);
    const page = await source.loadQueue(request({ project: 4 }, "old", 2));
    expect(page.items[0]?.id).toBe(task.id);
    expect(page.nextCursor).toBe("next");
    expect(await source.isQueued(task.id)).toBe(true);
    await source.enqueueTask(task.id);
    await source.moveQueuedTask(task.id, "up", 4);
    await source.moveQueuedTaskTo(task.id, "mbp-2", "before", 4);
    await source.dequeueTask(task.id);
    expect(calls).toEqual([
        { name: "list_queue", params: { options: { project: 4, cursor: "old", limit: 2 } } },
        { name: "is_queued", params: { ref: task.id } },
        { name: "enqueue_task", params: { ref: task.id } },
        { name: "move_queue_task", params: { ref: task.id, direction: "up", project: 4 } },
        { name: "move_queue_task_to", params: { ref: task.id, target: "mbp-2", placement: "before", project: 4 } },
        { name: "dequeue_task", params: { ref: task.id } },
    ]);
    const failed = fakeBridge(() => ({ ok: false, code: "transport", message: "Connection lost." }));
    await expect(createArcSource(failed.bridge).moveQueuedTask(task.id, "up"))
        .rejects.toMatchObject({ outcomeUnknown: true, message: expect.stringContaining("Check the queue") });
    expect(failed.calls).toHaveLength(1);
});

test("@core Arc source cancels before and during a page request", async () => {
    let resolve!: (value: unknown) => void;
    const { bridge, calls } = fakeBridge(() => new Promise((done) => { resolve = done; }));
    const source = createArcSource(bridge);
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(source.loadTasks({ ...request({}), signal: cancelled.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toHaveLength(0);
    const inflight = new AbortController();
    const pending = source.loadTasks({ ...request({}), signal: inflight.signal });
    expect(calls).toHaveLength(1);
    inflight.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    resolve(ok({ items: [summary], nextCursor: null }));
    await Promise.resolve();
    expect(calls).toHaveLength(1);
});

test("@core desktop paging preserves global title order and grouped counts on a host without those queries", async () => {
    const items = ["Zulu", "Delta", "Echo", "Alpha", "Charlie", "Bravo"].map((title, index) => ({
        ...summary, title, number: index + 1, priority: index === 2 ? 3 : 1,
        assignee: index % 2 === 0 ? "north" : "south",
    }));
    const { bridge } = fakeBridge((name, params) => {
        const { options } = params as { options: { cursor?: string; order?: string } };
        if (name === "count_tasks" || options.order !== "oldest") {
            return { ok: false, code: "invalid_request", message: "Invalid request" };
        }
        const start = Number(options.cursor ?? 0);
        return ok({ items: items.slice(start, start + 3), nextCursor: start === 0 ? "3" : null });
    });
    const source = createArcSource(bridge);
    const query = { priority: 1, order: "title" as const };
    const first = await source.loadTasks(request(query));
    const second = await source.loadTasks(request(query, first.nextCursor));
    const last = await source.loadTasks(request(query, second.nextCursor));
    expect([...first.items, ...second.items, ...last.items].map(row => row.title)).toEqual(["Alpha", "Bravo", "Charlie", "Delta", "Zulu"]);
    expect(last.nextCursor).toBeNull();
    const grouped = { groupBy: "assignee" as const, options: query };
    const north = await source.countTasks(request(grouped, null, 1));
    const south = await source.countTasks(request(grouped, north.nextCursor, 1));
    expect([...north.groups, ...south.groups]).toEqual([{ key: "north", count: 2 }, { key: "south", count: 3 }]);
    expect(south.nextCursor).toBeNull();
});

test("@core desktop leaves exact priority and place to the host's list and count queries", async () => {
    const { bridge, calls } = fakeBridge((name) => name === "count_tasks"
        ? ok({ groups: [{ key: "ready", count: 1 }], nextCursor: null })
        : ok({ items: [{ ...summary, priority: 2 }], nextCursor: "more" }));
    const source = createArcSource(bridge);
    const query = { priority: 2, place: "ship" };
    expect((await source.loadTasks(request(query))).nextCursor).toBe("more");
    await source.countTasks(request({ groupBy: "status" as const, options: query }));
    expect(calls.map(call => [call.name, (call.params as { options: object }).options])).toEqual([
        ["list_tasks", expect.objectContaining(query)], ["count_tasks", expect.objectContaining(query)],
    ]);
    calls.length = 0;
    await source.loadTasks(request({ priority: undefined, place: undefined }));
    expect(Object.keys((calls[0]!.params as { options: object }).options)).not.toContainEqual(expect.stringMatching(/^(priority|place)$/));
});

test("@core desktop filters priority and place itself for a host that rejects them", async () => {
    const items = [1, 2, 2, 3, 2].map((priority, index) => ({ ...summary, priority, number: index + 1 }));
    const { bridge } = fakeBridge((_name, params) => {
        const { options } = params as { options: { priority?: number; place?: string } };
        if (options.priority !== undefined || options.place !== undefined) {
            return { ok: false, code: "invalid_request", message: "Invalid request" };
        }
        return ok({ items, nextCursor: null });
    });
    const source = createArcSource(bridge);
    const query = { priority: 2, place: summary.place, order: "oldest" as const };
    const first = await source.loadTasks(request(query, null, 2));
    const second = await source.loadTasks(request(query, first.nextCursor, 2));
    expect([...first.items, ...second.items]).toHaveLength(3);
    expect(second.nextCursor).toBeNull();
    const counted = await source.countTasks(request({ groupBy: "status" as const, options: query }));
    expect(counted.groups).toEqual([{ key: summary.status, count: 3 }]);
});

test("@core saved search compatibility checks all name pages before issuing a plain create", async () => {
    const { bridge, calls } = fakeBridge((name, params) => {
        if (name === "create_saved_filter") return { ok: false, code: "invalid_request", message: "Invalid request" };
        const { options } = params as { options: { cursor: string | null } };
        return ok(options.cursor ? { items: [{ ...savedInput, name: savedInput.name.toUpperCase() }], nextCursor: null } :
            { items: [], nextCursor: "next" });
    });
    await expect(createArcSource(bridge).createSavedFilter(savedInput, true)).rejects.toMatchObject({ code: "conflict" });
    expect(calls.map(call => call.name)).toEqual(["create_saved_filter", "list_saved_filters", "list_saved_filters"]);
});
