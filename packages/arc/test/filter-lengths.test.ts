import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, runArcOperation } from "../src/index.ts";
import type { ArcOperationPorts, SavedFilterInput } from "../src/index.ts";

const identity = { account: "crow", place: "mbp" };
const limits = [["q", 500], ["topic", 200]] as const;

test("@core list and count filters reject overlong text before the store", () => {
    const store = openArcStore({ path: ":memory:", ...identity });
    const ports: ArcOperationPorts = { store: () => store, identity: () => identity };
    const inaccessible: ArcOperationPorts = {
        ...ports,
        store: () => { throw new Error("Unexpected store access"); },
    };
    try {
        store.createTask({ title: "Chart the route", topic: "crow" });
        store.createTodo({ title: "Pack the charts", topic: "crow" });
        for (const [field, cap] of limits) {
            for (const name of ["list_tasks", "list_todos", "count_tasks", "count_todos"] as const) {
                for (const character of ["x", "🦜", "%", "_", "\\"]) {
                    for (const length of [cap - 1, cap]) {
                        const options = { [field]: character.repeat(length) };
                        const params = name.startsWith("count") ? { options, groupBy: "status" } : { options };
                        const expected = name.startsWith("count")
                            ? { groups: [], nextCursor: null }
                            : { items: [], nextCursor: null };
                        expect(runArcOperation(ports, name, params)).toEqual(expected);
                    }
                }
                for (const value of ["x".repeat(cap + 1), "🦜".repeat(cap + 1), "%".repeat(50_001)]) {
                    const options = { [field]: value };
                    const params = name.startsWith("count") ? { options, groupBy: "status" } : { options };
                    const error = { code: "invalid_request" as const, message: `${field} exceeds ${cap} characters` };
                    expect(runArcOperation(ports, name, params)).toEqual(error);
                    expect(runArcOperation(inaccessible, name, params)).toEqual(error);
                }
            }
            const options = { [field]: "x".repeat(cap + 1) };
            expect(() => store.listTasks(options)).toThrow(`${field} exceeds ${cap} characters`);
            expect(() => store.listTodos(options)).toThrow(`${field} exceeds ${cap} characters`);
            expect(() => store.countTasks(options, "status")).toThrow(`${field} exceeds ${cap} characters`);
            expect(() => store.countTodos(options, "status")).toThrow(`${field} exceeds ${cap} characters`);
        }
        expect(runArcOperation(ports, "list_tasks", { options: { q: "Chart" } })).toMatchObject({ items: [{ title: "Chart the route" }] });
    } finally {
        store.close();
    }
});

test("@core event topic filters use the stored topic limit", () => {
    const store = openArcStore({ path: ":memory:", ...identity });
    const ports: ArcOperationPorts = { store: () => store, identity: () => identity };
    try {
        store.createTask({ title: "Chart the route", topic: "crow" });
        for (const length of [199, 200]) {
            expect(runArcOperation(ports, "list_events", { options: { topic: "🦜".repeat(length) } }))
                .toEqual({ items: [], nextCursor: null });
        }
        const topic = "🦜".repeat(201);
        expect(runArcOperation(ports, "list_events", { options: { topic } }))
            .toEqual({ code: "invalid_request", message: "topic exceeds 200 characters" });
        expect(() => store.listEvents({ topic })).toThrow("topic exceeds 200 characters");
        expect(runArcOperation(ports, "list_events", { options: { topic: "crow" } }))
            .toMatchObject({ items: [{ topic: "crow" }] });
    } finally {
        store.close();
    }
});

test("@core saved filter criteria enforce search limits across reopen", () => {
    const directory = mkdtempSync(join(tmpdir(), "arc-filter-lengths-"));
    const path = join(directory, "store.sqlite");
    let store = openArcStore({ path, ...identity });
    const ports: ArcOperationPorts = { store: () => store, identity: () => identity };
    const inaccessible: ArcOperationPorts = {
        ...ports,
        store: () => { throw new Error("Unexpected store access"); },
    };
    const view: SavedFilterInput["view"] = { layout: "list", groupBy: null, order: "oldest", properties: [] };
    const saved: Array<{ id: number; input: SavedFilterInput }> = [];
    try {
        for (const [field, cap] of limits) {
            for (const length of [cap - 1, cap]) {
                const input: SavedFilterInput = { name: `${field}-${length}`, filter: { [field]: "🦜".repeat(length) }, view };
                const result = runArcOperation(ports, "create_saved_filter", { input });
                if (!("id" in result)) throw new Error("Expected saved filter");
                expect(result.filter).toEqual(input.filter);
                saved.push({ id: result.id, input });
                expect(runArcOperation(ports, "update_saved_filter", { id: result.id, input })).toMatchObject(input);
            }
            const existing = saved.at(-1)!;
            for (const value of ["🦜".repeat(cap + 1), "x".repeat(50_001)]) {
                const input: SavedFilterInput = { ...existing.input, filter: { [field]: value } };
                const error = { code: "invalid_request" as const, message: `${field} exceeds ${cap} characters` };
                expect(runArcOperation(ports, "create_saved_filter", { input })).toEqual(error);
                expect(runArcOperation(ports, "update_saved_filter", { id: existing.id, input })).toEqual(error);
                expect(runArcOperation(inaccessible, "create_saved_filter", { input })).toEqual(error);
                expect(runArcOperation(inaccessible, "update_saved_filter", { id: existing.id, input })).toEqual(error);
                expect(() => store.createSavedFilter(input)).toThrow(error.message);
                expect(() => store.updateSavedFilter(existing.id, input)).toThrow(error.message);
                expect(store.getSavedFilter(existing.id)).toMatchObject(existing.input);
            }
        }
        store.close();
        store = openArcStore({ path, ...identity });
        expect(store.listSavedFilters().items).toHaveLength(saved.length);
        for (const { id, input } of saved) expect(store.getSavedFilter(id)).toMatchObject(input);
    } finally {
        store.close();
        rmSync(directory, { recursive: true, force: true });
    }
});
