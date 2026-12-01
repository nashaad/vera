import { expect, test } from "bun:test";
import { openArcStore } from "../../packages/arc/src/index.ts";
import { executeArcTool } from "../../src/host/arc-tool-handler.ts";
import type { HostArcOwner } from "../../src/host/arc-operations.ts";

for (const scenario of ["base", "comment", "due", "status", "missing", "parent"]) test(`tool error: ${scenario}`, async () => {
    const store = openArcStore({ path: ":memory:", account: "bird", place: "ship" });
    const owner = { get: async () => ({ store }) } as unknown as HostArcOwner;
    const call = async (name: string, input: Record<string, unknown>) => {
        const result = await executeArcTool(owner, `arc_task_${name}`, input, "session", new AbortController().signal);
        return JSON.parse(result.output);
    };
    try {
        const task = store.createTask({ title: "Chart" });
        for (const [name, input, text] of [
            ["update", { ref: task.id, title: "New", base_version: 1 }, "base_version"],
            ["comment", { ref: task.id, body: "" }, "body"],
            ["create", { title: "Chart", due_at: "2026-11-30T12:00:00" }, "zone"],
            ["update", { ref: task.id, status: "ready" }, "arc_task_transition"],
        ] as const) {
            if (!((scenario === "base" && "base_version" in input) || (scenario === "comment" && name === "comment") || (scenario === "due" && name === "create") || (scenario === "status" && "status" in input))) continue;
            const result = await call(name, input);
            expect(result.error).toBe("invalid_request");
            expect(result.message).toContain(text);
        }
        if (scenario === "due") {
            expect((await call("create", { title: "Zoned", due_at: "2026-11-30T12:00:00+03:00" })).error).toBeUndefined();
            expect(store.createTask({ title: "Unzoned", dueAt: "2026-11-30T12:00:00" }).dueAt).toBe("2026-11-30T12:00:00.000Z");
        }
        if (scenario === "comment") {
            expect(store.addComment(task.id, { body: "" }).body).toBe("");
        }
        if (scenario === "base") {
            expect(store.updateTask(task.id, { title: "Direct" }, { baseVersion: 1 }).title).toBe("Direct");
        }
        const ref = "x".repeat(90);
        if (scenario === "missing") {
            const missing = await call("get", { ref });
            expect(missing.error).toBe("not_found");
            expect(missing.message).toContain("x".repeat(80));
            expect(missing.message).not.toContain("x".repeat(81));
        }
        if (scenario === "parent") {
            const parent = await call("create", { title: "Child", parent: ref });
            expect(parent.message).toContain("Parent task not found: " + "x".repeat(80));
            expect(parent.message).not.toContain("x".repeat(81));
        }
    } finally {
        store.close();
    }
});
