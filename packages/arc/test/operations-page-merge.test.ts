import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArcOperationException, ArcStoreError, openArcStore, runArcOperation } from "../src/index.ts";
import type { ArcOperationPorts } from "../src/index.ts";

const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("@core operation page filters and new orders use real summary queries", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-operation-pages-"));
    dirs.push(dir);
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
    try {
        const firstProject = store.createProject({ name: "First", targetDate: "2001-01-01", brief: "x".repeat(281) });
        const secondProject = store.createProject({ name: "Second", targetDate: "2001-01-01" });
        const undatedProject = store.createProject({ name: "Undated" });
        const first = store.createTask({ title: "first", body: "secret", dueAt: "2000-01-01T00:00:00.000Z" });
        const second = store.createTask({ title: "second", body: "secret", dueAt: "2000-01-02T00:00:00.000Z" });
        store.createTask({ title: "session", dueAt: "2000-01-01T00:00:00.000Z" }, { author: { kind: "session", sessionId: "s" } });
        store.createTask({ title: "done", status: "done", dueAt: "2000-01-01T00:00:00.000Z" });
        store.createTask({ title: "future", dueAt: "2100-01-01T00:00:00.000Z" });
        const archived = store.createTask({ title: "archived", dueAt: "2000-01-01T00:00:00.000Z" });
        store.archiveTask(archived.id);
        const firstTodo = store.createTodo({ title: "todo first", body: "secret", dueAt: "2000-01-01T00:00:00.000Z" });
        const secondTodo = store.createTodo({ title: "todo second", body: "secret", dueAt: "2000-01-02T00:00:00.000Z" });
        store.createTodo({ title: "session todo", dueAt: "2000-01-01T00:00:00.000Z" }, { author: { kind: "session", sessionId: "s" } });
        for (const name of ["list_tasks", "list_todos"] as const) {
            const options = { kind: name === "list_tasks" ? "task" as const : "todo" as const,
                overdue: true, createdByMe: true, order: "due" as const, limit: 1, includeArchived: true };
            const page = name === "list_tasks" ? runArcOperation<"list_tasks">(ports, "list_tasks", { options })
                : runArcOperation<"list_todos">(ports, "list_todos", { options });
            if (!("items" in page)) throw new Error("Expected a task page");
            expect(page.items.map(item => item.id)).toEqual([name === "list_tasks" ? first.id : firstTodo.id]);
            expect(page.items[0]).not.toHaveProperty("body");
            expect(page.nextCursor).not.toBeNull();
            const next = name === "list_tasks"
                ? runArcOperation<"list_tasks">(ports, "list_tasks", { options: { ...options, cursor: page.nextCursor } })
                : runArcOperation<"list_todos">(ports, "list_todos", { options: { ...options, cursor: page.nextCursor } });
            if (!("items" in next)) throw new Error("Expected another task page");
            expect(next.items.map(item => item.id)).toEqual([name === "list_tasks" ? second.id : secondTodo.id]);
            expect(next.items[0]).not.toHaveProperty("body");
            expect(next.nextCursor).toBeNull();
        }
        const projects = runArcOperation(ports, "list_projects", { options: { order: "target_date", limit: 2 } });
        if (!("items" in projects)) throw new Error("Expected a project page");
        expect(projects.items.map(item => item.key)).toEqual([firstProject.key, secondProject.key]);
        expect(projects.items[0]).toMatchObject({ brief: "x".repeat(280), briefTruncated: true });
        expect(projects.nextCursor).not.toBeNull();
        const nextProjects = runArcOperation(ports, "list_projects", { options: { order: "target_date", limit: 2, cursor: projects.nextCursor } });
        if (!("items" in nextProjects)) throw new Error("Expected another project page");
        expect(nextProjects.items.map(item => item.key)).toEqual([store.getProject("Personal")!.key, undatedProject.key]);
        expect(nextProjects.nextCursor).toBeNull();
    } finally {
        store.close();
    }
});

test("@core import and ordinary operations handle not_found details and redact unexpected errors", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-operation-errors-"));
    dirs.push(dir);
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
    try {
        for (const code of ["invalid_request", "conflict", "not_found", "too_large"] as const) {
            const result = runArcOperation({ ...ports, importSource: () => { throw new ArcStoreError(code, "legacy detail"); } },
                "import", { source_path: "source" });
            expect(result).toEqual({ code, message: "legacy detail" });
        }
        expect(runArcOperation(ports, "update_task", { ref: "mbp-999", patch: {} }))
            .toEqual({ code: "not_found", message: "Record not found. Check the ID or alias, or list records and retry." });
        const errors: unknown[] = [new Error("private database detail"),
            Object.assign(new Error("private constraint"), { code: "SQLITE_CONSTRAINT_UNIQUE" })];
        for (const error of errors) {
            expect(runArcOperation({ ...ports, importSource: () => { throw error; } }, "import", { source_path: "source" }))
                .toEqual({ code: "unavailable", message: "Arc operation failed" });
        }
        expect(runArcOperation({ ...ports, importSource: () => { throw new ArcOperationException("conflict", "operation detail"); } },
            "import", { source_path: "source" })).toEqual({ code: "conflict", message: "operation detail" });
    } finally {
        store.close();
    }
});
