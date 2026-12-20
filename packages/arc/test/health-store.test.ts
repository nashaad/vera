import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, runArcOperation } from "../src/index.ts";
import type { ArcOperationPorts, ArcStore } from "../src/index.ts";
import type { HealthReport } from "../src/health/report-types.ts";

const dirs: string[] = [];
const identity = { account: "nash", place: "mbp" };
const WARNING_KEY = "recurring_failure:0123456789abcdef";
const PAST = "2020-01-01T00:00:00.000Z";

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-health-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}

function future(ms: number): string {
    return new Date(Date.now() + ms).toISOString();
}

function report(summary = "Quiet week"): HealthReport {
    return {
        assessedAt: "2026-12-19T10:00:00.000Z", provider: "test", model: "fixed", status: "watch", summary,
        counts: { open: 2, byPriority: [0, 1, 0, 0, 1], inProgress: 0, blocked: 0, queued: 1 },
        warnings: [{
            key: WARNING_KEY, kind: "recurring_failure", basis: "inferred", title: "Repeats", explanation: "Failed twice",
            taskIds: ["mbp-1"], moreTasks: 0,
        }],
        chains: [{ tasks: ["mbp-1", "mbp-2"] }],
        outside: [{ id: "todo-1", waiting: ["mbp-1"] }],
        possibleLinks: [],
        related: [],
        suggestions: [],
        proposedPriorities: [],
        sources: {
            openTasks: 2, finishedTasks: 0, bodiesRead: [],
            omitted: { openTasks: 0, finishedTasks: 0, bodies: 0, shortenedBodies: 0, shortenedNotes: [], omittedNotes: [] },
            notes: [], eventSequence: 3, dropped: 0,
        },
    };
}

function rawDb(file: string, readonly = false): Database {
    return new Database(file, readonly ? { readonly: true } : undefined);
}

function snapshot(file: string) {
    const db = rawDb(file, true);
    try {
        return {
            tasks: db.query("SELECT * FROM tasks ORDER BY rowid").all(),
            queue: db.query("SELECT * FROM task_queue ORDER BY rowid").all(),
            versions: db.query("SELECT * FROM body_versions ORDER BY rowid").all(),
            events: db.query("SELECT * FROM events ORDER BY rowid").all(),
        };
    } finally {
        db.close();
    }
}

function ports(store: ArcStore): ArcOperationPorts {
    return { store: () => store, identity: () => identity };
}

test("@core migration from version 11 keeps tasks, queue and saved filters", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const task = store.createTask({ title: "Kept" });
    store.enqueueTask(task.shortId);
    store.createSavedFilter({ name: "Ready", filter: { status: "ready" }, view: { layout: "list", groupBy: null, order: "priority", properties: [] } });
    store.close();
    const db = rawDb(file);
    db.exec("DROP TABLE health_marks; DROP TABLE health_report; PRAGMA user_version = 11");
    db.close();
    for (let open = 0; open < 2; open++) {
        const reopened = openArcStore({ path: file, ...identity });
        expect(reopened.getHealth()).toEqual({ report: null, marks: [] });
        expect(reopened.listTasks().items.map(item => item.shortId)).toEqual([task.shortId]);
        expect(reopened.listQueue().items.map(item => item.shortId)).toEqual([task.shortId]);
        expect(reopened.listSavedFilters().items.map(item => item.name)).toEqual(["Ready"]);
        reopened.close();
    }
    const check = rawDb(file, true);
    expect(check.query("PRAGMA user_version").get()).toEqual({ user_version: 12 });
    check.close();
});

test("@core a saved health report replaces the last one and survives reopen", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    expect(store.getHealth().report).toBeNull();
    store.saveHealthReport(report("First"));
    store.saveHealthReport(report("Second"));
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.getHealth().report).toEqual(report("Second"));
    store.close();
});

test("@core an oversized health report is refused and the saved report is kept", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    store.saveHealthReport(report("Kept"));
    const big = report("x".repeat(1024 * 1024));
    expect(() => store.saveHealthReport(big)).toThrow("larger than 1 MiB");
    expect(store.getHealth().report?.summary).toBe("Kept");
    store.close();
});

test("@core a health report of the wrong shape is refused", () => {
    const store = openArcStore({ path: ":memory:", ...identity });
    expect(() => store.saveHealthReport({ ...report(), status: "red" } as never)).toThrow("Invalid health report");
    expect(() => store.saveHealthReport({ ...report(), counts: {} } as never)).toThrow("Invalid health report");
    expect(() => store.saveHealthReport("text" as never)).toThrow("Invalid health report");
    expect(store.getHealth().report).toBeNull();
    store.close();
});

test("@core warning marks are set, replaced, cleared and cleared twice", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const first = store.setHealthMark({ kind: "warning", key: WARNING_KEY, until: null });
    expect(first).toMatchObject({ kind: "warning", key: WARNING_KEY, until: null });
    const later = future(60_000);
    store.setHealthMark({ kind: "warning", key: WARNING_KEY, until: later });
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.getHealth().marks).toEqual([expect.objectContaining({ kind: "warning", key: WARNING_KEY, until: later })]);
    store.clearHealthMark("warning", WARNING_KEY);
    store.clearHealthMark("warning", WARNING_KEY);
    expect(store.getHealth().marks).toEqual([]);
    store.close();
});

test("@core expired marks are ignored on read and deleted on the next write", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const db = rawDb(file);
    db.query("INSERT INTO health_marks (kind, key, until, created_at) VALUES ('warning', ?, ?, ?)").run(WARNING_KEY, PAST, PAST);
    db.close();
    expect(store.getHealth().marks).toEqual([]);
    const countRows = () => {
        const check = rawDb(file, true);
        const count = check.query("SELECT COUNT(*) AS n FROM health_marks").get();
        check.close();
        return count;
    };
    expect(countRows()).toEqual({ n: 1 });
    store.setHealthMark({ kind: "warning", key: "other_key:0123456789abcdef", until: null });
    expect(countRows()).toEqual({ n: 1 });
    store.close();
});

test("@core a mark until a time in the past or an unknown task is refused", () => {
    const store = openArcStore({ path: ":memory:", ...identity });
    const task = store.createTask({ title: "Real" });
    expect(() => store.setHealthMark({ kind: "warning", key: WARNING_KEY, until: PAST })).toThrow("must be in the future");
    expect(() => store.setHealthMark({ kind: "task", key: "mbp-999", until: null })).toThrow("Task not found");
    expect(() => store.setHealthMark({ kind: "warning", key: "bad", until: null })).toThrow("Invalid warning key");
    expect(store.setHealthMark({ kind: "task", key: task.shortId, until: null })).toMatchObject({ kind: "task", key: task.shortId });
    store.close();
});

test("@core the mark cap refuses a new mark but still replaces an existing one", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    store.close();
    const db = rawDb(file);
    const insert = db.query("INSERT INTO health_marks (kind, key, until, created_at) VALUES ('warning', ?, NULL, ?)");
    db.transaction(() => {
        for (let index = 0; index < 2000; index++) {
            insert.run(`warn_key:${index.toString(16).padStart(16, "0")}`, PAST);
        }
    })();
    db.close();
    const full = openArcStore({ path: file, ...identity });
    expect(() => full.setHealthMark({ kind: "warning", key: WARNING_KEY, until: null })).toThrow("Restore some first");
    expect(full.setHealthMark({ kind: "warning", key: "warn_key:0000000000000000", until: future(60_000) }).until).not.toBeNull();
    full.clearHealthMark("warning", "warn_key:0000000000000001");
    expect(full.setHealthMark({ kind: "warning", key: WARNING_KEY, until: null }).key).toBe(WARNING_KEY);
    expect(full.getHealth().marks).toHaveLength(2000);
    full.close();
});

test("@core setting or clearing a task mark leaves tasks, queue, versions and events as they were", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const task = store.createTask({ title: "Watched", body: "first body" });
    store.createTask({ title: "Other", body: "other body" });
    store.enqueueTask(task.shortId);
    store.updateTask(task.shortId, { body: "second body" });
    const before = snapshot(file);
    const tail = store.getEventTail();
    store.setHealthMark({ kind: "task", key: task.shortId, until: future(60_000) });
    store.clearHealthMark("task", task.shortId);
    expect(snapshot(file)).toEqual(before);
    expect(store.getEventTail()).toEqual(tail);
    store.close();
});

test("@core health operations run through the operation table with bad requests refused", () => {
    const store = openArcStore({ path: ":memory:", ...identity });
    const port = ports(store);
    expect(runArcOperation(port, "save_health_report", { report: report() })).toBeNull();
    expect(runArcOperation(port, "get_health", {})).toMatchObject({ report: { summary: "Quiet week" }, marks: [] });
    expect(runArcOperation(port, "set_health_mark", { input: { kind: "warning", key: WARNING_KEY, until: null } }))
        .toMatchObject({ kind: "warning", key: WARNING_KEY });
    expect(runArcOperation(port, "clear_health_mark", { kind: "warning", key: WARNING_KEY })).toBeNull();
    expect(runArcOperation(port, "get_health", { extra: true } as never)).toMatchObject({ code: "invalid_request" });
    expect(runArcOperation(port, "save_health_report", { report: "text" } as never)).toMatchObject({ code: "invalid_request" });
    expect(runArcOperation(port, "set_health_mark", {} as never)).toMatchObject({ code: "invalid_request" });
    expect(runArcOperation(port, "clear_health_mark", { kind: "nope", key: WARNING_KEY } as never)).toMatchObject({ code: "invalid_request" });
    store.close();
});

test("@core an export carries no health report or marks", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    store.saveHealthReport(report("Private summary"));
    store.setHealthMark({ kind: "warning", key: WARNING_KEY, until: null });
    const destination = join(file, "..", "export.json");
    store.exportArc(destination);
    const text = readFileSync(destination, "utf8");
    expect(text).not.toContain("Private summary");
    expect(text).not.toContain(WARNING_KEY);
    store.close();
});
