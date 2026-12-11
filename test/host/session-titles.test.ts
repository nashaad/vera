import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentRegistry, type AgentRegistryOptions } from "../../src/host/agent-registry.ts";
import type { AgentAttachment } from "../../src/host/resident-agent.ts";
import {
    cleanTitle,
    TITLE_PROMPT,
    titleMessages,
    wantsTitle,
} from "../../src/host/titles/title-text.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelRequest,
} from "../../src/model/types.ts";
import type { TurnFinishedHookPayload } from "../../src/sdk/hooks.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const first: TurnFinishedHookPayload = {
    type: "turn_finished",
    sessionId: "session-1",
    workspace: "/deck",
    outcome: "completed",
    turns: 1,
    spawned: false,
    prompt: "  teach the crow to pick the brig's lock  ",
    reply: "Aye. Start with the tumblers.",
};

test("only a completed first turn the user started asks for a title", () => {
    expect(wantsTitle(first)).toBe(true);
    expect(wantsTitle({ ...first, turns: 2 })).toBe(false);
    expect(wantsTitle({ ...first, spawned: true })).toBe(false);
    expect(wantsTitle({ ...first, outcome: "aborted" })).toBe(false);
    expect(wantsTitle({ ...first, outcome: "error" })).toBe(false);
    expect(wantsTitle({ ...first, prompt: "   " })).toBe(false);
});

test("the request holds the prompt and the start of the reply", () => {
    expect(titleMessages(first)).toEqual([{
        role: "user",
        text: "User:\nteach the crow to pick the brig's lock\n\nAssistant:\nAye. Start with the tumblers.",
    }]);
    expect(titleMessages({ ...first, reply: "" })).toEqual([{
        role: "user",
        text: "User:\nteach the crow to pick the brig's lock",
    }]);
    const long = titleMessages({ ...first, prompt: "p".repeat(5_000), reply: "r".repeat(5_000) });
    expect(long[0]!.text.length).toBeLessThan(3_100);
});

test("titles lose wrapping quotes, labels, and trailing punctuation", () => {
    expect(cleanTitle("\"Picking the Brig Lock.\"")).toBe("Picking the Brig Lock");
    expect(cleanTitle("Title: Crow lockpicking lessons!")).toBe("Crow lockpicking lessons");
    expect(cleanTitle("\n  **Shiny button heist**  \nmore text")).toBe("Shiny button heist");
    expect(cleanTitle("v2.0 release")).toBe("v2.0 release");
    expect(cleanTitle("  \n  ")).toBeUndefined();
    expect(cleanTitle("\"...\"")).toBeUndefined();
    expect(cleanTitle("x".repeat(200))).toHaveLength(80);
});

class RecordingAdapter implements ModelAdapter {
    readonly requests: ModelRequest[] = [];
    private readonly inner: FauxAdapter;

    constructor(responses: readonly AssistantMessage[]) {
        this.inner = new FauxAdapter(responses);
    }

    stream(request: ModelRequest): ReturnType<FauxAdapter["stream"]> {
        this.requests.push(request);
        return this.inner.stream(request);
    }

    titleRequests(): ModelRequest[] {
        return this.requests.filter((request) => request.systemPrompt === TITLE_PROMPT);
    }
}

async function withRegistry(
    adapter: ModelAdapter,
    run: (registry: AgentRegistry, root: string, warnings: string[]) => Promise<void>,
    modelMiddleware?: AgentRegistryOptions["modelMiddleware"],
): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-session-titles-"));
    const warnings: string[] = [];
    const registry = new AgentRegistry({
        createAdapter: () => adapter,
        ...(modelMiddleware === undefined ? {} : { modelMiddleware }),
        provider: "openrouter",
        model: "crow/mini",
        reasoningEffort: "high",
        approvalMode: "auto",
        hostLog: (entry) => { warnings.push(String(entry.message)); },
    });
    try {
        await run(registry, root, warnings);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
}

async function runPrompt(attachment: AgentAttachment, content: string, consumeHistory = true): Promise<void> {
    if (consumeHistory) expect((await attachment.receive()).type).toBe("history");
    attachment.send({ type: "prompt", content });
    while ((await attachment.receive()).type !== "turn_finished") {
        // Consume the ordered update stream up to the turn boundary.
    }
}

async function waitFor(predicate: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
        if (predicate()) return;
        await Bun.sleep(5);
    }
    throw new Error("Timed out waiting for the condition");
}

function nameOf(registry: AgentRegistry, id: string): string | undefined {
    return registry.agents.get(id)!.store.name();
}

test("the first finished turn names the session on its own model with the provider default effort", async () => {
    const adapter = new RecordingAdapter([
        textResponse("Aye. Start with the tumblers."),
        textResponse("\"Brig lock lessons.\""),
    ]);
    await withRegistry(adapter, async (registry, root, warnings) => {
        await registry.create({ id: "ship", workspace: root, sessionPath: join(root, "ship.jsonl") });
        const attachment = registry.find("ship")!.attach();
        await runPrompt(attachment, "teach the crow to pick the brig's lock");
        await waitFor(() => nameOf(registry, "ship") !== undefined);
        expect(nameOf(registry, "ship")).toBe("Brig lock lessons");
        const calls = adapter.titleRequests();
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ provider: "openrouter", model: "crow/mini" });
        expect(calls[0]).not.toHaveProperty("reasoningEffort");
        expect(warnings).toEqual([]);
        attachment.detach();
        const reopened = await SessionStore.open(join(root, "ship.jsonl"));
        expect(reopened.name()).toBe("Brig lock lessons");
    });
});

test("later turns do not ask for another title", async () => {
    const adapter = new RecordingAdapter([
        textResponse("One."),
        textResponse("Crow voyage"),
        textResponse("Two."),
    ]);
    await withRegistry(adapter, async (registry, root) => {
        await registry.create({ id: "ship", workspace: root, sessionPath: join(root, "ship.jsonl") });
        const attachment = registry.find("ship")!.attach();
        await runPrompt(attachment, "first");
        await waitFor(() => nameOf(registry, "ship") !== undefined);
        await runPrompt(attachment, "second", false);
        await Bun.sleep(30);
        expect(adapter.titleRequests()).toHaveLength(1);
        expect(nameOf(registry, "ship")).toBe("Crow voyage");
        attachment.detach();
    });
});

test("a named session keeps its name and asks for no title", async () => {
    const adapter = new RecordingAdapter([textResponse("Done.")]);
    await withRegistry(adapter, async (registry, root) => {
        await registry.create({ id: "ship", workspace: root, sessionPath: join(root, "ship.jsonl"), title: "Mine" });
        const attachment = registry.find("ship")!.attach();
        await runPrompt(attachment, "chart a course");
        await Bun.sleep(30);
        expect(adapter.titleRequests()).toHaveLength(0);
        expect(nameOf(registry, "ship")).toBe("Mine");
        attachment.detach();
    });
});

test("a session renamed to cleared stays unnamed", async () => {
    const adapter = new RecordingAdapter([textResponse("Done.")]);
    await withRegistry(adapter, async (registry, root) => {
        await registry.create({ id: "ship", workspace: root, sessionPath: join(root, "ship.jsonl") });
        await registry.updateSessionName("ship", null);
        const attachment = registry.find("ship")!.attach();
        await runPrompt(attachment, "chart a course");
        await Bun.sleep(30);
        expect(adapter.titleRequests()).toHaveLength(0);
        expect(nameOf(registry, "ship")).toBeUndefined();
        attachment.detach();
    });
});

test("a rename that lands while the title is pending wins", async () => {
    const adapter = new RecordingAdapter([textResponse("Done."), textResponse("Late title")]);
    await withRegistry(adapter, async (registry, root) => {
        await registry.create({ id: "ship", workspace: root, sessionPath: join(root, "ship.jsonl") });
        const attachment = registry.find("ship")!.attach();
        await runPrompt(attachment, "chart a course");
        await registry.updateSessionName("ship", "Mine");
        await waitFor(() => adapter.titleRequests().length === 1);
        await Bun.sleep(30);
        expect(nameOf(registry, "ship")).toBe("Mine");
        attachment.detach();
    });
});

test("a subagent session asks for no title", async () => {
    const adapter = new RecordingAdapter([textResponse("Done.")]);
    await withRegistry(adapter, async (registry, root) => {
        const sessionPath = join(root, "child.jsonl");
        await SessionStore.create(sessionPath, { sessionId: "child", cwd: root, parentId: "parent" });
        await registry.resume({ sessionPath });
        const attachment = registry.find("child")!.attach();
        await runPrompt(attachment, "look around");
        await Bun.sleep(30);
        expect(adapter.titleRequests()).toHaveLength(0);
        expect(nameOf(registry, "child")).toBeUndefined();
        attachment.detach();
    });
});

test("an empty prompt asks for no title", async () => {
    const adapter = new RecordingAdapter([textResponse("Done.")]);
    await withRegistry(adapter, async (registry, root) => {
        await registry.create({ id: "ship", workspace: root, sessionPath: join(root, "ship.jsonl") });
        const attachment = registry.find("ship")!.attach();
        await runPrompt(attachment, "   ");
        await Bun.sleep(30);
        expect(adapter.titleRequests()).toHaveLength(0);
        attachment.detach();
    });
});

test("a failing title request is logged and the turn is unaffected", async () => {
    const adapter = new RecordingAdapter([textResponse("Done.")]);
    await withRegistry(adapter, async (registry, root, warnings) => {
        await registry.create({ id: "ship", workspace: root, sessionPath: join(root, "ship.jsonl") });
        const attachment = registry.find("ship")!.attach();
        await runPrompt(attachment, "chart a course");
        await waitFor(() => warnings.length > 0);
        expect(adapter.titleRequests()).toHaveLength(1);
        expect(nameOf(registry, "ship")).toBeUndefined();
        await runPrompt(attachment, "again", false).catch(() => undefined);
        attachment.detach();
    });
});

function textResponse(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

test("the title call reaches model middleware as a side call, not a turn", async () => {
    const adapter = new RecordingAdapter([textResponse("Done."), textResponse("Brig lock lessons")]);
    const purposes: string[] = [];
    await withRegistry(adapter, async (registry, root) => {
        await registry.create({ id: "ship", workspace: root, sessionPath: join(root, "ship.jsonl") });
        const attachment = registry.find("ship")!.attach();
        await runPrompt(attachment, "teach the crow to pick the brig's lock");
        await waitFor(() => nameOf(registry, "ship") !== undefined);
        expect(purposes).toEqual(["turn", "ask"]);
        attachment.detach();
    }, [{
        extensionId: "test.purposes",
        apply: (inner, context) => ({
            ...inner,
            stream(request) {
                purposes.push(context.purpose);
                return inner.stream(request);
            },
        }),
    }]);
});
