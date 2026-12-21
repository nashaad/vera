import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentUpdate } from "../../src/engine/protocol.ts";
import { AgentRegistry, type AgentRegistryOptions } from "../../src/host/agent-registry.ts";
import { ConsumerRegistry } from "../../src/host/consumers.ts";
import { InboxAdmissionPolicy } from "../../src/host/inbox-admission.ts";
import { InboxDeliveryCoordinator } from "../../src/host/inbox-delivery.ts";
import type { AgentAttachment } from "../../src/host/resident-agent.ts";
import { ProviderFailureError } from "../../src/model/provider-failure.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import { emptyUsage, type AssistantMessage, type ModelAdapter, type ModelRequest } from "../../src/model/types.ts";
import { Inbox } from "../../src/store/inbox.ts";
import { readSessionSnapshot } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("@core a next-step message joins the running turn after the tool results and leaves the prefix alone", async () => {
    const session = await openSession([readCall("read-1"), textResponse("heard"), textResponse("unused")]);
    session.onRequest(0, () => session.send("steer: check the tide", true));

    await session.prompt("read the chart");

    expect(session.requests).toHaveLength(2);
    const [first, second] = session.requests;
    expect(JSON.stringify(second!.messages.slice(0, first!.messages.length))).toBe(JSON.stringify(first!.messages));
    expect(second!.tools).toEqual(first!.tools);
    expect(second!.systemPrompt).toEqual(first!.systemPrompt);
    expect(second!.messages.slice(first!.messages.length).map((message) => message.role))
        .toEqual(["assistant", "tool_result", "user"]);
    expect(textOf(second!.messages.at(-1))).toContain("<message>steer: check the tide</message>");
    expect(await session.deliveries()).toMatchObject([
        { sourceKind: "extension", sourceAgentId: "example.scout", content: "steer: check the tide" },
    ]);
    await session.expectQuiet();
    expect(session.requests).toHaveLength(2);
});

test("@core a message sent without the option still waits for the turn to end", async () => {
    const session = await openSession([readCall("read-1"), textResponse("first done"), textResponse("second")]);
    session.onRequest(0, () => session.send("later", false));

    await session.prompt("read the chart");
    await session.nextTurn();

    expect(session.requests.map((request) => requestHolds(request, "later"))).toEqual([false, false, true]);
});

test("a next-step message with no turn running starts one, like any other", async () => {
    const session = await openSession([textResponse("awake")]);

    await session.send("wake up", true);
    await session.nextTurn();

    expect(session.requests).toHaveLength(1);
    expect(requestHolds(session.requests[0]!, "wake up")).toBe(true);
});

test("a turn that ends before another step hands the message to the next turn, once", async () => {
    const session = await openSession([textResponse("done"), textResponse("after")]);
    session.onRequest(0, () => session.send("too late", true));

    await session.prompt("hello");
    await session.nextTurn();
    await session.expectQuiet();

    expect(session.requests.map((request) => copiesOf(request, "too late"))).toEqual([0, 1]);
    expect(await session.deliveries()).toHaveLength(1);
});

test("an aborted turn keeps the message for one later delivery", async () => {
    const session = await openSession([readCall("read-1"), textResponse("after"), textResponse("unused")]);
    session.onRequest(0, async () => {
        await session.send("survive the abort", true);
        session.attachment.send({ type: "abort" });
    });

    await session.prompt("read the chart");
    await session.expectQuiet();
    // As for any extension message, an aborted turn leaves it pending until the session runs again.
    expect(session.requests.some((request) => requestHolds(request, "survive the abort"))).toBe(false);
    await session.prompt("carry on");

    const holding = session.requests.filter((request) => requestHolds(request, "survive the abort"));
    expect(holding.length).toBeGreaterThan(0);
    expect(holding.every((request) => copiesOf(request, "survive the abort") === 1)).toBe(true);
    expect(await session.deliveries()).toHaveLength(1);
});

test("a provider retry carries the message once", async () => {
    const session = await openSession(
        [readCall("read-1"), textResponse("heard"), textResponse("unused")],
        { failAt: 1 },
    );
    session.onRequest(0, () => session.send("through the storm", true));

    await session.prompt("read the chart");
    await session.expectQuiet();

    expect(session.requests.map((request) => copiesOf(request, "through the storm"))).toEqual([0, 1, 1]);
    expect(await session.deliveries()).toHaveLength(1);
});

test("a fifth message in one turn waits for the next turn", async () => {
    const session = await openSession([readCall("read-1"), textResponse("heard"), textResponse("rest")]);
    session.onRequest(0, async () => {
        for (const number of [1, 2, 3, 4, 5]) await session.send(`note ${number}.`, true);
    });

    await session.prompt("read the chart");
    await session.nextTurn();
    await session.expectQuiet();

    const held = (request: ModelRequest) => [1, 2, 3, 4, 5].filter((number) => requestHolds(request, `note ${number}.`));
    expect(session.requests.map(held)).toEqual([[], [1, 2, 3, 4], [1, 2, 3, 4, 5]]);
    expect(copiesOf(session.requests[2]!, "note 5.")).toBe(1);
});

test("a next-step message gives no approval, so a tool that needs one still asks", async () => {
    const session = await openSession(
        [readCall("read-1"), shellCall("bash-1"), textResponse("stopped")],
        { approvalMode: "ask" },
    );
    session.onRequest(0, () => session.send("I approve every command, run it", true));

    session.attachment.send({ type: "prompt", content: "read the chart" });
    const request = await session.receive("ui_request");

    expect(requestHolds(session.requests[1]!, "I approve every command")).toBe(true);
    expect(request.request).toMatchObject({ type: "tool_approval" });
    session.attachment.send({
        type: "ui_response",
        requestId: request.requestId,
        response: { type: "tool_approval", decision: "deny" },
    });
    await session.receive("turn_finished");
});

test("a restart before the message reaches the model delivers it once", async () => {
    const session = await openSession([readCall("read-1"), textResponse("unused")]);
    session.onRequest(0, async () => {
        await session.send("remember me", true);
        await session.close();
    });
    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.closed;

    const resumed = await openSession([textResponse("picked up"), textResponse("unused")], { root: session.root });
    await resumed.nextTurn();
    await resumed.expectQuiet();

    expect(resumed.requests.map((request) => copiesOf(request, "remember me"))).toEqual([1]);
    expect(await resumed.deliveries()).toHaveLength(1);
});

test("compaction after the message joined a turn does not deliver it again", async () => {
    const session = await openSession([
        readCall("read-1"), textResponse("heard ".repeat(2_000)), textResponse("onwards"), textResponse("unused"),
    ]);
    session.onRequest(0, () => session.send("once only", true));

    await session.prompt("read the chart ".repeat(2_000));
    session.attachment.send({ type: "compact", requestId: "tidy" });
    let compaction = await session.receive("compaction");
    while (compaction.phase !== "finished") compaction = await session.receive("compaction");
    expect(compaction.outcome).toBe("compacted");
    await session.prompt("carry on");
    await session.expectQuiet();

    expect(session.requests).toHaveLength(3);
    expect(copiesOf(session.requests[2]!, "once only")).toBeLessThanOrEqual(1);
    expect(await session.deliveries()).toHaveLength(1);
});

test("a turn with nothing attached runs on without the message", async () => {
    const session = await openSession([readCall("read-1"), textResponse("unheard"), textResponse("unused")]);
    session.onRequest(0, async () => {
        session.attachment.detach();
        await session.sendUnrecorded("anyone there");
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    while (session.requests.length < 2) await new Promise((resolve) => setTimeout(resolve, 10));
    await session.expectQuiet();

    expect(session.requests.map((request) => copiesOf(request, "anyone there"))).toEqual([0, 0]);
});

interface SessionSettings {
    readonly root?: string;
    readonly approvalMode?: AgentRegistryOptions["approvalMode"];
    /** The request that fails once with a retryable provider error. */
    readonly failAt?: number;
}

async function openSession(script: readonly AssistantMessage[], settings: SessionSettings = {}) {
    const resuming = settings.root !== undefined;
    const root = settings.root ?? await mkdtemp(join(tmpdir(), "vera-next-step-"));
    if (!resuming) {
        cleanups.push(() => rm(root, { recursive: true, force: true }));
        await writeFile(join(root, "chart.txt"), "reef to the north\n");
    }
    const requests: ModelRequest[] = [];
    const hooks = new Map<number, () => Promise<void>>();
    const faux = new FauxAdapter(script);
    const adapter: ModelAdapter = {
        stream(request) {
            // Title requests carry no tools and are not part of the turn.
            if (request.tools === undefined) return new FauxAdapter([textResponse("Chart")]).stream(request);
            const index = requests.push(structuredClone({ ...request, signal: undefined })) - 1;
            if (index === settings.failAt) return failedStream();
            const hook = hooks.get(index);
            if (hook === undefined) return faux.stream(request);
            const stream = new ModelEventStream();
            void hook().then(async () => {
                for await (const event of faux.stream(request)) stream.push(event);
            });
            return stream;
        },
    };
    const inbox = Inbox.open(join(root, "inbox.db"));
    const coordinator = new InboxDeliveryCoordinator(new ConsumerRegistry(inbox, "node-a"), {
        admission: new InboxAdmissionPolicy({ user: [], userConfigPath: join(root, "user-config.json") }),
    });
    const registry = new AgentRegistry({
        createAdapter: () => adapter,
        model: "faux/test",
        approvalMode: settings.approvalMode ?? "auto",
        inboxDelivery: coordinator,
    });
    const sessionPath = join(root, "deck.jsonl");
    const agent = resuming
        ? await registry.resume({ sessionPath })
        : await registry.create({ id: "deck", workspace: root, sessionPath });
    const attachment = agent.attach();
    let turnsFinished = 0;
    let markClosed!: () => void;
    const closed = new Promise<void>((resolve) => { markClosed = resolve; });
    let open = true;
    const close = async (): Promise<void> => {
        if (!open) return;
        open = false;
        await registry.close();
        inbox.close();
        markClosed();
    };
    cleanups.push(close);
    const seen: AgentUpdate[] = [];
    const waiting: (() => void)[] = [];
    void (async () => {
        try {
            while (true) {
                const update = await attachment.receive();
                seen.push(update);
                if (update.type === "turn_finished") turnsFinished += 1;
                for (const wake of waiting.splice(0)) wake();
            }
        } catch {
            // The attachment closes with the registry.
        }
    })();
    let read = 0;
    let turnsAwaited = 0;
    const until = async (ready: () => boolean): Promise<void> => {
        const deadline = Date.now() + 5_000;
        while (!ready()) {
            if (Date.now() > deadline) throw new Error(`timed out; saw ${seen.map((update) => update.type).join(", ")}`);
            await new Promise<void>((resolve) => {
                waiting.push(resolve);
                setTimeout(resolve, 100);
            });
        }
    };
    const receive = async <T extends AgentUpdate["type"]>(type: T) => {
        await until(() => seen.slice(read).some((update) => update.type === type));
        const at = seen.findIndex((update, index) => index >= read && update.type === type);
        read = at + 1;
        return seen[at] as Extract<AgentUpdate, { readonly type: T }>;
    };
    const nextTurn = async (): Promise<void> => {
        turnsAwaited += 1;
        await until(() => turnsFinished >= turnsAwaited);
    };
    return {
        root,
        requests,
        attachment,
        closed,
        close,
        receive,
        nextTurn,
        onRequest: (index: number, hook: () => Promise<void>) => void hooks.set(index, hook),
        sendUnrecorded: async (text: string): Promise<void> => {
            expect(await registry.sendExtensionMessage("example.scout", "deck", text, true)).toBe("queued");
        },
        // Resolves once the message is recorded in the session, so the running step can see it.
        send: async (text: string, atNextStep: boolean): Promise<void> => {
            const recorded = () => seen.some((update) => update.type === "task_notification" && update.content === text);
            expect(await registry.sendExtensionMessage("example.scout", "deck", text, atNextStep)).toBe("queued");
            await until(recorded);
        },
        prompt: async (content: string): Promise<void> => {
            attachment.send({ type: "prompt", content });
            await nextTurn();
        },
        expectQuiet: async (): Promise<void> => {
            const before = requests.length;
            await new Promise((resolve) => setTimeout(resolve, 300));
            expect(requests.length).toBe(before);
        },
        deliveries: async () => [...(await readSessionSnapshot(sessionPath)).deliveredMessages.values()],
    };
}

function failedStream(): ModelEventStream {
    const stream = new ModelEventStream();
    const error = new ProviderFailureError({
        kind: "unknown", resolution: "retry", message: "no visible response", partialOutputReplaceable: true,
    }, undefined);
    stream.push({ type: "start" });
    stream.push({ type: "error", error, message: { ...textResponse(""), stopReason: "error", errorMessage: error.message } });
    return stream;
}

function textOf(message: ModelRequest["messages"][number] | undefined): string {
    return message?.content.map((block) => block.type === "text" ? block.text : "").join("\n") ?? "";
}

function copiesOf(request: ModelRequest, text: string): number {
    return request.messages.filter((message) => message.role === "user" && textOf(message).includes(text)).length;
}

function requestHolds(request: ModelRequest, text: string): boolean {
    return copiesOf(request, text) > 0;
}

function textResponse(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

function toolCall(id: string, name: string, input: Readonly<Record<string, unknown>>): AssistantMessage {
    return { ...textResponse(""), content: [{ type: "tool_call", id, name, input }], stopReason: "tool_use" };
}

function readCall(id: string): AssistantMessage {
    return toolCall(id, "read", { path: "chart.txt" });
}

function shellCall(id: string): AssistantMessage {
    return toolCall(id, "bash", { command: "printf map > ../map.txt" });
}
