import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentUpdate } from "../../src/engine/protocol.ts";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { localAnswerSubagent } from "../../src/host/agent-registry/child-question-effect.ts";
import type { ResidentAgent } from "../../src/host/resident-agent.ts";
import { emptyUsage, type AssistantMessage, type ModelAdapter } from "../../src/model/types.ts";
import { defaultSessionDirectory, readSessionHeader } from "../../src/store/session-store.ts";
import type { SessionLimits } from "../../src/store/session-limits.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

type Update = AgentUpdate & Record<string, unknown>;
type Attachment = ReturnType<ResidentAgent["attach"]>;

function reply(content: AssistantMessage["content"], cost = 0.1): AssistantMessage {
    return {
        role: "assistant",
        content,
        source: { provider: "stub", api: "scripted", model: "parrot" },
        usage: { ...emptyUsage(), inputTokens: 10, outputTokens: 10, cost },
        stopReason: content.some((part) => part.type === "tool_call") ? "tool_use" : "stop",
    };
}

const say = (text: string, cost?: number): AssistantMessage => reply([{ type: "text", text }], cost);

function calls(names: readonly string[], input: Record<string, unknown> = {}): AssistantMessage {
    return reply(names.map((name, index) => ({ type: "tool_call", id: `${name}-${index}-${crypto.randomUUID()}`, name, input })));
}

async function updatesUntil(attachment: Attachment, done: (update: Update) => boolean): Promise<Update[]> {
    const updates: Update[] = [];
    const signal = AbortSignal.timeout(10_000);
    for (;;) {
        const update = await attachment.receive(signal) as Update;
        if (update.type !== "history" && update.type !== "context") updates.push(update);
        if (update.type === "agent_failed") throw new Error(String(update.detail));
        if (done(update)) return updates;
    }
}

async function turn(attachment: Attachment, content: string): Promise<{ finished: Update; updates: Update[] }> {
    attachment.send({ type: "prompt", content });
    const updates = await updatesUntil(attachment, (update) => update.type === "turn_finished" || update.type === "prompt_rejected");
    return { finished: updates.at(-1)!, updates };
}

async function withRegistry(
    adapterFor: (index: number) => ModelAdapter,
    run: (registry: AgentRegistry, root: string, create: (limits: SessionLimits) => Promise<ResidentAgent>) => Promise<void>,
): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-limits-"));
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = join(root, "home");
    await writeFile(join(root, "gold.txt"), "three coins\n");
    let adapters = 0;
    const registry = new AgentRegistry({
        createAdapter: () => {
            const adapter = adapterFor(adapters);
            adapters += 1;
            return { stream: (request) => adapter.stream(request) };
        },
        provider: "stub",
        model: "parrot",
        approvalMode: "auto",
        sessionPathForId: (id) => join(root, `${id}.jsonl`),
        eventLogPathForId: (id) => join(root, `${id}-events.jsonl`),
    });
    try {
        await run(registry, root, (limits) => registry.create({
            id: "parent", title: "Parent", workspace: root, sessionPath: join(root, "parent.jsonl"), limits,
        }));
    } finally {
        await registry.close();
        if (previousHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previousHome;
        await rm(root, { recursive: true, force: true });
    }
}

test("@core the batch past the tool-call maximum does not run, and later prompts are refused", async () => {
    const script = new FauxAdapter([
        calls(["read"], { path: "gold.txt" }), say("Three coins."),
        calls(["read", "read"], { path: "gold.txt" }), say("never sent"),
    ]);
    await withRegistry(() => script, async (registry, root, create) => {
        const attachment = (await create({ maxToolCalls: 2 })).attach();
        const first = await turn(attachment, "Count the gold.");
        expect(first.finished.limits).toEqual({ toolCalls: 1, spendUsd: 0.2, unpricedCalls: 0 });

        const second = await turn(attachment, "Count it twice more.");
        expect(second.finished.type).toBe("turn_finished");
        expect(second.finished.limits).toMatchObject({ toolCalls: 1, reached: "max_tool_calls" });
        expect(JSON.stringify(second.updates)).toContain("The session reached its limit of 2 tool calls");
        expect(JSON.stringify(second.updates)).not.toContain("three coins");

        const third = await turn(attachment, "Again.");
        const refused = "The session reached its limit of 2 tool calls";
        expect(third.finished).toMatchObject({ type: "prompt_rejected", reason: refused });
        await expect(registry.askSession("parent", { question: "How many?" } as never, AbortSignal.timeout(5_000)))
            .rejects.toThrow(refused);

        expect(await registry.closeAgent("parent")).toBe("closed");
        const resumed = (await registry.resume({ sessionPath: join(root, "parent.jsonl") })).attach();
        expect((await turn(resumed, "After a resume.")).finished).toMatchObject({ type: "prompt_rejected", reason: refused });
    });
});

test("@core a turn past its deadline is aborted and the next turn runs", async () => {
    let requests = 0;
    const adapter: ModelAdapter = {
        stream(request) {
            requests += 1;
            return new FauxAdapter([say("Done.")], requests === 1 ? { delayMs: 60_000 } : {}).stream(request);
        },
    };
    await withRegistry(() => adapter, async (_registry, _root, create) => {
        const attachment = (await create({ turnDeadlineMs: 300 })).attach();
        const first = await turn(attachment, "Wait for the tide.");
        expect(first.finished).toMatchObject({ type: "turn_finished", outcome: "aborted", error: "The turn reached its deadline of 0.3 s" });
        expect(first.finished.limits).toMatchObject({ reached: "turn_deadline" });
        const second = await turn(attachment, "Now sail.");
        expect(second.finished.outcome).toBeUndefined();
        expect((second.finished.limits as Record<string, unknown>).reached).toBeUndefined();
    });
});

test("@core a foreground subagent's calls and spend count toward its parent", async () => {
    // A foreground subagent uses its parent's adapter.
    const script = new FauxAdapter([
        calls(["subagent"], { description: "Count the gold" }),
        calls(["read"], { path: "gold.txt" }), say("Three."),
        say("Three coins."),
    ]);
    await withRegistry(() => script, async (_registry, _root, create) => {
        const attachment = (await create({ maxToolCalls: 10 })).attach();
        const { finished } = await turn(attachment, "Send a hand.");
        expect(finished.limits).toEqual({ toolCalls: 2, spendUsd: 0.4, unpricedCalls: 0 });
    });
});

test("@core a foreground subagent's session keeps the limits when it is resumed", async () => {
    const parent = [calls(["subagent"], { description: "Count the gold" }), say("Three."), say("Three coins.")];
    const resumed = [calls(["read", "read", "read"], { path: "gold.txt" }), say("never sent")];
    await withRegistry((index) => new FauxAdapter(index === 0 ? parent : resumed), async (registry, _root, create) => {
        await turn((await create({ maxToolCalls: 2 })).attach(), "Send a hand.");
        const directory = defaultSessionDirectory();
        const files = (await readdir(directory)).filter((name) => name.endsWith(".jsonl"));
        expect(files).toHaveLength(1);
        const sessionPath = join(directory, files[0]!);
        expect((await readSessionHeader(sessionPath)).limits).toEqual({ maxToolCalls: 2 });

        const child = (await registry.resume({ sessionPath })).attach();
        const { finished, updates } = await turn(child, "Count it three times.");
        expect(finished.limits).toMatchObject({ toolCalls: 0, reached: "max_tool_calls" });
        expect(JSON.stringify(updates)).not.toContain("three coins");
    });
});

test("@core a turn deadline ends ask_parent and a later answer starts nothing", async () => {
    const parent = [
        calls(["async_subagent"], { description: "Ask the parent" }),
        say("Sent."), say("Ack."), say("Ack."), say("Ack."),
    ];
    let childRequests = 0;
    const childScript = new FauxAdapter([
        calls(["ask_parent"], { question: "Where to?" }),
        say("after the deadline"),
    ]);
    const child: ModelAdapter = {
        stream(request) {
            childRequests += 1;
            return childScript.stream(request);
        },
    };
    await withRegistry((index) => index === 0 ? new FauxAdapter(parent) : child, async (registry, _root, create) => {
        const attachment = (await create({ turnDeadlineMs: 200 })).attach();
        await turn(attachment, "Spawn the asker.");
        attachment.detach();
        const childId = registry.list().find((agent) => agent.id !== "parent")!.id;
        const deadline = Date.now() + 5_000;
        while (registry.childQuestions.get("parent", childId) === undefined) {
            if (Date.now() > deadline) throw new Error("Timed out waiting for the child question");
            await Bun.sleep(5);
        }
        const question = registry.childQuestions.get("parent", childId)!;
        while (registry.agents.get(childId)!.interrupted !== true) {
            if (Date.now() > deadline) throw new Error("Timed out waiting for the child deadline");
            await Bun.sleep(5);
        }
        const requestsBefore = childRequests;
        const answer = await localAnswerSubagent(registry, "parent", {
            type: "answer_subagent",
            subagentId: childId,
            requestId: question.requestId,
            answer: "Aft",
        });
        expect(answer.isError).toBe(false);
        expect(JSON.parse(answer.output)).toEqual({ status: "cancelled" });
        expect(childRequests).toBe(requestsBefore);
        expect(registry.agents.get(childId)!.agent.hasPendingTurn()).toBe(false);
    });
});

test("@core a background subagent inherits the limits and counts toward its parent", async () => {
    const parent = [calls(["async_subagent"], { description: "Count the gold" }), say("Sent."), say("Three coins.")];
    const child = [calls(["read"], { path: "gold.txt" }), say("Three.")];
    await withRegistry((index) => new FauxAdapter(index === 0 ? parent : child), async (registry, root, create) => {
        const attachment = (await create({ maxToolCalls: 10 })).attach();
        await turn(attachment, "Send a hand.");
        const childId = registry.list().find((agent) => agent.id !== "parent")!.id;
        expect((await readSessionHeader(join(root, `${childId}.jsonl`))).limits).toEqual({ maxToolCalls: 10 });
        const updates = await updatesUntil(attachment, (update) => update.type === "turn_finished");
        expect(updates.at(-1)!.limits).toEqual({ toolCalls: 2, spendUsd: 0.5, unpricedCalls: 0 });
    });
});
