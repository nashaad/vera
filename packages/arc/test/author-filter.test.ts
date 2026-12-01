import { expect, test } from "bun:test";
import { openArcStore } from "../src/index.ts";
import { contextOf } from "../src/internal.ts";

test("@core created-by-me excludes noncanonical and foreign event references", () => {
    const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
    try {
        const task = store.createTask({ title: "Session task" }, { author: { kind: "session", sessionId: "seed" } });
        const db = contextOf(store).db;
        const insert = db.query(`INSERT INTO events(kind, task_ref, topic, payload, created_at, author_kind)
            VALUES ('create', ?, '', '{}', '2020-01-01T00:00:00Z', 'user')`);
        for (const ref of [`crow/ship/0${task.number}`, `crow/ship/${task.number}x`, `crow/ship0/${task.number}`, `other/ship/${task.number}`]) insert.run(ref);
        expect(store.listTasks({ createdByMe: true }).items).toEqual([]);
        insert.run(`crow/ship/${task.number}`);
        expect(store.listTasks({ createdByMe: true }).items.map(row => row.id)).toEqual([task.id]);
    } finally {
        store.close();
    }
});
