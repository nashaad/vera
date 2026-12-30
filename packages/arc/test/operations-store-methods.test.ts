import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, runArcOperation } from "../src/index.ts";
import type { ArcOperationPorts } from "../src/index.ts";

const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
    const dir = mkdtempSync(join(tmpdir(), "arc-operation-store-"));
    dirs.push(dir);
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
    return { store, ports };
}

function savedInput(name: string) {
    return {
        name,
        filter: { status: "ready", maxPriority: 2 },
        view: { layout: "board" as const, groupBy: "project", order: "priority", properties: ["status"] },
    };
}

test("@core update task operation guards body versions", () => {
    const { store, ports } = setup();
    try {
        const task = store.createTask({ title: "Crow", body: "first" });
        expect(runArcOperation(ports, "update_task", { ref: task.id, patch: { body: "second" }, options: { baseVersion: 1 } }))
            .toMatchObject({ body: "second", bodyVersion: 2 });
        const before = store.listEvents().items.length;
        expect(runArcOperation(ports, "update_task", { ref: task.id, patch: { body: "stale" }, options: { baseVersion: 1 } }))
            .toMatchObject({ code: "conflict" });
        expect(store.getTask(task.id)).toMatchObject({ body: "second", bodyVersion: 2 });
        expect(store.listBodyVersions(task.id).items).toHaveLength(2);
        expect(store.listEvents().items).toHaveLength(before);
        for (const options of [null, { baseVersion: 0 }, { baseVersion: 1.5 }, { baseVersion: "2" }, { author: { kind: "import" } }]) {
            expect(runArcOperation(ports, "update_task", { ref: task.id, patch: { body: "bad" }, options }))
                .toMatchObject({ code: "invalid_request" });
        }
        expect(runArcOperation(ports, "update_task", { ref: task.id, patch: { body: "third" }, options: { baseVersion: 2 } }))
            .toMatchObject({ body: "third", bodyVersion: 3 });
        expect(runArcOperation(ports, "update_task", { ref: task.id, patch: { body: "fourth" } }))
            .toMatchObject({ body: "fourth", bodyVersion: 4 });
    } finally { store.close(); }
});

test("@core transition operation validates input and persists reasons", () => {
    const { store, ports } = setup();
    try {
        const task = store.createTask({ title: "Crow", status: "in_progress" });
        expect(runArcOperation(ports, "transition_task", { ref: task.id, transition: "block", reason: "waiting" }))
            .toMatchObject({ id: task.id, status: "blocked" });
        expect(store.listComments(task.id).items).toMatchObject([{ kind: "block", body: "waiting" }]);
        expect(runArcOperation(ports, "transition_task", { ref: "mbp-999", transition: "publish" })).toMatchObject({ code: "not_found" });
        expect(runArcOperation(ports, "transition_task", { ref: task.id, transition: "unknown" })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "transition_task", { ref: task.id, transition: "unblock", reason: "x".repeat(65537) })).toMatchObject({ code: "too_large" });
        expect(runArcOperation(ports, "transition_task", { ref: task.id, transition: "unblock", options: { author: { kind: "import" } } }))
            .toMatchObject({ code: "invalid_request" });
        expect(store.listComments(task.id).items[0]?.author).toEqual({ kind: "user", sessionId: null });
    } finally { store.close(); }
});

test("@core dependency operations write and page both directions", () => {
    const { store, ports } = setup();
    try {
        const root = store.createTask({ title: "Root" });
        const other = store.createTask({ title: "Other" });
        const first = store.createTask({ title: "First", body: "private" });
        const second = store.createTask({ title: "Second" });
        for (const task of [first, second]) {
            expect(runArcOperation(ports, "add_dependency", { ref: root.id, dependency: task.id })).toBeNull();
            expect(runArcOperation(ports, "add_dependency", { ref: task.id, dependency: other.id })).toBeNull();
        }
        for (const [name, ref] of [["list_dependencies", root.id], ["list_dependents", other.id]] as const) {
            const page = runArcOperation(ports, name, { ref, options: { limit: 1, order: "oldest" } });
            if (!("items" in page)) throw new Error("Expected dependency page");
            expect(page.items).toHaveLength(1);
            expect(page.items[0]).not.toHaveProperty("body");
            expect(page.nextCursor).toBeString();
            const next = runArcOperation(ports, name, { ref, options: { limit: 1, order: "oldest", cursor: page.nextCursor } });
            if (!("items" in next)) throw new Error("Expected next dependency page");
            expect(next.items[0]?.id).not.toBe(page.items[0]?.id);
            expect(next.nextCursor).toBeNull();
            expect(runArcOperation(ports, name, { ref: "mbp-999" })).toMatchObject({ code: "not_found" });
            expect(runArcOperation(ports, name, { ref, options: { limit: 0 } })).toMatchObject({ code: "invalid_request" });
        }
        expect(runArcOperation(ports, "remove_dependency", { ref: root.id, dependency: first.id })).toBeNull();
        expect(store.listDependencies(root.id).items.map(item => item.id)).toEqual([second.id]);
        for (const name of ["add_dependency", "remove_dependency"] as const) {
            expect(runArcOperation(ports, name, { ref: root.id, dependency: "mbp-999" })).toMatchObject({ code: "not_found" });
            expect(runArcOperation(ports, name, { ref: root.id, dependency: 3 })).toMatchObject({ code: "invalid_request" });
            expect(runArcOperation(ports, name, { ref: root.id, dependency: first.id, options: { author: { kind: "import" } } }))
                .toMatchObject({ code: "invalid_request" });
        }
    } finally { store.close(); }
});

test("@core comments, body versions and events page through the operation layer", () => {
    const { store, ports } = setup();
    try {
        const task = store.createTask({ title: "Crow", body: "first", topic: "sailing" });
        store.updateTask(task.id, { body: "second" }, { baseVersion: 1 });
        expect(runArcOperation(ports, "add_comment", { ref: task.id, input: { body: "one", commentKind: "decided" } }))
            .toMatchObject({ taskId: task.id, body: "one", commentKind: "decided" });
        expect(runArcOperation(ports, "add_comment", { ref: task.id, input: { body: "two", commentKind: "decided" } })).toHaveProperty("id");
        expect(runArcOperation(ports, "add_comment", { ref: "mbp-999", input: { body: "x" } })).toMatchObject({ code: "not_found" });
        expect(runArcOperation(ports, "add_comment", { ref: task.id, input: { body: 1 } })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "add_comment", { ref: task.id, input: { body: "x".repeat(65537) } })).toMatchObject({ code: "too_large" });
        expect(runArcOperation(ports, "add_comment", { ref: task.id, input: { body: "x" }, options: { author: { kind: "import" } } }))
            .toMatchObject({ code: "invalid_request" });
        expect(store.listComments(task.id).items[0]?.author).toEqual({ kind: "user", sessionId: null });
        for (const name of ["list_comments", "list_body_versions"] as const) {
            const page = runArcOperation(ports, name, { ref: task.id, options: { limit: 1 } });
            if (!("items" in page)) throw new Error("Expected page");
            expect(page.items).toHaveLength(1);
            expect(page.nextCursor).toBeString();
            const next = runArcOperation(ports, name, { ref: task.id, options: { limit: 1, cursor: page.nextCursor } });
            if (!("items" in next)) throw new Error("Expected next page");
            expect(next.items).toHaveLength(1);
            expect(next.items[0]).not.toEqual(page.items[0]);
            expect(runArcOperation(ports, name, { ref: "mbp-999" })).toMatchObject({ code: "not_found" });
            expect(runArcOperation(ports, name, { ref: task.id, options: { limit: 0 } })).toMatchObject({ code: "invalid_request" });
        }
        expect(runArcOperation(ports, "get_body_version", { ref: task.id, version: 1 })).toMatchObject({ version: 1, body: "first" });
        expect(runArcOperation(ports, "get_body_version", { ref: task.id, version: 999 })).toBeNull();
        expect(runArcOperation(ports, "get_body_version", { ref: "mbp-999", version: 1 })).toBeNull();
        expect(runArcOperation(ports, "get_body_version", { ref: task.id, version: 0 })).toMatchObject({ code: "invalid_request" });
        const events = runArcOperation(ports, "list_events", { options: { task: task.id, limit: 1 } });
        if (!("items" in events)) throw new Error("Expected event page");
        expect(events.items).toHaveLength(1);
        expect(events.nextCursor).toBeString();
        const nextEvents = runArcOperation(ports, "list_events", { options: { task: task.id, limit: 1, cursor: events.nextCursor } });
        if (!("items" in nextEvents)) throw new Error("Expected next event page");
        expect(nextEvents.items[0]!.seq).toBeGreaterThan(events.items[0]!.seq);
        expect(runArcOperation(ports, "list_events", { options: { task: "mbp-999" } })).toMatchObject({ code: "not_found" });
        expect(runArcOperation(ports, "list_events", { options: { afterSequence: -1 } })).toMatchObject({ code: "invalid_request" });
        const comments = runArcOperation(ports, "list_events", { options: { kinds: ["comment"] } });
        if (!("items" in comments)) throw new Error("Expected events");
        expect(comments.items.map(event => event.kind)).toEqual(["comment", "comment"]);
        expect(runArcOperation(ports, "list_events", { options: { kinds: ["unknown"] } })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "list_events", { options: { kinds: ["comment", 1] } })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "list_events", { options: { afterSequence: 1, cursor: events.nextCursor } })).toMatchObject({ code: "invalid_request" });
    } finally { store.close(); }
});

test("@core saved filters keep an exact priority across a store reopen", () => {
    const { store, ports } = setup();
    const path = join(dirs.at(-1)!, "store.sqlite");
    const saved = [0, 3, 5].map(priority => {
        const input = { ...savedInput(`P${priority}`), filter: { priority, openOnly: priority !== 3 } };
        const created = runArcOperation(ports, "create_saved_filter", { input });
        expect(created).toMatchObject(input);
        if (!("id" in created)) throw new Error("Expected saved filter");
        return { id: created.id, input };
    });
    store.close();
    const reopened = openArcStore({ path, account: "nash", place: "mbp" });
    const again: ArcOperationPorts = { store: () => reopened, identity: ports.identity };
    try {
        for (const { id, input } of saved) {
            expect(runArcOperation(again, "get_saved_filter", { id })).toMatchObject(input);
            const updated = { ...input, filter: { priority: 1 } };
            expect(runArcOperation(again, "update_saved_filter", { id, input: updated })).toMatchObject(updated);
            expect(reopened.getSavedFilter(id)).toMatchObject(updated);
            for (const priority of [-1, 6, 1.5, "2", null]) {
                expect(runArcOperation(again, "update_saved_filter", { id, input: { ...input, filter: { priority } } }))
                    .toEqual({ code: "invalid_request", message: "Invalid priority. Use an integer from 0 to 5." });
            }
        }
    } finally { reopened.close(); }
});

test("@core saved filter operations validate and persist criteria and views", () => {
    const { store, ports } = setup();
    try {
        const input = savedInput("Alpha");
        const created = runArcOperation(ports, "create_saved_filter", { input });
        if (!("id" in created)) throw new Error("Expected saved filter");
        expect(created).toMatchObject(input);
        expect(runArcOperation(ports, "get_saved_filter", { id: created.id })).toEqual(created);
        expect(runArcOperation(ports, "get_saved_filter", { id: 99999 })).toBeNull();
        const updated = savedInput("Beta");
        expect(runArcOperation(ports, "update_saved_filter", { id: created.id, input: updated })).toMatchObject(updated);
        expect(store.getSavedFilter(created.id)).toMatchObject(updated);
        expect(runArcOperation(ports, "create_saved_filter", { input: savedInput("Gamma") })).toHaveProperty("id");
        const page = runArcOperation(ports, "list_saved_filters", { options: { limit: 1 } });
        if (!("items" in page)) throw new Error("Expected filter page");
        expect(page.items).toHaveLength(1);
        expect(page.nextCursor).toBeString();
        const next = runArcOperation(ports, "list_saved_filters", { options: { limit: 1, cursor: page.nextCursor } });
        if (!("items" in next)) throw new Error("Expected next filter page");
        expect(next.items[0]?.id).not.toBe(page.items[0]?.id);
        expect(next.nextCursor).toBeNull();
        for (const name of ["create_saved_filter", "update_saved_filter"] as const) {
            const params = (value: unknown) => name === "create_saved_filter" ? { input: value } : { id: created.id, input: value };
            for (const filter of [{ unknown: true }, { status: "unknown" }, { maxPriority: 9 }, { status: ["ready"] }]) {
                expect(runArcOperation(ports, name, params({ ...input, filter }))).toMatchObject({ code: "invalid_request" });
            }
            expect(runArcOperation(ports, name, params({ ...input, view: { ...input.view, layout: "grid" } }))).toMatchObject({ code: "invalid_request" });
            expect(runArcOperation(ports, name, params({ ...input, view: { ...input.view, order: "x".repeat(4097) } }))).toMatchObject({ code: "too_large" });
            for (const longName of ["x".repeat(257), "é".repeat(129)]) {
                expect(runArcOperation(ports, name, params({ ...input, name: longName })))
                    .toMatchObject({ code: "too_large", message: "Filter name is too long (maximum 256 bytes)" });
            }
        }
        const maxFilterValue = 65536 - Buffer.byteLength(JSON.stringify({ assignee: "" }));
        const filterAtCap = { ...input, name: "At cap", filter: { assignee: "x".repeat(maxFilterValue) } };
        expect(runArcOperation(ports, "create_saved_filter", { input: filterAtCap })).toMatchObject({ name: "At cap" });
        expect(runArcOperation(ports, "create_saved_filter", { input: { ...filterAtCap, filter: { assignee: "x".repeat(maxFilterValue + 1) } } }))
            .toMatchObject({ code: "too_large" });
        expect(runArcOperation(ports, "create_saved_filter", { input: { ...filterAtCap, filter: { assignee: "\n".repeat(Math.floor(maxFilterValue / 2)) } } }))
            .toMatchObject({ name: "At cap" });
        expect(runArcOperation(ports, "create_saved_filter", { input: { ...filterAtCap, filter: { assignee: "\n".repeat(Math.floor(maxFilterValue / 2) + 1) } } }))
            .toMatchObject({ code: "too_large" });
        expect(runArcOperation(ports, "create_saved_filter", { input: { ...filterAtCap, filter: { assignee: "🦜".repeat(Math.floor(maxFilterValue / 4)) } } }))
            .toMatchObject({ name: "At cap" });
        expect(runArcOperation(ports, "create_saved_filter", { input: { ...filterAtCap, filter: { assignee: "\ud800".repeat(Math.floor(maxFilterValue / 6) + 1) } } }))
            .toMatchObject({ code: "too_large" });
        const emptyOrder = { ...input.view, order: "" };
        const maxOrder = 4096 - Buffer.byteLength(JSON.stringify(emptyOrder));
        expect(runArcOperation(ports, "create_saved_filter", { input: { ...input, view: { ...emptyOrder, order: "x".repeat(maxOrder) } } }))
            .toMatchObject({ name: "Alpha" });
        expect(runArcOperation(ports, "create_saved_filter", { input: { ...input, view: { ...emptyOrder, order: "x".repeat(maxOrder + 1) } } }))
            .toMatchObject({ code: "too_large" });
        expect(runArcOperation(ports, "create_saved_filter", { input: { ...input, filter: { session: "x".repeat(201) } } }))
            .toMatchObject({ code: "too_large" });
        expect(runArcOperation(ports, "create_saved_filter", { input: { ...input, view: { ...input.view, extra: true } } }))
            .toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "update_saved_filter", { id: 99999, input })).toMatchObject({ code: "not_found" });
        expect(runArcOperation(ports, "get_saved_filter", { id: 0 })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "list_saved_filters", { options: { limit: 0 } })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "delete_saved_filter", { id: created.id })).toBeNull();
        expect(runArcOperation(ports, "get_saved_filter", { id: created.id })).toBeNull();
        expect(runArcOperation(ports, "delete_saved_filter", { id: created.id })).toMatchObject({ code: "not_found" });
        expect(runArcOperation(ports, "delete_saved_filter", { id: "bad" })).toMatchObject({ code: "invalid_request" });
    } finally { store.close(); }
});

test("@core task session operation pages the linked sessions", () => {
    const { store, ports } = setup();
    try {
        const task = store.createTask({ title: "Crow" });
        const other = store.createTask({ title: "Ship" });
        store.recordSession(task.id, "a".repeat(3000));
        store.recordSession(task.id, "deck");
        const first = runArcOperation(ports, "list_task_sessions", { ref: task.id, options: { limit: 1 } });
        if (!("items" in first)) throw new Error("Expected session page");
        expect(first.items).toHaveLength(1);
        expect(first.items[0]).toMatchObject({ sessionId: "a".repeat(3000), firstAt: expect.any(String), lastAt: expect.any(String) });
        expect(first.nextCursor).toBeString();
        expect(first.nextCursor!.length).toBeLessThan(2048);
        const second = runArcOperation(ports, "list_task_sessions", { ref: task.shortId, options: { limit: 1, cursor: first.nextCursor } });
        if (!("items" in second)) throw new Error("Expected next session page");
        expect(second.items.map(item => item.sessionId)).toEqual(["deck"]);
        expect(second.nextCursor).toBeNull();
        expect(runArcOperation(ports, "list_task_sessions", { ref: other.id })).toEqual({ items: [], nextCursor: null });
        expect(runArcOperation(ports, "list_task_sessions", { ref: other.id, options: { cursor: first.nextCursor } }))
            .toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "list_task_sessions", { ref: "mbp-999" })).toMatchObject({ code: "not_found" });
        expect(runArcOperation(ports, "list_task_sessions", { ref: task.id, options: { limit: 0 } })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "list_task_sessions", { ref: task.id, options: { order: "newest" } })).toMatchObject({ code: "invalid_request" });
    } finally { store.close(); }
});

test("@core project counts group and page active and archived projects", () => {
    const { store, ports } = setup();
    try {
        store.createProject({ name: "Crow" });
        store.createProject({ name: "Ship" });
        store.createProject({ name: "Sea", status: "in_progress" });
        const archived = store.createProject({ name: "Port", status: "completed" });
        store.archiveProject(archived.key);
        const count = (options: unknown) => runArcOperation(ports, "count_projects", { options, groupBy: "status" });
        expect(count({})).toEqual({ groups: [{ key: "planned", count: 2 }, { key: "in_progress", count: 2 }], nextCursor: null });
        expect(count({ includeArchived: true, limit: 999 })).toEqual({ groups: [{ key: "planned", count: 2 }, { key: "in_progress", count: 2 }, { key: "completed", count: 1 }], nextCursor: null });
        expect(count({ status: "completed" })).toEqual({ groups: [], nextCursor: null });
        expect(count({ status: "completed", includeArchived: true })).toEqual({ groups: [{ key: "completed", count: 1 }], nextCursor: null });
        const first = count({ limit: 1 });
        if (first === null || typeof first !== "object" || !("groups" in first)) throw new Error("Expected group page");
        expect(first.groups).toEqual([{ key: "planned", count: 2 }]);
        expect(first.nextCursor).toBeString();
        expect(count({ limit: 1, cursor: first.nextCursor })).toEqual({ groups: [{ key: "in_progress", count: 2 }], nextCursor: null });
        expect(count({ includeArchived: true, cursor: first.nextCursor })).toMatchObject({ code: "invalid_request" });
        for (const options of [{ limit: 0 }, { cursor: "bad" }, { cursor: "x".repeat(2049) }, { status: "ready" }, { includeArchived: "yes" }, { order: "due" }, { extra: true }]) {
            expect(count(options)).toMatchObject({ code: "invalid_request" });
        }
        expect(runArcOperation(ports, "count_projects", { options: {}, groupBy: "place" })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "count_projects", { groupBy: "status" })).toMatchObject({ code: "invalid_request" });
    } finally { store.close(); }
});

test("@core aggregate operations validate groups and page counts", () => {
    const { store, ports } = setup();
    try {
        const project = store.createProject({ name: "Ship" });
        store.createTask({ title: "Draft", project: project.key, status: "draft" });
        store.createTask({ title: "Done", project: project.key, status: "done" });
        store.createTodo({ title: "Ready", status: "ready" });
        store.createTodo({ title: "Done todo", status: "done" });
        for (const name of ["count_tasks", "count_todos"] as const) {
            const page = runArcOperation(ports, name, { options: { limit: 1 }, groupBy: "status" });
            if (!("groups" in page)) throw new Error("Expected group page");
            expect(page.groups).toHaveLength(1);
            expect(page.nextCursor).toBeString();
            const next = runArcOperation(ports, name, { options: { limit: 1, cursor: page.nextCursor }, groupBy: "status" });
            if (!("groups" in next)) throw new Error("Expected next group page");
            expect(next.groups).toHaveLength(1);
            expect(next.groups[0]?.key).not.toBe(page.groups[0]?.key);
            expect(next.nextCursor).toBeNull();
            expect(runArcOperation(ports, name, { options: {}, groupBy: "unknown" })).toMatchObject({ code: "invalid_request" });
            expect(runArcOperation(ports, name, { options: { limit: 0 }, groupBy: "status" })).toMatchObject({ code: "invalid_request" });
            expect(runArcOperation(ports, name, { options: { parent: "mbp-999" }, groupBy: "status" })).toMatchObject({ code: "not_found" });
        }
        expect(runArcOperation(ports, "count_todos", { options: {}, groupBy: "project" })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "count_tasks", { groupBy: "status" })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "count_tasks", { options: {}, group_by: "status" })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "project_progress", { refs: [project.key] })).toEqual([{ project: project.key, total: 2, done: 1 }]);
        expect(runArcOperation(ports, "project_progress", { refs: [] })).toEqual([]);
        expect(runArcOperation(ports, "project_progress", { refs: ["missing"] })).toMatchObject({ code: "not_found" });
        expect(runArcOperation(ports, "project_progress", { refs: [project.key, project.key] })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "project_progress", { refs: [project.name, project.name] })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "project_progress", { refs: [project.key, project.name] })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "project_progress", { refs: Array.from({ length: 201 }, (_, i) => i + 1) })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "project_progress", { refs: [null] })).toMatchObject({ code: "invalid_request" });
    } finally { store.close(); }
});
