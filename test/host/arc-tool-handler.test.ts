import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArcStoreError } from "../../packages/arc/src/errors.ts";
import { openArcStore } from "../../packages/arc/src/index.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import type { HostArcOwner } from "../../src/host/arc-operations.ts";
import type { HostArcDatabase } from "../../src/host/arc-store.ts";
import { executeArcTool } from "../../src/host/arc-tool-handler.ts";

const dirs: string[] = [];
const owners: HostArcOwner[] = [];

afterEach(() => {
    for (const owner of owners.splice(0)) owner.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(failLink = false) {
    const dir = mkdtempSync(join(tmpdir(), "arc-tool-"));
    dirs.push(dir);
    const owner = createHostArcOwner<HostArcDatabase>(join(dir, "arc.sqlite"), Promise.resolve(true), (path) => {
        const store = openArcStore({ path, account: "bird", place: "ship" });
        if (failLink) store.recordSession = () => { throw new Error("link failed"); };
        return { account: "bird", place: "ship", path, store, setPlace: () => {}, close: () => store.close() };
    });
    owners.push(owner);
    return owner;
}

async function call(owner: HostArcOwner, name: string, input: Record<string, unknown>, session: string | undefined = "session-one", signal = new AbortController().signal) {
    const result = await executeArcTool(owner, `arc_task_${name}`, input, session, signal);
    return { ...result, value: JSON.parse(result.output) };
}

describe("arc host tool adapter", () => {
    test("preserves project and parent epic invariants on session writes", async () => {
        const owner = setup();
        const store = (await owner.get()).store;
        const project = store.createProject({ name: "Voyage" });
        const other = store.createProject({ name: "Harbor" });
        const epic = store.createEpic({ project: project.key, name: "Reef" });
        const parent = (await call(owner, "create", { title: "Parent", epic: "Reef" }, "captain")).value;
        const child = (await call(owner, "create", { title: "Child", parent: parent.id }, "mate")).value;
        expect(parent).toMatchObject({ project: project.key, epic: epic.key, epic_name: "Reef", created_session: "captain" });
        expect(child).toMatchObject({ project: project.key, epic: epic.key, epic_name: "Reef", created_session: "mate" });
        expect((await call(owner, "list", { epic: epic.key })).value.items.map((item: { id: string }) => item.id).sort()).toEqual([parent.id, child.id].sort());
        expect((await call(owner, "create", { title: "Invalid", epic: null })).isError).toBe(true);
        expect((await call(owner, "create", { title: "Invalid", parent: parent.id, epic: epic.key })).isError).toBe(true);
        expect((await call(owner, "update", { ref: child.id, epic: null })).isError).toBe(true);
        expect((await call(owner, "update", { ref: child.id, project: other.key })).isError).toBe(true);
        const moved = await call(owner, "update", { ref: parent.id, project: other.key }, "navigator");
        expect(moved.value).toMatchObject({ project: other.key, epic: null, epic_name: null, session_linked: true });
        expect(store.getTask(child.id)).toMatchObject({ project: other.key, epic: null, epicName: null });
        expect((await call(owner, "update", { ref: parent.id, epic: epic.key }, "navigator")).value).toMatchObject({ project: project.key, epic: epic.key });
        expect(store.getTask(child.id)).toMatchObject({ project: project.key, epic: epic.key });
        expect((await call(owner, "update", { ref: parent.id, epic: null }, "navigator")).value.epic).toBeNull();
        expect(store.getTask(child.id)?.epic).toBeNull();
        expect(store.listTaskSessions(parent.id).items.map(item => item.sessionId).sort()).toEqual(["captain", "navigator"]);
        expect(store.listEvents({ task: parent.id }).items.at(-1)?.author).toEqual({ kind: "session", sessionId: "navigator" });
        expect((await call(owner, "update", { ref: parent.id, epic: epic.key }, "")).isError).toBe(true);
    });

    test("filters epic summaries and supports the breakdown lifecycle", async () => {
        const owner = setup();
        const store = (await owner.get()).store;
        const project = store.createProject({ name: "Voyage" });
        const epic = store.createEpic({ project: project.key, name: "Reef" });
        const task = (await call(owner, "create", { title: "Chart", epic: epic.key })).value;
        const plain = (await call(owner, "create", { title: "Plain" })).value;
        expect((await call(owner, "transition", { ref: task.id, transition: "breakdown" }, "planner")).value.status).toBe("needs_breakdown");
        const filtered = (await call(owner, "list", { epic: "Reef", status: "needs_breakdown" })).value;
        expect(filtered.items).toHaveLength(1);
        expect(filtered.items[0]).toMatchObject({ id: task.id, epic: epic.key, epic_name: "Reef" });
        expect((await call(owner, "list", { epic: epic.key })).value.items.map((item: { id: string }) => item.id)).toEqual([task.id]);
        expect((await call(owner, "list", { epic: null })).value.items).toContainEqual(expect.objectContaining({ id: plain.id, epic: null, epic_name: null }));
        expect((await call(owner, "transition", { ref: task.id, transition: "breakdown" }, "planner")).isError).toBe(true);
        expect((await call(owner, "transition", { ref: task.id, transition: "publish" }, "planner")).value.status).toBe("ready");
        expect((await call(owner, "list", { status: "needs_breakdown" })).value.items).toHaveLength(0);
        expect(store.listTaskSessions(task.id).items.map(item => item.sessionId).sort()).toEqual(["planner", "session-one"]);
    });
    test("writes use the host session, reads do not link, and homes stay isolated", async () => {
        const owner = setup();
        const other = setup();
        const created = await call(owner, "create", { title: "Crow chart", body: "🦜abc" });
        expect(created.value.session_linked).toBe(true);
        const id = created.value.id;
        const store = (await owner.get()).store;
        expect(store.getTask(id)?.createdSession).toBe("session-one");
        expect(store.listEvents({ task: id }).items[0]?.author).toEqual({ kind: "session", sessionId: "session-one" });
        expect((await call(other, "get", { ref: id })).isError).toBe(true);
        expect((await call(owner, "get", { ref: id, body_limit: 2 })).value.body_chunk).toBe("🦜a");
        const updated = await call(owner, "update", { ref: id, body: "new", base_version: created.value.body_version }, "session-two");
        expect(updated.value.session_linked).toBe(true);
        expect((await call(owner, "get", { ref: id, body_offset: 1, body_version: created.value.body_version })).value.error).toBe("conflict");
        const comment = await call(owner, "comment", { ref: id, body: "hello", comment_kind: "finding" }, "session-three");
        expect(comment.value.author.session_id).toBe("session-three");
        expect(comment.value.body).toBeUndefined();
        expect((await call(owner, "transition", { ref: id, transition: "publish" })).value.status).toBe("ready");
        expect((await call(owner, "record_session", { ref: id }, "session-four")).value.session_linked).toBe(true);
        expect(store.listTaskSessions(id).items.map(item => item.sessionId).sort()).toEqual(["session-four", "session-one", "session-three", "session-two"]);
    });

    test.each(["list", "comments"])("@core %s treats blank cursors as omitted and rejects invalid cursors", async name => {
        const owner = setup();
        const store = (await owner.get()).store;
        const task = store.createTask({ title: "Chart" });
        store.addComment(task.id, { body: "Reef" });
        const input = name === "comments" ? { ref: task.id } : {};
        const first = await call(owner, name, input);
        expect(first.isError).toBeUndefined();
        for (const cursor of ["", " \t\n"]) {
            expect(await call(owner, name, { ...input, cursor })).toEqual(first);
        }
        const bad = await call(owner, name, { ...input, cursor: "not-a-cursor" });
        expect(bad.isError).toBe(true);
        expect(bad.value.message).toContain("cursor");
    });

    test("pages comment bodies by code point and binds cursors to tasks", async () => {
        const owner = setup();
        const first = (await call(owner, "create", { title: "First" })).value.id;
        const second = (await call(owner, "create", { title: "Second" })).value.id;
        const store = (await owner.get()).store;
        store.addComment(first, { body: "a".repeat(8191) });
        store.addComment(first, { body: "🦜🦜z" });
        for (let i = 0; i < 22; i++) store.addComment(first, { body: String(i) });
        const page = (await call(owner, "comments", { ref: first })).value;
        expect(page.entries.length).toBe(2);
        expect(page.entries[1].body_chunk).toBe("🦜");
        expect(page.entries[1].body_complete).toBe(false);
        expect(page.next_body_offset).toBe(1);
        expect((await call(owner, "comments", { ref: second, cursor: page.next_cursor })).isError).toBe(true);
        let cursor = page.next_cursor;
        let offset: number | null = page.next_body_offset;
        const seen = [page.entries[0].body_chunk, page.entries[1].body_chunk];
        while (cursor !== null) {
            const next = (await call(owner, "comments", { ref: first, cursor, ...(offset === null ? {} : { body_offset: offset }) })).value;
            expect(next.entries.length).toBeGreaterThan(0);
            seen.push(...next.entries.map((entry: { body_chunk: string }) => entry.body_chunk));
            cursor = next.next_cursor;
            offset = next.next_body_offset;
        }
        expect(seen.join("|")).toBe(["a".repeat(8191), "🦜", "🦜z", ...Array.from({ length: 22 }, (_, i) => String(i))].join("|"));
    });

    test("rejects invalid input, todos, missing sessions and cancelled writes", async () => {
        const owner = setup();
        const store = (await owner.get()).store;
        const todo = store.createTodo({ title: "Todo" });
        expect((await call(owner, "get", { ref: todo.id })).value.error).toBe("not_found");
        expect((await call(owner, "create", { title: "x", sessionId: "forged" })).isError).toBe(true);
        expect((await call(owner, "create", { title: "x" }, "")).isError).toBe(true);
        const controller = new AbortController();
        controller.abort();
        expect((await call(owner, "create", { title: "x" }, "session", controller.signal)).isError).toBe(true);
        expect(store.listTasks().items).toHaveLength(0);
        expect((await call(owner, "list", { limit: 26 })).isError).toBe(true);
    });

    test("clears supported nullable task fields", async () => {
        const owner = setup();
        const created = await call(owner, "create", { title: "Chart", priority: 3, topic: "maps", assignee: "crow", due_at: "2026-11-30T12:00:00Z" });
        const result = await call(owner, "update", { ref: created.value.id, priority: null, topic: null, assignee: null, due_at: null });
        expect(result.isError).toBeUndefined();
        expect(result.value).toMatchObject({ priority: 0, topic: "", assignee: null, due_at: null });
    });

    test("lists task summaries in bounded pages without todos", async () => {
        const owner = setup();
        const store = (await owner.get()).store;
        for (let i = 0; i < 26; i++) store.createTask({ title: `Chart ${i}`, body: "hidden" });
        store.createTodo({ title: "Hidden todo" });
        const first = (await call(owner, "list", {})).value;
        expect(first.items).toHaveLength(20);
        expect(first.items[0].body).toBeUndefined();
        const second = (await call(owner, "list", { cursor: first.next_cursor, limit: 25 })).value;
        expect(second.items).toHaveLength(6);
        expect(second.next_cursor).toBeNull();
        expect(new Set([...first.items, ...second.items].map((item: { id: string }) => item.id)).size).toBe(26);
    });

    test("handles empty and exact-budget comment pages", async () => {
        const owner = setup();
        const id = (await call(owner, "create", { title: "Chart" })).value.id;
        expect((await call(owner, "comments", { ref: id })).value).toEqual({ entries: [], next_cursor: null, next_body_offset: null });
        const store = (await owner.get()).store;
        store.addComment(id, { body: "x".repeat(8192) });
        store.addComment(id, { body: "" });
        store.addComment(id, { body: "next" });
        const first = (await call(owner, "comments", { ref: id })).value;
        expect(first.entries).toHaveLength(1);
        expect(first.entries[0].body_complete).toBe(true);
        expect(first.next_body_offset).toBeNull();
        const next = (await call(owner, "comments", { ref: id, cursor: first.next_cursor })).value;
        expect(next.entries.map((entry: { body_chunk: string }) => entry.body_chunk)).toEqual(["", "next"]);
        expect(next.next_cursor).toBeNull();
    });

    test("uses the store keyset across the 20-entry boundary", async () => {
        const owner = setup();
        const id = (await call(owner, "create", { title: "Chart" })).value.id;
        const store = (await owner.get()).store;
        for (let i = 0; i < 21; i++) store.addComment(id, { body: String(i) });
        const first = (await call(owner, "comments", { ref: id })).value;
        expect(first.entries).toHaveLength(20);
        expect(first.next_body_offset).toBeNull();
        const second = (await call(owner, "comments", { ref: id, cursor: first.next_cursor })).value;
        expect(second.entries.map((entry: { body_chunk: string }) => entry.body_chunk)).toEqual(["20"]);
        expect(second.next_cursor).toBeNull();
    });

    test("bounds unavailable errors and leaves store details private", async () => {
        const owner = createHostArcOwner<HostArcDatabase>("unused", Promise.resolve(true), () => { throw new Error("/private/secret " + "x".repeat(2000)); });
        owners.push(owner);
        const result = await call(owner, "list", {});
        expect(result.value.error).toBe("unavailable");
        expect(result.output).not.toContain("/private/secret");
        expect(result.output.length).toBeLessThan(512);
    });

    test("reports a committed mutation when linking fails", async () => {
        const owner = setup(true);
        const result = await call(owner, "create", { title: "Committed" });
        expect(result.isError).toBeUndefined();
        expect(result.value.session_linked).toBe(false);
        expect(result.value.warning).toContain("committed");
        expect((await owner.get()).store.getTask(result.value.id)?.title).toBe("Committed");
    });

    test("explains invalid tool inputs and missing task references", async () => {
        const owner = setup();
        const task = (await call(owner, "create", { title: "Chart" })).value;
        const cases = [
            { name: "create", input: { title: " " }, words: ["title", "1", "500"] },
            { name: "create", input: { title: "🦜".repeat(501) }, words: ["title", "500"] },
            { name: "create", input: { title: "Chart", topic: "x".repeat(201) }, words: ["topic", "200"] },
            { name: "create", input: { title: "Chart", assignee: "x".repeat(201) }, words: ["assignee", "200"] },
            { name: "create", input: { title: "Chart", priority: 6 }, words: ["priority", "0", "5"] },
            { name: "list", input: { status: "unknown" }, words: ["status", "draft", "ready", "needs_breakdown"] },
            { name: "transition", input: { ref: task.id, transition: "unknown" }, words: ["transition", "publish", "breakdown", "unblock"] },
            { name: "comment", input: { ref: task.id, body: "Hello", comment_kind: "unknown" }, words: ["comment_kind", "decided", "status"] },
            { name: "create", input: { title: "Chart", body: "🦜".repeat(65537) }, words: ["body", "262144", "262148"] },
            { name: "comment", input: { ref: task.id, body: "a".repeat(65537) }, words: ["body", "65536", "65537"] },
        ];
        for (const scenario of cases) {
            const result = await call(owner, scenario.name, scenario.input);
            expect(result.isError).toBe(true);
            expect(result.value.error).toBe("invalid_request");
            for (const word of scenario.words) expect(result.value.message).toContain(word);
        }
        const missing = await call(owner, "get", { ref: "no-such-task" });
        expect(missing.value.error).toBe("not_found");
        expect(missing.value.message).toContain("ID or alias");
        expect(missing.value.message).toContain("arc_task_list");
    });

    test("uses snake case throughout tool results and retains versioned reads", async () => {
        const owner = setup();
        const created = (await call(owner, "create", { title: "Chart", body: "Reef" }, "captain")).value;
        expect(created).toMatchObject({
            project_name: "Personal",
            epic_name: null,
            created_session: "captain",
            body_version: 1,
            due_at: null,
            archived_at: null,
        });
        expect(typeof created.short_id).toBe("string");
        expect(typeof created.created_at).toBe("string");
        expect(typeof created.updated_at).toBe("string");
        const listed = (await call(owner, "list", {})).value;
        const read = (await call(owner, "get", { ref: created.id, body_limit: 2 })).value;
        expect(read).toMatchObject({ body_chunk: "Re", body_version: 1, next_body_offset: 2 });
        const updated = (await call(owner, "update", { ref: created.id, body: "Shore", base_version: read.body_version })).value;
        const conflict = await call(owner, "get", { ref: created.id, body_offset: 2, body_version: read.body_version });
        expect(conflict.value.error).toBe("conflict");
        expect(conflict.value.message).toContain("body_version");
        expect(conflict.value.message).toContain("retry");
        const transitioned = (await call(owner, "transition", { ref: created.id, transition: "publish" })).value;
        const comment = (await call(owner, "comment", { ref: created.id, body: "Harbor", comment_kind: "finding" }, "mate")).value;
        expect(comment).toMatchObject({ task_id: created.id, comment_kind: "finding", author: { kind: "session", session_id: "mate" } });
        const comments = (await call(owner, "comments", { ref: created.id })).value;
        expect(comments.entries.find((entry: { comment_kind: string }) => entry.comment_kind === "finding")).toMatchObject({ task_id: created.id, comment_kind: "finding", author: { kind: "session", session_id: "mate" } });
        const record = (await call(owner, "record_session", { ref: created.id })).value;
        const checkKeys = (value: unknown): void => {
            if (Array.isArray(value)) {
                for (const item of value) checkKeys(item);
            } else if (value !== null && typeof value === "object") {
                for (const [key, item] of Object.entries(value)) {
                    expect(key).not.toMatch(/[A-Z]/);
                    checkKeys(item);
                }
            }
        };
        for (const value of [created, listed, read, updated, transitioned, comment, comments, record, conflict.value]) checkKeys(value);
    });

    test("passes actionable workflow and epic errors through to the session", async () => {
        const owner = setup();
        const store = (await owner.get()).store;
        const task = (await call(owner, "create", { title: "Chart", body: "Old" })).value;
        const blocker = store.createTask({ title: "Find the reef" });
        store.addDependency(task.id, blocker.id);
        const invalid = await call(owner, "transition", { ref: task.id, transition: "start" });
        expect(invalid.value).toMatchObject({ error: "conflict", message: "This task is a draft, so it cannot be started. Allowed: publish, breakdown." });
        const finished = store.createTask({ title: "Finished", status: "done" });
        const noTransitions = await call(owner, "transition", { ref: finished.id, transition: "start" });
        expect(noTransitions.value).toEqual({ error: "conflict", message: "This task is done, so it cannot be started. No transitions are available from done." });
        await call(owner, "transition", { ref: task.id, transition: "publish" });
        const blocked = await call(owner, "transition", { ref: task.id, transition: "start" });
        expect(blocked.value.error).toBe("conflict");
        expect(blocked.value.message).toContain(blocker.shortId);
        expect(blocked.value.message).toContain(blocker.title);
        await call(owner, "update", { ref: task.id, body: "New", base_version: task.body_version });
        const stale = await call(owner, "update", { ref: task.id, body: "Stale", base_version: task.body_version });
        expect(stale.value.error).toBe("conflict");
        expect(stale.value.message).toContain("body_version: 2");
        expect(stale.value.message).toContain("retry");
        const firstProject = store.createProject({ name: "Harbor" });
        const secondProject = store.createProject({ name: "Voyage" });
        const firstEpic = store.createEpic({ project: firstProject.key, name: "Reef" });
        const secondEpic = store.createEpic({ project: secondProject.key, name: "Reef" });
        const ambiguous = await call(owner, "update", { ref: task.id, epic: "Reef" });
        expect(ambiguous.value.error).toBe("conflict");
        expect(ambiguous.value.message).toBe(`Epic name is ambiguous: ${firstEpic.key} (Harbor), ${secondEpic.key} (Voyage). Pass the epic's number.`);
    });

    test("adds a next step to store errors for unknown epic references", async () => {
        const owner = setup();
        const store = (await owner.get()).store;
        const task = store.createTask({ title: "Chart" });
        const missing = "Missing reef";
        const cases = [
            { name: "list", input: { epic: missing }, run: () => store.listTasks({ epic: missing }) },
            { name: "create", input: { title: "New chart", epic: missing }, run: () => store.createTask({ title: "New chart", epic: missing }) },
            { name: "update", input: { ref: task.id, epic: missing }, run: () => store.updateTask(task.id, { epic: missing }) },
        ];
        for (const scenario of cases) {
            let storeError: ArcStoreError | undefined;
            try {
                scenario.run();
            } catch (error) {
                if (!(error instanceof ArcStoreError)) throw error;
                storeError = error;
            }
            if (storeError === undefined) throw new Error("Expected a store error");
            expect(storeError.code).toBe("not_found");
            expect(storeError.message).toBe(`Epic not found: ${missing}`);
            const result = await call(owner, scenario.name, scenario.input);
            expect(result.isError).toBe(true);
            expect(result.value).toEqual({
                error: storeError.code,
                message: `${storeError.message}. Check the epic name or number and try again.`,
            });
        }
        expect(store.listTasks().items).toHaveLength(1);
        expect(store.getTask(task.id)?.epic).toBeNull();
    });
});
