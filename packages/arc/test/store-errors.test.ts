import { expect, test } from "bun:test";
import { ArcStoreError, openArcStore } from "../src/index.ts";
import type { ArcStoreErrorCode } from "../src/index.ts";

function expectStoreError(action: () => unknown, code: ArcStoreErrorCode, message?: string): void {
    try {
        action();
    } catch (error) {
        expect(error).toBeInstanceOf(ArcStoreError);
        expect(error).toMatchObject({ name: "ArcStoreError", code, ...(message === undefined ? {} : { message }) });
        return;
    }
    throw new Error("Expected ArcStoreError");
}

test("@core store errors expose typed validation, reference, and size failures", () => {
    const store = openArcStore({ path: ":memory:", account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "task" });
        expectStoreError(() => store.listEvents({ kinds: ["unsupported"] } as never), "invalid_request", "Invalid event kind");
        expectStoreError(() => store.addDependency(task.id, "mbp-999"), "not_found", "Dependency task not found: mbp-999. Check the ID or alias, or list tasks and retry.");
        expectStoreError(() => store.createSavedFilter({
            name: "large", filter: { text: "x".repeat(65536) },
            view: { layout: "list", groupBy: null, order: "oldest", properties: [] },
        }), "too_large", "Saved filter is too large");
    } finally {
        store.close();
    }
});

test("@core dependency, transition, and body version conflicts are typed", () => {
    const store = openArcStore({ path: ":memory:", account: "nash", place: "mbp" });
    try {
        const first = store.createTask({ title: "first", body: "initial", status: "draft" });
        const second = store.createTask({ title: "second" });
        store.addDependency(first.id, second.id);
        expectStoreError(() => store.addDependency(second.id, first.id), "conflict", "Dependency cycle");
        expectStoreError(() => store.addDependency(first.id, first.id), "conflict", "A task cannot depend on itself");
        expectStoreError(() => store.transitionTask(first.id, "start"), "conflict");
        store.updateTask(first.id, { body: "updated" }, { baseVersion: 1 });
        expectStoreError(() => store.updateTask(first.id, { body: "stale" }, { baseVersion: 1 }), "conflict");
        expectStoreError(() => store.setPlace("other"), "conflict", "Arc store has records or aliases");
    } finally {
        store.close();
    }
});
