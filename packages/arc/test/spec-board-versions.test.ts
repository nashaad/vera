import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";

test("@core comments leave task status unchanged and invalid kinds write nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-board-spec-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "task", status: "ready" });
        expect(store.addComment(task.id, { body: "note" }).kind).toBe("comment");
        expect(store.getTask(task.id)?.status).toBe("ready");
        expect(() => store.addComment(task.id, { body: "bad", commentKind: "bogus" } as never)).toThrow();
        expect(store.listComments(task.id).items.map(item => item.body)).toEqual(["note"]);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core body history keeps the head and rejects stale edits without writes", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-versions-spec-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        const author = { kind: "session", sessionId: "writer" } as const;
        const task = store.createTask({ title: "task", body: "first" }, { author });
        expect(store.listBodyVersions(task.id).items).toMatchObject([{ version: 1, author }]);
        for (const [index, body] of ["second", "third", "fourth"].entries()) {
            const version = index + 1;
            expect(store.getTask(task.id)?.body).toBe(store.getBodyVersion(task.id, version)?.body);
            store.updateTask(task.id, { body }, { baseVersion: version, author });
        }
        const before = store.listComments(task.id).items;
        expect(() => store.updateTask(task.id, { body: "stale" }, { baseVersion: 1 })).toThrow();
        expect(store.getTask(task.id)).toMatchObject({ body: "fourth", bodyVersion: 4 });
        expect(store.getBodyVersion(task.id, 4)?.body).toBe("fourth");
        expect(store.listBodyVersions(task.id).items).toHaveLength(4);
        expect(store.listComments(task.id).items).toEqual(before);
        store.updateTask(task.id, { title: "changed" });
        expect(store.getTask(task.id)?.bodyVersion).toBe(4);
        expect(store.listBodyVersions(task.id).items).toHaveLength(4);
        expect(store.listComments(task.id).items).toEqual(before);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core identical body edits keep history and still check the base version", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-identical-body-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "Chart", body: "Tides" });
        const events = store.listEvents().items;
        expect(store.updateTask(task.id, { body: "Tides" }, { baseVersion: 1 })).toEqual(task);
        expect(store.listBodyVersions(task.id).items).toHaveLength(1);
        expect(store.listComments(task.id).items).toEqual([]);
        expect(store.listEvents().items).toEqual(events);
        expect(() => store.updateTask(task.id, { body: "Tides" }, { baseVersion: 2 })).toThrow();
        const changed = store.updateTask(task.id, { body: "Tides", title: "Route" });
        expect(changed).toMatchObject({ title: "Route", bodyVersion: 1 });
        expect(store.listBodyVersions(task.id).items).toHaveLength(1);
        expect(store.listComments(task.id).items).toEqual([]);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core block rolls back when its comment cannot be written", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-block-spec-"));
    const file = join(dir, "store.sqlite");
    const store = openArcStore({ path: file, account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "task", status: "in_progress" });
        const { Database } = require("bun:sqlite") as typeof import("bun:sqlite");
        const db = new Database(file);
        try {
            db.exec("CREATE TRIGGER fail_block BEFORE INSERT ON comments BEGIN SELECT RAISE(ABORT, 'comment failed'); END");
            expect(() => store.transitionTask(task.id, "block", { reason: "waiting" })).toThrow("comment failed");
            expect(store.getTask(task.id)?.status).toBe("in_progress");
            expect(store.listComments(task.id).items).toEqual([]);
        } finally {
            db.close();
        }
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core updates of a missing task fail", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-status-spec-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        expect(() => store.updateTask("mbp-999", { title: "Missing chart" })).toThrow();
        expect(() => store.updateTask("mbp-999", { status: "ready" })).toThrow();
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
