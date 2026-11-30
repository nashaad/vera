import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { openArcStore, runArcOperation } from "../src/index.ts";

test("@core event tail is the indexed maximum in the current snapshot", () => {
    const store = openArcStore({ path: ":memory:", account: "crow", place: "deck" });
    try {
        const ports = { store: () => store, identity: () => ({ account: "crow", place: "deck" }) };
        expect(store.getEventTail()).toEqual({ sequence: 0 });
        expect(runArcOperation(ports, "get_event_tail", {})).toEqual({ sequence: 0 });
        expect(runArcOperation(ports, "get_event_tail", { extra: 1 })).toMatchObject({ code: "invalid_request" });
        const task = store.createTask({ title: "Crow" });
        store.addComment(task.id, { body: "Ahoy" });
        const events = store.listEvents().items;
        expect(store.getEventTail()).toEqual({ sequence: events.at(-1)!.seq });
        expect(runArcOperation(ports, "get_event_tail", {})).toEqual({ sequence: events.at(-1)!.seq });
        expect(store.listEvents({ afterSequence: store.getEventTail().sequence }).items).toEqual([]);
    } finally {
        store.close();
    }
    const db = new Database(":memory:");
    try {
        db.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY)");
        const plan = db.query<{ detail: string }, []>("EXPLAIN QUERY PLAN SELECT seq FROM events ORDER BY seq DESC LIMIT 1").all();
        expect(plan.map(row => row.detail).join(" ")).not.toContain("TEMP B-TREE");
    } finally {
        db.close();
    }
});
