import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import type { AgentUpdate } from "../../src/engine/protocol.ts";
import {
    DROP_OLDEST_STRATEGY_ID,
    dropOldestStrategy,
} from "../../src/engine/compaction-drop-oldest.ts";
import { FULL_SUMMARY_STRATEGY_ID, fullSummaryStrategy } from
    "../../src/engine/compaction-full-summary.ts";
import {
    CompletionUnavailableError,
    type CompleteText,
} from "../../src/engine/completion-service.ts";
import type { SessionCompactionOptions } from "../../src/engine/run-turn.ts";
import { createWorkerBoundaryServer } from "../../src/host/worker/boundary-server.ts";
import { startWorker, type WorkerHandle } from "../../src/host/worker/handle.ts";
import { createJsonPipe } from "../../src/host/worker/pipe.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";

/**
 * Compaction's model call is host-side (`compaction.complete`). This is the
 * claim that `/compact` and the automatic trigger actually fire when the loop
 * runs in a worker, which is the default.
 */

const ADAPTER = fileURLToPath(
    new URL("./fixtures/worker-scripted-adapter.ts", import.meta.url),
);

const directories: string[] = [];
const liveHome = mkdtempSync(join(tmpdir(), "vera-worker-compaction-"));
const previousVeraHome = process.env.VERA_HOME;

beforeAll(() => {
    process.env.VERA_HOME = join(liveHome, ".vera");
});

afterAll(() => {
    if (previousVeraHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
    else process.env.VERA_HOME = previousVeraHome;
    rmSync(liveHome, { recursive: true, force: true });
    for (const directory of directories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function workspace(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-worker-compaction-"));
    directories.push(directory);
    return directory;
}

function text(body: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text: body }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

const SUMMARY =
    "# Task\nFinish the two jobs.\n\n# State\nBoth rounds completed.\n\n"
    + "# Decisions\nnot stated\n\n# Constraints\nnot stated\n\n# Open\n"
    + "not stated";

function summarizer(model = "summarizer-test"): CompleteText {
    return async () => ({
        text: SUMMARY,
        model,
        provider: "faux",
    });
}

function compaction(model = "summarizer-test"): SessionCompactionOptions {
    return {
        rungs: [{
            strategy: fullSummaryStrategy,
            models: { summarizer: summarizer(model) },
            diagnostics: {
                strategy: FULL_SUMMARY_STRATEGY_ID,
                provider: "faux",
                model,
            },
        }],
    };
}

interface StartedWorker {
    readonly handle: WorkerHandle;
    readonly store: SessionStore;
    readonly updates: AgentUpdate[];
}

async function startAgent(
    id: string,
    bound: SessionCompactionOptions = compaction(),
    services?: { readonly compaction?: SessionCompactionOptions },
): Promise<StartedWorker> {
    const directory = workspace();
    const path = join(directory, "session.jsonl");
    let push: ((line: number, record: Record<string, unknown>) => void)
        | undefined;
    const store = await SessionStore.create(path, {
        sessionId: id,
        cwd: directory,
        onRecordAppended: (line, record) => push?.(line, record),
    });
    const updates: AgentUpdate[] = [];
    const handle = await startWorker({
        store,
        session: {
            path,
            header: JSON.parse(
                readFileSync(path, "utf8").split("\n")[0] as string,
            ) as Record<string, unknown>,
            lineCount: 1,
        },
        model: "test",
        adapter: {
            module: ADAPTER,
            options: { script: [text("first done"), text("second done")] },
        },
        data: { approvalMode: "full_access" },
        services: services ?? { compaction: bound },
        onUpdate: (update) => void updates.push(update),
    });
    push = handle.server.pushRecord;
    return { handle, store, updates };
}

async function waitFor(
    predicate: () => boolean,
    timeoutMs = 20_000,
): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
        if (Date.now() > deadline) {
            throw new Error("Timed out waiting for the worker");
        }
        await Bun.sleep(25);
    }
}

test("a worker /compact request summarizes through the host", async () => {
    const agent = await startAgent("compact-me");
    try {
        agent.handle.send({
            type: "prompt",
            content: "first job: set up the workspace. " + "alpha ".repeat(800),
        });
        await waitFor(() =>
            agent.store.activeEntries().some((entry) =>
                entry.message.role === "assistant"
            )
        );
        agent.handle.send({
            type: "prompt",
            content: "second job: finish the remaining work. "
                + "beta ".repeat(800),
        });
        await waitFor(() =>
            agent.store.activeEntries().filter((entry) =>
                entry.message.role === "assistant"
            ).length >= 2
        );

        agent.handle.send({ type: "compact", requestId: "ask-1" });
        await waitFor(() =>
            agent.updates.some((update) =>
                update.type === "compaction" && update.phase === "finished"
            )
        );

        const finished = agent.updates.find((update) =>
            update.type === "compaction" && update.phase === "finished"
        );
        expect(finished).toMatchObject({
            type: "compaction",
            phase: "finished",
            outcome: "compacted",
            strategy: FULL_SUMMARY_STRATEGY_ID,
        });
        const started = agent.updates.find((update) =>
            update.type === "compaction" && update.phase === "started"
        );
        expect(started).toMatchObject({ trigger: "manual" });
        expect(started?.type === "compaction" && (started.tokens ?? 0) > 0)
            .toBe(true);
        expect(agent.store.latestCompaction()).toBeDefined();
    } finally {
        agent.handle.kill();
        await agent.handle.outcome;
    }
}, 30_000);

test("a worker compact uses the host's current assignment", async () => {
    let model = "old-summarizer";
    const agent = await startAgent("live-assignment", compaction(model), {
        get compaction() {
            return compaction(model);
        },
    });
    try {
        agent.handle.send({
            type: "prompt",
            content: "first job: set up the workspace. " + "alpha ".repeat(800),
        });
        await waitFor(() =>
            agent.store.activeEntries().some((entry) =>
                entry.message.role === "assistant"
            )
        );
        agent.handle.send({
            type: "prompt",
            content: "second job: finish the remaining work. "
                + "beta ".repeat(800),
        });
        await waitFor(() =>
            agent.store.activeEntries().filter((entry) =>
                entry.message.role === "assistant"
            ).length >= 2
        );

        agent.handle.send({ type: "compact", requestId: "ask-old" });
        await waitFor(() =>
            agent.updates.some((update) =>
                update.type === "compaction" && update.phase === "finished"
            )
        );
        const firstStarted = agent.updates.find((update) =>
            update.type === "compaction" && update.phase === "started"
        );
        expect(firstStarted).toMatchObject({ model: "old-summarizer" });

        agent.updates.length = 0;
        model = "new-summarizer";
        agent.handle.pushState({
            policy: {},
            compaction: {
                strategy: FULL_SUMMARY_STRATEGY_ID,
                provider: "faux",
                model,
            },
        });
        await Bun.sleep(25);
        agent.handle.send({ type: "compact", requestId: "ask-new" });
        await waitFor(() =>
            agent.updates.some((update) =>
                update.type === "compaction" && update.phase === "finished"
            )
        );
        expect(agent.updates.find((update) =>
            update.type === "compaction" && update.phase === "started"
        )).toMatchObject({ model: "new-summarizer" });
        expect(agent.updates.find((update) =>
            update.type === "compaction" && update.phase === "finished"
        )).toMatchObject({
            outcome: "compacted",
            model: "new-summarizer",
        });
    } finally {
        agent.handle.kill();
        await agent.handle.outcome;
    }
}, 30_000);

test("a worker cannot start with a strategy it does not have", async () => {
    const agent = await startAgent("unknown-strategy", {
        rungs: [{
            strategy: {
                id: "ext/custom",
                models: ["summarizer"],
                compact: async () => {
                    throw new Error("the host strategy must not run in the worker");
                },
            },
            models: { summarizer: summarizer() },
        }],
    });
    try {
        expect(await agent.handle.outcome).toMatchObject({
            kind: "failed",
            error: "Worker cannot reconstruct compaction strategy ext/custom.",
        });
    } finally {
        agent.handle.kill();
        await agent.handle.outcome;
    }
}, 15_000);

function unavailableSummarizer(): CompleteText {
    return async () => {
        throw new CompletionUnavailableError("The summarizer is offline.");
    };
}

async function sendTwoJobs(agent: StartedWorker): Promise<void> {
    agent.handle.send({
        type: "prompt",
        content: "first job: set up the workspace. " + "alpha ".repeat(800),
    });
    await waitFor(() =>
        agent.store.activeEntries().some((entry) =>
            entry.message.role === "assistant"
        )
    );
    agent.handle.send({
        type: "prompt",
        content: "second job: finish the remaining work. "
            + "beta ".repeat(100),
    });
    await waitFor(() =>
        agent.store.activeEntries().filter((entry) =>
            entry.message.role === "assistant"
        ).length >= 2
    );
}

test("a worker session whose summary rung fails lands drop-oldest in the same pass", async () => {
    const agent = await startAgent("ladder-falls-through", {
        rungs: [
            {
                strategy: fullSummaryStrategy,
                models: { summarizer: unavailableSummarizer() },
                diagnostics: {
                    strategy: FULL_SUMMARY_STRATEGY_ID,
                    provider: "faux",
                    model: "summarizer-test",
                },
            },
            { strategy: dropOldestStrategy, models: {} },
        ],
        // Must sit above the instructions and tool definitions, or no drop can reach it.
        targetTokens: 4_000,
    });
    try {
        await sendTwoJobs(agent);
        agent.handle.send({ type: "compact", requestId: "ask-ladder" });
        await waitFor(() =>
            agent.updates.some((update) =>
                update.type === "compaction" && update.phase === "finished"
                    && update.outcome === "compacted"
            )
        );
        const finished = agent.updates.flatMap((update) =>
            update.type === "compaction" && update.phase === "finished"
                ? [update]
                : []
        );
        expect(finished.map((update) => [update.strategy, update.outcome]))
            .toEqual([
                [FULL_SUMMARY_STRATEGY_ID, "unavailable"],
                [DROP_OLDEST_STRATEGY_ID, "compacted"],
            ]);
    } finally {
        agent.handle.kill();
        await agent.handle.outcome;
    }
}, 30_000);

test("the host answers each rung's model call with that rung's models", async () => {
    const agent = await startAgent("rung-models", {
        rungs: [
            {
                strategy: fullSummaryStrategy,
                models: { summarizer: unavailableSummarizer() },
            },
            {
                strategy: fullSummaryStrategy,
                models: { summarizer: summarizer("second-rung-model") },
            },
        ],
    });
    try {
        await sendTwoJobs(agent);
        agent.handle.send({ type: "compact", requestId: "ask-second" });
        await waitFor(() =>
            agent.updates.some((update) =>
                update.type === "compaction" && update.phase === "finished"
                    && update.outcome === "compacted"
            )
        );
        const finished = agent.updates.flatMap((update) =>
            update.type === "compaction" && update.phase === "finished"
                ? [update]
                : []
        );
        expect(finished.map((update) => update.outcome)).toEqual([
            "unavailable",
            "compacted",
        ]);
        expect(finished[1]).toMatchObject({
            strategy: FULL_SUMMARY_STRATEGY_ID,
            model: "second-rung-model",
        });
    } finally {
        agent.handle.kill();
        await agent.handle.outcome;
    }
}, 30_000);

test("a compaction request for a rung past the ladder names that rung", async () => {
    const directory = workspace();
    const store = await SessionStore.create(join(directory, "session.jsonl"), {
        sessionId: "rung-reply",
        cwd: directory,
    });
    const pipe = createJsonPipe({
        input: new PassThrough(),
        output: new PassThrough(),
    });
    const server = createWorkerBoundaryServer({
        pipe,
        store,
        services: {
            compaction: {
                rungs: [{
                    strategy: fullSummaryStrategy,
                    models: { summarizer: summarizer() },
                }],
            },
        },
    });
    try {
        expect(await server.handleRequest({
            method: "compaction.complete",
            callId: "past-ladder",
            role: "summarizer",
            prompt: "summarize",
            rung: 1,
        })).toEqual({
            unavailable: {
                reason: "Compaction rung 1 is not bound for this session.",
                roomRelated: false,
            },
        });
        expect(await server.handleRequest({
            method: "compaction.complete",
            callId: "missing-slot",
            role: "other",
            prompt: "summarize",
            rung: 0,
        })).toEqual({
            unavailable: {
                reason: "No model is bound to the other slot.",
                roomRelated: false,
            },
        });
    } finally {
        pipe.close();
    }
});

test("a worker names the rung whose strategy it does not have", async () => {
    const agent = await startAgent("unknown-later-rung", {
        rungs: [
            {
                strategy: fullSummaryStrategy,
                models: { summarizer: summarizer() },
            },
            {
                strategy: {
                    id: "ext/custom",
                    models: ["summarizer"],
                    compact: async () => {
                        throw new Error(
                            "the host strategy must not run in the worker",
                        );
                    },
                },
                models: { summarizer: summarizer() },
            },
        ],
    });
    try {
        expect(await agent.handle.outcome).toMatchObject({
            kind: "failed",
            error: "Worker cannot reconstruct compaction strategy ext/custom.",
        });
    } finally {
        agent.handle.kill();
        await agent.handle.outcome;
    }
}, 15_000);

test("a worker summary failure marked preserveHistory does not fall through to drop-oldest", async () => {
    const agent = await startAgent("preserve-history", {
        rungs: [
            {
                strategy: fullSummaryStrategy,
                models: {
                    summarizer: async () => {
                        throw new CompletionUnavailableError(
                            "deepseek-flash timed out: no output for 120s",
                            false,
                            true,
                        );
                    },
                },
                diagnostics: {
                    strategy: FULL_SUMMARY_STRATEGY_ID,
                    provider: "deepseek",
                    model: "deepseek-flash",
                },
            },
            { strategy: dropOldestStrategy, models: {} },
        ],
        targetTokens: 4_000,
    });
    try {
        await sendTwoJobs(agent);
        agent.handle.send({ type: "compact", requestId: "ask-preserve" });
        await waitFor(() =>
            agent.updates.some((update) =>
                update.type === "compaction"
                && update.phase === "finished"
                && update.outcome === "unavailable"
            )
        );
        const finished = agent.updates.flatMap((update) =>
            update.type === "compaction" && update.phase === "finished"
                ? [update]
                : []
        );
        expect(finished.map((update) => [update.strategy, update.outcome]))
            .toEqual([[FULL_SUMMARY_STRATEGY_ID, "unavailable"]]);
        expect(agent.store.latestCompaction()).toBeUndefined();
    } finally {
        agent.handle.kill();
        await agent.handle.outcome;
    }
}, 30_000);
