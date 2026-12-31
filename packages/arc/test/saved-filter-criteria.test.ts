import { expect, test } from "bun:test";
import { openArcStore, runArcOperation } from "../src/index.ts";
import type { ArcOperationPorts } from "../src/index.ts";
import { arcListOptionTypes } from "../src/operation-validation.ts";
import type { ArcStore, TaskListOptions, TaskListOrder } from "../src/types.ts";

const view = { layout: "list", groupBy: null, order: "recently_updated", properties: [] };

function withStore(run: (store: ArcStore, ports: ArcOperationPorts) => void): void {
    const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
    try {
        run(store, { store: () => store, identity: () => ({ account: "crow", place: "ship" }) });
    } finally {
        store.close();
    }
}

test("@core every criterion that can be saved in a filter can also be listed", () => {
    withStore((store, ports) => {
        const project = store.createProject({ name: "Voyage" });
        const epic = store.createEpic({ name: "Chart", project: project.key });
        const parent = store.createTask({ title: "Parent", project: project.key });
        store.createTask({ title: "Second", project: project.key });
        const cursor = store.listTasks({ limit: 1 }).nextCursor!;
        // A new list option needs a value here before this file type-checks.
        const samples: Required<TaskListOptions> = {
            limit: 1, cursor, order: "recently_updated", includeArchived: true,
            project: project.key, epic: epic.key, status: "ready", kind: "task", parent: parent.id,
            q: "sail", topic: "rigging", assignee: "gull", commentKind: "finding", priority: 0,
            maxPriority: 2, place: "ship", staleAfterMs: 1000, overdue: true, createdByMe: true,
            openOnly: true, session: "watch",
        };
        expect(Object.keys(samples).sort()).toEqual(Object.keys(arcListOptionTypes.list_tasks).sort());

        for (const [key, value] of Object.entries(samples)) {
            const filter = { [key]: value };
            const saved = runArcOperation(ports, "create_saved_filter", { input: { name: key, filter, view } });
            expect(saved, key).toMatchObject({ filter });
            expect(runArcOperation(ports, "list_tasks", { options: filter }), key).toHaveProperty("items");
        }
        expect(runArcOperation(ports, "create_saved_filter", { input: { name: "Unknown", filter: { colour: "red" }, view } }))
            .toMatchObject({ code: "invalid_request" });
    });
});

test("@core exact priority and place select the same tasks in every order, page and count", () => {
    withStore((store) => {
        // More than 500 matches of one priority takes the list past its short candidate path.
        for (let index = 0; index < 1300; index++) {
            const priority = index < 600 ? 2 : index < 605 ? 5 : index % 5;
            store.createTask({ title: `Task ${index}`, priority, status: index % 3 ? "ready" : "done" });
        }
        const everything = collect(store, {});
        const orders: TaskListOrder[] = ["recently_updated", "newest", "oldest", "priority", "due"];
        for (const priority of [0, 2, 5]) {
            for (const openOnly of [false, true]) {
                const expected = everything.filter(task => task.priority === priority && (!openOnly || task.status !== "done"));
                for (const order of orders) {
                    const found = collect(store, { priority, openOnly, place: "ship", order });
                    expect(found.map(task => task.id).sort(), `P${priority} ${order}`).toEqual(expected.map(task => task.id).sort());
                }
                const counted = store.countTasks({ priority, openOnly, place: "ship" }, "status").groups;
                expect(counted.reduce((sum, group) => sum + group.count, 0)).toBe(expected.length);
            }
        }
        expect(store.listTasks({ place: "harbour" })).toEqual({ items: [], nextCursor: null });
        expect(store.countTasks({ place: "harbour" }, "status").groups).toEqual([]);
        const cursor = store.listTasks({ priority: 2, limit: 1 }).nextCursor;
        expect(() => store.listTasks({ priority: 5, limit: 1, cursor })).toThrow("Invalid page cursor");
    });
});

function collect(store: ArcStore, options: TaskListOptions) {
    const tasks = [];
    let cursor: string | null = null;
    do {
        const page = store.listTasks({ ...options, limit: 200, cursor });
        tasks.push(...page.items);
        cursor = page.nextCursor;
    } while (cursor);
    return tasks;
}
