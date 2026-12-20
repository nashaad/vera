import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importArcDatabase, openArcStore } from "../src/index";
import type { ArcStore } from "../src/types";

const dirs: string[] = [];
const stores: ArcStore[] = [];

afterEach(() => {
    for (const store of stores.splice(0)) store.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function directory(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-export-"));
    dirs.push(dir);
    return dir;
}

function open(dir: string, name: string, account: string, place: string): ArcStore {
    const store = openArcStore({ path: join(dir, name), account, place });
    stores.push(store);
    return store;
}

function populate(store: ArcStore): void {
    const project = store.createProject({ name: "Launch", brief: "Ship it" });
    const epic = store.createEpic({ name: "Core", project: project.key });
    const parent = store.createTask({ title: "Parent", project: project.key, epic: epic.key });
    const child = store.createTask({ title: "Child", parent: parent.id });
    const other = store.createTask({ title: "Other" });
    store.addDependency(child.id, other.id);
    store.addComment(child.id, { body: "Looks good", kind: "comment", commentKind: "decided" });
    store.updateTask(parent.id, { body: "Revised body" }, { baseVersion: parent.bodyVersion });
    store.createTodo({ title: "Todo item" });
    store.createSavedFilter({
        name: "Launch work",
        filter: { project: project.key },
        view: { layout: "list", groupBy: null, order: "newest", properties: ["title"] },
    });
}

test("@core restoring an export into an empty store reproduces the file byte for byte", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    populate(source);
    const first = join(dir, "first.jsonl");
    source.exportArc(first);

    const target = open(dir, "target.sqlite", "ana", "desk");
    const result = importArcDatabase(target, first);
    expect(target.identity()).toEqual({ account: "nash", place: "mbp" });
    expect(result.tasks.imported).toBe(3);
    expect(result.todos.imported).toBe(1);

    const second = join(dir, "second.jsonl");
    target.exportArc(second);
    expect(readFileSync(second, "utf8")).toBe(readFileSync(first, "utf8"));
});

test("@core adding an export to a populated store renumbers records and keeps their links", () => {
    const dir = directory();
    const source = open(dir, "source.jsonl.sqlite", "nash", "mbp");
    populate(source);
    const file = join(dir, "source.jsonl");
    source.exportArc(file);

    const target = open(dir, "target.sqlite", "nash", "desk");
    target.createTask({ title: "Existing" });
    target.createProject({ name: "Other" });
    const before = target.listTasks({ limit: 100 }).items.length;
    const result = importArcDatabase(target, file);
    const tasks = target.listTasks({ limit: 100 }).items;
    expect(tasks.length).toBe(before + 3);
    expect(result.tasks.imported).toBe(3);
    expect(result.todos.imported).toBe(1);
    expect(result.projects.skippedByReason.already_present).toBe(1);

    const child = tasks.find(task => task.title === "Child")!;
    const parent = tasks.find(task => task.title === "Parent")!;
    expect(child.place).toBe("desk");
    expect(child.parent).toBe(parent.id);
    expect(target.getTask(parent.id)!.body).toBe("Revised body");
    const comments = target.listComments(child.id).items.map(comment => comment.body);
    expect(comments).toContain("Looks good");
    expect(comments.some(body => /^Imported \d{4}-\d{2}-\d{2}, was mbp-\d+\.$/.test(body))).toBe(true);
    expect(target.listDependencies(child.id).items.map(task => task.title)).toEqual(["Other"]);
    expect(target.listSavedFilters().items.map(filter => filter.name)).toContain("Launch work");

    const addedIds = new Set([
        ...tasks.filter(task => ["Parent", "Child", "Other"].includes(task.title)).map(task => task.id),
        ...target.listTodos({ limit: 100 }).items.filter(todo => todo.title === "Todo item").map(todo => todo.id),
    ]);
    const added = target.listEvents({ limit: 200 }).items.filter(event => addedIds.has(event.taskId));
    expect(added.length).toBeGreaterThan(0);
    for (const event of added) expect(event.payload.taskId).toBe(event.taskId);
    const other = tasks.find(task => task.title === "Other")!;
    expect(added.find(event => event.kind === "dep_add")).toMatchObject({ taskId: child.id, payload: { excerpt: other.id } });

    const launch = target.getProject("Launch")!;
    expect(launch.key).not.toBe(source.getProject("Launch")!.key);
    expect(target.listSavedFilters().items.find(filter => filter.name === "Launch work")!.filter.project).toBe(launch.key);
});

test("@core importing the same export twice adds the records again but not the saved filter", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    populate(source);
    const file = join(dir, "source.jsonl");
    source.exportArc(file);

    const target = open(dir, "target.sqlite", "nash", "desk");
    importArcDatabase(target, file);
    const again = importArcDatabase(target, file);
    expect(again.savedFilters.skippedByReason.already_present).toBe(1);
    expect(target.listSavedFilters().items.filter(filter => filter.name === "Launch work")).toHaveLength(1);
    expect(target.listTasks({ limit: 100 }).items.filter(task => task.title === "Child")).toHaveLength(2);
});

test("@core a broken export line leaves the target store unchanged", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    populate(source);
    const file = join(dir, "broken.jsonl");
    source.exportArc(file);
    writeFileSync(file, readFileSync(file, "utf8") + "[\"tasks\",{\"id\":\n");

    const target = open(dir, "target.sqlite", "nash", "desk");
    target.createTask({ title: "Existing" });
    const before = target.listTasks({ limit: 100 }).items.map(task => task.title);
    const identity = target.identity();
    expect(() => importArcDatabase(target, file)).toThrow("Invalid Arc export line");
    expect(target.listTasks({ limit: 100 }).items.map(task => task.title)).toEqual(before);
    expect(target.identity()).toEqual(identity);
});

test("@core export refuses to overwrite a file that is not an Arc export", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    populate(source);
    const destination = join(dir, "notes.txt");
    writeFileSync(destination, "keep me\n");

    expect(() => source.exportArc(destination)).toThrow("is not an Arc export");
    expect(readFileSync(destination, "utf8")).toBe("keep me\n");
});

test("@core an export cut before its counters is refused by an empty and a populated store", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    populate(source);
    const file = join(dir, "cut.jsonl");
    source.exportArc(file);
    writeFileSync(file, readFileSync(file, "utf8").split("\n").filter(line => !line.startsWith('["counters"')).join("\n"));

    const empty = open(dir, "empty.sqlite", "ana", "desk");
    expect(() => importArcDatabase(empty, file)).toThrow("is incomplete");
    expect(empty.listTasks({ limit: 100 }).items).toEqual([]);
    expect(empty.identity()).toEqual({ account: "ana", place: "desk" });

    const populated = open(dir, "populated.sqlite", "nash", "desk");
    populated.createTask({ title: "Existing" });
    const before = populated.listTasks({ limit: 100 }).items.map(task => task.title);
    expect(() => importArcDatabase(populated, file)).toThrow("is incomplete");
    expect(populated.listTasks({ limit: 100 }).items.map(task => task.title)).toEqual(before);
});

test("@core export into a directory is refused before anything is opened", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    populate(source);
    const destination = join(dir, "folder");
    mkdirSync(destination);

    expect(() => source.exportArc(destination)).toThrow("is not a regular file");
    expect(lstatSync(destination).isDirectory()).toBe(true);
});

test("@core export into a missing folder names the folder and the reason, not the temp file", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    populate(source);
    const destination = join(dir, "missing", "out.jsonl");

    let message = "";
    try {
        source.exportArc(destination);
    } catch (error) {
        message = (error as Error).message;
    }
    expect(message).toContain(destination);
    expect(message).toContain("the folder does not exist");
    expect(message).not.toContain(".tmp");
});

test.skipIf(process.platform === "win32")("@core export into a read-only folder names the folder and the reason, not the temp file", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    populate(source);
    const folder = join(dir, "locked");
    mkdirSync(folder);
    const destination = join(folder, "out.jsonl");
    chmodSync(folder, 0o500);

    let message = "";
    try {
        source.exportArc(destination);
    } catch (error) {
        message = (error as Error).message;
    } finally {
        chmodSync(folder, 0o700);
    }
    expect(message).toContain(destination);
    expect(message).toContain("the folder is not writable");
    expect(message).not.toContain(".tmp");
});

test.skipIf(process.platform === "win32")("@core export through a symlink updates the link target and keeps the link", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    populate(source);
    const real = join(dir, "real.jsonl");
    const link = join(dir, "link.jsonl");
    source.exportArc(real);
    symlinkSync(real, link);

    source.createTask({ title: "Added later" });
    source.exportArc(link);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(real);
    expect(readFileSync(real, "utf8")).toContain("Added later");
});

test("@core adding an export maps a legacy alias parent in a saved filter, even when the store already has the alias", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    populate(source);
    const sourceDb = new Database(join(dir, "source.sqlite"));
    const parentRow = sourceDb.query<{ id: number }, [string]>("SELECT id FROM tasks WHERE title = ?").get("Parent")!;
    sourceDb.query("INSERT INTO aliases (old_id, task_id) VALUES (?, ?)").run("old-2", parentRow.id);
    sourceDb.close();
    source.createSavedFilter({ name: "Under old", filter: { parent: "old-2" }, view: { layout: "list", groupBy: null, order: "newest", properties: ["title"] } });
    const file = join(dir, "alias.jsonl");
    source.exportArc(file);

    const target = open(dir, "target.sqlite", "nash", "desk");
    target.createTask({ title: "Existing" });
    const targetDb = new Database(join(dir, "target.sqlite"));
    const existingRow = targetDb.query<{ id: number }, [string]>("SELECT id FROM tasks WHERE title = ?").get("Existing")!;
    targetDb.query("INSERT INTO aliases (old_id, task_id) VALUES (?, ?)").run("old-2", existingRow.id);
    targetDb.close();

    importArcDatabase(target, file);
    const copy = target.listTasks({ limit: 100 }).items.find(task => task.title === "Parent")!;
    const filter = target.listSavedFilters().items.find(item => item.name === "Under old")!;
    expect(filter.filter.parent).toBe(copy.id);
});

function asSchema10(file: string): void {
    const lines = readFileSync(file, "utf8").split("\n").map(line => {
        if (line.startsWith('{"arcExport"')) return line.replace(/"schema":\d+/, '"schema":10');
        if (line.startsWith('["projects"')) return line.replace('"name":"General"', '"name":"Personal"');
        return line;
    });
    writeFileSync(file, lines.join("\n"));
}

test("@core restoring a schema 10 export renames its Personal project to General", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    source.createTask({ title: "Loose" });
    const file = join(dir, "old.jsonl");
    source.exportArc(file);
    asSchema10(file);

    const target = open(dir, "target.sqlite", "ana", "desk");
    importArcDatabase(target, file);
    const names = target.listProjects({ limit: 100 }).items.map(project => project.name);
    expect(names).toEqual(["General"]);
    const loose = target.listTasks({ limit: 100 }).items.find(task => task.title === "Loose")!;
    expect(loose.project).toBe(target.getProject("General")!.key);
    expect(target.createTask({ title: "New" }).project).toBe(target.getProject("General")!.key);
});

test("@core adding a schema 10 export puts its Personal tasks in General", () => {
    const dir = directory();
    const source = open(dir, "source.sqlite", "nash", "mbp");
    source.createTask({ title: "Loose" });
    const file = join(dir, "old.jsonl");
    source.exportArc(file);
    asSchema10(file);

    const target = open(dir, "target.sqlite", "nash", "desk");
    target.createTask({ title: "Existing" });
    const result = importArcDatabase(target, file);
    expect(result.projects.skippedByReason.already_present).toBe(1);
    expect(target.listProjects({ limit: 100 }).items.map(project => project.name)).toEqual(["General"]);
    const loose = target.listTasks({ limit: 100 }).items.find(task => task.title === "Loose")!;
    expect(loose.project).toBe(target.getProject("General")!.key);
});
