import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";
import type { SavedFilterInput } from "../src/index.ts";

const dirs: string[] = [];
const identity = { account: "nash", place: "mbp" };
function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-filters-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function filter(name: string): SavedFilterInput {
    return {
        name,
        filter: { status: ["ready", "blocked"], q: "one", project: 2 },
        view: { layout: "board", groupBy: "project", order: "priority", properties: ["status", "topic"] },
    };
}

test("@core saved filters retain criteria and display settings across reopen", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const input = filter("  Ready board  ");
    const saved = store.createSavedFilter(input);
    expect(saved).toMatchObject({ name: "Ready board", filter: input.filter, view: input.view });
    input.view.properties.push("assignee");
    expect(store.getSavedFilter(saved.id)?.view.properties).toEqual(["status", "topic"]);
    const edited = store.updateSavedFilter(saved.id, {
        name: "Ready list", filter: { q: "changed" },
        view: { layout: "list", groupBy: null, order: "oldest", properties: ["priority"] },
    });
    expect(edited).toMatchObject({ id: saved.id, name: "Ready list", filter: { q: "changed" }, view: { layout: "list", groupBy: null } });
    expect(edited.createdAt).toBe(saved.createdAt);
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.getSavedFilter(saved.id)).toEqual(edited);
    store.deleteSavedFilter(saved.id);
    expect(store.getSavedFilter(saved.id)).toBeNull();
    expect(() => store.deleteSavedFilter(saved.id)).toThrow();
    expect(() => store.updateSavedFilter(saved.id, filter("missing"))).toThrow();
    store.close();
});

test("@core saved filters sort by case-insensitive name with paged ties", () => {
    const store = openArcStore({ path: path(), ...identity });
    const z = store.createSavedFilter(filter("zebra"));
    const a = store.createSavedFilter(filter("alpha"));
    const a2 = store.createSavedFilter(filter("ALPHA"));
    const b = store.createSavedFilter(filter("Beta"));
    const first = store.listSavedFilters({ limit: 2 });
    expect(first.items.map(item => item.id)).toEqual([a.id, a2.id]);
    const second = store.listSavedFilters({ limit: 2, cursor: first.nextCursor });
    expect(second.items.map(item => item.id)).toEqual([b.id, z.id]);
    expect(second.nextCursor).toBeNull();
    expect(() => store.listSavedFilters({ cursor: "bad" })).toThrow();
    expect(() => store.listSavedFilters({ limit: 0 })).toThrow();
    store.close();
});

test("@core saved filter pages default to 50 and cap at 200", () => {
    const store = openArcStore({ path: path(), ...identity });
    for (let i = 0; i < 205; i++) store.createSavedFilter(filter(`name ${String(i).padStart(3, "0")}`));
    expect(store.listSavedFilters().items).toHaveLength(50);
    const first = store.listSavedFilters({ limit: 1000 });
    expect(first.items).toHaveLength(200);
    expect(store.listSavedFilters({ limit: 1000, cursor: first.nextCursor }).items).toHaveLength(5);
    store.close();
});

test("@core saved filters validate structured data and size limits", () => {
    const store = openArcStore({ path: path(), ...identity });
    expect(() => store.createSavedFilter(filter("  "))).toThrow();
    const nameAtLimit = store.createSavedFilter(filter("é".repeat(128)));
    for (const name of ["x".repeat(257), "é".repeat(129)]) {
        expect(() => store.createSavedFilter(filter(name))).toThrow("Filter name is too long (maximum 256 bytes)");
        expect(() => store.updateSavedFilter(nameAtLimit.id, filter(name))).toThrow("Filter name is too long (maximum 256 bytes)");
    }
    store.deleteSavedFilter(nameAtLimit.id);
    expect(() => store.createSavedFilter({ ...filter("bad"), filter: [] } as never)).toThrow();
    expect(() => store.createSavedFilter({ ...filter("bad"), filter: { value: NaN } })).toThrow();
    expect(() => store.createSavedFilter({ ...filter("bad"), filter: { value: "x".repeat(65536) } })).toThrow();
    expect(() => store.createSavedFilter({ ...filter("bad"), view: { ...filter("bad").view, layout: "grid" } } as never)).toThrow();
    expect(() => store.createSavedFilter({ ...filter("bad"), view: { ...filter("bad").view, properties: Array(129).fill("x") } })).toThrow();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => store.createSavedFilter({ ...filter("bad"), filter: circular } as never)).toThrow();
    expect(() => store.getSavedFilter(0)).toThrow();
    expect(store.listSavedFilters().items).toEqual([]);
    store.close();
});
