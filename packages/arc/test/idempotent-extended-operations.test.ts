import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, runIdempotentArcOperation } from "../src/index.ts";
import type { ArcOperationPorts, ArcStore, SavedFilterInput } from "../src/index.ts";

const identity = { account: "nash", place: "mbp" };
const filter = (name: string): SavedFilterInput => ({
    name,
    filter: { status: "ready" },
    view: { layout: "board", groupBy: "project", order: "priority", properties: ["status"] },
});

interface Scenario {
    name: string;
    method: keyof ArcStore;
    prepare(store: ArcStore): { params: unknown; state(): unknown; before: unknown; after: unknown };
}

const scenarios: Scenario[] = [
    {
        name: "transition_task", method: "transitionTask",
        prepare(store) {
            const task = store.createTask({ title: "Crow" });
            return { params: { ref: task.id, transition: "publish" }, state: () => store.getTask(task.id)?.status, before: "draft", after: "ready" };
        },
    },
    {
        name: "add_comment", method: "addComment",
        prepare(store) {
            const task = store.createTask({ title: "Crow" });
            return { params: { ref: task.id, input: { body: "Treasure" } }, state: () => store.listComments(task.id).items.map(item => item.body), before: [], after: ["Treasure"] };
        },
    },
    ...(["add", "remove"] as const).map(action => ({
        name: `${action}_dependency`, method: action === "add" ? "addDependency" as const : "removeDependency" as const,
        prepare(store: ArcStore) {
            const task = store.createTask({ title: "Crow" });
            const dependency = store.createTask({ title: "Parrot" });
            if (action === "remove") store.addDependency(task.id, dependency.id);
            return {
                params: { ref: task.id, dependency: dependency.id },
                state: () => store.listDependencies(task.id).items.map(item => item.id),
                before: action === "add" ? [] : [dependency.id],
                after: action === "add" ? [dependency.id] : [],
            };
        },
    })),
    {
        name: "create_saved_filter", method: "createSavedFilter",
        prepare(store) {
            return { params: { input: filter("Treasure") }, state: () => store.listSavedFilters().items.map(item => item.name), before: [], after: ["Treasure"] };
        },
    },
    ...(["update", "delete"] as const).map(action => ({
        name: `${action}_saved_filter`, method: action === "update" ? "updateSavedFilter" as const : "deleteSavedFilter" as const,
        prepare(store: ArcStore) {
            const saved = store.createSavedFilter(filter("Old"));
            return {
                params: action === "update" ? { id: saved.id, input: filter("Treasure") } : { id: saved.id },
                state: () => store.getSavedFilter(saved.id)?.name ?? null,
                before: "Old",
                after: action === "update" ? "Treasure" : null,
            };
        },
    })),
];

for (const scenario of scenarios) {
    test(`@core ${scenario.name} rolls back on ledger failure, retries and replays once`, () => {
        const dir = mkdtempSync(join(tmpdir(), "arc-extended-"));
        const file = join(dir, "store.sqlite");
        const store = openArcStore({ path: file, ...identity });
        const db = new Database(file);
        try {
            const { params, state, before, after } = scenario.prepare(store);
            const ports: ArcOperationPorts = { store: () => store, identity: () => identity };
            const original = store[scenario.method] as (...args: never[]) => unknown;
            let calls = 0;
            Object.assign(store, { [scenario.method]: (...args: never[]) => {
                calls++;
                return original(...args);
            } });
            const stamp = Date.now().toString(16).padStart(12, "0");
            const key = `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-000000000001`;
            const run = () => runIdempotentArcOperation(ports, scenario.name, params, { key, subject: "captain" });
            db.run("CREATE TRIGGER reject_idempotent BEFORE INSERT ON idempotent_writes BEGIN SELECT RAISE(ABORT, 'blocked'); END");
            expect(run()).toMatchObject({ code: "unavailable" });
            expect(state()).toEqual(before);
            expect(db.query("SELECT count(*) AS n FROM idempotent_writes").get()).toEqual({ n: 0 });
            db.run("DROP TRIGGER reject_idempotent");
            const result = run();
            if (result !== null) expect(result).not.toHaveProperty("code");
            expect(state()).toEqual(after);
            expect(run()).toEqual(result);
            expect(state()).toEqual(after);
            expect(calls).toBe(2);
            expect(db.query("SELECT count(*) AS n FROM idempotent_writes").get()).toEqual({ n: 1 });
        } finally {
            db.close();
            store.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });
}
