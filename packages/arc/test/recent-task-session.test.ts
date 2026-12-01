import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, runArcOperation } from "../src/index.ts";

test("recent task session resolves references and follows current project membership", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-recent-"));
    const path = join(dir, "store.sqlite");
    const store = openArcStore({ path, account: "nash", place: "mbp" });
    const db = new Database(path);
    try {
        const first = store.createProject({ name: "First" });
        const second = store.createProject({ name: "Second" });
        const target = store.createTask({ title: "Target", project: first.key });
        const older = store.createTask({ title: "Older", project: first.key });
        const newer = store.createTask({ title: "Newer", project: first.key });
        const standalone = store.createTask({ title: "Standalone" });
        const personalPeer = store.createTask({ title: "Personal peer" });
        const child = store.createTask({ title: "Child", parent: target.id });
        expect(store.getRecentTaskSession(target.id)).toBeNull();
        expect(store.getRecentTaskSession(child.id)).toBeNull();
        expect(store.getRecentTaskSession(standalone.id)).toBeNull();
        store.recordSession(personalPeer.id, "personal-session");
        store.recordSession(older.id, "z");
        store.recordSession(older.id, "a");
        store.recordSession(newer.id, "b");
        db.query("UPDATE task_sessions SET last_at = '2026-01-01' WHERE 1").run();
        db.query("INSERT INTO aliases (old_id, task_id) SELECT 'old-target', id FROM tasks WHERE number = ?").run(target.number);
        expect(store.getRecentTaskSession("old-target")).toEqual({ source: "project", sessionId: "a", lastAt: "2026-01-01" });
        expect(store.getRecentTaskSession(child.id)).toEqual({ source: "project", sessionId: "a", lastAt: "2026-01-01" });
        expect(store.getRecentTaskSession(standalone.id)).toEqual({ source: "project", sessionId: "personal-session", lastAt: "2026-01-01" });
        store.archiveTask(older.id);
        expect(store.getRecentTaskSession(target.shortId)?.sessionId).toBe("a");
        store.updateTask(older.id, { project: second.key });
        expect(store.getRecentTaskSession(target.id)?.sessionId).toBe("b");
        store.updateTask(newer.id, { project: second.key });
        expect(store.getRecentTaskSession(target.id)).toBeNull();
        expect(store.getRecentTaskSession(child.id)).toBeNull();
        store.recordSession(target.id, "z-own");
        store.recordSession(target.id, "a-own");
        db.query("UPDATE task_sessions SET last_at = '2025-01-01' WHERE task_id = (SELECT id FROM tasks WHERE number = ?)").run(target.number);
        expect(store.getRecentTaskSession(target.id)).toEqual({ source: "task", sessionId: "a-own", lastAt: "2025-01-01" });
        expect(() => store.getRecentTaskSession("missing")).toThrow("not found");
        expect(() => store.getRecentTaskSession("")).toThrow("reference");
        const ports = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
        expect(runArcOperation(ports, "get_recent_task_session", { ref: target.shortId })).toEqual({ source: "task", sessionId: "a-own", lastAt: "2025-01-01" });
        expect(runArcOperation(ports, "get_recent_task_session", { ref: "missing" })).toEqual({ code: "not_found", message: "Record not found. Check the ID or alias, or list records and retry." });
        expect(runArcOperation(ports, "get_recent_task_session", { ref: "" })).toMatchObject({ code: "invalid_request" });
        expect(runArcOperation(ports, "get_recent_task_session", { ref: target.id, extra: true })).toMatchObject({ code: "invalid_request" });
    } finally {
        db.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
