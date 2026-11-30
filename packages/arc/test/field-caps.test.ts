import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importArcDatabase, openArcStore } from "../src/index";

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function paths(): { source: string; target: string } {
    const dir = mkdtempSync(join(tmpdir(), "arc-caps-"));
    dirs.push(dir);
    return { source: join(dir, "old.sqlite"), target: join(dir, "new.sqlite") };
}

const cases = [
    { field: "title", valid: "🦜".repeat(500), invalid: "🦜".repeat(501), error: "title exceeds 500 characters" },
    { field: "body", valid: "é".repeat(131072), invalid: "é".repeat(131072) + "a", error: "body exceeds 262144 UTF-8 bytes" },
    { field: "topic", valid: "🦜".repeat(200), invalid: "🦜".repeat(201), error: "topic exceeds 200 characters" },
    { field: "assignee", valid: "🦜".repeat(200), invalid: "🦜".repeat(201), error: "assignee exceeds 200 characters" },
    { field: "createdSession", valid: "🦜".repeat(200), invalid: "🦜".repeat(201), error: "created session exceeds 200 characters" },
] as const;

test("@core task and todo writes enforce field caps and preserve failed updates", () => {
    const store = openArcStore({ path: paths().target, account: "nash", place: "mbp" });
    try {
        for (const kind of ["task", "todo"] as const) {
            const create = kind === "task" ? store.createTask : store.createTodo;
            const update = kind === "task" ? store.updateTask : store.updateTodo;
            const get = kind === "task" ? store.getTask : store.getTodo;
            for (const item of cases) {
                const record = create({ title: "valid", [item.field]: item.valid });
                expect(get(record.id)?.[item.field]).toBe(item.valid);
                expect(() => create({ title: "valid", [item.field]: item.invalid })).toThrow(item.error);
                expect(() => update(record.id, { [item.field]: item.invalid })).toThrow(item.error);
                expect(get(record.id)?.[item.field]).toBe(item.valid);
                expect(update(record.id, { [item.field]: item.valid })[item.field]).toBe(item.valid);
            }
        }
    } finally {
        store.close();
    }
});

test("@core project writes enforce the name and UTF-8 brief caps", () => {
    const store = openArcStore({ path: paths().target, account: "nash", place: "mbp" });
    try {
        const name = "🦜".repeat(500);
        const brief = "é".repeat(32768);
        const project = store.createProject({ name, brief });
        expect(() => store.createProject({ name: name + "🦜" })).toThrow("project name exceeds 500 characters");
        expect(() => store.updateProject(project.key, { name: name + "🦜" })).toThrow("project name exceeds 500 characters");
        expect(() => store.createProject({ name: "other", brief: brief + "x" })).toThrow("project brief exceeds 65536 UTF-8 bytes");
        expect(() => store.updateProject(project.key, { brief: brief + "x" })).toThrow("project brief exceeds 65536 UTF-8 bytes");
        expect(store.getProject(project.key)).toMatchObject({ name, brief });
        expect(store.updateProject(project.key, { name, brief })).toMatchObject({ name, brief });
    } finally {
        store.close();
    }
});

test("@core legacy over-cap records reject the whole import and identify the old ID", () => {
    const { source, target } = paths();
    const db = new Database(source);
    db.exec(readFileSync(new URL("./legacy-schema.sql", import.meta.url), "utf8"));
    db.exec(`INSERT INTO projects (id, name, created_at) VALUES ('project-old', 'Project', '2024-01-01');
        INSERT INTO issues (id, title, type, created_at, updated_at) VALUES
        ('old-1', 'Valid', 'work', '2024-01-01', '2024-01-01'),
        ('old-2', 'Valid', 'todo', '2024-01-02', '2024-01-02');`);
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    try {
        for (const item of cases) {
            const column = item.field === "assignee" ? "assigned_to" : item.field === "createdSession" ? "created_session" : item.field;
            db.query(`UPDATE issues SET ${column} = ? WHERE id = 'old-2'`).run(item.invalid);
            expect(() => importArcDatabase(store, source)).toThrow(`Legacy record old-2: ${item.error}`);
            expect(store.listProjects().items.map(project => project.name)).toEqual(["Personal"]);
            expect(store.listTasks().items).toHaveLength(0);
            expect(store.listTodos().items).toHaveLength(0);
            expect(store.resolveTaskRef("old-1")).toBeNull();
            db.query(`UPDATE issues SET ${column} = ? WHERE id = 'old-2'`).run(item.valid);
        }
        const name = "x".repeat(500);
        db.query("UPDATE projects SET name = ? WHERE id = 'project-old'").run(name + "x");
        expect(() => importArcDatabase(store, source)).toThrow("Legacy record project-old: project name exceeds 500 characters");
        expect(store.listProjects().items.map(project => project.name)).toEqual(["Personal"]);
        expect(store.listTasks().items).toHaveLength(0);
        db.query("UPDATE projects SET name = ? WHERE id = 'project-old'").run(name);
        expect(importArcDatabase(store, source).todos.imported).toBe(1);
        expect(store.getProject(name)?.name).toBe(name);
        expect(store.resolveTaskRef("old-1")).toBe("nash/mbp/1");
    } finally {
        store.close();
        db.close();
    }
});
