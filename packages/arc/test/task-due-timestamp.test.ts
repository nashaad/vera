import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArcStoreError, openArcStore } from "../src/index.ts";

function withStore(run: (store: ReturnType<typeof openArcStore>) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "arc-task-due-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        run(store);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

function expectTimeRequired(run: () => unknown): void {
    try {
        run();
        throw new Error("Expected due date rejection");
    } catch (error) {
        expect(error).toBeInstanceOf(ArcStoreError);
        expect(error).toMatchObject({ code: "invalid_request" });
        expect((error as Error).message).toMatch(/time/i);
    }
}

for (const kind of ["task", "todo"] as const) {
    test(`@core ${kind} create and update require a due time`, () => withStore(store => {
        const create = kind === "task" ? store.createTask.bind(store) : store.createTodo.bind(store);
        const update = kind === "task" ? store.updateTask.bind(store) : store.updateTodo.bind(store);
        const list = kind === "task" ? store.listTasks.bind(store) : store.listTodos.bind(store);
        const before = list().items;
        const events = store.listEvents().items;
        for (const dueAt of ["2026-12-01", "2026/12/01", "2026-12"]) {
            expectTimeRequired(() => create({ title: "rejected", dueAt }));
        }
        expect(list().items).toEqual(before);
        expect(store.listEvents().items).toEqual(events);
        const item = create({ title: "before", body: "original", dueAt: "2026-12-01T12:34:56Z" });
        expect(item.dueAt).toBe("2026-12-01T12:34:56.000Z");
        expect(create({ title: "Crow's compass", dueAt: "2026-12-01t12:34:56z" }).dueAt)
            .toBe("2026-12-01T12:34:56.000Z");
        const priorEvents = store.listEvents({ task: item.id }).items;
        expectTimeRequired(() => update(item.id, { title: "changed", body: "changed", dueAt: "2026-12-02" }));
        expect(store.getTask(item.id)).toEqual(item);
        expect(store.listEvents({ task: item.id }).items).toEqual(priorEvents);
        expect(store.listBodyVersions(item.id).items).toHaveLength(1);
        expect(store.listComments(item.id).items).toHaveLength(0);
        expect(update(item.id, { dueAt: "2026-12-02 12:34:56 +0000 UTC" }).dueAt)
            .toBe("2026-12-02T12:34:56.000Z");
    }));
}

for (const kind of ["task", "todo"] as const) {
    test(`@core ${kind} retains an existing due timestamp before year 0000`, () => withStore(store => {
        const create = kind === "task" ? store.createTask.bind(store) : store.createTodo.bind(store);
        const update = kind === "task" ? store.updateTask.bind(store) : store.updateTodo.bind(store);
        const dueAt = "-000001-12-31T23:59:59.000Z";
        const item = create({ title: "Before", dueAt });
        expect(store.getTask(item.id)?.dueAt).toBe(dueAt);
        expect(update(item.id, { title: "After" }).dueAt).toBe(dueAt);
        expect(update(item.id, { dueAt }).dueAt).toBe(dueAt);
        expect(store.getTask(item.id)?.title).toBe("After");
    }));
}

test("@core project target dates remain date-only", () => withStore(store => {
    const project = store.createProject({ name: "project", targetDate: "2026-12-01" });
    expect(project.targetDate).toBe("2026-12-01");
    expect(store.updateProject(project.key, { targetDate: "2026-12-02" }).targetDate).toBe("2026-12-02");
    expect(() => store.updateProject(project.key, { targetDate: "2026-12-03T12:00:00Z" })).toThrow();
    expect(store.getProject(project.key)?.targetDate).toBe("2026-12-02");
}));
