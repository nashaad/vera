import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";

test("@core task sessions page by session ID with scoped cursors", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-sessions-"));
    const file = join(dir, "store.sqlite");
    const store = openArcStore({ path: file, account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "task" });
        const other = store.createTask({ title: "other" });
        expect(store.listTaskSessions(task.id)).toEqual({ items: [], nextCursor: null });
        for (const id of ["a", "b", "c", "d"]) store.recordSession(task.id, id);
        store.recordSession(other.id, "other");
        const db = new Database(file);
        try {
            db.query("UPDATE task_sessions SET first_at = ?, last_at = ? WHERE session_id = ?")
                .run("first", "2026-01-01", "a");
            db.query("UPDATE task_sessions SET first_at = ?, last_at = ? WHERE session_id IN ('b', 'c', 'd')")
                .run("first", "2026-02-01");
        } finally { db.close(); }
        const first = store.listTaskSessions(task.id, { limit: 2 });
        expect(first.items).toEqual([
            { sessionId: "a", firstAt: "first", lastAt: "2026-01-01" },
            { sessionId: "b", firstAt: "first", lastAt: "2026-02-01" },
        ]);
        expect(first.nextCursor).not.toBeNull();
        store.recordSession(task.id, "b");
        const second = store.listTaskSessions(task.shortId, { limit: 2, cursor: first.nextCursor });
        expect(second.items.map(item => item.sessionId)).toEqual(["c", "d"]);
        expect(second.nextCursor).toBeNull();
        expect(() => store.listTaskSessions(other.id, { cursor: first.nextCursor })).toThrow("cursor");
        expect(() => store.listTaskSessions(task.id, { cursor: "invalid" })).toThrow("cursor");
        expect(() => store.listTaskSessions(task.id, { cursor: "x".repeat(2049) })).toThrow("cursor");
        for (const limit of [0, -1, 1.5, NaN, Infinity]) {
            expect(() => store.listTaskSessions(task.id, { limit })).toThrow("limit");
        }
        expect(() => store.listTaskSessions("missing")).toThrow("not found");
        expect(() => store.listTaskSessions("")).toThrow("reference");
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core task sessions default to 50, cap at 200, and page long session IDs", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-sessions-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "task" });
        for (let i = 0; i < 201; i++) store.recordSession(task.id, `session-${String(i).padStart(3, "0")}`);
        expect(store.listTaskSessions(task.id).items).toHaveLength(50);
        const page = store.listTaskSessions(task.id, { limit: 999 });
        expect(page.items).toHaveLength(200);
        expect(store.listTaskSessions(task.id, { cursor: page.nextCursor }).items).toHaveLength(1);
        const longTask = store.createTask({ title: "long" });
        store.recordSession(longTask.id, "a".repeat(3000));
        store.recordSession(longTask.id, "z");
        const db = new Database(join(dir, "store.sqlite"));
        try { db.query("UPDATE task_sessions SET last_at = ? WHERE task_id = (SELECT id FROM tasks WHERE number = ?)").run("same", longTask.number); }
        finally { db.close(); }
        const first = store.listTaskSessions(longTask.id, { limit: 1 });
        expect(first.items[0]?.sessionId).toHaveLength(3000);
        expect(first.nextCursor!.length).toBeLessThan(2048);
        expect(store.listTaskSessions(longTask.id, { limit: 1, cursor: first.nextCursor }).items[0]?.sessionId).toBe("z");
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
