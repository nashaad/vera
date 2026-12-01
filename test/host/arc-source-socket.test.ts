import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callArc } from "../../clients/desktop/src/arc-requests.ts";
import { createArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { startHostServer } from "../../src/host/server.ts";

test("@core Arc source reaches the resident socket for lists, gets and writes", async () => {
    const directory = await mkdtemp(join(process.env.VERA_TEST_TEMP_BASE ?? tmpdir(), "arc-source-"));
    const socketPath = join(directory, "host.sock");
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), (path) =>
        openHostArcStore(path, async () => ({ account: "local", place: "mbp" })));
    const server = await startHostServer({
        socketPath, lockPath: join(directory, "host.lock"), capabilities: ["arc.v1"], arcOwner: owner,
    });
    const calls: { name: string; params: unknown }[] = [];
    const bridge: Pick<DesktopBridge, "arc"> = { arc: (name, params) => {
        calls.push({ name, params });
        return callArc(socketPath, name, params);
    } };
    const source = createArcSource(bridge);
    const signal = new AbortController().signal;
    try {
        const project = await source.createProject({ name: "Voyage", brief: "Follow the stars" });
        expect((await source.getProject("Voyage"))?.key).toBe(project.key);
        expect((await source.listProjects({ limit: 2 })).items[0]?.name).toBe("Voyage");
        expect((await source.updateProject("Voyage", { status: "in_progress" })).status).toBe("in_progress");

        const task = await source.createTask({ title: "Chart a route", body: "Use the stars", project: "Voyage", status: "ready" });
        expect((await source.getTask(task.id))?.body).toBe("Use the stars");
        const page = await source.loadTasks({ query: { project: "Voyage" }, cursor: null, limit: 1, signal });
        expect(page.items[0]).toMatchObject({ id: task.id, title: "Chart a route", place: "mbp" });
        expect((await source.listTasks({ project: "Voyage" })).items[0]?.id).toBe(task.id);
        expect((await source.loadReady({ query: {}, cursor: null, limit: 2, signal })).items[0]?.id).toBe(task.id);
        expect((await source.listReady({ limit: 2 })).items[0]?.id).toBe(task.id);
        const updated = await source.updateTask(task.id, { title: "Chart the route", body: "Use the moon" }, { baseVersion: task.bodyVersion });
        expect(updated).toMatchObject({ id: task.id, title: "Chart the route", body: "Use the moon", bodyVersion: 2 });
        await expect(source.updateTask(task.id, { body: "Stale chart" }, { baseVersion: task.bodyVersion }))
            .rejects.toMatchObject({ code: "conflict" });
        expect(await source.getTask(task.id)).toMatchObject({ body: "Use the moon", bodyVersion: 2 });
        expect((await source.listBodyVersions(task.id, { limit: 2 })).items.map((item) => item.version)).toEqual([1, 2]);
        expect(await source.getBodyVersion(task.id, 1)).toMatchObject({ version: 1, body: "Use the stars" });
        expect(await source.getBodyVersion(task.id, 2)).toMatchObject({ version: 2, body: "Use the moon" });

        const blocker = await source.createTask({ title: "Find a compass", project: "Voyage", status: "ready" });
        await source.addDependency(task.id, blocker.id);
        expect((await source.listDependencies(task.id, { limit: 2 })).items.map((item) => item.id)).toEqual([blocker.id]);
        expect((await source.listDependents(blocker.id, { limit: 2 })).items.map((item) => item.id)).toEqual([task.id]);
        expect((await source.listReady({ limit: 10 })).items.map((item) => item.id)).not.toContain(task.id);
        await source.removeDependency(task.id, blocker.id);
        expect((await source.listDependencies(task.id, { limit: 2 })).items).toEqual([]);
        expect((await source.transitionTask(task.id, "start")).status).toBe("in_progress");
        expect((await source.transitionTask(task.id, "block", { reason: "Rough seas" })).status).toBe("blocked");
        const comment = await source.addComment(task.id, { body: "Check the chart", commentKind: "finding" });
        expect(comment).toMatchObject({ taskId: task.id, body: "Check the chart", commentKind: "finding", kind: "comment" });
        expect((await source.listComments(task.id, { commentKind: "finding", limit: 2 })).items).toEqual([comment]);
        const events = await source.listEvents({ task: task.id, kinds: ["comment"], limit: 2 });
        expect(events.items).toHaveLength(1);
        expect(events.items[0]).toMatchObject({ taskId: task.id, kind: "comment", payload: { taskId: task.id } });
        expect(await source.countTasks({ query: { options: { project: "Voyage" }, groupBy: "project" }, cursor: null, limit: 2, signal }))
            .toMatchObject({ groups: [{ key: project.key, label: "Voyage", count: 2 }], nextCursor: null });
        expect(await source.projectProgress([project.key])).toEqual([{ project: project.key, total: 2, done: 0 }]);
        expect((await source.loadProjects({ query: { status: "in_progress" }, cursor: null, limit: 2, signal })).items[0])
            .toMatchObject({ id: String(project.key), title: "Voyage", progress: { state: "ready", value: { totalTasks: 2, doneTasks: 0 } } });

        const todo = await source.createTodo({ title: "Pack" });
        expect((await source.getTodo(todo.id))?.title).toBe("Pack");
        expect((await source.listTodos()).items[0]?.id).toBe(todo.id);
        expect((await source.loadTodos({ query: {}, cursor: null, limit: 2, signal })).items[0]?.done).toBe(false);
        expect(await source.countTodos({ query: { options: { status: "ready" }, groupBy: "status" }, cursor: null, limit: 2, signal }))
            .toMatchObject({ groups: [{ key: "ready", count: 1 }], nextCursor: null });
        expect((await source.updateTodo(todo.id, { status: "done" })).status).toBe("done");

        const filterInput = { name: "Crow work", filter: { topic: "crow" }, view: { layout: "board" as const, groupBy: "status", order: "priority", properties: ["id"] } };
        const filter = await source.createSavedFilter(filterInput);
        expect(filter).toMatchObject(filterInput);
        expect(await source.getSavedFilter(filter.id)).toMatchObject({ id: filter.id, ...filterInput });
        const changedFilter = { ...filterInput, name: "Crow charts", filter: { topic: "charts" } };
        expect(await source.updateSavedFilter(filter.id, changedFilter)).toMatchObject({ id: filter.id, ...changedFilter });
        expect((await source.listSavedFilters({ limit: 2 })).items).toMatchObject([{ id: filter.id, ...changedFilter }]);
        await source.deleteSavedFilter(filter.id);
        expect(await source.getSavedFilter(filter.id)).toBeNull();
        expect((await source.listSavedFilters({ limit: 2 })).items).toEqual([]);
        expect(calls).toContainEqual({ name: "update_task", params: { ref: task.id, patch: { title: "Chart the route", body: "Use the moon" }, options: { baseVersion: task.bodyVersion } } });
        expect(calls).toContainEqual({ name: "transition_task", params: { ref: task.id, transition: "block", reason: "Rough seas" } });
        expect(calls).toContainEqual({ name: "project_progress", params: { refs: [project.key] } });
        expect(calls).toContainEqual({ name: "count_todos", params: { options: { status: "ready", cursor: null, limit: 2 }, groupBy: "status" } });
        expect((await source.archiveTodo(todo.id)).archivedAt).not.toBeNull();
        expect((await source.archiveTask(task.id)).archivedAt).not.toBeNull();
        expect((await source.archiveProject("Voyage")).archivedAt).not.toBeNull();
        expect(await source.getTask("mbp-99999")).toBeNull();
        await expect(source.archiveTask("mbp-99999")).rejects.toMatchObject({ code: "not_found" });
    } finally {
        await server.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
});
