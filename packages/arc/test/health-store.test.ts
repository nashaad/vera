import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, runArcOperation } from "../src/index.ts";
import type { ArcOperationPorts, ArcStore } from "../src/index.ts";
import type { HealthReport } from "../src/health/report-types.ts";
import { isSavedHealth } from "../src/value-validation.ts";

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
        chains: [{ tasks: ["mbp-1", "mbp-2"], others: [], waiting: 1 }],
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
        const unrated = [{ taskId: "mbp-1", title: "Kept" }];
        expect(reopened.getHealth()).toEqual({ report: null, marks: [], later: [], unrated, tasks: [], available: [] });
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

test("a report saved in an older shape reads as none and can be replaced", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    store.saveHealthReport(report("Old"));
    store.close();
    const db = rawDb(file);
    db.query("UPDATE health_report SET report_json = ?").run(JSON.stringify({ ...report("Old"), chains: [{ tasks: ["mbp-1", "mbp-2"] }] }));
    db.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.getHealth()).toMatchObject({ report: null, tasks: [], available: [] });
    store.saveHealthReport(report("New"));
    expect(store.getHealth().report).toEqual(report("New"));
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

function failure(run: () => unknown): { code: string; message: string } {
    try {
        run();
    } catch (error) {
        return error as { code: string; message: string };
    }
    throw new Error("expected the call to fail");
}

function withProposals(store: ArcStore, proposals: { taskId: string; priority: 1 | 2 | 3 | 4 | 5 }[]): void {
    store.saveHealthReport({ ...report(), proposedPriorities: proposals.map(item => ({ ...item, reason: "fits" })) });
}

test("@core a set-aside task lists its open direct dependents in order, without finished, archived or set-aside ones", () => {
    const store = openArcStore({ path: path(), ...identity });
    const setAside = store.createTask({ title: "Later one", body: "" });
    const first = store.createTask({ title: "Waits", body: "" });
    const finished = store.createTask({ title: "Done waiter", body: "", status: "done" });
    const archived = store.createTask({ title: "Archived waiter", body: "" });
    const alsoSetAside = store.createTask({ title: "Also later", body: "" });
    const last = store.createTask({ title: "Waits too", body: "" });
    for (const dependent of [first, finished, archived, alsoSetAside, last]) store.addDependency(dependent.shortId, setAside.shortId);
    store.archiveTask(archived.shortId);
    const until = future(60_000);
    store.setHealthMark({ kind: "task", key: setAside.shortId, until });
    store.setHealthMark({ kind: "task", key: alsoSetAside.shortId, until: null });
    expect(store.getHealth().later).toEqual([{
        taskId: setAside.shortId, title: "Later one", until, waiting: [first.shortId, last.shortId], moreWaiting: 0,
    }, {
        taskId: alsoSetAside.shortId, title: "Also later", until: null, waiting: [], moreWaiting: 0,
    }]);
    store.close();
});

test("@core an expired task mark is not a set-aside task and does not hide its dependents", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const setAside = store.createTask({ title: "Expired", body: "" });
    const dependent = store.createTask({ title: "Waits", body: "" });
    store.addDependency(dependent.shortId, setAside.shortId);
    store.setHealthMark({ kind: "task", key: setAside.shortId, until: future(60_000) });
    const db = rawDb(file);
    db.query("UPDATE health_marks SET until = ? WHERE key = ?").run(PAST, setAside.shortId);
    db.close();
    expect(store.getHealth().later).toEqual([]);
    store.close();
});

test("@core a mark on a finished task gives no later entry", () => {
    const store = openArcStore({ path: path(), ...identity });
    const done = store.createTask({ title: "Finished", body: "", status: "done" });
    store.setHealthMark({ kind: "task", key: done.shortId, until: null });
    expect(store.getHealth()).toMatchObject({ later: [], marks: [{ kind: "task", key: done.shortId }] });
    store.close();
});

test("@core more than 20 waiting dependents give 20 and the count of the rest", () => {
    const store = openArcStore({ path: path(), ...identity });
    const setAside = store.createTask({ title: "Busy", body: "" });
    for (let index = 0; index < 25; index++) {
        store.addDependency(store.createTask({ title: `Waiter ${index}`, body: "" }).shortId, setAside.shortId);
    }
    store.setHealthMark({ kind: "task", key: setAside.shortId, until: null });
    const [entry] = store.getHealth().later;
    expect(entry?.waiting).toHaveLength(20);
    expect(entry?.moreWaiting).toBe(5);
    store.close();
});

test("@core unrated drops a task once it is rated or finished and keeps report order", () => {
    const store = openArcStore({ path: path(), ...identity });
    const first = store.createTask({ title: "First", body: "" });
    const rated = store.createTask({ title: "Rated", body: "", priority: 2 });
    const closed = store.createTask({ title: "Closed", body: "", status: "done" });
    const last = store.createTask({ title: "Last", body: "" });
    withProposals(store, [
        { taskId: last.shortId, priority: 1 }, { taskId: rated.shortId, priority: 3 },
        { taskId: closed.shortId, priority: 2 }, { taskId: first.shortId, priority: 4 },
    ]);
    expect(store.getHealth().unrated).toEqual([
        { taskId: last.shortId, title: "Last" },
        { taskId: first.shortId, title: "First" },
    ]);
    store.updateTask(last.shortId, { priority: 1 });
    expect(store.getHealth().unrated).toEqual([{ taskId: first.shortId, title: "First" }]);
    store.close();
});

test("@core unrated lists open tasks without a report, newest first, and leaves out todos, rated, closed and archived ones", () => {
    const store = openArcStore({ path: path(), ...identity });
    const older = store.createTask({ title: "Older", body: "" });
    store.createTask({ title: "Rated", body: "", priority: 3 });
    store.createTask({ title: "Closed", body: "", status: "done" });
    const archived = store.createTask({ title: "Archived", body: "" });
    store.archiveTask(archived.shortId);
    store.createTodo({ title: "A todo" });
    const newer = store.createTask({ title: "Newer", body: "" });
    expect(store.getHealth().unrated).toEqual([
        { taskId: newer.shortId, title: "Newer" },
        { taskId: older.shortId, title: "Older" },
    ]);
    withProposals(store, [{ taskId: older.shortId, priority: 4 }]);
    expect(store.getHealth().unrated.map(task => task.title)).toEqual(["Older", "Newer"]);
    store.close();
});

test("unrated keeps every proposal and at most the newest 100 of the rest", () => {
    const store = openArcStore({ path: path(), ...identity });
    const created = Array.from({ length: 130 }, (_, index) => store.createTask({ title: `Task ${index}`, body: "" }));
    withProposals(store, [{ taskId: created[0]!.shortId, priority: 4 }]);
    const { unrated } = store.getHealth();
    expect(unrated).toHaveLength(101);
    expect(unrated[0]?.title).toBe("Task 0");
    expect(unrated[1]?.title).toBe("Task 129");
    store.close();
});

test("@core tasks follow the report's tasks in order, once each, with today's titles and no missing ids", () => {
    const store = openArcStore({ path: path(), ...identity });
    const first = store.createTask({ title: "First", body: "" });
    const second = store.createTask({ title: "Second", body: "" });
    const finished = store.createTask({ title: "Finished", body: "", status: "done" });
    const linked = store.createTask({ title: "Linked", body: "" });
    const missing = `${identity.place}-999`;
    store.saveHealthReport({
        ...report(),
        chains: [{ tasks: [first.shortId, second.shortId, finished.shortId], others: [], waiting: 2 }],
        possibleLinks: [{ task: linked.shortId, waitsOn: first.shortId, quote: "", verdict: "waits", reason: null }],
        related: [{ taskIds: [second.shortId, missing], reason: "Same area" }],
    });
    expect(store.getHealth().tasks).toEqual([
        { taskId: first.shortId, title: "First", state: "open" },
        { taskId: second.shortId, title: "Second", state: "open" },
        { taskId: finished.shortId, title: "Finished", state: "done" },
        { taskId: linked.shortId, title: "Linked", state: "open" },
    ]);
    store.updateTask(first.shortId, { title: "Renamed first" });
    expect(store.getHealth().tasks[0]).toEqual({ taskId: first.shortId, title: "Renamed first", state: "open" });
    store.close();
});

test("@core tasks give each named task its state now: open, started, done or dropped", () => {
    const store = openArcStore({ path: path(), ...identity });
    const open = store.createTask({ title: "Open", body: "" });
    const running = store.createTask({ title: "Running", body: "", status: "in_progress" });
    const reviewing = store.createTask({ title: "Reviewing", body: "", status: "review" });
    const done = store.createTask({ title: "Done", body: "", status: "done" });
    const failed = store.createTask({ title: "Failed", body: "", status: "failed" });
    const archived = store.createTask({ title: "Archived", body: "" });
    const doneArchived = store.createTask({ title: "Done and archived", body: "", status: "done" });
    store.archiveTask(archived.shortId);
    store.archiveTask(doneArchived.shortId);
    const named = [open, running, reviewing, done, failed, archived, doneArchived];
    store.saveHealthReport({ ...report(), warnings: [{ ...report().warnings[0]!, taskIds: [open.shortId] }], chains: [{ tasks: named.map(task => task.shortId), others: [], waiting: 6 }] });
    expect(store.getHealth().tasks.map(task => [task.title, task.state])).toEqual([
        ["Open", "open"],
        ["Running", "started"],
        ["Reviewing", "started"],
        ["Done", "done"],
        ["Failed", "dropped"],
        ["Archived", "dropped"],
        ["Done and archived", "done"],
    ]);
    store.close();
});

test("@core tasks include the tasks a warning names", () => {
    const store = openArcStore({ path: path(), ...identity });
    const warned = store.createTask({ title: "Warned", body: "" });
    store.saveHealthReport({ ...report(), warnings: [{ ...report().warnings[0]!, taskIds: [warned.shortId] }], chains: [] });
    expect(store.getHealth().tasks).toEqual([{ taskId: warned.shortId, title: "Warned", state: "open" }]);
    store.close();
});

test("@core tasks and available are empty without a report", () => {
    const store = openArcStore({ path: path(), ...identity });
    store.createTask({ title: "Loose", body: "" });
    expect(store.getHealth()).toMatchObject({ tasks: [], available: [] });
    store.close();
});

test("@core a saved health answer missing tasks or available is refused", () => {
    const answer = { report: null, marks: [], later: [], unrated: [], tasks: [], available: [] };
    expect(isSavedHealth(answer)).toBe(true);
    expect(isSavedHealth({ ...answer, tasks: undefined })).toBe(false);
    expect(isSavedHealth({ ...answer, tasks: [{ taskId: "mbp-1", title: "One", state: "waiting" }] })).toBe(false);
    expect(isSavedHealth({ ...answer, available: undefined })).toBe(false);
    expect(isSavedHealth({ ...answer, available: [{ taskId: "mbp-1" }] })).toBe(false);
});

test("@core available lists suggested tasks that are open, unqueued and not in progress or in review", () => {
    const store = openArcStore({ path: path(), ...identity });
    const ready = store.createTask({ title: "Ready", body: "" });
    const queued = store.createTask({ title: "Queued", body: "" });
    const running = store.createTask({ title: "Running", body: "", status: "in_progress" });
    const reviewing = store.createTask({ title: "Reviewing", body: "", status: "review" });
    const finished = store.createTask({ title: "Finished", body: "", status: "done" });
    const archived = store.createTask({ title: "Archived", body: "" });
    store.archiveTask(archived.shortId);
    store.enqueueTask(queued.shortId);
    store.saveHealthReport({
        ...report(),
        suggestions: [
            ...[archived, finished, running, reviewing, queued, ready].map(task => ({
                taskId: task.shortId as string | null, title: task.title, reason: "Needed",
            })),
            { taskId: null, title: "Uncovered need", reason: "No task" },
        ],
    });
    expect(store.getHealth().available).toEqual([ready.shortId]);
    store.dequeueTask(queued.shortId);
    expect(store.getHealth().available).toEqual([queued.shortId, ready.shortId]);
    store.close();
});

test("@core update_task with a matching expectedPriority writes", () => {
    const store = openArcStore({ path: path(), ...identity });
    const task = store.createTask({ title: "Rated", body: "", priority: 2 });
    const updated = store.updateTask(task.shortId, { title: "Renamed" }, { expectedPriority: 2 });
    expect(updated.title).toBe("Renamed");
    store.close();
});

test("@core update_task refuses a changed priority and leaves the task as it was", () => {
    const store = openArcStore({ path: path(), ...identity });
    const task = store.createTask({ title: "Rated", body: "", priority: 3 });
    expect(failure(() => store.updateTask(task.shortId, { title: "Changed" }, { expectedPriority: 2 })))
        .toMatchObject({ code: "conflict", message: "Priority changed. It is now P3. Read the task again." });
    expect(store.getTask(task.shortId)).toMatchObject({ title: "Rated", priority: 3 });
    expect(failure(() => store.updateTask(task.shortId, { title: "Changed" }, { expectedPriority: 0 })))
        .toMatchObject({ code: "conflict" });
    const unrated = store.createTask({ title: "Unrated", body: "" });
    expect(failure(() => store.updateTask(unrated.shortId, { priority: 1 }, { expectedPriority: 4 })))
        .toMatchObject({ code: "conflict" });
    expect(failure(() => store.updateTask(unrated.shortId, { title: "Changed" }, { expectedPriority: 3 })).message)
        .toBe("Priority changed. It now has none. Read the task again.");
    store.close();
});

test("@core update_task refuses a finished task when expectedPriority is given", () => {
    const store = openArcStore({ path: path(), ...identity });
    const task = store.createTask({ title: "Finished", body: "", priority: 2, status: "done" });
    expect(failure(() => store.updateTask(task.shortId, { title: "Changed" }, { expectedPriority: 2 })))
        .toMatchObject({ code: "conflict", message: "The task is no longer open." });
    expect(store.getTask(task.shortId)?.title).toBe("Finished");
    store.close();
});

test("@core update_task refuses an expectedPriority outside 0 to 5 or not an integer", () => {
    const store = openArcStore({ path: path(), ...identity });
    const task = store.createTask({ title: "Rated", body: "", priority: 2 });
    for (const value of [6, -1, 1.5, Number.NaN]) {
        expect(failure(() => store.updateTask(task.shortId, { title: "Changed" }, { expectedPriority: value })))
            .toMatchObject({ code: "invalid_request", message: "Invalid expected priority" });
    }
    expect(store.getTask(task.shortId)?.title).toBe("Rated");
    store.close();
});

test("@core a priority write leaves the queue order as it was", () => {
    const store = openArcStore({ path: path(), ...identity });
    const high = store.createTask({ title: "High", body: "", priority: 1 });
    const low = store.createTask({ title: "Low", body: "" });
    store.enqueueTask(low.shortId);
    store.enqueueTask(high.shortId);
    const before = store.listQueue().items.map(item => item.shortId);
    store.updateTask(low.shortId, { priority: 5 }, { expectedPriority: 0 });
    expect(store.listQueue().items.map(item => item.shortId)).toEqual(before);
    store.close();
});
