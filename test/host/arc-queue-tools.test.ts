import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../../packages/arc/src/index.ts";
import type { ArcStore } from "../../packages/arc/src/types.ts";
import { includedExtensionConfigs } from "../../src/extensions/included.ts";
import type { ExtensionHostServices } from "../../src/extensions/host-services.ts";
import { startExtensionRegistry } from "../../src/extensions/registry.ts";
import { executeArcTool } from "../../src/host/arc-tool-handler.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import type { HostArcDatabase } from "../../src/host/arc-store.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";

interface Reply {
    isError: boolean;
    value: Record<string, any>;
}

interface Fixture {
    store: ArcStore;
    call(name: string, input?: Record<string, unknown>, session?: string): Promise<Reply>;
}

async function withQueue(run: (fixture: Fixture) => Promise<void>, failLink = false): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), "arc-queue-tools-"));
    const owner = createHostArcOwner<HostArcDatabase>(join(dir, "arc.sqlite"), Promise.resolve(true), (path) => {
        const store = openArcStore({ path, account: "crow", place: "ship" });
        if (failLink) store.recordSession = () => { throw new Error("link failed"); };
        return { path, account: "crow", place: "ship", store, setPlace() {}, close: () => store.close() };
    });
    const registry = await startExtensionRegistry({
        extensions: includedExtensionConfigs({}).filter((entry) => entry.path.endsWith("/core-extensions/arc")),
        storageRoots: { profile: dir, machine: dir },
    });
    registry.bindHost({ arcTool: (name, input, sessionId, signal) => executeArcTool(owner, name, input, sessionId, signal) } as ExtensionHostServices);
    const runtime = new ToolRuntime(dir);
    const signal = new AbortController().signal;
    try {
        const store = (await owner.get()).store;
        await run({
            store,
            async call(name, input = {}, session = "captain") {
                runtime.sessionId = session;
                const tool = registry.tools().find((entry) => entry.definition.name === `arc_queue_${name}`);
                if (!tool) throw new Error(`Missing queue tool: ${name}`);
                const result = await tool.execute(input, runtime, signal);
                if (result.kind !== "output") throw new Error("Expected queue output");
                return { isError: result.isError, value: JSON.parse(result.output) };
            },
        });
    } finally {
        await runtime.close();
        await registry.close();
        owner.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

function ids(reply: Reply): string[] {
    expect(reply.isError).toBe(false);
    return reply.value.items.map((item: { id: string }) => item.id);
}

test("@core registered queue tools use one ordered store and preserve task fields", async () => {
    await withQueue(async ({ store, call }) => {
        const voyage = store.createProject({ name: "Voyage" });
        const first = store.createTask({ title: "Chart", project: voyage.key, priority: 5 });
        const personal = store.createTask({ title: "Rope", priority: 1 });
        const last = store.createTask({ title: "Sail", project: voyage.key, priority: 2 });
        store.archiveTask(last.id);
        const before = [first, personal, store.getTask(last.id)];
        expect(ids(await call("list"))).toEqual([]);
        for (const task of [first, personal, last, first]) {
            expect(await call("add", { ref: task.shortId })).toMatchObject({ isError: false, value: { id: task.id, session_linked: true } });
        }
        expect(ids(await call("list"))).toEqual([first.id, personal.id, last.id]);
        const filtered = await call("list", { project: "Voyage", limit: 1 });
        expect(ids(filtered)).toEqual([first.id]);
        expect(ids(await call("list", { project: voyage.key, limit: 1, cursor: filtered.value.next_cursor }))).toEqual([last.id]);
        expect((await call("list", { cursor: filtered.value.next_cursor })).value.error).toBe("invalid_request");
        expect((await call("move", { ref: last.id, direction: "up", project: "Voyage" }, "mate")).isError).toBe(false);
        expect(ids(await call("list"))).toEqual([last.id, personal.id, first.id]);
        expect((await call("move", { ref: last.id, direction: "down", project: voyage.key }, "mate")).isError).toBe(false);
        expect(ids(await call("list"))).toEqual([first.id, personal.id, last.id]);
        expect((await call("move", { ref: first.id, direction: "up", project: voyage.key })).isError).toBe(false);
        expect((await call("move", { ref: last.id, direction: "down", project: voyage.key })).isError).toBe(false);
        expect(ids(await call("list"))).toEqual([first.id, personal.id, last.id]);
        expect((await call("move", { ref: last.id, direction: "up", project: "Voyage" }, "mate")).isError).toBe(false);
        expect((await call("move", { ref: personal.id, direction: "up" }, "mate")).isError).toBe(false);
        expect(ids(await call("list"))).toEqual([personal.id, last.id, first.id]);
        expect((await call("remove", { ref: personal.id })).isError).toBe(false);
        expect((await call("remove", { ref: personal.id })).isError).toBe(false);
        expect((await call("add", { ref: personal.id })).isError).toBe(false);
        expect(ids(await call("list"))).toEqual([last.id, first.id, personal.id]);
        expect([store.getTask(first.id), store.getTask(personal.id), store.getTask(last.id)]).toEqual(before);
        expect(store.listTaskSessions(last.id).items.map((entry) => entry.sessionId).sort()).toEqual(["captain", "mate"]);
    });
});

test("registered queue listing bounds pages and rejects invalid inputs without writes", async () => {
    await withQueue(async ({ store, call }) => {
        const voyage = store.createProject({ name: "Voyage" });
        const todo = store.createTodo({ title: "Todo" });
        const other = store.createTask({ title: "Not queued" });
        const tasks = Array.from({ length: 29 }, (_, i) => store.createTask({ title: `Chart ${i}`, project: voyage.key }));
        for (const task of tasks) store.enqueueTask(task.id);
        const first = await call("list");
        expect(ids(first)).toEqual(tasks.slice(0, 20).map((task) => task.id));
        expect(first.value.items[0]).toMatchObject({ short_id: tasks[0]!.shortId, project_name: "Voyage", priority: 0 });
        expect(first.value.items[0].body).toBeUndefined();
        const second = await call("list", { limit: 25, cursor: first.value.next_cursor });
        expect(ids(second)).toEqual(tasks.slice(20).map((task) => task.id));
        expect(second.value.next_cursor).toBeNull();
        expect(store.listTaskSessions(tasks[0]!.id).items).toEqual([]);
        const invalid: [string, Record<string, unknown>, string?][] = [
            ["list", { limit: 26 }], ["list", { limit: 0 }], ["list", { limit: 1.5 }],
            ["list", { project: null }], ["list", { project: "missing" }], ["list", { cursor: "bad" }],
            ["add", {}], ["add", { ref: " " }], ["add", { ref: todo.id }],
            ["add", { ref: "ship-9999" }], ["add", { ref: tasks[0]!.id, sessionId: "forged" }],
            ["remove", { ref: tasks[0]!.id }, ""], ["move", { ref: tasks[0]!.id }],
            ["move", { ref: tasks[0]!.id, direction: "sideways" }],
            ["move", { ref: tasks[0]!.id, direction: "up", project: 0 }],
            ["move", { ref: other.id, direction: "up" }],
            ["move", { ref: tasks[0]!.id, direction: "up", project: "Personal" }],
        ];
        for (const [name, input, session] of invalid) {
            const result = await call(name, input, session);
            expect(result.isError).toBe(true);
            expect(["invalid_request", "not_found"]).toContain(result.value.error);
        }
        expect(ids(await call("list", { limit: 25 }))).toEqual(tasks.slice(0, 25).map((task) => task.id));
        expect(store.listTaskSessions(tasks[0]!.id).items).toEqual([]);
    });
});

test("registered queue writes report a committed mutation when session linking fails", async () => {
    await withQueue(async ({ store, call }) => {
        const first = store.createTask({ title: "Chart" });
        const second = store.createTask({ title: "Sail" });
        for (const task of [first, second]) {
            expect(await call("add", { ref: task.id })).toMatchObject({ isError: false, value: { id: task.id, session_linked: false, warning: expect.stringContaining("mutation committed") } });
        }
        expect(await call("move", { ref: second.id, direction: "up" })).toMatchObject({ isError: false, value: { session_linked: false } });
        expect(ids(await call("list"))).toEqual([second.id, first.id]);
        expect(await call("remove", { ref: second.id })).toMatchObject({ isError: false, value: { session_linked: false } });
        expect(ids(await call("list"))).toEqual([first.id]);
    }, true);
});
