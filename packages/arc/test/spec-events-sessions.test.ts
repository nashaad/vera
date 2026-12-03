import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";

test("@core transition events preserve order and session authors", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-spec-events-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        const author = { kind: "session", sessionId: "crew[review]" } as const;
        const task = store.createTask({ title: "Chart", topic: "deck" }, { author });
        store.transitionTask(task.id, "publish", { author });
        store.transitionTask(task.id, "start", { author });
        store.transitionTask(task.id, "block", { author, reason: "waiting" });
        store.transitionTask(task.id, "unblock", { author, reason: "clear" });
        store.transitionTask(task.id, "start", { author });
        store.transitionTask(task.id, "release", { author });
        store.transitionTask(task.id, "start", { author });
        store.transitionTask(task.id, "fail", { author, reason: "storm" });
        store.updateTask(task.id, { status: "ready" }, { author });
        store.transitionTask(task.id, "start", { author });
        store.transitionTask(task.id, "review", { author });
        store.transitionTask(task.id, "done", { author });
        const events = store.listEvents({ task: task.id }).items;
        expect(events.map(event => event.kind)).toEqual([
            "create", "publish", "start", "block", "unblock", "start", "release",
            "start", "fail", "status", "start", "review", "done",
        ]);
        expect(events.every(event => event.author.kind === "session" && event.author.sessionId === author.sessionId)).toBe(true);
        expect(events.every(event => event.taskId === task.id && event.topic === "deck" && event.createdAt)).toBe(true);
        expect(events.map(event => event.seq)).toEqual([...events.map(event => event.seq)].sort((a, b) => a - b));
        expect(new Set(events.map(event => event.seq)).size).toBe(events.length);
        expect(events.find(event => event.kind === "block")?.payload.excerpt).toBe("waiting");
        expect(events.find(event => event.kind === "status")?.payload.excerpt).toBe("ready");
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core rejected status and transition writes append no events", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-spec-events-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "Chart" });
        const before = store.listEvents().items;
        expect(() => store.updateTask(task.id, { status: "nonsense" as never })).toThrow();
        expect(() => store.transitionTask(task.id, "review")).toThrow();
        expect(store.listEvents().items).toEqual(before);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
