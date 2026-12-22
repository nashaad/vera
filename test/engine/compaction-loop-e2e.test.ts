import type { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { TOOL_RESULT_TOTAL_BUDGET_BYTES } from "../../src/engine/tool-result-history.ts";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    fullSummaryStrategy,
    FULL_SUMMARY_MODEL_SLOT,
    FULL_SUMMARY_STRATEGY_ID,
} from "../../src/engine/compaction-full-summary.ts";
import { createRoutedCompletionService } from
    "../../src/engine/completion-service.ts";
import { bindCompaction, BUNDLED_COMPACTION_STRATEGIES } from
    "../../src/engine/compaction-binding.ts";
import { applyAgentUpdate, createTuiState } from "../../clients/tui/state.ts";
import { EngineEventBus, type EngineEvent } from "../../src/engine/events.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { createInProcessChannel } from
    "../../src/engine/message-channel.ts";
import { measureMessages } from "../../src/engine/context-measurement.ts";
import { COMPACTION_TRIGGER_FRACTION } from "../../src/engine/compaction-scheduler.ts";
import {
    runHeadlessLoop,
    type SessionCompactionOptions,
} from "../../src/engine/run-turn.ts";
import type { AgentUpdate } from "../../src/engine/protocol.ts";
import {
    ProviderFailureError,
    type ProviderFailure,
} from "../../src/model/provider-failure.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import { assertToolCallsPaired } from "../../src/model/tool-pairing.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelMessage,
    type ModelRequest,
} from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

/**
 * The loop end to end. A scripted adapter runs a long tool turn against a window
 * too small to hold it, so compaction has to fire during the turn and the
 * boundary attempts have to find a seam inside it. Only the adapter is scripted:
 * the engine loop, the tools, the strategy, and the session on disk are real.
 */

const temporaryDirectories: string[] = [];

afterAll(() => {
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core a long read turn trims in large passes without repeated compaction", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(join(workspace, "session.jsonl"), {
        sessionId: "long-read-pace", cwd: workspace,
    });
    const script: AssistantMessage[] = [];
    for (let step = 0; step < 12; step += 1) {
        const first = step * 2 + 1;
        for (const number of [first, first + 1]) {
            writeFileSync(join(workspace, `notes-${number}.txt`), `${"x".repeat(119)}\n`.repeat(500));
        }
        const left = toolCall(`call-${first}`, first);
        const right = toolCall(`call-${first + 1}`, first + 1);
        script.push({ ...left, content: [...left.content, ...right.content.filter((part) => part.type === "tool_call")] });
    }
    script.push(assistantText("done"));
    const sent: ModelRequest[] = [];
    const faux = new FauxAdapter(script);
    const adapter: ModelAdapter = { stream(request) { sent.push(request); return faux.stream(request); } };
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(channel.engine, adapter, "test", undefined, { approvalMode: "auto" }, {
        sessionStore: store, eventBus: events, compaction: compactionOptions(),
        readModelSettings: () => ({ model: "test", contextWindow: 204_800 }),
        readApprovalMode: () => "auto", updateApprovalMode: async () => undefined,
        router: { updateModelSettings: async () => undefined },
    });
    channel.client.send({ type: "prompt", content: "read the maps" });
    const updates = await drain(channel);
    expect(updates.some((update) => update.type === "turn_finished")).toBe(true);
    expect(seen.filter((event) => event.type === "compaction_started")).toHaveLength(0);
    let trims = 0;
    for (let index = 1; index < sent.length; index += 1) {
        const previous = sent[index - 1]!.messages;
        const current = sent[index]!.messages;
        if (JSON.stringify(current.slice(0, previous.length)) !== JSON.stringify(previous)) trims += 1;
    }
    expect(trims).toBe(2);
}, 30_000);

test("@core a retryable empty summary is retried before the next model request", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(join(workspace, "session.jsonl"), {
        sessionId: "summary-retry", cwd: workspace,
    });
    writeFileSync(join(workspace, "notes-1.txt"), "treasure map ".repeat(10_000));
    const order: string[] = [];
    const main = new FauxAdapter([toolCall("read-1", 1), assistantText("done")]);
    const summary = new FauxAdapter([assistantText("# Task\nRead the treasure map.")]);
    let summaryCalls = 0;
    const adapter: ModelAdapter = {
        stream(request) {
            if (request.model === "main") {
                order.push("main");
                return main.stream(request);
            }
            order.push("summary");
            summaryCalls += 1;
            if (summaryCalls > 1) return summary.stream(request);
            const stream = new ModelEventStream();
            const error = new ProviderFailureError({
                kind: "unknown", resolution: "retry", message: "no visible response",
                partialOutputReplaceable: true,
            }, undefined);
            stream.push({ type: "start" });
            stream.push({ type: "thinking_start", contentIndex: 0 });
            stream.push({ type: "thinking_delta", contentIndex: 0, text: "Let" });
            stream.push({ type: "error", error, message: {
                ...assistantText(""), stopReason: "error", errorMessage: error.message,
            } });
            return stream;
        },
    };
    const bound = bindCompaction(undefined, adapter, { model: "summary" }, BUNDLED_COMPACTION_STRATEGIES)!;
    const channel = createInProcessChannel();
    void runHeadlessLoop(channel.engine, adapter, "main", undefined, { approvalMode: "auto" }, {
        sessionStore: store,
        compaction: { ...bound, trigger: { tokens: 8_000 }, retainedUserTurns: 0 },
        readModelSettings: () => ({ model: "main", contextWindow: 40_000 }),
        toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: { updateModelSettings: async () => undefined },
    });
    channel.client.send({ type: "prompt", content: "read the map" });
    const updates = await drain(channel);
    expect(order).toEqual(["main", "summary", "summary", "main"]);
    expect(updates.filter((update): update is Extract<AgentUpdate, { type: "compaction" }> =>
        update.type === "compaction" && update.phase === "finished")
        .map((update) => update.outcome)).toEqual(["compacted"]);
    const state = updates.reduce(applyAgentUpdate, createTuiState());
    expect(state.entries.some((entry) => entry.kind === "notice" && entry.text.includes("Could not summarize"))).toBe(false);
    expect(updates.some((update) => update.type === "turn_finished")).toBe(true);
});

test("an exhausted summary retry reports failure and the conversation continues", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(join(workspace, "session.jsonl"), {
        sessionId: "summary-retry-exhausted", cwd: workspace,
    });
    writeFileSync(join(workspace, "notes-1.txt"), "treasure map ".repeat(10_000));
    let summaryCalls = 0;
    const main = new FauxAdapter([
        toolCall("read-1", 1), assistantText("done"), assistantText("next done"),
    ]);
    const adapter: ModelAdapter = {
        stream(request) {
            if (request.model === "main") return main.stream(request);
            summaryCalls += 1;
            const stream = new ModelEventStream();
            const error = new ProviderFailureError({
                kind: "unknown", resolution: "retry", message: "no visible response",
                partialOutputReplaceable: true,
            }, undefined);
            stream.push({ type: "error", error, message: {
                ...assistantText(""), stopReason: "error", errorMessage: error.message,
            } });
            return stream;
        },
    };
    const bound = bindCompaction(undefined, adapter, { model: "summary" }, BUNDLED_COMPACTION_STRATEGIES)!;
    const channel = createInProcessChannel();
    void runHeadlessLoop(channel.engine, adapter, "main", undefined, { approvalMode: "auto" }, {
        sessionStore: store,
        compaction: { ...bound, trigger: { tokens: 8_000 }, retainedUserTurns: 0 },
        readModelSettings: () => ({ model: "main", contextWindow: 40_000 }),
        toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: { updateModelSettings: async () => undefined },
    });
    channel.client.send({ type: "prompt", content: "read the map" });
    const updates = await drain(channel);
    const state = updates.reduce(applyAgentUpdate, createTuiState());
    expect(summaryCalls).toBe(3);
    expect(state.entries.some((entry) => entry.kind === "notice"
        && entry.text.includes("Could not summarize the earlier messages")
        && entry.text.includes("no visible response"))).toBe(true);
    expect(updates.some((update) => update.type === "turn_finished")).toBe(true);
    channel.client.send({ type: "prompt", content: "continue" });
    const next = await drain(channel);
    expect(next.some((update) => update.type === "turn_finished")).toBe(true);
    expect(store.messages().some((message) => message.role === "assistant"
        && message.content.some((block) => block.type === "text" && block.text === "next done"))).toBe(true);
});

test("a long tool turn compacts mid-turn and keeps running", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-1", cwd: workspace },
    );

    // Six tool rounds, each reading enough to push the window over.
    const script: AssistantMessage[] = [];
    for (let round = 1; round <= 6; round += 1) {
        writeFileSync(
            join(workspace, `notes-${round}.txt`),
            `chunk ${round} `.repeat(6_000),
        );
        script.push(toolCall(`call-${round}`, round));
    }
    script.push(assistantText("all done"));

    const sent: ModelRequest[] = [];
    const agent: ModelAdapter = {
        stream(request) {
            sent.push(request);
            return faux.stream(request);
        },
    };
    const faux = new FauxAdapter(script);

    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));

    const channel = createInProcessChannel();
    // The loop runs until the process ends, so it is started, not awaited.
    void runHeadlessLoop(channel.engine, agent, "test", undefined, {
        approvalMode: "auto",
    },
    {
        sessionStore: store,
        eventBus: events,
        compaction: compactionOptions({ tokens: 24_000 }),
        // Small enough that a few rounds of reading overflow it, but still
        // wide enough that the post-compaction target clears the fixed request
        // overhead of a real system prompt and tool set.
        readModelSettings: () => ({ model: "test", contextWindow: 40_000 }),
        toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: {
            updateModelSettings: async () => undefined,
        },
    });

    channel.client.send({ type: "prompt", content: "do the long job" });
    const updates = await drain(channel);

    const finished = seen.filter((event) =>
        event.type === "compaction_finished"
    );
    // It fired, and it landed, which is the whole defect: it used to decline.
    expect(finished.length).toBeGreaterThan(0);
    expect(finished.some((event) =>
        "outcome" in event && event.outcome === "compacted"
    )).toBe(true);
    expect(finished.every((event) =>
        !("outcome" in event) || event.outcome !== "no_boundary"
    )).toBe(true);

    const compacted = updates.find((update): update is Extract<
        AgentUpdate,
        { readonly type: "compaction" }
    > =>
        update.type === "compaction"
        && update.phase === "finished"
        && update.outcome === "compacted"
    );
    expect(compacted).toBeDefined();
    const refreshed = updates.find((update, index) =>
        index > updates.indexOf(compacted!) && update.type === "context"
    );
    expect(refreshed).toMatchObject({
        type: "context",
        measurement: {
            tokens: compacted?.after,
            capacity: 40_000,
            estimated: true,
            compaction: { triggerFraction: 0.82 },
        },
    });

    // The turn still finished after being compacted underneath.
    expect(store.messages().some((message) =>
        message.role === "assistant"
        && message.content.some((block) =>
            block.type === "text" && block.text.includes("all done")
        )
    )).toBe(true);

    // Every request the agent made was a legal one.
    for (const request of sent) {
        // A request carries the wider input message type; the pairing check
        // reads only roles and tool IDs, which both shapes share.
        assertToolCallsPaired(
            request.messages as readonly ModelMessage[],
            "A sent request",
        );
        expect(request.messages[0]?.role).not.toBe("tool_result");
    }

    // The last request opened on the summary, so the compaction reached the
    // model rather than only the store.
    const last = sent[sent.length - 1];
    expect(firstText(last)).toContain("summary of the earlier part");

    const reopened = await SessionStore.open(store.path);
    expect(reopened.latestCompaction()).toBeDefined();
    assertToolCallsPaired(reopened.modelContext(), "The reopened context");
});

test("an unavailable automatic compaction is not retried at every tool boundary", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-unavailable", cwd: workspace },
    );

    const script: AssistantMessage[] = [];
    for (let round = 1; round <= 3; round += 1) {
        writeFileSync(
            join(workspace, `notes-${round}.txt`),
            `chunk ${round} `.repeat(6_000),
        );
        script.push(toolCall(`unavailable-call-${round}`, round));
    }
    script.push(assistantText("finished despite the failed compaction"));

    const agent = new FauxAdapter(script);
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(channel.engine, agent, "test", undefined, {
        approvalMode: "auto",
    },
    {
        sessionStore: store,
        eventBus: events,
        compaction: unavailableCompactionOptions({ tokens: 20_000 }),
        readModelSettings: () => ({ model: "test", contextWindow: 40_000 }),
        toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: {
            updateModelSettings: async () => undefined,
        },
    });

    channel.client.send({ type: "prompt", content: "do the long job" });
    await drain(channel);

    const starts = seen.filter((event) => event.type === "compaction_started");
    expect(starts).toHaveLength(1);
});

test("a pre-turn no-boundary result gets one retry after the prompt is durable", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-no-boundary", cwd: workspace },
    );
    writeFileSync(
        join(workspace, "notes-1.txt"),
        "useful output ".repeat(6_000),
    );

    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(channel.engine, new FauxAdapter([
        toolCall("retry-call", 1),
        assistantText("finished after the boundary appeared"),
    ]), "test", undefined, {
        approvalMode: "auto",
    },
    {
        sessionStore: store,
        eventBus: events,
        compaction: compactionOptions({ tokens: 1 }),
        readModelSettings: () => ({ model: "test", contextWindow: 40_000 }),
        toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: {
            updateModelSettings: async () => undefined,
        },
    });

    channel.client.send({ type: "prompt", content: "create a boundary" });
    await drain(channel);

    const finished = seen.filter((event) =>
        event.type === "compaction_finished"
    );
    expect(finished.some((event) =>
        "outcome" in event && event.outcome === "no_boundary"
    )).toBe(true);
    expect(finished.some((event) =>
        "outcome" in event && event.outcome === "compacted"
    )).toBe(true);
});

test("aged tool results below the trigger do not trigger compaction from their durable bytes", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-aged-results", cwd: workspace },
    );

    for (let turn = 1; turn <= 8; turn += 1) {
        const output = `output ${turn} `.repeat(3_000);
        const spillPath = join(workspace, `spill-${turn}.txt`);
        writeFileSync(spillPath, output);
        const callId = `aged-call-${turn}`;
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: `turn ${turn}` }],
        });
        await store.appendMessage(toolCall(callId, turn));
        await store.appendMessage({
            role: "tool_result",
            toolCallId: callId,
            toolName: "read",
            content: [{ type: "text", text: output }],
            isError: false,
            toolResultSource: {
                originalBytes: Buffer.byteLength(output),
                spillPath,
            },
        });
    }

    expect(measureMessages(store.unprojectedModelContext()))
        .toBeGreaterThan(40_000 * 0.82);
    expect(measureMessages(store.modelContext({ capacity: 40_000 })))
        .toBeLessThan(40_000 * 0.82);

    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(
        channel.engine,
        new FauxAdapter([assistantText("done")]),
        "test",
        undefined,
        {
            approvalMode: "auto",
        },
        {
            sessionStore: store,
            eventBus: events,
            compaction: compactionOptions(),
            readModelSettings: () => ({ model: "test", contextWindow: 40_000 }),
            toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
            readApprovalMode: () => "auto",
            updateApprovalMode: async () => undefined,
            router: {
                updateModelSettings: async () => undefined,
            },
        },
    );

    channel.client.send({ type: "prompt", content: "continue" });
    await drain(channel);

    expect(seen.filter((event) => event.type === "compaction_started"))
        .toHaveLength(0);
});

test("the provider's own token count moves the trigger, not just the display", async () => {
    // Characters over four reads low against real tokenizers, and it does not
    // see reasoning or images at all. A session that measures itself only that
    // way passes the window while the trigger still believes there is room.
    const starts: number[] = [];
    for (const reported of [0, 20_000]) {
        const workspace = temporaryDirectory();
        const store = await SessionStore.create(
            join(workspace, "session.jsonl"),
            { sessionId: `loop-scale-${reported}`, cwd: workspace },
        );
        writeFileSync(join(workspace, "notes-1.txt"), "chunk ".repeat(1_500));

        const events = new EngineEventBus();
        const seen: EngineEvent[] = [];
        events.subscribe((event) => void seen.push(event));
        const channel = createInProcessChannel();
        void runHeadlessLoop(
            channel.engine,
            new FauxAdapter([
                reportingUsage(toolCall("scale-call-1", 1), reported),
                reportingUsage(assistantText("first done"), reported),
                reportingUsage(assistantText("second done"), reported),
            ]),
            "test",
            undefined,
            {
                approvalMode: "auto",
            },
            {
                sessionStore: store,
                eventBus: events,
                compaction: compactionOptions({ tokens: 8_000 }),
                readModelSettings: () => ({
                    model: "test",
                    contextWindow: 400_000,
                }),
                readApprovalMode: () => "auto",
                updateApprovalMode: async () => undefined,
                router: {
                    updateModelSettings: async () => undefined,
                },
            },
        );

        channel.client.send({ type: "prompt", content: "first job" });
        await drain(channel);
        channel.client.send({ type: "prompt", content: "second job" });
        await drain(channel);
        starts.push(
            seen.filter((event) => event.type === "compaction_started").length,
        );
    }

    // The same transcript against the same trigger. The only difference is
    // what the provider said the request cost.
    expect(starts[0]).toBe(0);
    expect(starts[1]).toBeGreaterThan(0);
});

/** A scripted answer that reports the request as costing more than the
 * estimator makes it. */
function reportingUsage(
    message: AssistantMessage,
    inputTokens: number,
): AssistantMessage {
    return { ...message, usage: { ...message.usage, inputTokens } };
}

function compactionOptions(
    trigger?: SessionCompactionOptions["trigger"],
    summarizerModel = "test",
    onSummarizerCall?: (model: string) => void,
): SessionCompactionOptions {
    const summarizer: ModelAdapter = {
        stream(request) {
            onSummarizerCall?.(request.model);
            return new FauxAdapter([
                assistantText(
                    "# Task\nRun the long job.\n\n# State\nRounds are running.",
                ),
            ]).stream(request);
        },
    };
    return {
        rungs: [{
            strategy: fullSummaryStrategy,
            models: {
                [FULL_SUMMARY_MODEL_SLOT]: createRoutedCompletionService(
                    summarizer,
                    { models: [{ provider: "faux", model: summarizerModel }] },
                ),
            },
            diagnostics: {
                strategy: FULL_SUMMARY_STRATEGY_ID,
                provider: "faux",
                model: summarizerModel,
            },
        }],
        ...(trigger === undefined ? {} : { trigger }),
    };
}

test("a running session uses the compaction assignment as it stands now", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-live-assignment", cwd: workspace },
    );
    let summarizerModel = "old-summarizer";
    const called: string[] = [];
    const bind = () => compactionOptions(undefined, summarizerModel, (model) => {
        called.push(model);
    });
    let bound = bind();
    const events = new EngineEventBus();
    const channel = createInProcessChannel();
    void runHeadlessLoop(
        channel.engine,
        new FauxAdapter([
            assistantText("first done"),
            assistantText("second done"),
        ]),
        "test",
        undefined,
        { approvalMode: "auto" },
        {
            sessionStore: store,
            eventBus: events,
            get compaction() {
                return bound;
            },
            readModelSettings: () => ({ model: "test", contextWindow: 200_000 }),
            toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
            readApprovalMode: () => "auto",
            updateApprovalMode: async () => undefined,
            router: { updateModelSettings: async () => undefined },
        },
    );

    channel.client.send({
        type: "prompt",
        content: "first job: set up the workspace. " + "alpha ".repeat(800),
    });
    await drain(channel);
    channel.client.send({
        type: "prompt",
        content: "second job: finish the remaining work. " + "beta ".repeat(800),
    });
    await drain(channel);

    channel.client.send({ type: "compact", requestId: "ask-old" });
    const first = await drainUntil(channel, (update) =>
        update.type === "compaction" && update.phase === "finished"
    );
    expect(first.find((update) =>
        update.type === "compaction" && update.phase === "started"
    )).toMatchObject({ model: "old-summarizer" });

    summarizerModel = "new-summarizer";
    bound = bind();
    // The finished event is emitted before the compact command settles, and a
    // second /compact arriving in that window is dropped.
    await Bun.sleep(25);
    channel.client.send({ type: "compact", requestId: "ask-new" });
    const second = await drainUntil(channel, (update) =>
        update.type === "compaction" && update.phase === "finished"
    );
    expect(second.find((update) =>
        update.type === "compaction" && update.phase === "started"
    )).toMatchObject({ model: "new-summarizer" });
    expect(called).toEqual(["old-summarizer", "new-summarizer"]);
}, 30_000);

test("a failed automatic compaction is attempted again once the context grows", async () => {
    // The latch stops the retry loop, and growth is the only thing that opens
    // it again. A new turn is not enough on its own: a parent waiting on
    // subagents takes turn after turn that adds nothing, and re-arming on each
    // one spends a summarizer call per turn to fail the same way. Growth says
    // the conditions are no longer the ones that failed.
    const { seen, channel } = await latchSession("loop-latch");

    channel.client.send({ type: "prompt", content: "first job" });
    await drain(channel);
    const afterFirst = started(seen);

    // Well past COMPACTION_RETRY_GROWTH_TOKENS, and in a user message, which
    // tool result aging cannot shrink back down.
    channel.client.send({ type: "prompt", content: "second job ".repeat(8_000) });
    await drain(channel);

    expect(afterFirst).toBeGreaterThan(0);
    expect(started(seen)).toBeGreaterThan(afterFirst);
});

test("a failed automatic compaction is not retried on a turn that adds nothing", async () => {
    // The other half of the same rule. Without growth the latch holds, and a
    // session that cannot compact stops paying for a call that will fail.
    const { seen, channel } = await latchSession("loop-latch-quiet");

    channel.client.send({ type: "prompt", content: "first job" });
    await drain(channel);
    const afterFirst = started(seen);

    channel.client.send({ type: "prompt", content: "ok" });
    await drain(channel);

    expect(afterFirst).toBeGreaterThan(0);
    expect(started(seen)).toBe(afterFirst);
});

test("a failed compaction over the window is not retried at every tool step", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-over-window", cwd: workspace },
    );
    const script: AssistantMessage[] = [];
    for (let round = 1; round <= 3; round += 1) {
        writeFileSync(join(workspace, `notes-${round}.txt`), `chunk ${round} `.repeat(500));
        script.push(toolCall(`over-call-${round}`, round));
    }
    script.push(assistantText("finished over the limit"));

    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(channel.engine, new FauxAdapter(script), "test", undefined, {
        approvalMode: "auto",
    }, {
        sessionStore: store,
        eventBus: events,
        compaction: unavailableCompactionOptions(),
        readModelSettings: () => ({ model: "test", contextWindow: 9_500 }),
        toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: { updateModelSettings: async () => undefined },
    });

    channel.client.send({ type: "prompt", content: "plank ".repeat(6_000) });
    await drain(channel);

    // The check before the prompt has no history yet; the failure after the first step is the one that latches.
    expect(seen.flatMap((event) =>
        event.type === "compaction_finished" ? [event.outcome] : []
    )).toEqual(["no_boundary", "unavailable"]);
});

test("a changed context limit reopens a latched automatic compaction", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-limit-change", cwd: workspace },
    );
    writeFileSync(join(workspace, "notes-1.txt"), "chunk 1 ".repeat(500));
    let contextWindow = 8_000;
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(channel.engine, new FauxAdapter([
        toolCall("limit-call-1", 1),
        assistantText("first done"),
        assistantText("still here"),
        assistantText("second done"),
    ]), "test", undefined, {
        approvalMode: "auto",
    }, {
        sessionStore: store,
        eventBus: events,
        compaction: unavailableCompactionOptions(),
        readModelSettings: () => ({ model: "test", contextWindow }),
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: { updateModelSettings: async () => undefined },
    });

    channel.client.send({ type: "prompt", content: "plank ".repeat(2_250) });
    await drain(channel);
    const afterFirst = started(seen);
    expect(afterFirst).toBeGreaterThan(0);

    channel.client.send({ type: "prompt", content: "still there?" });
    await drain(channel);
    const unchanged = started(seen);

    contextWindow = 9_000;
    channel.client.send({ type: "prompt", content: "ok" });
    await drain(channel);
    expectAttemptsBetweenTriggerAndWindow(seen);
    expect(unchanged).toBe(afterFirst);
    expect(started(seen)).toBeGreaterThan(unchanged);
});

test("an over-window prompt runs the ladder even while the automatic latch holds", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-latched-over-window", cwd: workspace },
    );
    writeFileSync(join(workspace, "notes-1.txt"), "chunk 1 ".repeat(500));
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(channel.engine, new FauxAdapter([
        toolCall("latched-call-1", 1),
        assistantText("first done"),
        assistantText("still here"),
    ]), "test", undefined, {
        approvalMode: "auto",
    }, {
        sessionStore: store,
        eventBus: events,
        compaction: unavailableCompactionOptions(),
        readModelSettings: () => ({ model: "test", contextWindow: 8_000 }),
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: { updateModelSettings: async () => undefined },
    });

    channel.client.send({ type: "prompt", content: "plank ".repeat(2_250) });
    await drain(channel);
    const afterFirst = started(seen);
    expect(afterFirst).toBeGreaterThan(0);

    channel.client.send({ type: "prompt", content: "still there?" });
    await drain(channel);
    expect(started(seen)).toBe(afterFirst);
    expectAttemptsBetweenTriggerAndWindow(seen);

    channel.client.send({ type: "prompt", content: "plank ".repeat(1_000) });
    await drain(channel);

    expect(started(seen)).toBeGreaterThan(afterFirst);
});

test("a new compaction assignment reopens a latched automatic compaction", async () => {
    // The latch is for the route that failed. A different assignment is not
    // that route, so waiting for growth would leave the session on the
    // unavailable model until the window fills.
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-latch-assignment", cwd: workspace },
    );
    writeFileSync(join(workspace, "notes-1.txt"), "chunk ".repeat(4_000));
    const called: string[] = [];
    let bound = unavailableCompactionOptions({ tokens: 2_000 }, "old-summarizer");
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(
        channel.engine,
        new FauxAdapter([
            toolCall("latch-call-1", 1),
            assistantText("first done"),
            assistantText("second done"),
        ]),
        "test",
        undefined,
        { approvalMode: "auto" },
        {
            sessionStore: store,
            eventBus: events,
            get compaction() {
                return bound;
            },
            readModelSettings: () => ({ model: "test", contextWindow: 40_000 }),
            toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
            readApprovalMode: () => "auto",
            updateApprovalMode: async () => undefined,
            router: { updateModelSettings: async () => undefined },
        },
    );

    channel.client.send({ type: "prompt", content: "first job" });
    await drain(channel);
    const afterFirst = started(seen);
    expect(afterFirst).toBeGreaterThan(0);

    bound = compactionOptions({ tokens: 2_000 }, "new-summarizer", (model) => {
        called.push(model);
    });
    channel.client.send({ type: "prompt", content: "ok" });
    await drain(channel);

    expect(started(seen)).toBeGreaterThan(afterFirst);
    expect(called.length).toBeGreaterThan(0);
    expect(called.every((model) => model === "new-summarizer")).toBe(true);
});

test("an abort during an automatic compaction stops the compaction, not the turn", async () => {
    // The gesture belongs to the thing the user can see running. The turn is
    // parked on the compaction, so stopping the compaction lets it carry on
    // with the span it already has rather than losing the work as well.
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-cancel", cwd: workspace },
    );

    const script: AssistantMessage[] = [];
    for (let round = 1; round <= 3; round += 1) {
        writeFileSync(
            join(workspace, `notes-${round}.txt`),
            `chunk ${round} `.repeat(6_000),
        );
        script.push(toolCall(`cancel-call-${round}`, round));
    }
    script.push(assistantText("all done"));

    const agent = new FauxAdapter(script);
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();

    // Sent from inside the summarizer call, so the abort is guaranteed to
    // arrive while a compaction is actually in flight.
    const compaction = cancellingCompactionOptions(
        () => channel.client.send({ type: "abort" }),
        { tokens: 20_000 },
    );

    void runHeadlessLoop(channel.engine, agent, "test", undefined, {
        approvalMode: "auto",
    },
    {
        sessionStore: store,
        eventBus: events,
        compaction,
        readModelSettings: () => ({ model: "test", contextWindow: 40_000 }),
        toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: {
            updateModelSettings: async () => undefined,
        },
    });

    channel.client.send({ type: "prompt", content: "do the long job" });
    const updates = await drain(channel);

    // The compaction stopped, and nothing it produced was applied.
    expect(seen.some((event) =>
        event.type === "compaction_finished"
        && "outcome" in event
        && event.outcome === "cancelled"
    )).toBe(true);
    expect(store.latestCompaction()).toBeUndefined();

    // And it stopped once. The context is still over the trigger, so without
    // the latch the next tool boundary opens another one and the user is
    // pressing escape every few seconds for the rest of the turn.
    expect(started(seen)).toBe(1);

    // And the turn it was running inside reached its end.
    expect(updates.some((update) => update.type === "turn_finished")).toBe(true);
    expect(store.messages().some((message) =>
        message.role === "assistant"
        && message.content.some((block) =>
            block.type === "text" && block.text.includes("all done")
        )
    )).toBe(true);
});

test("abortRunningTurn during an automatic compaction ends the turn with no further request", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-stop-compaction", cwd: workspace },
    );

    const script: AssistantMessage[] = [];
    for (let round = 1; round <= 3; round += 1) {
        writeFileSync(
            join(workspace, `notes-${round}.txt`),
            `chunk ${round} `.repeat(6_000),
        );
        script.push(toolCall(`stop-call-${round}`, round));
    }
    script.push(assistantText("all done"));

    const faux = new FauxAdapter(script);
    let requests = 0;
    let requestsAtStop: number | undefined;
    const agent: ModelAdapter = {
        stream(request: ModelRequest) {
            // A provider given an already aborted signal sends nothing.
            if (request.signal?.aborted !== true) requests += 1;
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    let router: InboundCommandRouter | undefined;
    let stopped: boolean | undefined;
    const compaction = cancellingCompactionOptions(
        () => {
            requestsAtStop = requests;
            stopped = router!.abortRunningTurn();
        },
        { tokens: 20_000 },
    );

    void runHeadlessLoop(channel.engine, agent, "test", undefined, {
        approvalMode: "auto",
    },
    {
        sessionStore: store,
        compaction,
        readModelSettings: () => ({ model: "test", contextWindow: 40_000 }),
        toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: {
            updateModelSettings: async () => undefined,
            onInboundReady: (inbound) => { router = inbound; },
        },
    });

    channel.client.send({ type: "prompt", content: "do the long job" });
    const updates = await drain(channel);

    expect(stopped).toBe(true);
    expect(updates.some((update) => update.type === "turn_finished")).toBe(true);
    expect(requests).toBe(requestsAtStop!);
    expect(store.latestCompaction()).toBeUndefined();
});

test("an abort with no compaction running still stops the turn", async () => {
    // The other half of the same rule: compaction takes the gesture only
    // while it holds it, and hands it straight back.
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-cancel-turn", cwd: workspace },
    );
    writeFileSync(join(workspace, "notes-1.txt"), "small ".repeat(10));

    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();

    // Aborts from inside the agent's own call, so no compaction is anywhere
    // near the window when the command lands.
    let calls = 0;
    const agent: ModelAdapter = {
        stream(request: ModelRequest) {
            calls += 1;
            const round = calls;
            if (round === 1) {
                channel.client.send({ type: "abort" });
            }
            return {
                [Symbol.asyncIterator]: async function* () {},
                result: async () => {
                    if (round > 1) {
                        return assistantText("second round");
                    }
                    await waitForAbort(request.signal);
                    return {
                        ...assistantText("stopped"),
                        stopReason: "aborted",
                    } as AssistantMessage;
                },
            };
        },
    } as unknown as ModelAdapter;

    void runHeadlessLoop(channel.engine, agent, "test", undefined, {
        approvalMode: "auto",
    },
    {
        sessionStore: store,
        eventBus: events,
        compaction: compactionOptions({ tokens: 20_000 }),
        readModelSettings: () => ({ model: "test", contextWindow: 40_000 }),
        toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: {
            updateModelSettings: async () => undefined,
        },
    });

    channel.client.send({ type: "prompt", content: "start something" });
    await drain(channel);

    expect(seen.some((event) => event.type === "abort_requested")).toBe(true);
    expect(started(seen)).toBe(0);
    // The turn stopped rather than being told to and carrying on: the second
    // scripted round never ran, so nothing asked the model again.
    expect(calls).toBe(1);
    expect(store.messages().some((message) =>
        message.role === "assistant"
        && message.content.some((block) =>
            block.type === "text" && block.text.includes("second round")
        )
    )).toBe(false);
});

test("a provider refusing the request for size reopens a latched compaction", async () => {
    // The latch waits for the estimate to grow. A refusal is the provider
    // saying that estimate was wrong, so waiting for it is waiting on a
    // number that has already lost its authority, and every later request is
    // refused for a reason the user cannot connect to anything they did.
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-refused", cwd: workspace },
    );
    writeFileSync(join(workspace, "notes-1.txt"), "chunk ".repeat(4_000));

    const faux = new FauxAdapter([
        toolCall("refused-call-1", 1),
        assistantText("first done"),
        assistantText("second done"),
    ]);
    // The call after the tool result is refused for size, which is the shape
    // a cancelled-but-needed compaction leaves behind.
    let calls = 0;
    const agent: ModelAdapter = {
        stream(request: ModelRequest) {
            calls += 1;
            if (calls !== 2) {
                return faux.stream(request);
            }
            const stream = new ModelEventStream();
            const error = new ProviderFailureError({
                kind: "request_too_large",
                resolution: "user_action",
                message: "prompt is too long",
            } as ProviderFailure, undefined);
            stream.push({ type: "start" });
            stream.push({
                type: "error",
                error,
                message: {
                    ...assistantText(""),
                    stopReason: "error",
                    errorMessage: error.message,
                } as AssistantMessage,
            });
            return stream;
        },
    } as unknown as ModelAdapter;

    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(channel.engine, agent, "test", undefined, {
        approvalMode: "auto",
    },
    {
        sessionStore: store,
        eventBus: events,
        compaction: unavailableCompactionOptions({ tokens: 2_000 }),
        readModelSettings: () => ({ model: "test", contextWindow: 40_000 }),
        toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: {
            updateModelSettings: async () => undefined,
        },
    });

    channel.client.send({ type: "prompt", content: "first" });
    await drain(channel);
    // The summarizer is unreachable, so that attempt latched.
    expect(started(seen)).toBe(1);

    channel.client.send({ type: "prompt", content: "second" });
    await drain(channel);

    // Without the refusal the transcript has not grown by the margin the
    // latch waits for, so this second attempt only happens because the
    // provider overruled the estimate.
    expect(started(seen)).toBe(2);
});

test("a refusal under the trigger compacts anyway, and buys exactly one attempt", async () => {
    // Nothing is latched here. The estimate is under the trigger and the
    // provider has refused the request all the same, so the only number that
    // would ever have started a compaction is the one that just lost its
    // authority. Without this the session sends refused requests until an
    // estimate it should not believe finally crosses a line.
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-refused-untriggered", cwd: workspace },
    );
    writeFileSync(join(workspace, "notes-1.txt"), "chunk ".repeat(200));

    const faux = new FauxAdapter([
        toolCall("under-call-1", 1),
        assistantText("first done"),
        assistantText("second done"),
        assistantText("third done"),
    ]);
    let calls = 0;
    const agent: ModelAdapter = {
        stream(request: ModelRequest) {
            calls += 1;
            if (calls !== 2) {
                return faux.stream(request);
            }
            const stream = new ModelEventStream();
            const error = new ProviderFailureError({
                kind: "request_too_large",
                resolution: "user_action",
                message: "prompt is too long",
            } as ProviderFailure, undefined);
            stream.push({ type: "start" });
            stream.push({
                type: "error",
                error,
                message: {
                    ...assistantText(""),
                    stopReason: "error",
                    errorMessage: error.message,
                } as AssistantMessage,
            });
            return stream;
        },
    } as unknown as ModelAdapter;

    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(channel.engine, agent, "test", undefined, {
        approvalMode: "auto",
    },
    {
        sessionStore: store,
        eventBus: events,
        // Far above anything this session will reach, so the trigger alone
        // never fires and every compaction here is the refusal's doing.
        compaction: compactionOptions({ tokens: 5_000_000 }),
        readModelSettings: () => ({ model: "test", contextWindow: 8_000_000 }),
        toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
        readApprovalMode: () => "auto",
        updateApprovalMode: async () => undefined,
        router: {
            updateModelSettings: async () => undefined,
        },
    });

    channel.client.send({ type: "prompt", content: "first" });
    await drain(channel);
    expect(started(seen)).toBe(0);

    channel.client.send({ type: "prompt", content: "second" });
    await drain(channel);
    expect(started(seen)).toBe(1);

    // And the refusal is spent. It bought that attempt; left set it would buy
    // another one later, against a session nothing has refused since.
    channel.client.send({ type: "prompt", content: "third" });
    await drain(channel);
    expect(started(seen)).toBe(1);
});

function cancellingCompactionOptions(
    onCall: () => void,
    trigger?: SessionCompactionOptions["trigger"],
): SessionCompactionOptions {
    const summarizer: ModelAdapter = {
        stream(request: ModelRequest) {
            return {
                [Symbol.asyncIterator]: async function* () {},
                result: async () => {
                    onCall();
                    await waitForAbort(request.signal);
                    // Answered anyway, which is the case the check exists
                    // for: a summary already paid for is still not applied
                    // to a session that asked to be left alone.
                    return assistantText(
                        "# Task\nRun the long job.\n\n# State\nRunning.",
                    );
                },
            };
        },
    } as unknown as ModelAdapter;
    return {
        rungs: [{
            strategy: fullSummaryStrategy,
            models: {
                [FULL_SUMMARY_MODEL_SLOT]: createRoutedCompletionService(
                    summarizer,
                    { models: [{ provider: "faux", model: "test" }] },
                ),
            },
        }],
        ...(trigger === undefined ? {} : { trigger }),
    };
}

async function waitForAbort(signal: AbortSignal | undefined): Promise<void> {
    if (signal === undefined || signal.aborted) {
        return;
    }
    await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
    });
}

test("a successful /compact reopens a latched automatic compaction", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-latch-manual", cwd: workspace },
    );
    writeFileSync(join(workspace, "notes-1.txt"), "chunk ".repeat(4_000));
    writeFileSync(join(workspace, "notes-2.txt"), "chunk ".repeat(4_000));
    let available = false;
    const summarizer: ModelAdapter = {
        stream(request) {
            if (!available) {
                throw new Error("summarizer unavailable");
            }
            return new FauxAdapter([
                assistantText("# Task\nRead the notes.\n\n# State\nReading."),
            ]).stream(request);
        },
    };
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(
        channel.engine,
        new FauxAdapter([
            toolCall("manual-call-1", 1),
            assistantText("first done"),
            toolCall("manual-call-2", 2),
            assistantText("second done"),
        ]),
        "test",
        undefined,
        { approvalMode: "auto" },
        {
            sessionStore: store,
            eventBus: events,
            compaction: {
                rungs: [{
                    strategy: fullSummaryStrategy,
                    models: {
                        [FULL_SUMMARY_MODEL_SLOT]: createRoutedCompletionService(
                            summarizer,
                            { models: [{ provider: "faux", model: "flaky" }] },
                        ),
                    },
                    diagnostics: {
                        strategy: FULL_SUMMARY_STRATEGY_ID,
                        provider: "faux",
                        model: "flaky",
                    },
                }],
                trigger: { tokens: 2_000 },
            },
            readModelSettings: () => ({ model: "test", contextWindow: 40_000 }),
            toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
            readApprovalMode: () => "auto",
            updateApprovalMode: async () => undefined,
            router: { updateModelSettings: async () => undefined },
        },
    );

    channel.client.send({ type: "prompt", content: "first job" });
    await drain(channel);
    expect(started(seen)).toBeGreaterThan(0);

    available = true;
    channel.client.send({ type: "compact", requestId: "manual-compact" });
    await drainUntil(channel, (update) =>
        update.type === "compaction" && update.phase === "finished"
    );
    expect(seen.filter((event) =>
        event.type === "compaction_finished" && event.outcome === "compacted"
    )).toHaveLength(1);
    const starts = seen.filter((event) => event.type === "compaction_started");
    expect(starts[0]).toMatchObject({ trigger: "automatic", capacity: 40_000 });
    expect(starts.at(-1)).toMatchObject({ trigger: "manual", capacity: 40_000 });
    for (const start of starts) {
        expect(start.type === "compaction_started" && start.tokens > 2_000)
            .toBe(true);
    }
    const afterManual = started(seen);

    // The second read grows the context past the trigger but far less than the retry growth.
    channel.client.send({ type: "prompt", content: "second job" });
    await drain(channel);

    expect(started(seen)).toBeGreaterThan(afterManual);
});

test("a large pasted prompt compacts once, not again a few tool steps later", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-pasted-prompt", cwd: workspace },
    );
    writeFileSync(join(workspace, "notes-1.txt"), "chunk ".repeat(3_500));
    writeFileSync(join(workspace, "notes-2.txt"), "chunk ".repeat(3_500));
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(
        channel.engine,
        new FauxAdapter([
            assistantText("first done"),
            assistantText("second done"),
            toolCall("pasted-call-1", 1),
            toolCall("pasted-call-2", 2),
            assistantText("third done"),
        ]),
        "test",
        undefined,
        { approvalMode: "auto" },
        {
            sessionStore: store,
            eventBus: events,
            compaction: compactionOptions(),
            readModelSettings: () => ({ model: "test", contextWindow: 20_000 }),
            toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
            readApprovalMode: () => "auto",
            updateApprovalMode: async () => undefined,
            router: { updateModelSettings: async () => undefined },
        },
    );

    channel.client.send({ type: "prompt", content: "map ".repeat(4_000) });
    await drain(channel);
    channel.client.send({ type: "prompt", content: "chart ".repeat(2_700) });
    await drain(channel);
    expect(started(seen)).toBe(0);

    // Pasted on top of the history, it crosses the trigger before the turn starts.
    channel.client.send({ type: "prompt", content: "plunder ".repeat(2_750) });
    await drain(channel);

    expect(seen.filter((event) => event.type === "compaction_finished")
        .map((event) => event.type === "compaction_finished" ? event.outcome : ""))
        .toEqual(["compacted"]);
    // The reading shown after compaction already counts the prompt, so it matches the request that follows.
    const finished = seen.findIndex((event) => event.type === "compaction_finished");
    const readings = seen.slice(finished).flatMap((event) =>
        event.type === "context_measured" ? [event.measurement.tokens] : []
    );
    expect(readings[0]).toBe(readings[1]);
});

test("the check before a prompt counts the system prompt and tools right after a compaction", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-overhead-compacted", cwd: workspace },
    );
    const seen: EngineEvent[] = [];
    const channel = startOverheadLoop(store, seen, 4);
    for (const word of ["gold ", "silver ", "pearl "]) {
        channel.client.send({ type: "prompt", content: word.repeat(16_000 / word.length) });
        await drain(channel);
    }
    channel.client.send({ type: "compact", requestId: "overhead-compact" });
    await drainUntil(channel, (update) =>
        update.type === "compaction" && update.phase === "finished"
    );
    const mark = seen.length;

    channel.client.send({ type: "prompt", content: "rum ".repeat(9_500) });
    await drain(channel);

    expect(compactedBeforeFirstRequest(seen.slice(mark))).toBe(true);
});

test("the check before the first prompt after a resume counts the system prompt and tools", async () => {
    const workspace = temporaryDirectory();
    const path = join(workspace, "session.jsonl");
    const first = await SessionStore.create(
        path,
        { sessionId: "loop-overhead-resumed", cwd: workspace },
    );
    const before: EngineEvent[] = [];
    const firstChannel = startOverheadLoop(first, before, 3);
    for (const word of ["gold ", "silver ", "pearl "]) {
        firstChannel.client.send({ type: "prompt", content: word.repeat(10_000 / word.length) });
        await drain(firstChannel);
    }
    expect(started(before)).toBe(0);

    const seen: EngineEvent[] = [];
    const channel = startOverheadLoop(await SessionStore.open(path), seen, 1);
    channel.client.send({ type: "prompt", content: "rum ".repeat(6_500) });
    await drain(channel);

    expect(compactedBeforeFirstRequest(seen)).toBe(true);
});

test("a reply cut off by the length limit is checked for compaction before it continues", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-length-continuation", cwd: workspace },
    );
    const cutOff: AssistantMessage = {
        ...assistantText("the ballad of the crow ".repeat(800)),
        stopReason: "length",
    };
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(
        channel.engine,
        new FauxAdapter([
            assistantText("first haul stowed"),
            assistantText("second haul stowed"),
            cutOff,
            assistantText("and so the crow sailed on"),
        ]),
        "test",
        undefined,
        { approvalMode: "auto" },
        {
            sessionStore: store,
            eventBus: events,
            compaction: compactionOptions(),
            readModelSettings: () => ({ model: "test", contextWindow: 20_000 }),
            toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
            readApprovalMode: () => "auto",
            updateApprovalMode: async () => undefined,
            router: { updateModelSettings: async () => undefined },
        },
    );
    for (const word of ["gold ", "silver "]) {
        channel.client.send({ type: "prompt", content: word.repeat(20_000 / word.length) });
        await drain(channel);
    }
    const mark = seen.length;

    channel.client.send({ type: "prompt", content: "sing the whole ballad" });
    await drain(channel);

    const turn = seen.slice(mark).flatMap((event) =>
        event.type === "model_request" || event.type === "compaction_started"
            ? [event.type]
            : []
    );
    expect(turn).toEqual(["model_request", "compaction_started", "model_request"]);
});

for (const contextWindow of [undefined, 1_000_000]) {
    test(`/compact sizes against context_limit with ${contextWindow === undefined ? "an unknown" : "a known"} window`, async () => {
        const workspace = temporaryDirectory();
        const store = await SessionStore.create(
            join(workspace, "session.jsonl"),
            { sessionId: "loop-compact-limit", cwd: workspace },
        );
        const events = new EngineEventBus();
        const seen: EngineEvent[] = [];
        events.subscribe((event) => void seen.push(event));
        const channel = createInProcessChannel();
        void runHeadlessLoop(
            channel.engine,
            new FauxAdapter([1, 2, 3].map((haul) => assistantText(`haul ${haul} stowed`))),
            "test",
            undefined,
            { approvalMode: "auto" },
            {
                sessionStore: store,
                eventBus: events,
                compaction: compactionOptions(),
                readModelSettings: () => ({
                    model: "test",
                    ...(contextWindow === undefined ? {} : { contextWindow }),
                    contextLimit: 20_000,
                }),
                readApprovalMode: () => "auto",
                updateApprovalMode: async () => undefined,
                router: { updateModelSettings: async () => undefined },
            },
        );
        for (const word of ["gold ", "silver ", "pearl "]) {
            channel.client.send({ type: "prompt", content: word.repeat(16_000 / word.length) });
            await drain(channel);
        }

        channel.client.send({ type: "compact", requestId: "limit-compact" });
        await drainUntil(channel, (update) =>
            update.type === "compaction" && update.phase === "finished"
        );

        const finished = seen.find((event) => event.type === "compaction_finished");
        expect(finished).toMatchObject({ outcome: "compacted" });
        // 45% of the 20000 limit, not of the model's window.
        expect(finished?.type === "compaction_finished" ? finished.after : undefined)
            .toBeLessThanOrEqual(9_000);
    });
}

test("a pre_turn hook that moves the turn to a smaller model is checked against that model's window", async () => {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId: "loop-hook-switch", cwd: workspace },
    );
    const hooks = new ToolHooks();
    hooks.registerPreTurn((payload) =>
        payload.prompt === "row for the cove"
            ? { power: "mutate", model: "dinghy" }
            : { power: "observe" }
    );
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(
        channel.engine,
        new FauxAdapter([1, 2, 3, 4].map((haul) => assistantText(`haul ${haul} stowed`))),
        "galleon",
        undefined,
        { approvalMode: "auto" },
        {
            sessionStore: store,
            eventBus: events,
            hooks,
            compaction: compactionOptions(),
            readModelSettings: () => ({
                provider: "faux",
                model: "galleon",
                contextWindow: 100_000,
                availableModels: [{
                    provider: "faux",
                    model: "dinghy",
                    label: "Dinghy",
                    description: "A small boat",
                    levels: [],
                    contextWindow: 20_000,
                }],
            }),
            readApprovalMode: () => "auto",
            updateApprovalMode: async () => undefined,
            router: { updateModelSettings: async () => undefined },
        },
    );
    for (const word of ["gold ", "silver ", "pearl "]) {
        channel.client.send({ type: "prompt", content: word.repeat(18_000 / word.length) });
        await drain(channel);
    }
    expect(started(seen)).toBe(0);
    const mark = seen.length;

    channel.client.send({ type: "prompt", content: "row for the cove" });
    await drain(channel);

    expect(compactedBeforeFirstRequest(seen.slice(mark))).toBe(true);
});

function startOverheadLoop(
    store: SessionStore,
    seen: EngineEvent[],
    turns: number,
): ReturnType<typeof createInProcessChannel> {
    const events = new EngineEventBus();
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(
        channel.engine,
        new FauxAdapter(Array.from({ length: turns }, (_, index) =>
            assistantText(`haul ${index + 1} stowed`)
        )),
        "test",
        undefined,
        { approvalMode: "auto" },
        {
            sessionStore: store,
            eventBus: events,
            compaction: compactionOptions(),
            readModelSettings: () => ({ model: "test", contextWindow: 20_000 }),
            toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
            readApprovalMode: () => "auto",
            updateApprovalMode: async () => undefined,
            router: { updateModelSettings: async () => undefined },
        },
    );
    return channel;
}

// Every attempt must sit above its trigger and at or under its window. Otherwise the hard path runs and the latch is not what a test measures.
function expectAttemptsBetweenTriggerAndWindow(
    seen: readonly EngineEvent[],
): void {
    for (const event of seen) {
        if (event.type !== "compaction_started") continue;
        expect(event.tokens).toBeGreaterThan(
            COMPACTION_TRIGGER_FRACTION * (event.capacity ?? 0),
        );
        expect(event.tokens).toBeLessThanOrEqual(event.capacity ?? 0);
    }
}

function compactedBeforeFirstRequest(seen: readonly EngineEvent[]): boolean {
    const compaction = seen.findIndex((event) =>
        event.type === "compaction_finished" && event.outcome === "compacted"
    );
    const request = seen.findIndex((event) => event.type === "model_request");
    return compaction !== -1 && request !== -1 && compaction < request;
}

function started(seen: readonly EngineEvent[]): number {
    return seen.filter((event) => event.type === "compaction_started").length;
}

async function latchSession(sessionId: string): Promise<{
    seen: EngineEvent[];
    channel: ReturnType<typeof createInProcessChannel>;
}> {
    const workspace = temporaryDirectory();
    const store = await SessionStore.create(
        join(workspace, "session.jsonl"),
        { sessionId, cwd: workspace },
    );
    writeFileSync(join(workspace, "notes-1.txt"), "chunk ".repeat(4_000));
    const script: AssistantMessage[] = [
        toolCall("latch-call-1", 1),
        assistantText("first done"),
        assistantText("second done"),
    ];
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => void seen.push(event));
    const channel = createInProcessChannel();
    void runHeadlessLoop(
        channel.engine,
        new FauxAdapter(script),
        "test",
        undefined,
        {
            approvalMode: "auto",
        },
        {
            sessionStore: store,
            eventBus: events,
            compaction: unavailableCompactionOptions({ tokens: 2_000 }),
            readModelSettings: () => ({ model: "test", contextWindow: 40_000 }),
            toolResults: { totalBudgetBytes: TOOL_RESULT_TOTAL_BUDGET_BYTES },
            readApprovalMode: () => "auto",
            updateApprovalMode: async () => undefined,
            router: {
                updateModelSettings: async () => undefined,
            },
        },
    );
    return { seen, channel };
}

function unavailableCompactionOptions(
    trigger?: SessionCompactionOptions["trigger"],
    model = "unavailable",
): SessionCompactionOptions {
    return {
        rungs: [{
            strategy: fullSummaryStrategy,
            models: {
                [FULL_SUMMARY_MODEL_SLOT]: createRoutedCompletionService(
                    {
                        stream() {
                            throw new Error("summarizer unavailable");
                        },
                    },
                    { models: [{ provider: "faux", model }] },
                ),
            },
            diagnostics: {
                strategy: FULL_SUMMARY_STRATEGY_ID,
                provider: "faux",
                model,
            },
        }],
        ...(trigger === undefined ? {} : { trigger }),
    };
}

function toolCall(id: string, round: number): AssistantMessage {
    return {
        role: "assistant",
        content: [
            { type: "text", text: `round ${round}` },
            {
                type: "tool_call",
                id,
                name: "read",
                // Each round pulls tens of thousands of characters back.
                input: { path: `notes-${round}.txt` },
            },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}

function assistantText(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

function firstText(request: ModelRequest | undefined): string {
    const block = request?.messages[0]?.content[0];
    return block !== undefined && block.type === "text" ? block.text : "";
}

/** Reads updates until the turn ends, whatever it ends as. */
async function drain(
    channel: ReturnType<typeof createInProcessChannel>,
): Promise<readonly AgentUpdate[]> {
    return drainUntil(channel, (update) => update.type === "turn_finished");
}

async function drainUntil(
    channel: ReturnType<typeof createInProcessChannel>,
    predicate: (update: AgentUpdate) => boolean,
): Promise<readonly AgentUpdate[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    const updates: AgentUpdate[] = [];
    try {
        for (;;) {
            const update = await channel.client.receive(controller.signal);
            updates.push(update);
            if (predicate(update)) {
                return updates;
            }
        }
    } catch {
        // Aborted by the timeout, which the assertions then report on.
    } finally {
        clearTimeout(timer);
    }
    return updates;
}

function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-loop-e2e-"));
    temporaryDirectories.push(directory);
    return directory;
}
