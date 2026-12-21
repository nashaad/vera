import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCli } from "../clients/cli/main.ts";
import type { ArcHostClient } from "../src/host/arc-client.ts";
import { importArcDatabase, openArcStore } from "../packages/arc/src/index.ts";
import { renderHealthText } from "../clients/cli/arc-health.ts";
import type { HealthFacts } from "../packages/arc/src/health/facts.ts";

const task = { shortId: "mbp-1", status: "ready", title: "Crow", priority: 2 };
const project = { name: "123", status: "planned" };

async function invoke(args: string[], overrides: Record<string, (...args: any[]) => unknown> = {}) {
    let out = "", err = "", factories = 0;
    const calls: unknown[][] = [];
    const client = new Proxy({}, { get(_target, name: string) {
        if (name === "then") return undefined;
        return async (...params: unknown[]) => {
            calls.push([name, ...params]);
            if (overrides[name]) return overrides[name](...params);
            if (name === "status") return { state: "ready", account: "crow", place: "mbp" };
            if (name.startsWith("list")) return { items: [name === "listProjects" ? project : task], nextCursor: "next" };
            if (name === "importArc") return { tasks: { imported: 1, skipped: 0 } };
            return name.includes("Project") ? project : task;
        };
    } }) as ArcHostClient;
    const code = await runCli(args, {
        stdout: { write: (text) => { out += text; } }, stderr: { write: (text) => { err += text; } },
        dispatchToHostRelease: async () => undefined,
        arcClient: async () => { factories++; return client; },
    });
    return { code, out, err, factories, calls };
}

test("@core arc help is hostless at every depth", async () => {
    for (const args of [["arc", "--help"], ["arc", "task", "new", "-h"], ["arc", "place", "set", "--help"], ["arc", "status", "--help"]]) {
        const result = await invoke(args);
        expect(result.code).toBe(0);
        expect(result.out).toContain("docs/arc.md");
        expect(result.factories).toBe(0);
    }
});

test("@core arc lists one page with filters and cursor in text and JSON", async () => {
    for (const noun of ["task", "todo", "project"]) {
        const result = await invoke(["arc", noun, "list", "--limit", "2", "--cursor", "abc", "--order", "oldest", "--status", "done", "--include-archived", "--json"]);
        expect(result.calls[0]).toEqual([`list${noun === "project" ? "Projects" : noun === "todo" ? "Todos" : "Tasks"}`, { limit: 2, cursor: "abc", order: "oldest", status: "done", includeArchived: true }]);
        expect(JSON.parse(result.out).nextCursor).toBe("next");
    }
    expect((await invoke(["arc", "task", "list", "--project", "123", "--parent", "mbp-1", "--kind", "task"])).calls[0])
        .toEqual(["listTasks", { project: "123", parent: "mbp-1", kind: "task" }]);
    expect((await invoke(["arc", "todo", "list", "--q", "crow", "--topic", "pirate", "--clear-assignee", "--comment-kind", "finding", "--max-priority", "3", "--stale-after-ms", "1000"])).calls[0])
        .toEqual(["listTodos", { q: "crow", topic: "pirate", assignee: null, commentKind: "finding", maxPriority: 3, staleAfterMs: 1000 }]);
    expect((await invoke(["arc", "task", "list"])).out).toContain("Next cursor: next");
});

test("@core arc queue commands page, filter and mutate through the host", async () => {
    const list = await invoke(["arc", "queue", "list", "--project", "Voyage", "--limit", "2", "--cursor", "earlier", "--json"]);
    expect(list.code).toBe(0);
    expect(list.calls).toEqual([["listQueue", { project: "Voyage", limit: 2, cursor: "earlier" }]]);
    expect(JSON.parse(list.out).nextCursor).toBe("next");
    for (const [args, expected] of [
        [["add", "ship-1"], ["enqueueTask", "ship-1"]],
        [["remove", "ship-1"], ["dequeueTask", "ship-1"]],
        [["move", "ship-1", "up", "--project", "Voyage"], ["moveQueuedTask", "ship-1", "up", "Voyage"]],
    ] as const) {
        const result = await invoke(["arc", "queue", ...args]);
        expect(result.code).toBe(0);
        expect(result.calls).toEqual([[...expected]]);
    }
    for (const args of [["move", "ship-1", "sideways"], ["add"], ["list", "extra"]]) {
        const result = await invoke(["arc", "queue", ...args]);
        expect(result.code).toBe(1);
        expect(result.factories).toBe(0);
    }
    const transport = new Error("lost"); transport.name = "ArcTransportError";
    const unknown = await invoke(["arc", "queue", "move", "ship-1", "up"], { moveQueuedTask: () => { throw transport; } });
    expect(unknown.err).toContain("queue change outcome unknown");
    expect((await invoke(["arc", "queue", "move", "--help"])).out).toContain("docs/arc.md");
});

test("@core arc new edit done archive and show use the matching methods", async () => {
    for (const [noun, suffix] of [["task", "Task"], ["todo", "Todo"], ["project", "Project"]]) {
        const newResult = await invoke(["arc", noun!, "new", "Crow", "--status", "ready"]);
        expect(newResult.calls[0]).toEqual([`create${suffix}`, { [noun === "project" ? "name" : "title"]: "Crow", status: "ready" }]);
        expect((await invoke(["arc", noun!, "show", "123"])).calls[0]).toEqual([`get${suffix}`, "123"]);
        expect((await invoke(["arc", noun!, "done", "123"])).calls[0]).toEqual(noun === "task" ? ["transitionTask", "123", "done", undefined] : [`update${suffix}`, "123", { status: noun === "project" ? "completed" : "done" }]);
        expect((await invoke(["arc", noun!, "archive", "123"])).calls[0]).toEqual([`archive${suffix}`, "123"]);
    }
    expect((await invoke(["arc", "task", "edit", "mbp-1", "--body", "", "--priority", "3", "--clear-project", "--clear-parent", "--clear-assignee", "--clear-due-at", "--clear-created-session"])).calls[0])
        .toEqual(["updateTask", "mbp-1", { body: "", priority: 3, project: null, parent: null, assignee: null, dueAt: null, createdSession: null }]);
    expect((await invoke(["arc", "project", "edit", "123", "--name", "456", "--brief", "text", "--clear-target-date"])).calls[0])
        .toEqual(["updateProject", "123", { name: "456", brief: "text", targetDate: null }]);
});

test("@core arc task and todo due flags parse before contacting the host", async () => {
    for (const [noun, suffix] of [["task", "Task"], ["todo", "Todo"]]) {
        const local = await invoke(["arc", noun!, "new", "Crow", "--due-at", "2026-12-01"]);
        expect(local.calls[0]).toEqual([`create${suffix}`, {
            title: "Crow",
            dueAt: new Date(2026, 11, 1, 23, 59, 59).toISOString(),
        }]);
        const before = Date.now();
        const relative = await invoke(["arc", noun!, "edit", "mbp-1", "--due-at", "in 2 hours"]);
        const after = Date.now();
        const dueAt = (relative.calls[0]![2] as { dueAt: string }).dueAt;
        expect(relative.calls[0]![0]).toBe(`update${suffix}`);
        expect(Date.parse(dueAt)).toBeGreaterThanOrEqual(before + 7_200_000);
        expect(Date.parse(dueAt)).toBeLessThanOrEqual(after + 7_200_000);
        for (const value of ["", "none", "clear"]) {
            const cleared = await invoke(["arc", noun!, "edit", "mbp-1", "--due-at", value]);
            expect(cleared.calls[0]).toEqual([`update${suffix}`, "mbp-1", { dueAt: null }]);
        }
        const cleared = await invoke(["arc", noun!, "new", "Crow", "--clear-due-at"]);
        expect(cleared.calls[0]).toEqual([`create${suffix}`, { title: "Crow", dueAt: null }]);
        for (const action of ["new", "edit"]) {
            for (const [dueAt, message] of [
                ["not a date", "Invalid due date"],
                ["00010-06-01", "Invalid due date"],
                ["1000000-01-01", "Due date exceeds the year 9999 UTC limit"],
                ["in 999999999999999999 years", "Due date exceeds the year 9999 UTC limit"],
            ]) {
                const invalid = await invoke(["arc", noun!, action, "Crow", "--due-at", dueAt!]);
                expect(invalid.code).toBe(1);
                expect(invalid.err).toContain(message!);
                expect(invalid.factories).toBe(0);
                expect(invalid.calls).toEqual([]);
            }
        }
    }
    const projectDate = await invoke(["arc", "project", "edit", "Crow", "--target-date", "2026-12-01"]);
    expect(projectDate.calls[0]).toEqual(["updateProject", "Crow", { targetDate: "2026-12-01" }]);
});

test("@core arc extended commands forward flags and preserve body preconditions", async () => {
    expect((await invoke(["arc", "task", "publish", "one-1"])).calls[0]).toEqual(["transitionTask", "one-1", "publish", undefined]);
    expect((await invoke(["arc", "task", "block", "one-1", "--reason", "waiting"])).calls[0]).toEqual(["transitionTask", "one-1", "block", "waiting"]);
    const maximumReason = "é".repeat(32_768);
    expect((await invoke(["arc", "task", "block", "one-1", "--reason", maximumReason])).calls[0])
        .toEqual(["transitionTask", "one-1", "block", maximumReason]);
    expect((await invoke(["arc", "task", "edit", "one-1", "--body", "new", "--base-version", "3"])).calls[0]).toEqual(["updateTask", "one-1", { body: "new" }, { baseVersion: 3 }]);
    expect((await invoke(["arc", "task", "comment", "add", "one-1", "note", "--kind", "finding"])).calls[0]).toEqual(["addComment", "one-1", { body: "note", commentKind: "finding" }]);
    expect((await invoke(["arc", "task", "dependency", "list", "one-1", "--exclude-archived"])).calls[0]).toEqual(["listDependencies", "one-1", { includeArchived: false }]);
    expect((await invoke(["arc", "event", "list", "--after-sequence", "4", "--kind", "start,done"])).calls[0]).toEqual(["listEvents", { afterSequence: 4, kinds: ["start", "done"] }]);
    const conflict = await invoke(["arc", "event", "list", "--after-sequence", "4", "--cursor", "x"]);
    expect(conflict.code).toBe(1);
    const restored = await invoke(["arc", "task", "history", "restore", "one-1", "2"], {
        getBodyVersion: () => ({ body: "old" }),
        getTask: () => ({ bodyVersion: 5 }),
    });
    expect(restored.calls[2]).toEqual(["updateTask", "one-1", { body: "old" }, { baseVersion: 5 }]);
    expect((await invoke(["arc", "task", "count", "--group-by", "status", "--status", "ready", "--limit", "2"])).calls[0]).toEqual(["countTasks", { status: "ready", limit: 2 }, "status"]);
    expect((await invoke(["arc", "todo", "count", "--group-by", "place"])).calls[0]).toEqual(["countTodos", {}, "place"]);
    expect((await invoke(["arc", "project", "progress", "voyage", "charts"])).calls[0]).toEqual(["projectProgress", ["voyage", "charts"]]);
    const filtered = await invoke(["arc", "filter", "run", "3", "--limit", "2"], { getSavedFilter: () => ({ filter: { status: "ready", limit: 9, cursor: "old" } }) });
    expect(filtered.calls[1]).toEqual(["listTasks", { status: "ready", limit: 2, cursor: "old" }]);
    expect((await invoke(["arc", "filter", "edit", "3", "--name", "Crow", "--filter", "{}", "--view", "{}"])).calls[0]).toEqual(["updateSavedFilter", 3, { name: "Crow", filter: {}, view: {} }]);
});

test("@core arc filter errors report the name byte limit", async () => {
    const store = openArcStore({ path: ":memory:", account: "crow", place: "mbp" });
    try {
        const view = JSON.stringify({ layout: "list", groupBy: null, order: "oldest", properties: [] });
        const input = { name: "Existing", filter: {}, view: JSON.parse(view) };
        const saved = store.createSavedFilter(input);
        const name = "é".repeat(129);
        const overrides = {
            createSavedFilter: (value: typeof input) => store.createSavedFilter(value),
            updateSavedFilter: (id: number, value: typeof input) => store.updateSavedFilter(id, value),
        };
        for (const args of [
            ["arc", "filter", "new", name, "--filter", "{}", "--view", view],
            ["arc", "filter", "edit", String(saved.id), "--name", name, "--filter", "{}", "--view", view],
        ]) {
            const result = await invoke(args, overrides);
            expect(result.code).toBe(1);
            expect(result.err).toContain("Filter name is too long (maximum 256 bytes)");
        }
    } finally {
        store.close();
    }
});

test("@core arc epic commands and task membership forward references", async () => {
    const epic = { key: 7, name: "Voyage", projectName: "Crow", status: "planned" };
    const overrides = { listEpics: () => ({ items: [epic], nextCursor: null }), getEpic: () => epic, createEpic: () => epic, updateEpic: () => epic, archiveEpic: () => epic, unarchiveEpic: () => epic, epicProgress: () => [] };
    const cases: [string[], unknown[]][] = [
        [["epic", "list", "--project", "Crow"], ["listEpics", { project: "Crow" }]],
        [["epic", "list", "--project", "123"], ["listEpics", { project: "123" }]],
        [["epic", "show", "7"], ["getEpic", 7]],
        [["epic", "new", "Voyage", "--project", "Crow"], ["createEpic", { name: "Voyage", project: "Crow" }]],
        [["epic", "new", "Voyage", "--project", "123"], ["createEpic", { name: "Voyage", project: "123" }]],
        [["epic", "edit", "Voyage", "--brief", "Sail"], ["updateEpic", "Voyage", { brief: "Sail" }]],
        [["epic", "done", "7"], ["updateEpic", 7, { status: "completed" }]],
        [["epic", "archive", "7"], ["archiveEpic", 7]],
        [["epic", "unarchive", "7"], ["unarchiveEpic", 7]],
        [["epic", "progress", "7", "Voyage"], ["epicProgress", [7, "Voyage"]]],
        [["task", "new", "Sail", "--epic", "7"], ["createTask", { title: "Sail", epic: 7 }]],
        [["task", "edit", "mbp-1", "--clear-epic"], ["updateTask", "mbp-1", { epic: null }]],
        [["task", "list", "--clear-epic"], ["listTasks", { epic: null }]],
        [["task", "count", "--group-by", "status", "--epic", "Voyage"], ["countTasks", { epic: "Voyage" }, "status"]],
        [["task", "breakdown", "mbp-1"], ["transitionTask", "mbp-1", "breakdown", undefined]],
    ];
    for (const [args, expected] of cases) {
        const result = await invoke(["arc", ...args], overrides);
        expect(result.code).toBe(0);
        expect(result.calls[0]).toEqual(expected);
    }
    const ambiguous = await invoke(["arc", "epic", "show", "Voyage"], { getEpic: () => { throw new Error("ambiguous: 7 Crow, 8 Sail"); } });
    expect(ambiguous.code).toBe(1);
    expect(ambiguous.err).toContain("7 Crow, 8 Sail");
    expect((await invoke(["arc", "epic", "unarchive", "--help"])).out).toContain("epic unarchive");
    expect((await invoke(["arc", "epic", "unarchive", "Voyage"], overrides)).out).toBe("7\tCrow\tVoyage\tplanned\n");
    expect(JSON.parse((await invoke(["arc", "epic", "unarchive", "7", "--json"], overrides)).out)).toEqual(epic);
    expect((await invoke(["arc", "task", "unarchive", "7"])).code).toBe(1);
});

test("@core project count forwards project filters and renders a group page", async () => {
    const page = { groups: [{ key: "planned", count: 2 }], nextCursor: "next" };
    const args = ["arc", "project", "count", "--group-by", "status", "--status", "planned", "--limit", "2", "--cursor", "before", "--order", "oldest", "--include-archived"];
    const result = await invoke(args, { countProjects: () => page });
    expect(result.code).toBe(0);
    expect(result.calls).toEqual([["countProjects", { status: "planned", limit: 2, cursor: "before", order: "oldest", includeArchived: true }, "status"]]);
    expect(result.out).toBe('{"key":"planned","count":2}\nNext cursor: next\n');
    const json = await invoke([...args, "--json"], { countProjects: () => page });
    expect(JSON.parse(json.out)).toEqual(page);
    for (const invalid of [["arc", "project", "count"], ["arc", "project", "count", "--group-by", "status", "--topic", "crow"]]) {
        const rejected = await invoke(invalid);
        expect(rejected.code).toBe(1);
        expect(rejected.factories).toBe(0);
    }
    const help = await invoke(["arc", "project", "count", "--help"]);
    expect(help.out).toContain("task|todo|project count");
    expect(help.factories).toBe(0);
});

test("@core arc place and import use host and distinguish transport loss", async () => {
    expect((await invoke(["arc", "place"])).out).toBe("Account: crow\nPlace: mbp\n");
    expect((await invoke(["arc", "place", "set", "mini"])).calls[0]).toEqual(["setPlace", "mini"]);
    expect((await invoke(["arc", "import", "old.db"])).calls[0]).toEqual(["importArc", resolve(process.cwd(), "old.db")]);
    const transport = new Error("lost"); transport.name = "ArcTransportError";
    const unknown = await invoke(["arc", "import", "old.db"], { importArc: () => { throw transport; } });
    expect(unknown.code).toBe(1); expect(unknown.err).toContain("outcome unknown");
    const malformed = new Error("bad response"); malformed.name = "ArcProtocolError";
    const uncertain = await invoke(["arc", "import", "old.db"], { importArc: () => { throw malformed; } });
    expect(uncertain.code).toBe(1); expect(uncertain.err).toContain("outcome unknown");
    const failed = await invoke(["arc", "import", "old.db"], { importArc: () => { throw new Error("bad database"); } });
    expect(failed.err).toContain("bad database"); expect(failed.err).not.toContain("outcome unknown");
});

test("arc place prints and retains status in JSON", async () => {
    const status = { state: "ready", account: "crow", place: "mbp" };
    expect((await invoke(["arc", "place"], { status: () => status })).out).toBe("Account: crow\nPlace: mbp\n");
    expect(JSON.parse((await invoke(["arc", "place", "--json"], { status: () => status })).out)).toEqual(status);
});

test("arc status shows the store, including when unavailable", async () => {
    const ready = { state: "ready", account: "crow", place: "mbp" };
    expect((await invoke(["arc", "status"], { status: () => ready })).out).toBe("Account: crow\nPlace: mbp\n");
    const unavailable = { state: "unavailable", reason: "database locked" };
    const result = await invoke(["arc", "status"], { status: () => unavailable });
    expect(result.code).toBe(0);
    expect(result.out).toBe("Store: Arc store is unavailable. database locked\n");
    expect(JSON.parse((await invoke(["arc", "status", "--json"], { status: () => unavailable })).out)).toEqual(unavailable);
    expect((await invoke(["arc", "status", "extra"])).code).toBe(1);
});

test("arc warns once per command and preserves JSON across multiple requests", async () => {
    let out = "";
    let err = "";
    const client = new Proxy({}, { get(_target, name: string) {
        if (name === "then") return undefined;
        return async () => {
            if (name === "getBodyVersion") return { body: "old" };
            if (name === "getTask") return { bodyVersion: 5 };
            return task;
        };
    } }) as ArcHostClient;
    const code = await runCli(["arc", "task", "history", "restore", "mbp-1", "2", "--json"], {
        stdout: { write: (text) => { out += text; } },
        stderr: { write: (text) => { err += text; } },
        dispatchToHostRelease: async () => undefined,
        arcClient: async (warn) => new Proxy(client, { get(target, name: string) {
            const method = Reflect.get(target, name);
            if (name === "then") return undefined;
            return async (...args: unknown[]) => { warn?.(); return method(...args); };
        } }),
    });
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual(task);
    expect(err).toBe("vera arc: The Arc store was missing and a new empty store was created.\n");
});

test("arc status retains the recreation time after restart", async () => {
    const status = { state: "ready", account: "crow", place: "mbp", recreatedAt: "2026-01-01T00:00:00.000Z", recreatedThisRun: false };
    const plain = await invoke(["arc", "status"], { status: () => status });
    expect(plain.out).toContain("Store recreated at: 2026-01-01T00:00:00.000Z\n");
    expect(plain.err).toBe("");
    expect(JSON.parse((await invoke(["arc", "status", "--json"], { status: () => status })).out)).toEqual(status);
});

test("@core arc invalid commands and errors fail on stderr", async () => {
    for (const args of [["arc", "task", "show"], ["arc", "task", "list", "--limit", "x"], ["arc", "place", "set", "Bad"], ["arc", "task", "edit", "x", "--parent", "y", "--clear-parent"]]) {
        const result = await invoke(args);
        expect(result.code).toBe(1); expect(result.out).toBe(""); expect(result.err).not.toBe(""); expect(result.factories).toBe(0);
    }
    const missing = await invoke(["arc", "task", "show", "missing"], { getTask: () => null });
    expect(missing.code).toBe(1); expect(missing.err).toContain("not found");
});

test("@core arc export then import moves records between stores through the CLI", async () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-cli-export-"));
    const source = openArcStore({ path: join(dir, "source.sqlite"), account: "nash", place: "mbp" });
    const target = openArcStore({ path: join(dir, "target.sqlite"), account: "ana", place: "desk" });
    try {
        source.createTask({ title: "Carry me" });
        const file = join(dir, "arc.jsonl");
        const client = {
            exportArc: (destination: string) => source.exportArc(destination),
            importArc: (sourcePath: string) => importArcDatabase(target, sourcePath),
        } as unknown as ArcHostClient;
        const run = (args: string[]) => runCli(args, {
            stdout: { write: () => undefined }, stderr: { write: () => undefined },
            dispatchToHostRelease: async () => undefined, arcClient: async () => client,
        });
        expect(await run(["arc", "export", file])).toBe(0);
        expect(await run(["arc", "import", file])).toBe(0);
        expect(target.identity()).toEqual({ account: "nash", place: "mbp" });
        expect(target.listTasks({ limit: 10 }).items.map(task => task.title)).toEqual(["Carry me"]);
    } finally {
        source.close();
        target.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

function healthStore(seed: (store: ReturnType<typeof openArcStore>) => void) {
    const dir = mkdtempSync(join(tmpdir(), "arc-health-cli-"));
    const store = openArcStore({ path: join(dir, "arc.sqlite"), account: "crow", place: "mbp" });
    seed(store);
    const overrides = { listTaskDetails: (options: Parameters<typeof store.listTaskDetails>[0]) => store.listTaskDetails(options) };
    return { overrides, close: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("@core arc health prints the plain report in order and says when nothing is recorded", async () => {
    const fixture = healthStore((store) => {
        const urgent = store.createTask({ title: "Urgent one", priority: 1 });
        const waiting = store.createTask({ title: "Waiting one", priority: 4 });
        const other = store.createTask({ title: "Other", priority: 4 });
        store.addDependency(urgent.id, waiting.id);
        store.addDependency(other.id, waiting.id);
    });
    try {
        const result = await invoke(["arc", "health"], fixture.overrides);
        expect(result.code).toBe(0);
        expect(result.out).toBe([
            "3 open tasks: 1 P1, 0 P2, 0 P3, 2 P4, 0 P5, 0 without a priority.",
            "0 in progress, 0 blocked, 0 queued.",
            "",
            "Warnings",
            "  mbp-1 waits on mbp-2 (P4), which is less urgent.",
            "",
            "Projects",
            "  General: 3 open, 0 finished in 30 days, 0 closed in bulk",
            "",
        ].join("\n"));
    } finally {
        fixture.close();
    }
});

test("@core arc health names P1 tasks held up by one P1 task and a queued task whose prerequisite is not queued", async () => {
    const fixture = healthStore((store) => {
        const shared = store.createTask({ title: "Shared", priority: 1 });
        const first = store.createTask({ title: "First", priority: 1 });
        const second = store.createTask({ title: "Second", priority: 1 });
        store.addDependency(first.id, shared.id);
        store.addDependency(second.id, shared.id);
        store.enqueueTask(first.id);
    });
    try {
        const result = await invoke(["arc", "health"], fixture.overrides);
        expect(result.out).toContain("  mbp-1 (P1) holds up 2 P1 tasks: mbp-2, mbp-3\n");
        expect(result.out).toContain("  mbp-2 is queued, but mbp-1, which it waits on, is not.\n");
    } finally {
        fixture.close();
    }
});

test("@core arc health lists recorded chains under Dependencies", async () => {
    const fixture = healthStore((store) => {
        const head = store.createTask({ title: "Head", priority: 3 });
        const middle = store.createTask({ title: "Middle", priority: 3 });
        const tail = store.createTask({ title: "Tail", priority: 3 });
        store.addDependency(head.id, middle.id);
        store.addDependency(middle.id, tail.id);
    });
    try {
        const result = await invoke(["arc", "health"], fixture.overrides);
        expect(result.out).toContain("Dependencies\n  mbp-3 -> mbp-2 -> mbp-1\n");
    } finally {
        fixture.close();
    }
});

test("@core arc health reports no warnings when the links are clean", async () => {
    const fixture = healthStore((store) => {
        store.createTask({ title: "Alone", priority: 3 });
    });
    try {
        const result = await invoke(["arc", "health"], fixture.overrides);
        expect(result.code).toBe(0);
        expect(result.out).toContain("No warnings in the recorded links.\n");
        expect(result.out).not.toContain("Dependencies");
    } finally {
        fixture.close();
    }
});

test("@core arc health prints No open tasks for an empty store and still writes JSON when asked", async () => {
    const fixture = healthStore(() => undefined);
    try {
        expect((await invoke(["arc", "health"], fixture.overrides)).out).toBe("No open tasks.\n");
        const json = JSON.parse((await invoke(["arc", "health", "--json"], fixture.overrides)).out);
        expect(json.facts.counts.open).toBe(0);
        expect(typeof json.assessedAt).toBe("string");
    } finally {
        fixture.close();
    }
});

test("@core arc health --json writes the assessment and the facts it was built from", async () => {
    const fixture = healthStore((store) => {
        store.createTask({ title: "One", priority: 2 });
    });
    try {
        const result = await invoke(["arc", "health", "--json"], fixture.overrides);
        expect(result.code).toBe(0);
        const body = JSON.parse(result.out);
        expect(Object.keys(body).sort()).toEqual(["assessedAt", "facts"]);
        expect(body.facts.counts.byPriority).toEqual([0, 0, 1, 0, 0, 0]);
    } finally {
        fixture.close();
    }
});

test("@core arc health reports a failing host and writes nothing to stdout", async () => {
    const result = await invoke(["arc", "health"], { listTaskDetails: () => { throw new Error("host unavailable"); } });
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toContain("vera arc: host unavailable.");
});

test("@core arc health --help is hostless", async () => {
    const result = await invoke(["arc", "health", "--help"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("vera arc health [--json]");
    expect(result.out).toContain("docs/arc.md");
    expect(result.factories).toBe(0);
});

function healthText(part: Partial<HealthFacts>): string {
    const facts: HealthFacts = {
        counts: { open: 25, byPriority: [25, 0, 0, 0, 0, 0], inProgress: 0, blocked: 0, queued: 0 },
        findings: [], chains: [], rankedChains: [], impact: [], possibleLinks: [], projects: [], titleOnly: [], outside: [],
        ...part,
    };
    return renderHealthText({ now: "2026-12-19T12:00:00.000Z", tasks: [], finished: [] }, facts);
}

function taskIds(count: number): string[] {
    return Array.from({ length: count }, (_, index) => `mbp-${index + 1}`);
}

test("@core arc health names each kind of warning in its own words", () => {
    const text = healthText({ findings: [
        { kind: "stuck", task: "mbp-1", waitsOn: "mbp-2", reason: "failed" },
        { kind: "stuck", task: "mbp-3", waitsOn: "mbp-4", reason: "archived" },
        { kind: "queueOrder", task: "mbp-5", prerequisite: "mbp-6", reason: "queuedLater" },
        { kind: "cycle", tasks: ["mbp-7", "mbp-8"], groupSize: 5 },
    ] });
    expect(text).toContain("  mbp-1 waits on mbp-2, which is failed.\n");
    expect(text).toContain("  mbp-3 waits on mbp-4, which is archived.\n");
    expect(text).toContain("  mbp-5 is queued before mbp-6, which it waits on.\n");
    expect(text).toContain("  mbp-7 -> mbp-8 -> mbp-7 is a cycle, in a tangled group of 5 tasks.\n");
});

test("@core arc health says may wait on only for waiting words, and escapes the quote", () => {
    const text = healthText({ possibleLinks: [
        { task: "mbp-1", waitsOn: "mbp-2", direction: "waits", quote: "Depends on \u001b[31mmbp-2", foundIn: "mbp-1" },
        { task: "mbp-1", waitsOn: "mbp-3", direction: "unclear", quote: "Before mbp-3 lands.", foundIn: "mbp-1" },
    ] });
    expect(text).toContain('  mbp-1 may wait on mbp-2: "Depends on ');
    expect(text).not.toContain("\u001b");
    expect(text).toContain('  mbp-1 and mbp-3: "Before mbp-3 lands."\n');
});

test("@core arc health names the tasks that wait on a todo", async () => {
    const fixture = healthStore((store) => {
        const todo = store.createTodo({ title: "Buy rope" });
        const first = store.createTask({ title: "First", priority: 1 });
        const second = store.createTask({ title: "Second", priority: 1 });
        store.addDependency(first.id, todo.id);
        store.addDependency(second.id, todo.id);
    });
    try {
        const result = await invoke(["arc", "health"], fixture.overrides);
        expect(result.out).toContain("Waiting on work outside this report\n  mbp-2, mbp-3 wait on mbp-1, a todo or a task in another place.\n");
    } finally {
        fixture.close();
    }
});

test("@core arc health names at most twenty tasks on a line", () => {
    const text = healthText({
        findings: [{ kind: "concentration", prerequisite: "mbp-99", waiting: taskIds(25) }],
        chains: [{ tasks: taskIds(25) }],
    });
    expect(text).toContain("holds up 25 P1 tasks: mbp-1, ");
    expect(text).toContain("mbp-19, mbp-20 and 5 more\n");
    expect(text).toContain("mbp-19 -> mbp-20 and 5 more\n");
    expect(text).not.toContain("mbp-21");
});

test("@core arc health caps each list at twenty lines and says how many are left", () => {
    const findings = taskIds(25).map((task) => ({ kind: "stuck" as const, task, waitsOn: "mbp-99", reason: "failed" as const }));
    const lines = healthText({ findings }).split("\n");
    expect(lines.filter((line) => line.startsWith("  mbp-")).length).toBe(20);
    expect(lines).toContain("  and 5 more");
});
