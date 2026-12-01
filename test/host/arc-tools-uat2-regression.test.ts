import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../../packages/arc/src/index.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import type { HostArcOwner } from "../../src/host/arc-operations.ts";
import type { HostArcDatabase } from "../../src/host/arc-store.ts";
import { executeArcTool } from "../../src/host/arc-tool-handler.ts";
import { register } from "../../src/core-extensions/arc/update.ts";
import type { ArcExtensionApi } from "../../src/core-extensions/arc/extension.ts";

const dirs: string[] = [];
const owners: HostArcOwner[] = [];
afterEach(() => {
    for (const owner of owners.splice(0)) owner.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(unavailable = false): HostArcOwner {
    const dir = mkdtempSync(join(tmpdir(), "arc-regression-"));
    dirs.push(dir);
    const owner = createHostArcOwner<HostArcDatabase>(join(dir, "arc.sqlite"), Promise.resolve(true), path => {
        if (unavailable) throw new Error("opening failed");
        const store = openArcStore({ path, account: "bird", place: "ship" });
        return { account: "bird", place: "ship", path, fileIdentity: { device: 0, inode: 0 }, store, setPlace: () => {}, close: () => store.close() };
    });
    owners.push(owner);
    return owner;
}

async function call(owner: HostArcOwner, name: string, input: Record<string, unknown>) {
    const result = await executeArcTool(owner, `arc_task_${name}`, input, "captain", new AbortController().signal);
    return { ...result, value: JSON.parse(result.output) };
}

test("@core list rejects todo and missing parent refs identically", async () => {
    const owner = setup();
    const store = (await owner.get()).store;
    const todo = store.createTodo({ title: "Crow" });
    for (const ref of [todo.id, "ship-99999"]) {
        const result = await call(owner, "list", { parent: ref });
        expect(result.value).toEqual({ error: "not_found", message: `Parent task not found: ${ref}. Check the task ID or alias, or use arc_task_list to find it.` });
    }
});

test("@core tool errors retain details and provide next steps", async () => {
    const owner = setup();
    const store = (await owner.get()).store;
    const task = store.createTask({ title: "Crow" });
    for (const [name, input, expected] of [
        ["list", { project: "missing" }, "Project not found: missing. The name or number may be wrong. arc_task_list rows show project names."],
        ["list", { epic: 99 }, "Epic not found: 99. Check the epic name or number and try again."],
        ["list", { cursor: "invalid" }, "Invalid page cursor. Start again without a cursor."],
        ["comments", { ref: task.id, cursor: "invalid" }, "Invalid comments cursor for this task. Start again without a cursor."],
        ["comments", { ref: task.id, cursor: Buffer.from(JSON.stringify({ task: task.id, store: "invalid", index: 0 })).toString("base64url") }, "Invalid comments cursor for this task. Start again without a cursor."],
    ] as const) {
        const result = await call(owner, name, input);
        expect(result.isError).toBe(true);
        expect(result.value.message).toBe(expected);
    }
    const unavailable = await call(setup(true), "list", {});
    expect(unavailable.value.message).toBe("Arc store is unavailable. Tell the user that vera arc status shows the reason.");
});

test("@core topic null is accepted by schema and clears the persisted topic", async () => {
    let schema: any;
    register({ tools: { register: (tool: { inputSchema: unknown }) => { schema = tool.inputSchema; } } } as unknown as ArcExtensionApi);
    expect(schema.properties.topic.type).toEqual(["string", "null"]);
    const owner = setup();
    const store = (await owner.get()).store;
    const task = store.createTask({ title: "Crow", topic: "charts" });
    const result = await call(owner, "update", { ref: task.id, topic: null });
    expect(result.isError).toBeUndefined();
    expect(result.value.topic).toBe("");
    expect(store.getTask(task.id)?.topic).toBe("");
    expect((await call(owner, "get", { ref: task.id })).value.topic).toBe("");
});
