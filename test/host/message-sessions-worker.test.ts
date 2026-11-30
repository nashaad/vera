import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { isToolApprovalUiRequestUpdate, type AgentUpdate } from "../../src/engine/protocol.ts";
import { startSeededWorker, type WorkerHandle } from "../../src/host/worker/handle.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const ADAPTER = fileURLToPath(new URL("./fixtures/worker-scripted-adapter.ts", import.meta.url));

async function waitFor(predicate: () => boolean): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (!predicate()) {
        if (Date.now() >= deadline) throw new Error("Timed out waiting for worker update");
        await Bun.sleep(10);
    }
}

async function bounded<T>(request: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            request,
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Worker acknowledgment timed out")), 5_000); }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

test("@core active queue admission is acknowledged through a real worker", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-msgall-worker-"));
    let worker: WorkerHandle | undefined;
    try {
        const home = join(root, "home");
        await mkdir(home);
        const store = await SessionStore.create(join(root, "session.jsonl"), { sessionId: "crow", cwd: root });
        const source = { provider: "faux", api: "scripted", model: "test" };
        const script: AssistantMessage[] = [
            {
                role: "assistant", source, usage: emptyUsage(), stopReason: "tool_use",
                content: [{ type: "tool_call", id: "hold", name: "bash", input: { command: "env APPROVAL=ran" } }],
            },
            { role: "assistant", source, usage: emptyUsage(), stopReason: "stop", content: [{ type: "text", text: "done" }] },
        ];
        const updates: AgentUpdate[] = [];
        let approvalRequestId: string | undefined;
        worker = await startSeededWorker({
            store, home, model: "test", adapter: { module: ADAPTER, options: { script } },
            data: { approvalMode: "ask" },
            onUpdate: (update) => {
                updates.push(update);
                if (update.type === "ui_request" && isToolApprovalUiRequestUpdate(update)) approvalRequestId = update.requestId;
            },
        });
        expect(await bounded(worker.queueWhileActive("idle message", 1024))).toBe("idle");
        worker.send({ type: "prompt", content: "check the sails" });
        await waitFor(() => approvalRequestId !== undefined);
        expect(await bounded(worker.queueWhileActive("check the rigging", 1024))).toBe("queued");
        expect(store.queuedPrompts()).toEqual([expect.objectContaining({ content: "check the rigging" })]);
        expect(updates.some((update) => update.type === "turn_finished")).toBe(false);
        worker.send({ type: "ui_response", requestId: approvalRequestId!, response: { type: "tool_approval", decision: "deny" } });
        await waitFor(() => updates.some((update) => update.type === "turn_finished"));
        expect(store.queuedPrompts()).toEqual([]);
        expect(JSON.stringify(store.messages())).toContain("check the rigging");
    } finally {
        if (worker !== undefined) {
            worker.kill();
            await worker.outcome;
        }
        await rm(root, { recursive: true, force: true });
    }
}, 15_000);
