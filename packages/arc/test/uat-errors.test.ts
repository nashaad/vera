import { expect, test } from "bun:test";
import { openArcStore, runArcOperation } from "../src/index.ts";

for (const operation of ["list", "count"]) test(`parent ${operation} filter identifies missing references`, () => {
    const store = openArcStore({ path: ":memory:", account: "nash", place: "mbp" });
    try {
        if (operation === "list") expect(() => store.listTasks({ parent: "missing" })).toThrow("Parent task not found: missing");
        else expect(() => store.countTasks({ parent: "missing" }, "status")).toThrow("Parent task not found: missing");
    } finally { store.close(); }
});

test("store errors provide bounded recovery guidance", () => {
    const store = openArcStore({ path: ":memory:", account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "Crow", body: "one" });
        expect(() => store.transitionTask(task.id, "start")).toThrow("This task is a draft, so it cannot be started. Allowed: publish, breakdown.");
        store.updateTask(task.id, { body: "two" }, { baseVersion: 1 });
        expect(() => store.updateTask(task.id, { body: "three" }, { baseVersion: 1 })).toThrow("Stale body version. Current body_version: 2. Read the task again and retry.");
        expect(() => store.updateTask("missing", {})).toThrow("Task not found: missing. Check the ID or alias, or list tasks and retry.");
        expect(() => store.createTask({ title: "x", body: "é".repeat(131073) })).toThrow("body exceeds 262144 UTF-8 bytes (actual: 262146)");
        const ports = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
        expect(runArcOperation(ports, "update_task", { ref: "private", patch: {} })).toEqual({ code: "not_found", message: "Record not found. Check the ID or alias, or list records and retry." });
    } finally { store.close(); }
});

test("refused transitions list only workflow actions or state that none are available", () => {
    const store = openArcStore({ path: ":memory:", account: "nash", place: "mbp" });
    try {
        const cases = [
            { status: "draft", allowed: ["publish", "breakdown"] },
            { status: "needs_breakdown", allowed: ["publish"] },
            { status: "ready", allowed: ["breakdown", "start"] },
            { status: "in_progress", allowed: ["breakdown", "review", "done", "fail", "release", "block"] },
            { status: "review", allowed: ["done", "fail", "release"] },
            { status: "blocked", allowed: ["fail", "release", "unblock"] },
            { status: "done", allowed: [] },
            { status: "failed", allowed: [] },
        ] as const;
        const statusPhrases = {
            draft: "a draft",
            needs_breakdown: "awaiting breakdown",
            ready: "ready",
            in_progress: "in progress",
            review: "in review",
            blocked: "blocked",
            done: "done",
            failed: "failed",
        } as const;
        const actions = {
            publish: "published",
            breakdown: "marked as needing breakdown",
            start: "started",
            review: "sent for review",
            done: "marked done",
            fail: "marked failed",
            release: "released",
            block: "blocked",
            unblock: "unblocked",
        } as const;
        for (const scenario of cases) {
            for (const [action, phrase] of Object.entries(actions) as [keyof typeof actions, string][]) {
                const task = store.createTask({ title: scenario.status, status: scenario.status });
                if ((scenario.allowed as readonly string[]).includes(action)) {
                    expect(store.transitionTask(task.id, action).status).not.toBe(scenario.status);
                } else {
                    const guidance = scenario.allowed.length
                        ? `Allowed: ${scenario.allowed.join(", ")}.`
                        : `No transitions are available from ${scenario.status}.`;
                    let message = "";
                    try { store.transitionTask(task.id, action); }
                    catch (error) { message = (error as Error).message; }
                    expect(message).toBe(`This task is ${statusPhrases[scenario.status]}, so it cannot be ${phrase}. ${guidance}`);
                    expect(store.getTask(task.id)?.status).toBe(scenario.status);
                }
            }
        }
        const todo = store.createTodo({ title: "Todo" });
        expect(() => store.transitionTask(todo.id, "start")).toThrow("This todo is ready, so it cannot be started. No transitions are available from ready.");
    } finally { store.close(); }
});

test("blocked start and ambiguous epic show bounded actionable examples", () => {
    const store = openArcStore({ path: ":memory:", account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "Crow", status: "ready" });
        for (let i = 0; i < 6; i++) {
            const dependency = store.createTask({ title: `Dependency ${i}` });
            store.addDependency(task.id, dependency.id);
        }
        expect(() => store.transitionTask(task.id, "start")).toThrow("Task has unfinished dependencies. Complete them and retry: mbp-2 (Dependency 0), mbp-3 (Dependency 1), mbp-4 (Dependency 2), mbp-5 (Dependency 3), mbp-6 (Dependency 4), 1 more.");
        const a = store.createProject({ name: "Ship" });
        const b = store.createProject({ name: "Shore" });
        const first = store.createEpic({ name: "Treasure", project: a.key });
        const second = store.createEpic({ name: "Treasure", project: b.key });
        expect(() => store.getEpic("Treasure")).toThrow(`Epic name is ambiguous: ${first.key} (Ship), ${second.key} (Shore). Pass the epic's number.`);
        const longA = store.createProject({ name: "🦜".repeat(200) });
        const longB = store.createProject({ name: "🏴".repeat(200) });
        store.createEpic({ name: "Map", project: longA.key });
        store.createEpic({ name: "Map", project: longB.key });
        try {
            store.getEpic("Map");
            throw new Error("Expected conflict");
        } catch (error) {
            expect((error as Error).message.length).toBeLessThanOrEqual(512);
            expect((error as Error).message).toEndWith("Pass the epic's number.");
        }
        expect(() => store.createTask({ title: "Child", parent: "missing" })).toThrow("Parent task not found: missing.");
        expect(() => store.addDependency(task.id, "missing")).toThrow("Dependency task not found: missing.");
        const longTask = store.createTask({ title: "Long", status: "ready" });
        for (let i = 0; i < 7; i++) {
            const dependency = store.createTask({ title: "🦜".repeat(200) });
            store.addDependency(longTask.id, dependency.id);
        }
        try {
            store.transitionTask(longTask.id, "start");
            throw new Error("Expected conflict");
        } catch (error) {
            const message = (error as Error).message;
            expect(message.length).toBeLessThanOrEqual(512);
            expect(message).toContain("Complete them and retry");
            expect(message).toContain("2 more");
        }
    } finally { store.close(); }
});
