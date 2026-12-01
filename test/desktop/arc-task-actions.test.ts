import { describe, expect, test } from "bun:test";
import {
    beginTaskBodySave,
    createTaskBodyDraft,
    editTaskBody,
    failTaskBodySave,
    hasTaskBodyConflict,
    receiveTaskBody,
} from "../../clients/ui/src/pages/arc/task-body-draft.ts";
import { allowedTaskTransitions, TaskActions } from "../../clients/ui/src/pages/arc/task/task-actions.ts";
import type { ArcTaskPageSource } from "../../clients/ui/src/pages/arc/types.ts";
import type { Task, TaskInput, TaskStatus, TaskTransition } from "../../packages/arc/src/types.ts";

const task: Task = {
    id: "crow/1",
    shortId: "1",
    place: "crow",
    number: 1,
    kind: "task",
    title: "Find the map",
    body: "Old map",
    bodyVersion: 4,
    status: "in_progress",
    priority: 2,
    topic: "",
    project: null,
    projectName: null,
    epic: null,
    epicName: null,
    parent: null,
    assignee: null,
    dueAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    createdSession: null,
    archivedAt: null,
};

function source(overrides: Partial<ArcTaskPageSource> = {}): ArcTaskPageSource {
    const unused = async (): Promise<never> => { throw new Error("Unexpected source call"); };
    return {
        getTask: async () => task,
        updateTask: unused,
        archiveTask: unused,
        transitionTask: unused,
        listDependencies: unused,
        addDependency: unused,
        removeDependency: unused,
        listTasks: unused,
        listTaskSessions: unused,
        listProjects: unused,
        listComments: unused,
        addComment: unused,
        listEvents: unused,
        listBodyVersions: unused,
        getBodyVersion: unused,
        ...overrides,
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

describe("task actions", () => {
    test("allowed transitions match each task status", () => {
        const expected: Record<TaskStatus, TaskTransition[]> = {
            draft: ["publish", "breakdown"],
            needs_breakdown: ["publish"],
            ready: ["start", "breakdown"],
            in_progress: ["review", "done", "fail", "release", "block", "breakdown"],
            blocked: ["fail", "release", "unblock"],
            review: ["done", "fail", "release"],
            done: [],
            failed: [],
        };
        for (const status of Object.keys(expected) as TaskStatus[]) {
            expect([...allowedTaskTransitions(status)].sort()).toEqual([...expected[status]].sort());
        }
    });

    test("loads and notifies subscribers, then unsubscribes", async () => {
        const pending = deferred<Task | null>();
        const refs: string[] = [];
        const actions = new TaskActions(task.id, source({ getTask: async (ref) => {
            refs.push(ref);
            return pending.promise;
        } }));
        let notifications = 0;
        const unsubscribe = actions.subscribe(() => { notifications++; });
        const loading = actions.load();
        expect(actions.snapshot().loading).toBe(true);
        pending.resolve(task);
        await loading;
        expect(refs).toEqual([task.id]);
        expect(actions.snapshot().task).toEqual(task);
        expect(actions.snapshot().loading).toBe(false);
        expect(notifications).toBeGreaterThan(0);
        unsubscribe();
        const count = notifications;
        await actions.load();
        expect(notifications).toBe(count);
    });

    test("only body saves carry a body version, so field edits survive a changed body", async () => {
        const calls: Array<{ ref: string; patch: Partial<TaskInput>; baseVersion: number | undefined }> = [];
        const server = { ...task, body: "Changed elsewhere", bodyVersion: 5 };
        const actions = new TaskActions(task.id, source({ updateTask: async (ref, patch, options) => {
            calls.push({ ref, patch, baseVersion: options.baseVersion });
            if (options.baseVersion !== undefined && options.baseVersion !== server.bodyVersion) {
                throw Object.assign(new Error("Version conflict"), { code: "conflict" });
            }
            return {
                ...server,
                title: patch.title ?? server.title,
                priority: patch.priority ?? server.priority,
                project: typeof patch.project === "number" ? patch.project : server.project,
                body: patch.body ?? server.body,
            };
        } }));
        await actions.load();
        for (const patch of [{ title: "New map" }, { priority: 1 }, { project: 7 }]) {
            await actions.update(patch);
        }
        await actions.update({ body: "Draft" }, 5);
        expect(calls).toEqual([
            { ref: task.id, patch: { title: "New map" }, baseVersion: undefined },
            { ref: task.id, patch: { priority: 1 }, baseVersion: undefined },
            { ref: task.id, patch: { project: 7 }, baseVersion: undefined },
            { ref: task.id, patch: { body: "Draft" }, baseVersion: 5 },
        ]);
    });

    test("conflict reloads the server task and rejects the draft save", async () => {
        const server = { ...task, body: "Server map", bodyVersion: 5 };
        const conflict = Object.assign(new Error("Version conflict"), { code: "conflict" });
        let reads = 0;
        const actions = new TaskActions(task.id, source({
            getTask: async () => ++reads === 1 ? task : server,
            updateTask: async () => { throw conflict; },
        }));
        await actions.load();
        await expect(actions.update({ body: "My draft" }, 4)).rejects.toBe(conflict);
        expect(reads).toBe(2);
        expect(actions.snapshot().task).toEqual(server);
        expect(actions.snapshot().notice).toBeNull();
        expect(actions.snapshot().busy).toBe(false);

        const draft = beginTaskBodySave(editTaskBody(createTaskBodyDraft({
            taskId: task.id,
            body: task.body,
            bodyVersion: task.bodyVersion,
        }), "My draft"));
        const reloaded = receiveTaskBody(failTaskBodySave(draft, conflict.message), {
            taskId: server.id,
            body: actions.snapshot().task!.body,
            bodyVersion: actions.snapshot().task!.bodyVersion,
        });
        expect(reloaded.body).toBe("My draft");
        expect(reloaded.baseVersion).toBe(4);
        expect(reloaded.server.body).toBe("Server map");
        expect(hasTaskBodyConflict(reloaded)).toBe(true);
    });

    test("body save errors stay with the editor when conflict reload fails", async () => {
        for (const outcome of ["missing", "unavailable", "write failure"] as const) {
            let reads = 0;
            const actions = new TaskActions(task.id, source({
                getTask: async () => {
                    if (++reads === 1) return task;
                    if (outcome === "missing") return null;
                    throw new Error("Read unavailable");
                },
                updateTask: async () => {
                    if (outcome === "write failure") throw new Error("Write unavailable");
                    throw Object.assign(new Error("Version conflict"), { code: "conflict" });
                },
            }));
            await actions.load();
            const message = outcome === "missing" ? "could not be found"
                : outcome === "unavailable" ? "latest version could not be loaded"
                    : "Write unavailable";
            await expect(actions.update({ body: "My draft" }, 4)).rejects.toThrow(message);
            expect(actions.snapshot()).toMatchObject({ task, busy: false, error: null, notice: null });
        }
    });

    test("ordinary update failures remain visible and do not reload", async () => {
        let reads = 0;
        const actions = new TaskActions(task.id, source({
            getTask: async () => { reads++; return task; },
            updateTask: async () => { throw new Error("Update unavailable"); },
        }));
        await actions.load();
        await expect(actions.update({ title: "New map" })).rejects.toThrow("Update unavailable");
        expect(reads).toBe(1);
        expect(actions.snapshot().task).toEqual(task);
        expect(actions.snapshot().error).toContain("Update unavailable");
        expect(actions.snapshot().busy).toBe(false);
    });

    test("transition and archive call the source and retain returned tasks", async () => {
        const calls: string[] = [];
        const transitioned = { ...task, status: "review" as const };
        const archived = { ...transitioned, archivedAt: "2026-01-02T00:00:00Z" };
        const actions = new TaskActions(task.id, source({
            transitionTask: async (ref, transition) => { calls.push(`${ref}:${transition}`); return transitioned; },
            archiveTask: async (ref) => { calls.push(`${ref}:archive`); return archived; },
        }));
        await actions.load();
        await actions.transition("review");
        expect(actions.snapshot().task).toEqual(transitioned);
        await actions.archive();
        expect(actions.snapshot().task).toEqual(archived);
        expect(calls).toEqual(["crow/1:review", "crow/1:archive"]);
    });

    test("refused transitions reload and preserve the host message", async () => {
        for (const code of ["conflict", "invalid_request"] as const) {
            const ready = { ...task, status: "ready" as const };
            const server = { ...task, status: "blocked" as const };
            const message = "Task has unfinished dependencies. Complete them and retry: crow-2.";
            let calls = 0;
            const actions = new TaskActions(task.id, source({
                getTask: async () => server,
                transitionTask: async () => {
                    calls++;
                    throw Object.assign(new Error(message), { code });
                },
            }), ready);
            await actions.transition("start");
            expect(actions.snapshot()).toMatchObject({ task: server, busy: false, error: message });
            expect(actions.snapshot().notice).toContain("status");
            await actions.transition("start");
            expect(calls).toBe(1);
        }
    });

    test("unchanged status retains the refusal without a status refresh notice", async () => {
        const actions = new TaskActions(task.id, source({
            getTask: async () => task,
            transitionTask: async () => { throw Object.assign(new Error("Dependencies unfinished"), { code: "conflict" }); },
        }), task);
        await actions.transition("review");
        expect(actions.snapshot()).toMatchObject({ task, error: "Dependencies unfinished", notice: null, busy: false });
    });

    test("disposing during transition reload ignores its response", async () => {
        const pending = deferred<Task | null>();
        const actions = new TaskActions(task.id, source({
            getTask: async () => pending.promise,
            transitionTask: async () => { throw Object.assign(new Error("Transition refused"), { code: "invalid_request" }); },
        }), task);
        const transition = actions.transition("review");
        await Promise.resolve();
        actions.dispose();
        const snapshot = actions.snapshot();
        pending.resolve({ ...task, status: "done" });
        await transition;
        expect(actions.snapshot()).toBe(snapshot);
    });

    test("transition reload failures keep both errors and non-transition invalid requests do not reload", async () => {
        for (const missing of [false, true]) {
            const actions = new TaskActions(task.id, source({
                getTask: async () => { if (missing) return null; throw new Error("Read unavailable"); },
                transitionTask: async () => { throw Object.assign(new Error("Transition refused"), { code: "invalid_request" }); },
            }), task);
            await actions.transition("review");
            expect(actions.snapshot().error).toContain("Transition refused");
            expect(actions.snapshot().notice).toContain(missing ? "could not be found" : "could not be loaded");
        }
        let reads = 0;
        const actions = new TaskActions(task.id, source({
            getTask: async () => { reads++; return task; },
            updateTask: async () => { throw Object.assign(new Error("Invalid title"), { code: "invalid_request" }); },
        }), task);
        await expect(actions.update({ title: "" })).rejects.toThrow("Invalid title");
        expect(reads).toBe(0);
        expect(actions.snapshot().error).toBe("Invalid title");
    });

    test("load failures stay local", async () => {
        const actions = new TaskActions(task.id, source({ getTask: async () => { throw new Error("Read unavailable"); } }));
        await actions.load();
        expect(actions.snapshot().error).toContain("Read unavailable");
        expect(actions.snapshot().loading).toBe(false);
    });

    test("dispose ignores stale load responses and clears subscribers", async () => {
        const pending = deferred<Task | null>();
        const actions = new TaskActions(task.id, source({ getTask: async () => pending.promise }));
        let notifications = 0;
        actions.subscribe(() => { notifications++; });
        const loading = actions.load();
        actions.dispose();
        const count = notifications;
        pending.resolve(task);
        await loading;
        expect(actions.snapshot().task).toBeNull();
        expect(notifications).toBe(count);
    });
});
