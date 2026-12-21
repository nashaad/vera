import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ArcEvent, Author, BodyVersion, Comment, ImportResult, ProjectProgress, SavedFilter, Task, TaskGroupPage, TaskSession } from "../../packages/arc/src/types.ts";
import type { HostArcTaskSession } from "../../src/host/arc-result-types.ts";
import { ArcHostError, ArcProtocolError, ArcTransportError, createArcHostClient, requestArcOperation } from "../../src/host/arc-client.ts";
import { socketTest } from "../support/socket-probe.ts";
import { runArcCli } from "../../clients/cli/arc.ts";

interface Request {
    type: string;
    request_id?: string;
}

type Respond = (request: Request, socket: Socket) => unknown;

async function withHost(
    capabilities: string[],
    respond: Respond,
    run: (socketPath: string, requests: Request[]) => Promise<void>,
    identity: Record<string, unknown> = {},
    onIdentity: () => void = () => {},
): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), "arc-client-"));
    const path = join(root, "host.sock");
    const requests: Request[] = [];
    const server = createServer((socket) => {
        let buffer = "";
        socket.setEncoding("utf8");
        socket.on("data", (chunk: string) => {
            buffer += chunk;
            const newline = buffer.indexOf("\n");
            if (newline < 0) return;
            const request = JSON.parse(buffer.slice(0, newline)) as Request;
            if (request.type === "host_identity") {
                onIdentity();
                socket.end(`${JSON.stringify({ type: "host_identity", pid: 1, started_at: "2026-01-01T00:00:00.000Z", capabilities, ...identity })}\n`);
                return;
            }
            requests.push(request);
            const response = respond(request, socket);
            if (response !== undefined) socket.end(`${JSON.stringify(response)}\n`);
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(path, resolve);
    });
    try {
        await run(path, requests);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(root, { recursive: true, force: true });
    }
}

const task: Task = {
    id: "crow/mbp/1", shortId: "mbp-1", place: "mbp", number: 1, kind: "task", title: "Crow",
    body: "body", bodyVersion: 1, status: "review", priority: 2, topic: "", project: null, projectName: null, epic: null, epicName: null,
    parent: null, assignee: null, dueAt: null, createdAt: "2026-01-01", updatedAt: "2026-01-01",
    createdSession: null, archivedAt: null,
};
const project = {
    key: 1, place: "mbp", name: "Crow", brief: "", status: "in_progress", targetDate: null,
    createdAt: "2026-01-01", updatedAt: "2026-01-01", archivedAt: null,
};

socketTest("@core arc client discovers support before sending requests", async () => {
    await withHost([], () => { throw new Error("unexpected arc request"); }, async (path, requests) => {
        const client = createArcHostClient(path);
        expect(await client.status()).toEqual({ state: "unavailable", reason: "This Vera host does not support arc." });
        await expect(client.listTasks()).rejects.toMatchObject({ name: "ArcHostError", code: "unavailable" });
        expect(requests).toEqual([]);
    });
});

socketTest("@core arc client reuses supplied capabilities for every operation", async () => {
    let identities = 0;
    await withHost(["arc.v1"], (request) => ({
        type: "arc_result", operation: request.type, request_id: request.request_id,
        result: request.type === "arc_status" ? { state: "ready", account: "crow", place: "mbp" } : { items: [], nextCursor: null },
    }), async (path, requests) => {
        const client = createArcHostClient(path, { initialCapabilities: ["arc.v1"] });
        expect(await client.status()).toEqual({ state: "ready", account: "crow", place: "mbp" });
        expect(await client.listTasks()).toEqual({ items: [], nextCursor: null });
        expect(requests.map((request) => request.type)).toEqual(["arc_status", "arc_list_tasks"]);
        expect(identities).toBe(0);
    }, {}, () => { identities++; });
});

socketTest("@core arc client treats supplied absent capabilities as unsupported without probing", async () => {
    let identities = 0;
    await withHost(["arc.v1"], () => { throw new Error("unexpected arc request"); }, async (path, requests) => {
        const client = createArcHostClient(path, { initialCapabilities: null });
        expect(await client.status()).toEqual({ state: "unavailable", reason: "This Vera host does not support arc." });
        await expect(client.listTasks()).rejects.toEqual(new ArcHostError("unavailable", "This Vera host does not support arc."));
        expect(requests).toEqual([]);
        expect(identities).toBe(0);
    }, {}, () => { identities++; });
});

socketTest("@core arc client reports a missing post-identity socket without retrying", async () => {
    const root = mkdtempSync(join(tmpdir(), "arc-client-"));
    try {
        const client = createArcHostClient(join(root, "missing.sock"), { initialCapabilities: ["arc.v1"] });
        await expect(client.status()).rejects.toMatchObject({ name: "ArcTransportError", message: "The host connection was lost or returned an invalid response." });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

socketTest("@core arc client reports an unsupported replacement response without retrying", async () => {
    let identities = 0;
    await withHost(["arc.v1"], () => ({ type: "error", message: "Unknown command" }), async (path, requests) => {
        const client = createArcHostClient(path, { initialCapabilities: ["arc.v1"] });
        await expect(client.status()).rejects.toEqual(new ArcProtocolError("Invalid arc response identity"));
        expect(requests.map((request) => request.type)).toEqual(["arc_status"]);
        expect(identities).toBe(0);
    }, {}, () => { identities++; });
});

socketTest("@core arc client rejects invalid identities and ignores malformed capabilities", async () => {
    for (const identity of [{ pid: 0 }, { started_at: "bad" }, { worker_generation: 0 }]) {
        await withHost(["arc.v1"], () => { throw new Error("unexpected arc request"); }, async (path) => {
            await expect(createArcHostClient(path).status()).rejects.toBeInstanceOf(ArcTransportError);
        }, identity);
    }
    await withHost(["arc.v1", "arc.v1"], () => { throw new Error("unexpected arc request"); }, async (path) => {
        expect(await createArcHostClient(path).status()).toEqual({ state: "unavailable", reason: "This Vera host does not support arc." });
    });
});

socketTest("@core arc client validates results, shared errors and request correlation", async () => {
    await withHost(["arc.v1"], (request) => {
        if (request.type === "arc_create_todo") {
            return { type: "arc_failed", operation: request.type, request_id: request.request_id, code: "conflict", message: "Conflict" };
        }
        const { body: _body, ...summary } = task;
        const results: Record<string, unknown> = {
            arc_status: { state: "ready", account: "crow", place: "mbp" },
            arc_list_tasks: { items: [summary], nextCursor: null },
            arc_list_ready: { items: [summary], nextCursor: null },
            arc_list_task_details: { items: [{ ...task, statusChangedAt: task.updatedAt, queuePosition: null, waitsOn: [{ id: "mbp-2", status: "done", archived: false }] }], nextCursor: null },
            arc_get_task: task,
            arc_get_project: project,
        };
        return { type: "arc_result", operation: request.type, request_id: request.request_id, result: results[request.type] };
    }, async (path, requests) => {
        const client = createArcHostClient(path);
        expect(await client.status()).toEqual({ state: "ready", account: "crow", place: "mbp" });
        expect((await client.listTasks()).items[0]).not.toHaveProperty("body");
        expect((await client.listReady({ limit: 1 })).items[0]).not.toHaveProperty("body");
        const details = await client.listTaskDetails({ state: "open", limit: 1 });
        expect(details.items[0]).toMatchObject({ body: task.body, queuePosition: null, waitsOn: [{ id: "mbp-2", status: "done", archived: false }] });
        expect((await client.getTask("mbp-1"))?.status).toBe("review");
        expect((await client.getProject("Crow"))?.status).toBe("in_progress");
        await expect(client.createTodo({ title: "Crow" })).rejects.toEqual(new ArcHostError("conflict", "Conflict"));
        expect(new Set(requests.map((request) => request.request_id)).size).toBe(requests.length);
    });
});

socketTest("arc client validates local status", async () => {
    for (const result of [
        { state: "ready", account: "crow", place: "mbp" },
        { state: "unavailable", reason: "store offline" },
    ] as const) {
        await withHost(["arc.v1"], (request) => ({ type: "arc_result", request_id: request.request_id, operation: request.type, result }), async (path) => {
            expect(await createArcHostClient(path).status()).toEqual(result);
        });
    }
});

socketTest("arc client validates and reports store recreation metadata", async () => {
    let metadata: unknown = true;
    let calls = 0;
    let status: Record<string, unknown> = { state: "ready", account: "crow", place: "mbp", recreatedAt: "2026-01-01T00:00:00.000Z", recreatedThisRun: true };
    await withHost(["arc.v1"], (request) => ({ type: "arc_result", request_id: request.request_id, operation: request.type, result: status, ...(metadata === undefined ? {} : { storeRecreated: metadata }) }), async (path) => {
        const client = createArcHostClient(path, { onStoreRecreated: () => { calls++; } });
        expect(await client.status()).toMatchObject(status);
        expect(calls).toBe(1);
        metadata = undefined;
        status = { ...status, recreatedThisRun: false };
        expect(await client.status()).toMatchObject(status);
        expect(calls).toBe(1);
        metadata = false;
        await expect(client.status()).rejects.toBeInstanceOf(ArcProtocolError);
        metadata = undefined;
        status = { ...status, recreatedAt: "not a date" };
        await expect(client.status()).rejects.toBeInstanceOf(ArcProtocolError);
        status = { ...status, recreatedAt: null, recreatedThisRun: "yes" };
        await expect(client.status()).rejects.toBeInstanceOf(ArcProtocolError);
    });
});

socketTest("arc client forwards epic unarchive and validates its reply", async () => {
    const epic = { key: 1, place: "mbp", project: 2, projectName: "Crow", name: "Voyage", brief: "", status: "planned" as const,
        targetDate: null, createdAt: "now", updatedAt: "now", archivedAt: null };
    await withHost(["arc.v1"], (request) => ({
        type: "arc_result", request_id: request.request_id, operation: request.type, result: epic,
    }), async (path, requests) => {
        expect(await createArcHostClient(path).unarchiveEpic(1)).toEqual(epic);
        expect(requests).toMatchObject([{ type: "arc_unarchive_epic", ref: 1 }]);
    });
});

socketTest("arc CLI warns once for multiple flagged response envelopes", async () => {
    const version = { version: 2, createdAt: "now", author: null, body: "old" };
    await withHost(["arc.v1"], (request) => ({
        type: "arc_result", request_id: request.request_id, operation: request.type,
        result: request.type === "arc_get_body_version" ? version : task, storeRecreated: true,
    }), async (path, requests) => {
        let out = "";
        let err = "";
        const code = await runArcCli(["task", "history", "restore", "mbp-1", "2", "--json"],
            async (onStoreRecreated) => createArcHostClient(path, { onStoreRecreated }),
            { write: (text) => { out += text; } }, { write: (text) => { err += text; } });
        expect(code).toBe(0);
        expect(requests.length).toBeGreaterThan(1);
        expect(JSON.parse(out)).toEqual(task);
        expect(err).toBe("vera arc: The Arc store was missing and a new empty store was created.\n");
    });
});

socketTest("@core arc client validates every import count", async () => {
    const count = { imported: 0, skipped: 0, skippedByReason: {} };
    const counts = { tasks: count, todos: count, projects: count, dependencies: count, comments: count,
        bodyVersions: count, bodyHistoryTasks: count, savedFilters: count, events: count };
    for (const result of [
        { ...counts, events: undefined },
        { ...counts, dependencies: { imported: 0, skipped: 0 } },
        { ...counts, comments: { imported: 0, skipped: 0, skippedByReason: { invalid: -1 } } },
    ]) {
        await withHost(["arc.v1"], (request) => ({ type: "arc_result", request_id: request.request_id, operation: request.type, result }), async (path) => {
            await expect(createArcHostClient(path).importArc("/source.db")).rejects.toBeInstanceOf(ArcProtocolError);
        });
    }
});

socketTest("@core arc client decodes expanded operation results", async () => {
    const author: Author = { kind: "session", sessionId: "crow-session" };
    const comment: Comment = { id: 1, taskId: task.id, kind: "comment", commentKind: "finding", body: "Ahoy", createdAt: "now", author };
    const version: BodyVersion = { version: 1, createdAt: "now", author, body: "Ahoy" };
    const event: ArcEvent = { seq: 1, kind: "edit", taskId: task.id, topic: "", payload: { taskId: task.id, title: "Crow" }, createdAt: "now", author };
    const filter: SavedFilter = { id: 1, name: "Crow", filter: { nested: [true, null, 1] }, view: { layout: "list", groupBy: null, order: "newest", properties: ["title"] }, createdAt: "now", updatedAt: "now" };
    const session: HostArcTaskSession = { sessionId: "s", firstAt: "now", lastAt: "now", title: "Crow" };
    const taskGroups: TaskGroupPage = { groups: [{ key: 1, label: "Crow", count: 2 }], nextCursor: null };
    const todoGroups: TaskGroupPage = { groups: [{ key: "ready", count: 1 }], nextCursor: null };
    const progress: ProjectProgress[] = [{ project: 1, total: 2, done: 1 }];
    const { body: _body, ...summary } = task;
    const page = <T>(item: T) => ({ items: [item], nextCursor: null });
    const results: Record<string, unknown> = {
        arc_list_comments: page(comment), arc_add_comment: comment, arc_list_body_versions: page(version),
        arc_get_body_version: version, arc_list_events: page(event), arc_list_saved_filters: page(filter),
        arc_get_saved_filter: filter, arc_create_saved_filter: filter, arc_update_saved_filter: filter,
        arc_list_task_sessions: page(session),
        arc_list_dependencies: page(summary), arc_list_dependents: page(summary),
        arc_count_tasks: taskGroups, arc_count_todos: todoGroups, arc_count_projects: todoGroups,
        arc_project_progress: progress, arc_transition_task: task,
        arc_add_dependency: null, arc_remove_dependency: null, arc_delete_saved_filter: null,
    };
    await withHost(["arc.v1"], (request) => ({ type: "arc_result", request_id: request.request_id, operation: request.type, result: results[request.type] }), async (path) => {
        expect(await requestArcOperation(path, "list_comments", { ref: "mbp-1" })).toEqual(page(comment));
        expect(await requestArcOperation(path, "add_comment", { ref: "mbp-1", input: { body: "Ahoy" } })).toEqual(comment);
        expect(await requestArcOperation(path, "list_body_versions", { ref: "mbp-1" })).toEqual(page(version));
        expect(await requestArcOperation(path, "get_body_version", { ref: "mbp-1", version: 1 })).toEqual(version);
        expect(await requestArcOperation(path, "list_events", {})).toEqual(page(event));
        expect(await requestArcOperation(path, "list_saved_filters", {})).toEqual(page(filter));
        expect(await requestArcOperation(path, "get_saved_filter", { id: 1 })).toEqual(filter);
        expect(await requestArcOperation(path, "list_task_sessions", { ref: "mbp-1" })).toEqual(page(session));
        expect(await requestArcOperation(path, "list_dependencies", { ref: "mbp-1" })).toEqual(page(summary));
        expect(await requestArcOperation(path, "list_dependents", { ref: "mbp-1" })).toEqual(page(summary));
        expect(await requestArcOperation(path, "count_tasks", { options: {}, groupBy: "project" })).toEqual(taskGroups);
        expect(await requestArcOperation(path, "count_todos", { options: {}, groupBy: "status" })).toEqual(todoGroups);
        expect(await requestArcOperation(path, "project_progress", { refs: [1] })).toEqual(progress);
        expect(await requestArcOperation(path, "transition_task", { ref: "mbp-1", transition: "done" })).toEqual(task);
        expect(await requestArcOperation(path, "add_dependency", { ref: "mbp-1", dependency: "mbp-2" })).toBeNull();
        expect(await requestArcOperation(path, "remove_dependency", { ref: "mbp-1", dependency: "mbp-2" })).toBeNull();
        expect(await requestArcOperation(path, "delete_saved_filter", { id: 1 })).toBeNull();
        const client = createArcHostClient(path);
        expect(await client.listEvents({ afterSequence: 0 })).toEqual(page(event));
        expect(await client.listTaskSessions("mbp-1")).toEqual(page(session));
        expect(await client.listDependencies("mbp-1")).toEqual(page(summary));
        expect(await client.listDependents("mbp-1")).toEqual(page(summary));
        expect(await client.listComments("mbp-1")).toEqual(page(comment));
        expect(await client.addComment("mbp-1", { body: "Ahoy" })).toEqual(comment);
        expect(await client.listBodyVersions("mbp-1")).toEqual(page(version));
        expect(await client.getBodyVersion("mbp-1", 1)).toEqual(version);
        expect(await client.transitionTask("mbp-1", "done", "Ahoy")).toEqual(task);
        await client.addDependency("mbp-1", "mbp-2");
        await client.removeDependency("mbp-1", "mbp-2");
        expect(await client.countTasks({}, "project")).toEqual(taskGroups);
        expect(await client.countTodos({}, "status")).toEqual(todoGroups);
        expect(await client.countProjects({ includeArchived: true }, "status")).toEqual(todoGroups);
        expect(await client.projectProgress([1])).toEqual(progress);
        expect(await client.listSavedFilters()).toEqual(page(filter));
        expect(await client.getSavedFilter(1)).toEqual(filter);
        await client.deleteSavedFilter(1);
        const input = { name: filter.name, filter: filter.filter, view: { ...filter.view, layout: "list" as const } };
        expect(await client.createSavedFilter(input)).toEqual(filter);
        expect(await client.updateSavedFilter(1, input)).toEqual(filter);
        expect(await requestArcOperation(path, "create_saved_filter", { input })).toEqual(filter);
        expect(await requestArcOperation(path, "update_saved_filter", { id: 1, input })).toEqual(filter);
        results.arc_get_body_version = null;
        results.arc_get_saved_filter = null;
        expect(await requestArcOperation(path, "get_body_version", { ref: "mbp-1", version: 2 })).toBeNull();
        expect(await requestArcOperation(path, "get_saved_filter", { id: 2 })).toBeNull();
    });
});

socketTest("@core arc client validates every session title", async () => {
    const session: HostArcTaskSession = { sessionId: "s", firstAt: "now", lastAt: "now", title: "Crow" };
    let items: unknown[] = [session, { ...session, sessionId: "other", title: null }];
    await withHost(["arc.v1"], (request) => ({
        type: "arc_result", request_id: request.request_id, operation: request.type, result: { items, nextCursor: null },
    }), async (path) => {
        const result = await requestArcOperation(path, "list_task_sessions", { ref: "mbp-1" });
        const title: string | null = result.items[0]!.title;
        expect(title).toBe("Crow");
        expect(result.items[1]?.title).toBeNull();
        items = [session, { sessionId: "other", firstAt: "now", lastAt: "now" }];
        await expect(requestArcOperation(path, "list_task_sessions", { ref: "mbp-1" })).rejects.toBeInstanceOf(ArcProtocolError);
        items = [session, { ...session, title: 42 }];
        await expect(requestArcOperation(path, "list_task_sessions", { ref: "mbp-1" })).rejects.toBeInstanceOf(ArcProtocolError);
        items = [session];
        expect(await requestArcOperation(path, "list_task_sessions", { ref: "mbp-1" })).toEqual({ items: [session], nextCursor: null });
    });
});

socketTest("@core arc client rejects malformed expanded results", async () => {
    const results: Record<string, unknown> = {
        arc_get_task: { ...task, projectName: 4 },
        arc_list_comments: { items: [{ id: 1, taskId: task.id, kind: "comment", commentKind: "", body: "x", createdAt: "now", author: { kind: "session" } }], nextCursor: null },
        arc_get_body_version: { version: 1, createdAt: "now", author: null },
        arc_list_events: { items: [{ seq: 1, kind: "edit", taskId: task.id, topic: "", payload: {}, createdAt: "now", author: { kind: "user", sessionId: null } }], nextCursor: null },
        arc_get_saved_filter: { id: 1, name: "x", filter: {}, view: { layout: "board", groupBy: null, order: "x", properties: [1] }, createdAt: "now", updatedAt: "now" },
        arc_count_tasks: { groups: [{ key: 1, count: "2" }], nextCursor: null },
        arc_count_projects: { groups: [{ key: "planned", count: -1 }], nextCursor: null },
        arc_project_progress: [{ project: 1, total: 2, done: null }],
        arc_add_dependency: {},
    };
    await withHost(["arc.v1"], (request) => ({ type: "arc_result", request_id: request.request_id, operation: request.type, result: results[request.type] }), async (path) => {
        await expect(requestArcOperation(path, "get_task", { ref: "mbp-1" })).rejects.toBeInstanceOf(ArcProtocolError);
        await expect(requestArcOperation(path, "list_comments", { ref: "mbp-1" })).rejects.toBeInstanceOf(ArcProtocolError);
        await expect(requestArcOperation(path, "get_body_version", { ref: "mbp-1", version: 1 })).rejects.toBeInstanceOf(ArcProtocolError);
        await expect(requestArcOperation(path, "list_events", {})).rejects.toBeInstanceOf(ArcProtocolError);
        await expect(requestArcOperation(path, "get_saved_filter", { id: 1 })).rejects.toBeInstanceOf(ArcProtocolError);
        await expect(requestArcOperation(path, "count_tasks", { options: {}, groupBy: "project" })).rejects.toBeInstanceOf(ArcProtocolError);
        await expect(requestArcOperation(path, "count_projects", { options: {}, groupBy: "status" })).rejects.toBeInstanceOf(ArcProtocolError);
        await expect(requestArcOperation(path, "project_progress", { refs: [1] })).rejects.toBeInstanceOf(ArcProtocolError);
        results.arc_project_progress = [{ project: 1, total: 2, done: 3 }];
        await expect(requestArcOperation(path, "project_progress", { refs: [1] })).rejects.toBeInstanceOf(ArcProtocolError);
        results.arc_project_progress = Array(201).fill({ project: 1, total: 2, done: 1 });
        await expect(requestArcOperation(path, "project_progress", { refs: [1] })).rejects.toBeInstanceOf(ArcProtocolError);
        await expect(requestArcOperation(path, "add_dependency", { ref: "mbp-1", dependency: "mbp-2" })).rejects.toBeInstanceOf(ArcProtocolError);
    });
});

socketTest("@core arc client forwards task update options only when supplied", async () => {
    await withHost(["arc.v1"], (request) => ({ type: "arc_result", request_id: request.request_id, operation: request.type, result: task }), async (path, requests) => {
        const client = createArcHostClient(path);
        await client.updateTask("mbp-1", { body: "Ahoy" });
        await client.updateTask("mbp-1", { body: "Ahoy" }, { baseVersion: 3 });
        expect(requests[0]).not.toHaveProperty("options");
        expect(requests[1]).toMatchObject({ ref: "mbp-1", patch: { body: "Ahoy" }, options: { baseVersion: 3 } });
    });
});

socketTest("@core arc client forwards queue placement and validates its reply", async () => {
    await withHost(["arc.v1"], (request) => ({ type: "arc_result", request_id: request.request_id, operation: request.type, result: null }), async (path, requests) => {
        const client = createArcHostClient(path);
        await client.moveQueuedTaskTo("mbp-2", "mbp-1", "before", 4);
        await client.moveQueuedTaskTo("mbp-2", "mbp-1", "after");
        expect(requests[0]).toMatchObject({ type: "arc_move_queue_task_to", ref: "mbp-2", target: "mbp-1", placement: "before", project: 4 });
        expect(requests[1]).toMatchObject({ type: "arc_move_queue_task_to", ref: "mbp-2", target: "mbp-1", placement: "after" });
        expect(requests[1]).not.toHaveProperty("project");
    });
    await withHost(["arc.v1"], (request) => ({ type: "arc_result", request_id: request.request_id, operation: request.type, result: true }), async (path) => {
        await expect(createArcHostClient(path).moveQueuedTaskTo("mbp-2", "mbp-1", "before")).rejects.toBeInstanceOf(ArcProtocolError);
    });
});

socketTest("@core arc client rejects mismatched and malformed replies", async () => {
    for (const reply of [
        { type: "arc_result", operation: "arc_status", request_id: "wrong", result: { state: "ready", account: "crow", place: "mbp" } },
        { type: "arc_result", operation: "arc_status", result: { state: "ready", account: "INVALID", place: "mbp" } },
        { type: "arc_failed", operation: "arc_status", code: "made_up", message: "bad" },
    ]) {
        await withHost(["arc.v1"], (request) => ({ request_id: request.request_id, ...reply }), async (path) => {
            await expect(createArcHostClient(path).status()).rejects.toBeInstanceOf(ArcProtocolError);
        });
    }
});

const emptyCount = { imported: 0, skipped: 0, skippedByReason: {} };
const emptyImport: ImportResult = {
    projects: emptyCount, tasks: emptyCount, todos: emptyCount, dependencies: emptyCount, comments: emptyCount,
    bodyVersions: emptyCount, bodyHistoryTasks: emptyCount, savedFilters: emptyCount, events: emptyCount,
};

function slowFileReply(result: unknown): Respond {
    return (request, socket) => {
        setTimeout(() => {
            if (socket.destroyed) return;
            socket.end(`${JSON.stringify({ type: "arc_result", request_id: request.request_id, operation: request.type, result })}\n`);
        }, 120);
        return undefined;
    };
}

socketTest("@core arc export and import ignore the response deadline unless an import deadline is given", async () => {
    await withHost(["arc.v1"], (request, socket) => {
        if (request.type === "arc_export") return slowFileReply({ projects: 1, tasks: 0, todos: 0 })(request, socket);
        return slowFileReply(emptyImport)(request, socket);
    }, async (path) => {
        const client = createArcHostClient(path, { responseTimeoutMs: 20 });
        await expect(client.exportArc("/tmp/arc-export.jsonl")).resolves.toEqual({ projects: 1, tasks: 0, todos: 0 });
        await expect(client.importArc("/tmp/arc-export.jsonl")).resolves.toEqual(emptyImport);
        const bounded = createArcHostClient(path, { responseTimeoutMs: 20, importTimeoutMs: 20 });
        await expect(bounded.exportArc("/tmp/arc-export.jsonl")).rejects.toBeInstanceOf(ArcTransportError);
    });
});
