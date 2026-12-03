import { afterAll, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fullSummaryStrategy, FULL_SUMMARY_MODEL_SLOT } from "../../src/engine/compaction-full-summary.ts";
import { compactSession } from "../../src/engine/compaction-scheduler.ts";
import { createRoutedCompletionService } from "../../src/engine/completion-service.ts";
import { measureMessages } from "../../src/engine/context-measurement.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { runHeadlessLoop } from "../../src/engine/run-turn.ts";
import { emptyUsage, type AssistantMessage, type ModelAdapter, type ModelMessage, type ModelRequest } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const directories: string[] = [];
afterAll(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function assistant(text: string): AssistantMessage {
    return {
        role: "assistant", content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(), stopReason: "stop",
    };
}

async function addTurn(store: SessionStore, prompt: string, reply: string): Promise<void> {
    await store.appendMessage({ role: "user", content: [{ type: "text", text: prompt }] });
    const id = `read-${prompt}`;
    await store.appendMessage({
        ...assistant("Reading the map."),
        content: [{ type: "tool_call", id, name: "read", input: { path: "map.txt" } }],
        stopReason: "tool_use",
    });
    await store.appendMessage({
        role: "tool_result", toolCallId: id, toolName: "read",
        content: [{ type: "text", text: "map detail ".repeat(500) }], isError: false,
    });
    await store.appendMessage(assistant(reply));
}

async function compact(store: SessionStore, note: string): Promise<void> {
    const adapter: ModelAdapter = {
        stream(request) { return new FauxAdapter([assistant(`# Task\n${note}`)]).stream(request); },
    };
    const result = await compactSession({
        store, strategy: fullSummaryStrategy, retainedUserTurns: 1,
        models: { [FULL_SUMMARY_MODEL_SLOT]: createRoutedCompletionService(adapter, {
            models: [{ provider: "faux", model: "test" }],
        }) },
    }, { tokens: measureMessages(store.modelContext()) + 200, capacity: 40_000, estimated: true },
    new AbortController().signal);
    expect(result.outcome).toBe("compacted");
}

function texts(message: ModelMessage | undefined): string[] {
    return message?.content.flatMap((block) => block.type === "text" ? [block.text] : []) ?? [];
}

test("@core carried history persists across compactions and remains a stable resumed request prefix", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-carried-store-"));
    directories.push(directory);
    const store = await SessionStore.create(join(directory, "session.jsonl"), {
        sessionId: "carried-store", cwd: directory,
    });
    await addTurn(store, "Crow asks for the first map", "The first map is aboard.");
    await addTurn(store, "Crow asks for the second map", "The second map is aboard.");
    await addTurn(store, "Crow asks for the third map", "The third map is aboard.");
    await compact(store, "First handover.");
    const first = store.modelContext();
    const blocks = texts(first[0]);
    expect(blocks[0]).toStartWith("This session has been compacted.");
    expect(blocks[0]).toContain(store.path);
    expect(blocks.slice(1).some((block) => block.includes("Crow asks for the first map"))).toBe(true);
    expect(blocks.slice(1).some((block) => block.includes("The first map is aboard."))).toBe(true);
    expect(texts(first[1]).join("\n")).toContain("First handover.");
    expect(first.some((message) => message.role === "user" && texts(message).includes("Crow asks for the third map"))).toBe(true);

    await addTurn(store, "Crow asks for the fourth map", "The fourth map is aboard.");
    await addTurn(store, "Crow asks for the fifth map", "The fifth map is aboard.");
    await compact(store, "Second handover.");
    const context = store.modelContext();
    const history = texts(context[0]);
    expect(history[0]).toStartWith("This session has been compacted.");
    expect(history.slice(1).some((block) => block.includes("Crow asks for the first map"))).toBe(true);
    expect(history.slice(1).some((block) => block.includes("Crow asks for the third map"))).toBe(true);
    expect(texts(context[1]).join("\n")).toContain("Second handover.");
    expect(history.join("\n")).not.toContain("Crow asks for the fifth map");

    const restartedPath = join(directory, "restart.jsonl");
    copyFileSync(store.path, restartedPath);
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "../support/compaction-resume-child.ts"), restartedPath], {
        stdout: "pipe", stderr: "pipe",
    });
    const [exit, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
    const restartedMessages = JSON.parse(stdout) as ModelMessage[];
    expect(restartedMessages.slice(0, context.length)).toEqual([...context]);

    const reopened = await SessionStore.open(store.path);
    expect(reopened.modelContext()).toEqual(context);
    expect(reopened.messages()).toEqual(store.messages());
    const sent: ModelRequest[] = [];
    const faux = new FauxAdapter([assistant("The crow checks the hold."), assistant("The hold is secure.")]);
    const adapter: ModelAdapter = { stream(request) { sent.push(request); return faux.stream(request); } };
    const channel = createInProcessChannel();
    void runHeadlessLoop(channel.engine, adapter, "test", undefined, { approvalMode: "auto" }, {
        sessionStore: reopened,
        readModelSettings: () => ({ model: "test", contextWindow: 200_000 }),
        readApprovalMode: () => "auto", updateApprovalMode: async () => undefined,
        router: { updateModelSettings: async () => undefined },
    });
    for (const content of ["Check the hold", "Check it again"]) {
        channel.client.send({ type: "prompt", content });
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 10_000);
        try {
            while ((await channel.client.receive(abort.signal)).type !== "turn_finished") { /* wait */ }
        } finally { clearTimeout(timer); }
    }
    expect(sent).toHaveLength(2);
    expect(sent[0]!.messages.slice(0, context.length)).toEqual([...context]);
    expect(sent[1]!.messages.slice(0, sent[0]!.messages.length)).toEqual([...sent[0]!.messages]);
    expect(sent[1]!.systemPrompt).toBe(sent[0]!.systemPrompt);
});
