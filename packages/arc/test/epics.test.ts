import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, runArcOperation, runIdempotentArcOperation } from "../src/index.ts";
import type { ArcStore } from "../src/index.ts";

function store() {
    return openArcStore({ path: ":memory:", account: "nash", place: "mbp" });
}

test("Personal is protected and does not prevent setting a place", () => {
    const arc = store();
    const personal = arc.getProject("Personal")!;
    expect(personal.status).toBe("in_progress");
    expect(() => arc.updateProject(personal.key, { name: "Other" })).toThrow();
    expect(() => arc.updateProject(personal.key, { status: "completed" })).toThrow();
    expect(() => arc.archiveProject(personal.key)).toThrow();
    expect(arc.updateProject(personal.key, { brief: "private", targetDate: "2026-12-01" }).brief).toBe("private");
    arc.setPlace("laptop");
    expect(arc.getProject("Personal")?.place).toBe("laptop");
    expect(arc.createTask({ title: "default" }).project).toBe(personal.key);
    expect(arc.createTodo({ title: "todo" }).project).toBeNull();
    expect(() => arc.setPlace("other")).toThrow();
    arc.close();
});

test("epic assignment and moving a parent keep sub-task membership consistent", () => {
    const arc = store();
    const one = arc.createProject({ name: "One" });
    const two = arc.createProject({ name: "Two" });
    const epic = arc.createEpic({ project: one.key, name: "Milestone", brief: "A brief" });
    const parent = arc.createTask({ title: "Parent", epic: epic.key });
    const child = arc.createTask({ title: "Child", parent: parent.id });
    expect(parent).toMatchObject({ project: one.key, epic: epic.key, epicName: "Milestone" });
    expect(child).toMatchObject({ project: one.key, epic: epic.key, epicName: "Milestone" });
    expect(() => arc.createTask({ title: "Invalid", parent: parent.id, epic: epic.key })).toThrow();
    expect(() => arc.updateTask(child.id, { epic: null })).toThrow();
    expect(() => arc.updateTask(child.id, { project: two.key })).toThrow();
    const moved = arc.updateTask(parent.id, { project: two.key });
    expect(moved).toMatchObject({ project: two.key, epic: null, epicName: null });
    expect(arc.getTask(child.id)).toMatchObject({ project: two.key, epic: null, epicName: null });
    expect(arc.listEvents({ task: child.id }).items.map(event => event.kind)).toEqual(["create", "edit"]);
    arc.updateTask(parent.id, { epic: epic.key });
    expect(arc.getTask(child.id)).toMatchObject({ project: one.key, epic: epic.key });
    arc.updateTask(parent.id, { epic: null });
    expect(arc.getTask(child.id)).toMatchObject({ project: one.key, epic: null });
    expect(arc.getEpic(epic.key)).toMatchObject({ project: one.key, projectName: "One" });
    expect(arc.updateEpic(epic.key, { status: "completed" }).status).toBe("completed");
    expect(arc.archiveEpic(epic.key).archivedAt).not.toBeNull();
    expect(arc.listEpics().items).toHaveLength(0);
    expect(arc.listEpics({ includeArchived: true }).items).toHaveLength(1);
    arc.close();
});

test("unarchiving an epic clears only its archive timestamp under an archived project", () => {
    const arc = store();
    const project = arc.createProject({ name: "Voyage" });
    const epic = arc.createEpic({ project: project.key, name: "Sail", status: "completed", brief: "Chart" });
    expect(arc.unarchiveEpic(epic.key)).toEqual(epic);
    const archived = arc.archiveEpic(epic.key);
    arc.archiveProject(project.key);
    const restored = arc.unarchiveEpic(epic.key);
    expect(restored).toEqual({ ...archived, archivedAt: null });
    expect(arc.unarchiveEpic(epic.key)).toEqual(restored);
    expect(arc.getProject(project.key)?.archivedAt).not.toBeNull();
    arc.close();
});

test("keyed epic unarchive replays without reapplying after reopening", () => {
    const directory = mkdtempSync(join(tmpdir(), "arc-epic-unarchive-"));
    const path = join(directory, "arc.db");
    const identity = { account: "crow", place: "mbp" };
    let arc: ArcStore | undefined = openArcStore({ path, ...identity });
    const ports = { store: () => arc ?? null, identity: () => identity };
    const stamp = Date.now().toString(16).padStart(12, "0");
    const options = { key: `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-000000000001`, subject: "captain" };
    try {
        const project = arc.createProject({ name: "Voyage" });
        const epic = arc.createEpic({ project: project.key, name: "Sail" });
        const archived = arc.archiveEpic(epic.key);
        const params = { ref: epic.key };
        const first = runIdempotentArcOperation(ports, "unarchive_epic", params, options);
        expect(first).toEqual({ ...archived, archivedAt: null });
        arc.archiveEpic(epic.key);
        expect(runIdempotentArcOperation(ports, "unarchive_epic", params, options)).toEqual(first);
        expect(arc.getEpic(epic.key)?.archivedAt).not.toBeNull();
        expect(runIdempotentArcOperation(ports, "unarchive_epic", { ref: epic.key + 1 }, options)).toMatchObject({ code: "conflict" });
        arc.close();
        arc = undefined;
        arc = openArcStore({ path, ...identity });
        expect(runIdempotentArcOperation(ports, "unarchive_epic", params, options)).toEqual(first);
        expect(arc.getEpic(epic.key)?.archivedAt).not.toBeNull();
    } finally {
        arc?.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test("parenting moves a task into its parent's project and epic", () => {
    const arc = store();
    const one = arc.createProject({ name: "One" });
    const two = arc.createProject({ name: "Two" });
    const parentEpic = arc.createEpic({ project: one.key, name: "Parent epic" });
    const ownEpic = arc.createEpic({ project: two.key, name: "Own epic" });
    const parent = arc.createTask({ title: "Parent", epic: parentEpic.key });
    const task = arc.createTask({ title: "Move me", epic: ownEpic.key });
    const moved = arc.updateTask(task.id, { parent: parent.id });
    expect(moved).toMatchObject({ parent: parent.id, project: one.key, epic: parentEpic.key });
    expect(arc.epicProgress([ownEpic.key, parentEpic.key])).toMatchObject([{ total: 0 }, { total: 2 }]);
    const message = "Move the parent or make the sub-task top-level before setting its project";
    expect(() => arc.updateTask(task.id, { project: one.key })).toThrow(message);
    expect(() => arc.updateTask(task.id, { project: null })).toThrow(message);
    expect(() => arc.updateTask(task.id, { project: two.key })).toThrow(message);
    expect(() => arc.createTask({ title: "Child", parent: parent.id, project: one.key })).toThrow(message);
    expect(arc.updateTask(task.id, { title: "Still editable" }).project).toBe(one.key);
    expect(arc.updateTask(task.id, { parent: null, project: two.key })).toMatchObject({
        parent: null, project: two.key, epic: null,
    });
    arc.close();
});

test("epic names identify their projects and lists are paged", () => {
    const arc = store();
    const one = arc.createProject({ name: "One" });
    const two = arc.createProject({ name: "Two" });
    const first = arc.createEpic({ project: one.key, name: "Shared" });
    const second = arc.createEpic({ project: two.key, name: "Shared" });
    expect(() => arc.getEpic("Shared")).toThrow(`${first.key} (One), ${second.key} (Two)`);
    expect(arc.listEpics({ project: one.key }).items.map(item => item.key)).toEqual([first.key]);
    const page = arc.listEpics({ limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(arc.listEpics({ limit: 1, cursor: page.nextCursor }).items).toHaveLength(1);
    arc.close();
});

test("epic filtering and progress include non-archived sub-tasks", () => {
    const arc = store();
    const project = arc.createProject({ name: "Work" });
    const epic = arc.createEpic({ project: project.key, name: "Milestone" });
    const parent = arc.createTask({ title: "Parent", epic: epic.key, status: "done" });
    const child = arc.createTask({ title: "Child", parent: parent.id, status: "blocked" });
    arc.createTask({ title: "Failed", epic: epic.key, status: "failed" });
    const archived = arc.createTask({ title: "Archived", parent: parent.id });
    arc.archiveTask(archived.id);
    const other = arc.createTask({ title: "Other" });
    expect(arc.epicProgress([epic.key])).toEqual([{ epic: epic.key, total: 3, done: 1, open: 1, blocked: 1, percentDone: 33 }]);
    expect(arc.listTasks({ epic: epic.key }).items.map(item => item.id)).toContain(child.id);
    expect(arc.listTasks({ epic: null }).items.map(item => item.id)).toEqual([other.id]);
    expect(arc.countTasks({ epic: epic.key }, "epic").groups).toEqual([{ key: epic.key, label: "Milestone", count: 3 }]);
    const empty = arc.createEpic({ project: project.key, name: "Empty" });
    expect(arc.epicProgress([empty.key])[0]).toEqual({ epic: empty.key, total: 0, done: 0, open: 0, blocked: 0, percentDone: 0 });
    arc.close();
});

test("operations validate epic writes, filters and progress", () => {
    const arc = store();
    const ports = { store: () => arc, identity: () => ({ account: "nash", place: "mbp" }) };
    const project = arc.createProject({ name: "Work" });
    const created = runArcOperation(ports, "create_epic", { input: { project: project.key, name: "Journey" } });
    expect(created).toMatchObject({ project: project.key, name: "Journey" });
    const epic = arc.getEpic("Journey")!;
    expect(runArcOperation(ports, "create_task", { input: { title: "Prepare", epic: epic.key, status: "needs_breakdown" } })).toMatchObject({ epic: epic.key, status: "needs_breakdown" });
    expect(runArcOperation(ports, "list_tasks", { options: { epic: epic.key } })).toMatchObject({ items: [{ epic: epic.key }] });
    expect(runArcOperation(ports, "epic_progress", { refs: [epic.key] })).toMatchObject([{ total: 1, open: 1 }]);
    expect(runArcOperation(ports, "create_epic", { input: { name: "No project" } })).toMatchObject({ code: "invalid_request" });
    arc.close();
});
