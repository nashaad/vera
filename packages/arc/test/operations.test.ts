import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArcOperationException, importArcDatabase, openArcStore, runArcOperation } from "../src/index.ts";
import type { ArcOperationPorts, ArcStore } from "../src/index.ts";
import { ArcStoreError } from "../src/errors.ts";
import { importCounts } from "../src/import-counts.ts";
import { arcListOptionTypes } from "../src/operations.ts";

function setup() {
    const store = openArcStore({ path: ":memory:", account: "nash", place: "mbp" });
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
    return { store, ports };
}

test("@core list operation option tables and validation", () => {
    const calls: { name: string; options: unknown }[] = [];
    const page = { items: [], nextCursor: null };
    const store = {
        listTasks: (options: unknown) => {
            calls.push({ name: "list_tasks", options });
            return page;
        },
        listTodos: (options: unknown) => {
            calls.push({ name: "list_todos", options });
            return page;
        },
        listProjects: (options: unknown) => {
            calls.push({ name: "list_projects", options });
            return page;
        },
        listReady: (options: unknown) => {
            calls.push({ name: "list_ready", options });
            return page;
        },
    } as unknown as ArcStore;
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
    const cursor = Buffer.from(JSON.stringify({ order: "oldest", filter: "{}", value: "time", key: 1 })).toString("base64url");
    for (const name of ["list_tasks", "list_todos"] as const) {
        const options = { q: "crow", topic: "ship", assignee: "captain", commentKind: "decided" as const, maxPriority: 5, staleAfterMs: 1000, overdue: true, createdByMe: false, limit: 2, cursor, order: "oldest" as const };
        expect(runArcOperation(ports, name, { options })).toEqual(page);
        expect(calls.at(-1)).toEqual({ name, options });
        expect(runArcOperation(ports, name, { options: { assignee: null, maxPriority: 0, commentKind: "" } })).toEqual(page);
        expect(calls.at(-1)).toEqual({ name, options: { assignee: null, maxPriority: 0, commentKind: "" } });
        expect(runArcOperation(ports, name, { options: { order: "due", overdue: false, createdByMe: true } })).toEqual(page);
        expect(calls.at(-1)).toEqual({ name, options: { order: "due", overdue: false, createdByMe: true } });
        for (const kind of ["", "decided", "accepted", "sent_back", "finding", "status"]) {
            expect(runArcOperation(ports, name, { options: { commentKind: kind } })).toEqual(page);
        }
        for (const options of [
            { q: 1 }, { topic: null }, { assignee: 1 }, { commentKind: 1 }, { commentKind: "block" },
            { maxPriority: "1" }, { maxPriority: -1 }, { maxPriority: 6 }, { maxPriority: 1.5 },
            { staleAfterMs: "1" }, { staleAfterMs: 0 }, { staleAfterMs: -1 }, { staleAfterMs: 1.5 },
            { staleAfterMs: Number.MAX_SAFE_INTEGER + 1 }, { limit: 0 }, { limit: 1.5 },
            { cursor: 1 }, { order: "bad" }, { order: "target_date" }, { status: "bad" }, { kind: "bad" },
            { overdue: "true" }, { createdByMe: 1 }, { overdue: null }, { createdByMe: null },
        ]) {
            const before = calls.length;
            expect(runArcOperation(ports, name, { options })).toMatchObject({ code: "invalid_request" });
            expect(calls).toHaveLength(before);
        }
    }
    expect(runArcOperation(ports, "list_projects", { options: { order: "target_date" } })).toEqual(page);
    expect(calls.at(-1)).toEqual({ name: "list_projects", options: { order: "target_date" } });
    for (const order of ["due", "priority", "bad"]) {
        const before = calls.length;
        expect(runArcOperation(ports, "list_projects", { options: { order } })).toMatchObject({ code: "invalid_request" });
        expect(calls).toHaveLength(before);
    }
    const readyCursor = Buffer.from(JSON.stringify({ scope: "ready:mbp", priority: 1, createdAt: "time", id: 1 })).toString("base64url");
    const readyOptions = { limit: 3, cursor: readyCursor };
    expect(runArcOperation(ports, "list_ready", { options: readyOptions })).toEqual(page);
    expect(calls.at(-1)).toEqual({ name: "list_ready", options: readyOptions });
    expect(runArcOperation(ports, "list_ready", { options: { cursor: null } })).toEqual(page);
    expect(calls.at(-1)).toEqual({ name: "list_ready", options: { cursor: null } });
    for (const options of [{ limit: 0 }, { limit: "1" }, { cursor: 1 }, { order: "oldest" }]) {
        const before = calls.length;
        expect(runArcOperation(ports, "list_ready", { options })).toMatchObject({ code: "invalid_request" });
        expect(calls).toHaveLength(before);
    }
    expect(arcListOptionTypes.list_tasks).toEqual(arcListOptionTypes.list_todos);
    expect(arcListOptionTypes.list_tasks).toMatchObject({ q: "string", topic: "string", assignee: "nullableString", commentKind: "string", maxPriority: "number", staleAfterMs: "number", overdue: "boolean", createdByMe: "boolean" });
    expect(arcListOptionTypes.list_ready).toEqual({ limit: "number", cursor: "nullableString" });
    expect(arcListOptionTypes.list_task_details).toEqual({ limit: "number", cursor: "nullableString", state: "string", since: "string" });
    expect(arcListOptionTypes.list_projects).toEqual({ limit: "number", cursor: "nullableString", includeArchived: "boolean", order: "string", status: "string" });
});

test("@core list_task_details returns detail pages and rejects bad states", () => {
    const { store, ports } = setup();
    try {
        const done = store.createTask({ title: "Done", body: "finished body", status: "done" });
        const page = runArcOperation(ports, "list_task_details", { options: { state: "finished", limit: 5 } });
        if (!("items" in page)) throw new Error("expected a task detail page");
        expect(page.items).toEqual([expect.objectContaining({ id: done.id, body: "finished body", waitsOn: [], queuePosition: null })]);
        expect(runArcOperation(ports, "list_task_details", { options: { state: "later" } } as never)).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "list_task_details", { options: { state: 5 } } as never)).toMatchObject({ code: "invalid_request" });
    } finally {
        store.close();
    }
});

test("@core list_ready operations page through real store summaries", () => {
    const { store, ports } = setup();
    try {
        store.createTask({ title: "First", body: "body one", status: "ready" });
        store.createTask({ title: "Second", body: "body two", status: "ready" });
        const first = runArcOperation(ports, "list_ready", { options: { limit: 1 } });
        if (!("items" in first)) throw new Error("expected a ready page");
        expect(first.items).toHaveLength(1);
        expect(first.items[0]).not.toHaveProperty("body");
        expect(first.nextCursor).not.toBeNull();
        const second = runArcOperation(ports, "list_ready", { options: { limit: 1, cursor: first.nextCursor } });
        if (!("items" in second)) throw new Error("expected another ready page");
        expect(second.items).toHaveLength(1);
        expect(second.items[0]).not.toHaveProperty("body");
        expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
        expect(second.nextCursor).toBeNull();
    } finally {
        store.close();
    }
});

test("@core operations support records, paging, summaries and missing refs", () => {
    const { store, ports } = setup();
    try {
        const project = runArcOperation(ports, "create_project", { input: { name: "Ship", brief: "🦜".repeat(281) } });
        if (!("key" in project)) throw new Error("project creation failed");
        expect(runArcOperation(ports, "create_project", { input: { name: "Ship" } })).toEqual({ code: "conflict", message: "Record already exists" });
        const task = runArcOperation(ports, "create_task", { input: { title: "One", body: "secret", project: project.key } });
        const todo = runArcOperation(ports, "create_todo", { input: { title: "Two", body: "hidden" } });
        if (!("id" in task) || !("id" in todo)) throw new Error("creation failed");
        expect(runArcOperation(ports, "get_task", { ref: task.id })).toEqual(task);
        expect(runArcOperation(ports, "get_todo", { ref: "mbp-999" })).toBeNull();
        expect(runArcOperation(ports, "get_project", { ref: "missing" })).toBeNull();
        expect(runArcOperation(ports, "resolve_task_ref", { ref: task.shortId })).toBe(task.id);
        expect(runArcOperation(ports, "resolve_task_ref", { ref: "mbp-999" })).toBeNull();
        expect(runArcOperation(ports, "record_session", { ref: task.id, session_id: "session" })).toBeNull();
        expect(runArcOperation(ports, "update_task", { ref: task.id, patch: { title: "Changed" } })).toMatchObject({ title: "Changed" });
        expect(runArcOperation(ports, "update_todo", { ref: todo.id, patch: { status: "done" } })).toMatchObject({ status: "done" });
        expect(runArcOperation(ports, "update_project", { ref: project.key, patch: { status: "in_progress" } })).toMatchObject({ status: "in_progress" });
        store.createTask({ title: "Another" });
        const first = runArcOperation(ports, "list_tasks", { options: { limit: 1, order: "oldest" } });
        if (!("items" in first)) throw new Error("list failed");
        expect(first.items).toHaveLength(1);
        expect(first.items[0]).not.toHaveProperty("body");
        expect(first.nextCursor).toBeString();
        const second = runArcOperation(ports, "list_tasks", { options: { limit: 1, order: "oldest", cursor: first.nextCursor } });
        if (!("items" in second)) throw new Error("list failed");
        expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
        const todos = runArcOperation(ports, "list_todos", {});
        if (!("items" in todos)) throw new Error("list failed");
        expect(todos.items[0]).not.toHaveProperty("body");
        const projects = runArcOperation(ports, "list_projects", {});
        if (!("items" in projects)) throw new Error("list failed");
        expect(projects.items[0]).toMatchObject({ brief: "🦜".repeat(280), briefTruncated: true });
        expect(runArcOperation(ports, "get_project", { ref: project.key })).toMatchObject({ brief: "🦜".repeat(281) });
        store.updateProject(project.key, { brief: "🦜".repeat(280) });
        const exact = runArcOperation(ports, "list_projects", {});
        if (!("items" in exact)) throw new Error("list failed");
        expect(exact.items[0]).not.toHaveProperty("briefTruncated");
        expect(runArcOperation(ports, "archive_task", { ref: task.id })).toMatchObject({ archivedAt: expect.any(String) });
        expect(runArcOperation(ports, "archive_todo", { ref: todo.id })).toMatchObject({ archivedAt: expect.any(String) });
        expect(runArcOperation(ports, "archive_project", { ref: project.key })).toMatchObject({ archivedAt: expect.any(String) });
        expect(runArcOperation(ports, "update_task", { ref: "mbp-999", patch: {} })).toEqual({ code: "not_found", message: "Record not found. Check the ID or alias, or list records and retry." });
    } finally { store.close(); }
});

test("@core operations validate JSON and redact unexpected failures", () => {
    const { store, ports } = setup();
    try {
        for (const [name, params] of [["unknown", {}], ["list_tasks", []], ["list_tasks", { limit: null }], ["list_tasks", { limit: 0 }], ["list_tasks", { cursor: "bad" }], ["list_ready", { options: { cursor: "bad" } }], ["get_task", { ref: 4 }], ["create_task", { input: { title: 3 } }], ["create_todo", { input: { title: "x", parent: null } }], ["status", { extra: true }]] as const) {
            expect(runArcOperation(ports, name, params)).toMatchObject({ code: "invalid_request" });
        }
        expect(runArcOperation(ports, "create_task", { input: { title: "🦜".repeat(501) } })).toMatchObject({ code: "too_large" });
        expect(runArcOperation({ ...ports, store: () => { throw new Error("sqlite secret /private/path"); } }, "list_tasks", {})).toEqual({ code: "unavailable", message: "Arc operation failed" });
        expect(JSON.stringify(runArcOperation(ports, "list_tasks", {}))).not.toContain("body");
    } finally { store.close(); }
});

test("@core created session caps apply before store calls", () => {
    const calls: unknown[] = [];
    const store = {
        createTask: (input: unknown) => { calls.push(input); return input; },
        updateTask: (_ref: string, patch: unknown) => { calls.push(patch); return patch; },
        createTodo: (input: unknown) => { calls.push(input); return input; },
        updateTodo: (_ref: string, patch: unknown) => { calls.push(patch); return patch; },
    } as unknown as ArcStore;
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
    const valid = "🦜".repeat(200);
    const invalid = "🦜".repeat(201);
    for (const kind of ["task", "todo"] as const) {
        expect(runArcOperation(ports, `create_${kind}`, { input: { title: "crow", createdSession: valid } })).toHaveProperty("createdSession", valid);
        expect(runArcOperation(ports, `update_${kind}`, { ref: "mbp-1", patch: { createdSession: null } })).toHaveProperty("createdSession", null);
        expect(runArcOperation(ports, `create_${kind}`, { input: { title: "crow", createdSession: invalid } })).toMatchObject({ code: "too_large" });
        expect(runArcOperation(ports, `update_${kind}`, { ref: "mbp-1", patch: { createdSession: invalid } })).toMatchObject({ code: "too_large" });
    }
    expect(calls).toHaveLength(4);
});

test("@core project name caps apply before store calls", () => {
    const calls: string[] = [];
    const store = {
        createProject: (input: { name: string }) => { calls.push(input.name); return { name: input.name }; },
        updateProject: (_ref: string, patch: { name: string }) => { calls.push(patch.name); return { name: patch.name }; },
    } as unknown as ArcStore;
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
    for (const name of ["x".repeat(500), "🦜".repeat(500), `  ${"x".repeat(500)}  `]) {
        expect(runArcOperation(ports, "create_project", { input: { name } })).toMatchObject({ name });
        expect(runArcOperation(ports, "update_project", { ref: "project", patch: { name } })).toMatchObject({ name });
    }
    for (const name of ["x".repeat(501), "🦜".repeat(501)]) {
        expect(runArcOperation(ports, "create_project", { input: { name } })).toMatchObject({ code: "too_large" });
        expect(runArcOperation(ports, "update_project", { ref: "project", patch: { name } })).toMatchObject({ code: "too_large" });
    }
    expect(calls).toHaveLength(6);
});

test("@core SQLite failures return actionable unavailable errors", () => {
    const { store, ports } = setup();
    try {
        for (const [code, message] of [
            ["SQLITE_READONLY", "The Arc store is read-only. Make it writable, then restart the host."],
            ["SQLITE_READONLY_DBMOVED", "The Arc store is read-only. Make it writable, then restart the host."],
            ["SQLITE_FULL", "The disk containing the Arc store is full. Free disk space and try again."],
            ["SQLITE_IOERR_WRITE", "The Arc store encountered a disk I/O error. If the store file was moved, replaced or deleted, restart the host. Otherwise, check the disk and try again."],
        ] as const) {
            const failing = { ...ports, store: () => { throw Object.assign(new Error("private path"), { code }); } };
            expect(runArcOperation(failing, "list_tasks", {})).toEqual({ code: "unavailable", message });
        }
    } finally {
        store.close();
    }
});

test("@core typed store errors retain codes and unexpected errors are redacted", () => {
    const { store, ports } = setup();
    try {
        for (const code of ["invalid_request", "conflict", "too_large"] as const) {
            const failing = { ...ports, store: () => { throw new ArcStoreError(code, "known error"); } };
            expect(runArcOperation(failing, "list_tasks", {})).toEqual({ code, message: "known error" });
        }
        const missing = { ...ports, store: () => { throw new ArcStoreError("not_found", "private reference"); } };
        expect(runArcOperation(missing, "list_tasks", {})).toEqual({ code: "not_found", message: "Record not found. Check the ID or alias, or list records and retry." });
        const unexpected = { ...ports, store: () => { throw new Error("Task not found: private reference"); } };
        expect(runArcOperation(unexpected, "list_tasks", {})).toEqual({ code: "unavailable", message: "Arc operation failed" });
    } finally {
        store.close();
    }
});

test("@core real store place changes preserve identity on conflicts", () => {
    const { store, ports } = setup();
    let place = "mbp";
    const owner = {
        ...ports,
        setPlace: (next: string) => {
            store.setPlace(next);
            place = next;
            return { account: "nash", place };
        },
    };
    try {
        expect(runArcOperation(owner, "set_place", { place: "desk" })).toBeNull();
        expect(store.createTask({ title: "occupied" }).place).toBe("desk");
        expect(runArcOperation(owner, "set_place", { place: "other" })).toEqual({
            code: "conflict", message: "Arc store has records or aliases",
        });
        expect(place).toBe("desk");
        expect(store.createTask({ title: "still desk" }).place).toBe("desk");
    } finally {
        store.close();
    }
});

test("@core stale real store identity is a conflict", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-identity-"));
    const path = join(dir, "arc.sqlite");
    const first = openArcStore({ path, account: "nash", place: "mbp" });
    const second = openArcStore({ path, account: "nash", place: "mbp" });
    try {
        second.setPlace("desk");
        const ports: ArcOperationPorts = {
            store: () => first,
            identity: () => ({ account: "nash", place: "mbp" }),
            setPlace: place => {
                first.setPlace(place);
                return { account: "nash", place };
            },
        };
        expect(runArcOperation(ports, "set_place", { place: "other" })).toEqual({
            code: "conflict", message: "Arc store identity changed",
        });
        expect(second.createTask({ title: "current" }).place).toBe("desk");
    } finally {
        first.close();
        second.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core operation import uses the real store and rolls back oversized legacy records", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-ops-"));
    const source = join(dir, "source.sqlite");
    const db = new Database(source);
    db.exec(readFileSync(new URL("./legacy-schema.sql", import.meta.url), "utf8"));
    db.query("INSERT INTO issues (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run("old-1", "x".repeat(501), "2024-01-01", "2024-01-01");
    db.close();
    const { store, ports } = setup();
    const withImport = { ...ports, importSource: (path: string) => importArcDatabase(store, path) };
    try {
        expect(runArcOperation(withImport, "import", { source_path: source })).toMatchObject({ code: "too_large", message: "Legacy record old-1: title exceeds 500 characters (actual: 501)" });
        expect(store.listTasks().items).toHaveLength(0);
        const oldId = `旧 id ${"🦜".repeat(140)}\nend`;
        const changeId = new Database(source);
        changeId.query("UPDATE issues SET id = ?").run(oldId);
        changeId.close();
        expect(runArcOperation(withImport, "import", { source_path: source })).toEqual({
            code: "too_large", message: `Legacy record ${oldId}: title exceeds 500 characters (actual: 501)`,
        });
        expect(store.listTasks().items).toHaveLength(0);
        const update = new Database(source);
        update.query("UPDATE issues SET title = ?").run("short");
        update.close();
        expect(runArcOperation(withImport, "import", { source_path: source })).toMatchObject({ tasks: { imported: 1, skipped: 0 } });
        expect(store.getTask(oldId)).toMatchObject({ title: "short" });
        const withPlace = {
            ...withImport,
            setPlace: (place: string) => {
                store.setPlace(place);
                return { account: "nash", place };
            },
        };
        expect(runArcOperation(withPlace, "set_place", { place: "desk" })).toEqual({
            code: "conflict", message: "Arc store has records or aliases",
        });
        expect(store.getTask(oldId)).toMatchObject({ place: "mbp" });
        expect(runArcOperation(withImport, "import", { source_path: join(dir, "missing") })).toMatchObject({ code: "not_found" });
    } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("@core operation shapes reject invalid nested values and statuses", () => {
    const { store, ports } = setup();
    try {
        const operations = [
            "list_tasks", "get_task", "create_task", "update_task", "archive_task",
            "list_todos", "get_todo", "create_todo", "update_todo", "archive_todo",
            "list_projects", "get_project", "create_project", "update_project", "archive_project", "list_ready",
            "resolve_task_ref", "record_session", "import", "status", "set_place",
        ];
        for (const name of operations) {
            for (const params of [null, [], { unexpected: true }]) {
                expect(runArcOperation(ports, name, params)).toMatchObject({ code: "invalid_request" });
            }
        }
        const invalid: [string, unknown][] = [
            ["list_tasks", { options: null }], ["list_todos", { options: [] }],
            ["list_projects", { options: { extra: 1 } }], ["list_tasks", { limit: 1 }],
            ["list_tasks", { options: { limit: null } }], ["list_tasks", { options: { limit: 0 } }],
            ["list_tasks", { options: { limit: 1.5 } }], ["list_tasks", { options: { cursor: "bad" } }],
            ["list_tasks", { options: { order: "bad" } }], ["list_todos", { options: { kind: "bad" } }],
            ["list_projects", { options: { status: "bad" } }], ["create_task", { input: null }],
            ["create_task", { input: { title: "x", extra: true } }],
            ["update_task", { ref: "x", patch: { title: null } }],
            ["record_session", { ref: "x", sessionId: "s" }], ["import", { sourcePath: "x" }],
        ];
        for (const [name, params] of invalid) {
            expect(runArcOperation(ports, name, params)).toMatchObject({ code: "invalid_request" });
        }
        for (const status of ["draft", "ready", "in_progress", "blocked", "review", "done", "failed"] as const) {
            expect(runArcOperation(ports, "create_task", { input: { title: status, status } })).toMatchObject({ status });
            expect(runArcOperation(ports, "list_tasks", { options: { status } })).toHaveProperty("items");
        }
        for (const status of ["ready", "done"] as const) {
            expect(runArcOperation(ports, "create_todo", { input: { title: status, status } })).toMatchObject({ status });
        }
        for (const status of ["planned", "in_progress", "completed"] as const) {
            expect(runArcOperation(ports, "create_project", { input: { name: status, status } })).toMatchObject({ status });
        }
        expect(runArcOperation(ports, "create_todo", { input: { title: "bad", status: "failed" } } as never)).toMatchObject({ code: "invalid_request" });
        for (const length of [279, 280, 281]) {
            const brief = "🦜".repeat(length);
            store.createProject({ name: `brief-${length}`, brief });
            const page = runArcOperation(ports, "list_projects", {});
            if (!("items" in page)) throw new Error("list failed");
            const item = page.items.find(project => project.name === `brief-${length}`)!;
            expect(item.brief).toBe("🦜".repeat(Math.min(length, 280)));
            expect(item.briefTruncated).toBe(length > 280 ? true : undefined);
            expect(JSON.parse(JSON.stringify(item))).toEqual(item);
        }
    } finally {
        store.close();
    }
});

test("@core list page defaults and caps and writes stay distinct", () => {
    const { store, ports } = setup();
    try {
        for (let i = 0; i < 205; i++) {
            const result = runArcOperation(ports, "create_task", { input: { title: "same" } });
            expect(result).toHaveProperty("id");
        }
        const defaultPage = runArcOperation(ports, "list_tasks", {});
        const cappedPage = runArcOperation(ports, "list_tasks", { options: { limit: 500 } });
        if (!("items" in defaultPage) || !("items" in cappedPage)) throw new Error("list failed");
        expect(defaultPage.items).toHaveLength(50);
        expect(cappedPage.items).toHaveLength(200);
        expect(new Set(cappedPage.items.map(item => item.id)).size).toBe(200);
        expect(defaultPage.nextCursor).toBeString();
        expect(cappedPage.nextCursor).toBeString();
    } finally {
        store.close();
    }
});

test("@core operation ports support status, place, import and safe conflicts", () => {
    const { store, ports } = setup();
    try {
        expect(runArcOperation(ports, "status", {})).toEqual({ state: "ready", account: "nash", place: "mbp" });
        const absent = { ...ports, store: () => null };
        expect(runArcOperation(absent, "status", {})).toEqual({ state: "unavailable", reason: "Arc store is unavailable" });
        expect(runArcOperation(absent, "list_tasks", {})).toMatchObject({ code: "unavailable" });
        expect(runArcOperation(ports, "import", { source_path: "x" })).toMatchObject({ code: "invalid_request", message: "import is not supported here" });
        expect(runArcOperation(ports, "set_place", { place: "other" })).toMatchObject({ code: "invalid_request", message: "set_place is not supported here" });
        const counts = importCounts();
        counts.tasks.imported = 2;
        expect(runArcOperation({ ...ports, importSource: () => counts }, "import", { source_path: "x" })).toEqual(counts);
        expect(runArcOperation({ ...ports, importSource: () => { throw new ArcOperationException("conflict", "Different source identity"); } }, "import", { source_path: "x" })).toEqual({ code: "conflict", message: "Different source identity" });
        expect(runArcOperation({ ...ports, importSource: () => { throw new ArcStoreError("not_found", "Missing source: /example"); } }, "import", { source_path: "/example" })).toEqual({ code: "not_found", message: "Missing source: /example" });
        expect(runArcOperation({ ...ports, importSource: () => { throw new Error("sqlite secret /private/path"); } }, "import", { source_path: "x" })).toEqual({ code: "unavailable", message: "Arc operation failed" });
        expect(runArcOperation({ ...ports, importSource: () => { throw new ArcStoreError("too_large", "Legacy record old-1: title exceeds 500 characters"); } }, "import", { source_path: "x" })).toMatchObject({ code: "too_large", message: "Legacy record old-1: title exceeds 500 characters" });
        expect(runArcOperation({ ...ports, importSource: () => { throw new Error("Legacy record old-1: title exceeds 500 characters"); } }, "import", { source_path: "x" })).toEqual({ code: "unavailable", message: "Arc operation failed" });
        expect(runArcOperation({ ...ports, setPlace: place => ({ account: "nash", place }) }, "set_place", { place: "new" })).toBeNull();
        expect(store.createTask({ title: "unchanged" }).place).toBe("mbp");
    } finally { store.close(); }
});
