import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callArc } from "../../clients/desktop/src/arc-requests.ts";
import { connectHost } from "../../src/host/connection.ts";
import { createArcHostClient } from "../../src/host/arc-client.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { requestHostIdentity } from "../../src/host/protocol.ts";
import { startHostServer } from "../../src/host/server.ts";

test("@core resident Arc socket correlates operations and exposes capability", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-wire-"));
    const socketPath = join(directory, "host.sock");
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), path =>
        openHostArcStore(path, async () => ({ account: "local", place: "one" })));
    const server = await startHostServer({ socketPath, lockPath: join(directory, "host.lock"), capabilities: ["arc.v1"], arcOwner: owner });
    const call = async (type: string, params: Record<string, unknown>, request_id: string) => {
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type, request_id, ...params });
            return await connection.receive() as Record<string, any>;
        } finally { connection.close(); }
    };
    try {
        expect((await requestHostIdentity(socketPath))?.capabilities).toContain("arc.v1");
        expect(await call("arc_status", { params: {} }, "unexpected-params")).toMatchObject({
            type: "arc_failed", request_id: "unexpected-params", operation: "arc_status", code: "invalid_request",
        });
        expect(await call("arc_create_task", {}, "missing-input")).toMatchObject({
            type: "arc_failed", request_id: "missing-input", operation: "arc_create_task", code: "invalid_request",
        });
        expect(await call("arc_future_operation", {}, "unknown-operation")).toMatchObject({ type: "protocol_error" });
        const invalid = await connectHost({ socketPath });
        try {
            await invalid.send({ type: "arc_status", request_id: "" });
            expect(await invalid.receive()).toMatchObject({ type: "protocol_error" });
        } finally { invalid.close(); }
        expect(await call("arc_status", {}, "status")).toMatchObject({ type: "arc_result", request_id: "status", operation: "arc_status", result: { state: "ready", place: "one" } });
        expect(await call("arc_get_event_tail", {}, "tail-empty")).toMatchObject({ type: "arc_result", result: { sequence: 0 } });
        expect(await call("arc_get_event_tail", { extra: true }, "tail-invalid")).toMatchObject({ type: "arc_failed", code: "invalid_request" });
        expect((await call("arc_set_place", { place: "two" }, "set")).type).toBe("arc_result");
        expect((await call("arc_status", {}, "fresh")).result.place).toBe("two");
        const first = await call("arc_create_task", { input: { title: "one" } }, "first");
        const second = await call("arc_create_task", { input: { title: "two" } }, "second");
        expect(first.type).toBe("arc_result");
        expect(first.result.place).toBe("two");
        expect(first.result.shortId).toStartWith("two-");
        expect(second.result.id).not.toBe(first.result.id);
        expect(await createArcHostClient(socketPath).getEventTail()).toEqual({ sequence: 2 });
        expect(await call("arc_create_task", { input: { title: 3 } }, "bad")).toMatchObject({ type: "arc_failed", request_id: "bad", code: "invalid_request" });
        expect(await call("arc_import", { source_path: "relative.db" }, "import")).toMatchObject({ type: "arc_failed", code: "invalid_request" });

        const client = createArcHostClient(socketPath);
        expect(await client.status()).toEqual({
            state: "ready", account: "local", place: "two", recreatedAt: null, recreatedThisRun: false,
        });
        const project = await client.createProject({ name: "123", brief: "Voyage" });
        expect(await client.getProject("123")).toEqual(project);
        expect((await client.listProjects()).items.some((item) => item.name === "123")).toBe(true);
        expect((await client.updateProject("123", { status: "in_progress" })).status).toBe("in_progress");
        const epic = await client.createEpic({ project: project.key, name: "Launch" });
        expect(await client.getEpic(epic.key)).toEqual(epic);
        expect((await client.listEpics({ project: project.key })).items[0]).toMatchObject({ key: epic.key, projectName: "123" });
        const task = await client.createTask({ title: "Chart a route", project: "123", epic: epic.key, body: "Tides" });
        expect(await client.getTask(task.shortId)).toEqual(task);
        expect(task).toMatchObject({ epic: epic.key, epicName: "Launch" });
        expect((await client.transitionTask(task.id, "breakdown")).status).toBe("needs_breakdown");
        expect((await client.transitionTask(task.id, "publish")).status).toBe("ready");
        await client.updateTask(task.id, { status: "draft" });
        expect((await client.listTasks({ epic: epic.key })).items[0]?.id).toBe(task.id);
        expect(await callArc(socketPath, "epic_progress", { refs: [epic.key] })).toEqual({
            ok: true, result: [{ epic: epic.key, total: 1, done: 0, open: 1, blocked: 0, percentDone: 0 }],
        });
        expect((await client.listTasks({ project: "123" })).items[0]).not.toHaveProperty("body");
        const readyOne = await client.createTask({ title: "Ready one", status: "ready", body: "First body" });
        const readyTwo = await client.createTask({ title: "Ready two", status: "ready", body: "Second body" });
        const readyPage = await client.listReady({ limit: 1 });
        expect(readyPage.items.map((item) => item.id)).toEqual([readyOne.id]);
        expect(readyPage.items[0]).not.toHaveProperty("body");
        expect(readyPage.nextCursor).not.toBeNull();
        expect((await client.listReady({ limit: 1, cursor: readyPage.nextCursor })).items.map((item) => item.id)).toEqual([readyTwo.id]);
        const desktopReady = await callArc(socketPath, "list_ready", { options: { limit: 1 } });
        expect(desktopReady.ok).toBe(true);
        if (desktopReady.ok) expect(desktopReady.result.items[0]?.id).toBe(readyOne.id);
        expect(await callArc(socketPath, "list_ready", { options: { limit: "bad" } })).toMatchObject({ ok: false, code: "invalid_request" });
        const details = await callArc(socketPath, "list_task_details", { options: { state: "open", limit: 1 } });
        expect(details.ok).toBe(true);
        if (details.ok) expect(details.result.items[0]).toHaveProperty("waitsOn");
        expect(await callArc(socketPath, "list_task_details", { options: { state: 5 } })).toMatchObject({ ok: false, code: "invalid_request" });
        expect(await call("arc_list_ready", { options: { limit: "bad" } }, "bad-ready")).toMatchObject({ type: "arc_failed", request_id: "bad-ready", code: "invalid_request" });
        expect((await client.updateTask(task.shortId, { title: "Chart the route" })).title).toBe("Chart the route");
        expect(await client.resolveTaskRef(task.shortId)).toBe(task.id);
        await client.recordSession(task.shortId, "session-1");
        expect(await callArc(socketPath, "list_task_sessions", { ref: task.id })).toMatchObject({
            ok: true, result: { items: [{ sessionId: "session-1" }], nextCursor: null },
        });
        expect(await callArc(socketPath, "add_dependency", { ref: readyOne.id, dependency: readyTwo.id })).toEqual({ ok: true, result: null });
        expect(await callArc(socketPath, "list_dependencies", { ref: readyOne.id })).toMatchObject({
            ok: true, result: { items: [{ id: readyTwo.id }], nextCursor: null },
        });
        expect(await call("arc_add_dependency", { ref: readyOne.id, dependencyRef: readyTwo.id }, "bad-dependency"))
            .toMatchObject({ type: "arc_failed", code: "invalid_request" });
        expect(await callArc(socketPath, "count_tasks", { options: { project: project.key }, groupBy: "project" })).toMatchObject({
            ok: true, result: { groups: [{ key: project.key, count: 1, label: "123" }], nextCursor: null },
        });
        expect(await callArc(socketPath, "project_progress", { refs: [project.key] })).toEqual({
            ok: true, result: [{ project: project.key, total: 1, done: 0 }],
        });
        expect(await callArc(socketPath, "update_task", { ref: task.id, patch: { body: "Sea" }, options: { baseVersion: 1 } }))
            .toMatchObject({ ok: true, result: { body: "Sea", bodyVersion: 2 } });
        expect(await callArc(socketPath, "update_task", { ref: task.id, patch: { body: "Old" }, options: { baseVersion: 1 } }))
            .toMatchObject({ ok: false, code: "conflict" });
        expect(await callArc(socketPath, "update_task", { ref: task.id, patch: { priority: 2 }, options: { expectedPriority: 0 } }))
            .toMatchObject({ ok: true, result: { priority: 2 } });
        expect(await callArc(socketPath, "update_task", { ref: task.id, patch: { priority: 4 }, options: { expectedPriority: 0 } }))
            .toMatchObject({ ok: false, code: "conflict", message: "Priority changed. It is now P2. Read the task again." });
        expect(await callArc(socketPath, "update_task", { ref: task.id, patch: { priority: 4 }, options: { expectedPriority: 9 } }))
            .toMatchObject({ ok: false, code: "invalid_request" });
        expect((await client.getTask(task.id))?.body).toBe("Sea");
        const todo = await client.createTodo({ title: "Pack" });
        expect(await client.getTodo(todo.shortId)).toEqual(todo);
        expect((await client.listTodos()).items.some((item) => item.id === todo.id)).toBe(true);
        expect((await client.updateTodo(todo.shortId, { status: "done" })).status).toBe("done");
        expect((await client.archiveTodo(todo.shortId)).archivedAt).not.toBeNull();
        expect((await client.archiveTask(task.shortId)).archivedAt).not.toBeNull();
        expect((await client.updateEpic(epic.key, { name: "Arrive" })).name).toBe("Arrive");
        expect((await client.archiveEpic(epic.key)).archivedAt).not.toBeNull();
        expect((await client.archiveProject("123")).archivedAt).not.toBeNull();
        expect((await client.unarchiveEpic(epic.key)).archivedAt).toBeNull();
        expect(await callArc(socketPath, "unarchive_epic", { ref: epic.key })).toMatchObject({ ok: true, result: { archivedAt: null } });
        expect(await client.getTask("two-99999")).toBeNull();
        await expect(client.setPlace("three")).rejects.toMatchObject({ code: "conflict" });

        const sourcePath = join(directory, "legacy.db");
        let source = new Database(sourcePath);
        source.exec(readFileSync(new URL("../../packages/arc/test/legacy-schema.sql", import.meta.url), "utf8"));
        source.query("INSERT INTO issues (id, title, created_session) VALUES (?, ?, ?)").run("old-99", "Imported crow", "x".repeat(201));
        source.close();
        await expect(client.importArc(sourcePath)).rejects.toMatchObject({ code: "too_large" });
        expect(await client.resolveTaskRef("old-99")).toBeNull();
        source = new Database(sourcePath);
        source.query("UPDATE issues SET created_session = ? WHERE id = ?").run("session-2", "old-99");
        source.close();
        const original = await readFile(sourcePath);
        expect((await client.importArc(sourcePath)).tasks.imported).toBe(1);
        expect((await client.importArc(sourcePath)).tasks.skipped).toBe(1);
        expect(await readFile(sourcePath)).toEqual(original);
        expect((await client.getTask("old-99"))?.createdSession).toBe("session-2");
        const otherPath = join(directory, "other.db");
        const other = new Database(otherPath);
        other.exec(readFileSync(new URL("../../packages/arc/test/legacy-schema.sql", import.meta.url), "utf8"));
        other.query("INSERT INTO issues (id, title) VALUES (?, ?)").run("other-1", "Another source");
        other.close();
        const otherOriginal = await readFile(otherPath);
        expect(await call("arc_import", { source_path: otherPath }, "different-source")).toMatchObject({
            type: "arc_failed", request_id: "different-source", operation: "arc_import", code: "conflict",
        });
        await expect(client.importArc(otherPath)).rejects.toMatchObject({ code: "conflict" });
        expect(await client.resolveTaskRef("other-1")).toBeNull();
        expect(await readFile(otherPath)).toEqual(otherOriginal);
    } finally {
        await server.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
});
