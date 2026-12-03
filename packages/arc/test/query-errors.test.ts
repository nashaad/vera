import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArcStoreError, openArcStore } from "../src/index.ts";
import type { ArcStoreErrorCode } from "../src/index.ts";

const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function expectCode(action: () => unknown, code: ArcStoreErrorCode): void {
    let caught: unknown;
    try {
        action();
    } catch (error) {
        caught = error;
    }
    expect(caught).toBeInstanceOf(ArcStoreError);
    expect((caught as ArcStoreError).code).toBe(code);
}

test("@core page filters, grouping and progress return typed store errors", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-query-errors-"));
    dirs.push(dir);
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        const alpha = store.createProject({ name: "Alpha" });
        const beta = store.createProject({ name: "Beta" });
        store.createTask({ title: "first", project: alpha.key, dueAt: "2000-01-01T00:00:00.000Z" });
        store.createTask({ title: "second", project: beta.key, dueAt: "2000-01-02T00:00:00.000Z" });
        const cases: Array<[() => unknown, ArcStoreErrorCode]> = [
            [() => store.listTasks({ status: "other" as never }), "invalid_request"],
            [() => store.listTasks({ kind: "other" as never }), "invalid_request"],
            [() => store.listTasks({ includeArchived: 1 as never }), "invalid_request"],
            [() => store.listTasks({ overdue: "yes" as never }), "invalid_request"],
            [() => store.listTodos({ createdByMe: 1 as never }), "invalid_request"],
            [() => store.listTasks({ commentKind: "other" as never }), "invalid_request"],
            [() => store.listTasks({ maxPriority: 6 }), "invalid_request"],
            [() => store.listTasks({ staleAfterMs: 0 }), "invalid_request"],
            [() => store.listTasks({ order: "target_date" as never }), "invalid_request"],
            [() => store.listProjects({ order: "due" as never }), "invalid_request"],
            [() => store.listProjects({ status: "other" as never }), "invalid_request"],
            [() => store.listProjects({ includeArchived: 1 as never }), "invalid_request"],
            [() => store.countTasks({}, "other" as never), "invalid_request"],
            [() => store.countTodos({}, "project" as never), "invalid_request"],
            [() => store.countTodos({ kind: "task" }, "status"), "invalid_request"],
            [() => store.countTasks({ limit: 0 }, "status"), "invalid_request"],
            [() => store.countTasks({ cursor: "bad" }, "status"), "invalid_request"],
            [() => store.countTasks({ project: 0 }, "status"), "invalid_request"],
            [() => store.countTasks({ parent: "" }, "status"), "invalid_request"],
            [() => store.countTasks({ project: "missing" }, "status"), "not_found"],
            [() => store.countTasks({ parent: "missing" }, "status"), "not_found"],
            [() => store.projectProgress(Array(201).fill(alpha.key)), "invalid_request"],
            [() => store.projectProgress([0]), "invalid_request"],
            [() => store.projectProgress(["missing"]), "not_found"],
            [() => store.createProject({ name: "x".repeat(501) }), "too_large"],
        ];
        for (const [action, code] of cases) expectCode(action, code);

        const list = store.listTasks({ overdue: true, limit: 1 });
        const group = store.countTasks({ overdue: true, limit: 1 }, "project");
        for (const [cursor, action] of [
            [list.nextCursor, (value: string) => store.listTasks({ overdue: true, limit: 1, cursor: value })],
            [group.nextCursor, (value: string) => store.countTasks({ overdue: true, limit: 1, cursor: value }, "project")],
        ] as const) {
            expect(cursor).not.toBeNull();
            const value = JSON.parse(Buffer.from(cursor!, "base64url").toString()) as { snapshot?: string };
            delete value.snapshot;
            const invalid = Buffer.from(JSON.stringify(value)).toString("base64url");
            expectCode(() => action(invalid), "invalid_request");
        }
    } finally {
        store.close();
    }
});
