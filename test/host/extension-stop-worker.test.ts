import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentUpdate } from "../../src/engine/protocol.ts";
import type { ExtensionMessageDelivery } from "../../src/extensions/host-services.ts";
import { FULL_SUMMARY_STRATEGY_ID } from "../../src/engine/compaction-full-summary.ts";
import { AgentRegistry, type AgentRegistryOptions } from "../../src/host/agent-registry.ts";
import { ConsumerRegistry } from "../../src/host/consumers.ts";
import { InboxAdmissionPolicy } from "../../src/host/inbox-admission.ts";
import { InboxDeliveryCoordinator } from "../../src/host/inbox-delivery.ts";
import type { AgentAttachment, ResidentAgent } from "../../src/host/resident-agent.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import { emptyUsage, type AssistantMessage, type ModelAdapter } from "../../src/model/types.ts";
import { Inbox } from "../../src/store/inbox.ts";
import { readSessionSnapshot } from "../../src/store/session-store.ts";

const cleanups: (() => Promise<void>)[] = [];
// Stands in for the included copy of the session supervisor.
const supervisorDirectory = realpathSync(tmpdir());
const supervisor = { extensionId: "vera.activmem", directory: supervisorDirectory };
const fromSupervisor = { directory: supervisorDirectory, atNextStep: false };
const nextStep = { ...fromSupervisor, atNextStep: true };
// Long enough that only a stop ends it inside a test.
const LONG_COMMAND = toolCall("sleep", "bash", { command: "sleep 20" });

afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("@core a stop ends a turn running in a worker, once, and only the supervisor's message restarts it", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("on it"), textResponse("unused")]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    session.send("queued prompt");
    await session.receive("prompt_queue");

    expect(await host.stop("deck", "too slow")).toBe("stopped");
    expect(await session.receive("turn_finished")).toMatchObject({ outcome: "aborted" });
    expect(await host.stop("deck", "again")).toBe("idle");
    expect(await host.stop("nowhere", "caw")).toBe("not_found");
    await quiet();
    expect(host.requests()).toHaveLength(1);
    const entry = host.registry.agents.get("deck")!;
    expect(entry.store.queuedPrompts().map((queued) => queued.content)).toEqual(["queued prompt"]);
    expect(await host.stops("deck")).toEqual(["vera.activmem stopped this turn: too slow"]);
    expect(entry.failure).toBeUndefined();
    expect(entry.agent.closed).toBe(false);
}, 30_000);

test("@core a supervisor message restarts a stopped session in a worker", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("on it"), textResponse("unused")]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    expect(await host.stop("deck", "too slow")).toBe("stopped");
    await session.receive("turn_finished");

    await host.message("example.scout", "deck", "caw", { atNextStep: false });
    await quiet();
    expect(host.requests()).toHaveLength(1);
    await host.message(supervisor.extensionId, "deck", "turn south", fromSupervisor);
    expect(await session.receive("turn_finished")).not.toHaveProperty("outcome");

    expect(host.requests()).toHaveLength(2);
    const sent = host.requests()[1]!;
    expect(sent.indexOf("stopped this turn: too slow")).toBeGreaterThan(-1);
    expect(sent.indexOf("stopped this turn: too slow")).toBeLessThan(sent.indexOf("turn south"));
}, 30_000);

test("@core a user Stop pressed while the worker is being asked to stop is kept", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("on it"), textResponse("unused")]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    const worker = host.registry.agents.get("deck")!.worker!;
    const stopTurn = worker.stopTurn.bind(worker);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    // The worker ends the turn; only its answer is held back.
    worker.stopTurn = async (...request) => {
        const answer = stopTurn(...request);
        await held;
        return answer;
    };

    const stopping = host.stop("deck", "too slow");
    session.abort();
    release();
    expect(await stopping).toBe("stopped");
    await session.receive("turn_finished");

    await host.message(supervisor.extensionId, "deck", "turn south", fromSupervisor);
    await quiet();
    expect(host.requests()).toHaveLength(1);
    session.send("carry on");
    expect(await session.receive("turn_finished")).not.toHaveProperty("outcome");
    expect(host.requests()).toHaveLength(2);
}, 30_000);

test("@core releasing held prompts lets later messages start turns in a worker again", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("released"), textResponse("heard"), textResponse("unused")]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    session.send("queued prompt");
    await session.receive("prompt_queue");
    expect(await host.stop("deck", "too slow")).toBe("stopped");
    await session.receive("turn_finished");

    session.release();
    await session.receive("turn_finished");
    await quiet();
    const before = host.requests().length;
    await host.message("example.scout", "deck", "caw", { atNextStep: false });
    await session.receive("turn_finished");

    expect(host.requests().length).toBeGreaterThan(before);
    expect(host.requests().at(-1)).toContain("<message>caw</message>");
}, 30_000);

test("@core a second stop made while one is in progress does not leave the session held", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("on it"), textResponse("unused")]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    const worker = host.registry.agents.get("deck")!.worker!;
    const stopTurn = worker.stopTurn.bind(worker);
    const releases: (() => void)[] = [];
    // Each answer waits its turn, so the first stop finishes before a second one would.
    worker.stopTurn = async (...request) => {
        const held = new Promise<void>((resolve) => { releases.push(resolve); });
        const answer = stopTurn(...request);
        await held;
        return answer;
    };

    const first = host.stop("deck", "too slow");
    const second = host.stop("deck", "again");
    // The worker is asked once.
    expect(releases).toHaveLength(1);
    releases[0]!();
    expect(await first).toBe("stopped");
    releases[1]?.();
    expect(await second).toBe("idle");
    await session.receive("turn_finished");

    await host.message(supervisor.extensionId, "deck", "turn south", fromSupervisor);
    await session.receive("turn_finished");
    expect(host.requests()).toHaveLength(2);
}, 30_000);

test("a worker stop that went unanswered can be tried again", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("unused")]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    const worker = host.registry.agents.get("deck")!.worker!;
    const stopTurn = worker.stopTurn.bind(worker);
    worker.stopTurn = async () => {
        worker.stopTurn = stopTurn;
        throw new Error("no answer");
    };

    await expect(host.stop("deck", "too slow")).rejects.toThrow("it is unknown whether the turn stopped");
    expect(await host.stop("deck", "too slow")).toBe("stopped");
}, 30_000);

test("a user prompt that arrives while the worker is asked to stop is not undone", async () => {
    const host = await workerHost([textResponse("unused")]);
    const session = await host.open("deck");
    const entry = host.registry.agents.get("deck")!;
    // As a stop whose notice could not be stored leaves it.
    entry.stopping = true;
    let release!: (stopped: boolean) => void;
    entry.worker!.stopTurn = () => new Promise<boolean>((resolve) => { release = resolve; });

    const stopping = host.stop("deck", "too slow");
    session.send("carry on");
    release(false);

    expect(await stopping).toBe("idle");
    expect(entry.stopping).toBe(false);
}, 30_000);

test("a stop made after one whose notice could not be stored leaves the session held", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("unused")]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    const store = host.registry.agents.get("deck")!.store;
    const record = store.recordDelivery.bind(store);
    store.recordDelivery = async (delivery) => {
        if (delivery.id.startsWith("session-stop:")) throw new Error("the disk is full");
        return record(delivery);
    };

    await expect(host.stop("deck", "too slow")).rejects.toThrow("could not record the reason");
    await session.receive("turn_finished");
    expect(await host.stop("deck", "again")).toBe("idle");
    await host.message(supervisor.extensionId, "deck", "turn south", fromSupervisor);
    await quiet();
    expect(host.requests()).toHaveLength(1);
}, 30_000);

test("@core a parent cannot restart a child the supervisor stopped until the user has prompted it", async () => {
    const host = await workerHost(
        [
            toolCall("spawn", "async_subagent", { description: "chart the reef" }),
            textResponse("started"),
            textResponse("noted"),
            textResponse("noted again"),
            textResponse("noted once more"),
        ],
        [LONG_COMMAND, textResponse("charted"), textResponse("charted again"), textResponse("unused")],
    );
    const parent = await host.open("deck");
    parent.send("go");
    await parent.receive("turn_finished");
    const child = [...host.registry.agents.values()].find((entry) => entry.parentId === "deck")!;
    await until(() => host.requests().length >= 3);
    await quiet();
    expect(await host.stop(child.agent.id, "wrong reef")).toBe("stopped");
    await parent.receive("turn_finished");
    const before = host.requests().length;
    const tell = () => host.registry.messageSubagent(host.registry.agents.get("deck")!.store, {
        type: "message_subagent", subagentId: child.agent.id, message: "keep charting",
    });

    expect(await tell()).toMatchObject({ isError: true, output: expect.stringContaining("waits for the user") });
    await quiet();
    expect(host.requests()).toHaveLength(before);
    expect(child.store.queuedPrompts()).toEqual([]);

    const user = client(child.agent);
    user.send("carry on");
    await until(() => host.requests().length > before);
    await quiet();
    expect(await tell()).toMatchObject({ isError: false });
}, 30_000);

// A host model that never answers, so a turn that compacts first stays in compaction until stopped.
const silentSummarizer: ModelAdapter = {
    stream(request) {
        const stream = new ModelEventStream();
        request.signal?.addEventListener("abort", () => stream.push({ type: "error", message: textResponse("") } as never), { once: true });
        return stream;
    },
};

test("@core a stop ends a worker turn that is still compacting before it starts", async () => {
    const host = await workerHost([textResponse("charted"), textResponse("unused")], [], {
        createAdapter: () => silentSummarizer,
        compaction: {
            ladder: [{
                strategy: FULL_SUMMARY_STRATEGY_ID,
                slots: { summarizer: [{ name: "crow", provider: "faux", model: "test" }] },
                routes: {},
            }],
            trigger_tokens: 12_000,
            retained_user_turns: 1,
        },
    });
    const session = await host.open("deck");
    session.send("first job. " + "alpha ".repeat(2_000));
    await session.receive("turn_finished");
    session.send("second job. " + "beta ".repeat(4_000));
    expect(await session.receive("compaction")).toMatchObject({ phase: "started" });

    expect(await host.stop("deck", "too slow")).toBe("stopped");
    expect(await session.receive("turn_finished")).toMatchObject({ outcome: "aborted" });
    await quiet();
    expect(host.requests()).toHaveLength(1);
}, 30_000);

test("@core a stop that reaches the worker after its turn ended leaves the next turn running", async () => {
    const host = await workerHost([
        toolCall("short", "bash", { command: "sleep 1" }),
        textResponse("one"),
        LONG_COMMAND,
        textResponse("unused"),
    ]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    const worker = host.registry.agents.get("deck")!.worker!;
    const stopTurn = worker.stopTurn.bind(worker);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    worker.stopTurn = async (...request) => {
        await held;
        return stopTurn(...request);
    };

    const stopping = host.stop("deck", "too slow");
    await session.receive("turn_finished");
    session.send("next");
    await session.receive("tool_started");
    release();

    expect(await stopping).toBe("idle");
}, 30_000);

test("@core a worker prompt typed while the stop notice is being stored lifts the hold", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("carried on"), textResponse("heard"), textResponse("unused")]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    const store = host.registry.agents.get("deck")!.store;
    const record = store.recordDelivery.bind(store);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    store.recordDelivery = async (delivery) => {
        if (delivery.id.startsWith("session-stop:")) await held;
        return record(delivery);
    };

    const stopping = host.stop("deck", "too slow");
    await session.receive("turn_finished");
    session.send("carry on");
    await session.receive("turn_finished");
    release();
    expect(await stopping).toBe("stopped");

    await host.message("example.scout", "deck", "caw", { atNextStep: false });
    await session.receive("turn_finished");
    expect(host.requests().at(-1)).toContain("<message>caw</message>");
}, 30_000);

test("@core in a worker a program's prompt read after the stop is held", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("turned"), textResponse("programmed"), textResponse("unused")]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    const entry = host.registry.agents.get("deck")!;
    const worker = entry.worker!;
    const stopTurn = worker.stopTurn.bind(worker);
    // Accepted before the stop, and sent to the worker behind the stop request.
    const send = worker.send.bind(worker);
    let prompt: Parameters<typeof send>[0] | undefined;
    let reached!: () => void;
    const onItsWay = new Promise<void>((resolve) => { reached = resolve; });
    worker.send = (command) => {
        if (command.type !== "prompt") return send(command);
        prompt = command;
        reached();
    };
    worker.stopTurn = async (...request) => {
        const answer = stopTurn(...request);
        send(prompt!);
        return answer;
    };

    entry.agent.sendPrompt("from a program");
    await onItsWay;
    expect(await host.stop("deck", "too slow")).toBe("stopped");
    await session.receive("turn_finished");
    await quiet();
    expect(host.requests()).toHaveLength(1);
    expect(entry.store.queuedPrompts().map((queued) => queued.content)).toEqual(["from a program"]);

    await host.message(supervisor.extensionId, "deck", "turn south", fromSupervisor);
    await session.receive("turn_finished");
    await session.receive("turn_finished");
    expect(host.requests()[1]).toContain("turn south");
    expect(host.requests()[2]).toContain("from a program");
}, 30_000);

async function stopWorkerWithQueuedPrompts(script: Parameters<typeof workerHost>[0]) {
    const host = await workerHost(script);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    session.send("first queued");
    session.send("second queued");
    await session.receive("prompt_queue");
    await session.receive("prompt_queue");
    expect(await host.stop("deck", "too slow")).toBe("stopped");
    await session.receive("turn_finished");
    return { host, session };
}

test("@core in a worker the supervisor's message runs first and the held prompts follow in order", async () => {
    const { host, session } = await stopWorkerWithQueuedPrompts(
        [LONG_COMMAND, textResponse("turned"), textResponse("one"), textResponse("two"), textResponse("unused")],
    );
    await quiet();
    expect(host.requests()).toHaveLength(1);

    await host.message(supervisor.extensionId, "deck", "turn south", fromSupervisor);
    await session.receive("turn_finished");
    await session.receive("turn_finished");
    await session.receive("turn_finished");
    await quiet();

    const requests = host.requests();
    expect(requests).toHaveLength(4);
    expect(requests[1]).toContain("turn south");
    expect(requests[1]).not.toContain("queued");
    expect(requests[2]).toContain("first queued");
    expect(requests[2]).not.toContain("second queued");
    expect(requests[3]!.split("second queued")).toHaveLength(2);
    expect(requests[3]!.indexOf("first queued")).toBeLessThan(requests[3]!.indexOf("second queued"));
}, 30_000);

test("@core in a worker a user Stop after the supervisor's stop keeps the prompts held", async () => {
    const { host, session } = await stopWorkerWithQueuedPrompts([LONG_COMMAND, textResponse("unused")]);
    session.abort();
    await quiet();

    await host.message(supervisor.extensionId, "deck", "turn south", fromSupervisor);
    await quiet();

    expect(host.requests()).toHaveLength(1);
}, 30_000);

for (const atNextStep of [false, true]) {
    test(`@core in a worker a supervisor message waits for the next prompt after a user Stop, next step ${atNextStep}`, async () => {
        const host = await workerHost([textResponse("one"), textResponse("two"), textResponse("unused")]);
        const session = await host.open("deck");
        session.send("read the chart");
        await session.receive("turn_finished");
        session.abort();
        expect(await host.stop("deck", "hold everything")).toBe("idle");

        await host.message(supervisor.extensionId, "deck", "turn south", atNextStep ? nextStep : fromSupervisor);
        await quiet();
        expect(host.requests()).toHaveLength(1);

        session.send("carry on");
        await session.receive("turn_finished");
        expect(host.requests()).toHaveLength(2);
        expect(host.requests()[1]!.split("turn south")).toHaveLength(2);
    }, 30_000);
}

test("@core a child the user stopped reads a supervisor message at the user's next prompt to it", async () => {
    const host = await workerHost(
        [
            toolCall("spawn", "async_subagent", { description: "chart the reef" }),
            textResponse("started"),
            textResponse("noted"),
            textResponse("noted again"),
        ],
        [textResponse("charted"), textResponse("charted again"), textResponse("unused")],
    );
    const parent = await host.open("deck");
    parent.send("go");
    await parent.receive("turn_finished");
    const child = [...host.registry.agents.values()].find((entry) => entry.parentId === "deck")!;
    await until(() => host.requests().length >= 3);
    await quiet();
    const user = client(child.agent);
    user.abort();
    const before = host.requests().length;
    await host.message(supervisor.extensionId, child.agent.id, "turn south", fromSupervisor);
    await quiet();
    expect(host.requests()).toHaveLength(before);

    user.send("carry on");
    await until(() => host.requests().length > before);

    expect(host.requests()[before]).toContain("turn south");
}, 30_000);

test("@core in a worker a stop made in the same tick as the user's Stop does not let a message restart", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("unused")]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    session.abort();
    await host.stop("deck", "too slow");
    await session.receive("turn_finished");

    await host.message(supervisor.extensionId, "deck", "turn south", fromSupervisor);
    await quiet();

    expect(host.requests()).toHaveLength(1);
}, 30_000);

test("@core a next-step message reaches the turn running in a worker", async () => {
    const host = await workerHost([
        toolCall("sleep", "bash", { command: "sleep 1" }),
        textResponse("heard"),
        textResponse("unused"),
    ]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");

    await host.message(supervisor.extensionId, "deck", "check the tide", nextStep);
    await session.receive("turn_finished");
    await quiet();

    expect(host.requests()).toHaveLength(2);
    expect(host.requests()[1]).toContain("<message>check the tide</message>");
}, 30_000);

test("an idle session in a worker is idle, and an impostor is refused", async () => {
    const host = await workerHost([textResponse("done")]);
    const session = await host.open("deck");
    expect(await host.stop("deck", "early")).toBe("idle");
    session.send("hello");
    await session.receive("turn_finished");

    expect(await host.stop("deck", "late")).toBe("idle");
    await expect(host.registry.stopSessionForExtension(
        { extensionId: "example.scout", directory: supervisorDirectory }, "deck", "caw",
    )).rejects.toThrow("may not");
    expect(await host.stops("deck")).toEqual([]);
}, 30_000);

test.skipIf(process.platform === "win32")("@core a worker that does not answer leaves the stop unknown", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("unused")]);
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    const pid = host.workerPid("deck");

    process.kill(pid, "SIGSTOP");
    try {
        await expect(host.stop("deck", "too slow")).rejects.toThrow("it is unknown whether the turn stopped");
    } finally {
        process.kill(pid, "SIGCONT");
    }
    expect(await host.stops("deck")).toEqual([]);
}, 30_000);

test("@core the parent of a stopped async subagent is told and does not wait", async () => {
    const host = await workerHost(
        [
            toolCall("spawn", "async_subagent", { description: "chart the reef" }),
            textResponse("started"),
            textResponse("noted"),
            textResponse("unused"),
        ],
        [LONG_COMMAND, textResponse("charted"), textResponse("unused")],
    );
    const parent = await host.open("deck");
    parent.send("go");
    await parent.receive("turn_finished");
    const child = [...host.registry.agents.values()].find((entry) => entry.parentId === "deck")!;
    await until(() => child.backgroundCommands !== undefined || host.requests().length >= 3);

    expect(await host.stop(child.agent.id, "wrong reef")).toBe("stopped");
    await parent.receive("turn_finished");

    expect(host.requests().at(-1)).toContain("Async subagent was interrupted; its session remains available.");
    expect(child.pendingAsyncTurns).toBe(0);
    expect(child.failure).toBeUndefined();
    expect(child.agent.closed).toBe(false);
    expect(await host.stops(child.agent.id)).toEqual(["vera.activmem stopped this turn: wrong reef"]);
}, 30_000);

test("a next-step message reaches the turn running in an async subagent", async () => {
    const host = await workerHost(
        [
            toolCall("spawn", "async_subagent", { description: "chart the reef" }),
            textResponse("started"),
            textResponse("noted"),
            textResponse("unused"),
        ],
        [toolCall("sleep", "bash", { command: "sleep 2" }), textResponse("charted"), textResponse("unused")],
    );
    const parent = await host.open("deck");
    parent.send("go");
    await until(() => host.requests().length >= 3);
    const child = [...host.registry.agents.values()].find((entry) => entry.parentId === "deck")!;

    await host.message(supervisor.extensionId, child.agent.id, "check the tide", nextStep);
    await until(() => host.requests().some((request) => request.includes("<message>check the tide</message>")));
    await until(() => child.pendingAsyncTurns === 0);
}, 30_000);

test("@core a supervisor message restarts a stopped async subagent", async () => {
    const host = await workerHost(
        [
            toolCall("spawn", "async_subagent", { description: "chart the reef" }),
            textResponse("started"),
            textResponse("noted"),
            textResponse("unused"),
        ],
        [LONG_COMMAND, textResponse("charted"), textResponse("unused")],
    );
    const parent = await host.open("deck");
    parent.send("go");
    await parent.receive("turn_finished");
    const child = [...host.registry.agents.values()].find((entry) => entry.parentId === "deck")!;
    await until(() => host.requests().length >= 3);
    await quiet();
    expect(await host.stop(child.agent.id, "wrong reef")).toBe("stopped");
    await parent.receive("turn_finished");
    const before = host.requests().length;

    await host.message(supervisor.extensionId, child.agent.id, "try the south reef", fromSupervisor);
    await until(() => host.requests().length > before);
    await quiet();

    const sent = host.requests().at(-1)!;
    expect(sent.indexOf("stopped this turn: wrong reef")).toBeGreaterThan(-1);
    expect(sent.indexOf("stopped this turn: wrong reef")).toBeLessThan(sent.indexOf("try the south reef"));
}, 30_000);

test("@core stopping a session ends the blocking subagent running inside its worker", async () => {
    const host = await workerHost([
        toolCall("spawn", "subagent", { description: "chart the reef" }),
        LONG_COMMAND,
        textResponse("unused"),
        textResponse("unused"),
    ]);
    const session = await host.open("deck");
    session.send("go");
    await until(() => host.requests().length >= 2);
    await quiet();
    const started = Date.now();

    expect(await host.stop("deck", "too slow")).toBe("stopped");
    expect(await session.receive("turn_finished")).toMatchObject({ outcome: "aborted" });

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(host.requests()).toHaveLength(2);
}, 30_000);

test("@core a worker's stop notice stays on screen until a turn reads it, across reattach and restart", async () => {
    const host = await workerHost([LONG_COMMAND, textResponse("unused")]);
    const notice = "vera.activmem stopped this turn: too slow";
    const session = await host.open("deck");
    session.send("wait");
    await session.receive("tool_started");
    expect(await host.stop("deck", "too slow")).toBe("stopped");
    await session.receive("turn_finished");
    await quiet();
    expect(session.rows()).toEqual([notice]);

    session.detach();
    const returned = client(host.registry.agents.get("deck")!.agent);
    await quiet();
    expect(returned.rows()).toEqual([notice]);
    await host.registry.close();

    const restarted = await workerHost([textResponse("done")], [], {}, host.root);
    const resumed = await restarted.resume("deck");
    await quiet();
    expect(resumed.rows()).toEqual([notice]);

    resumed.send("carry on");
    await resumed.receive("turn_finished");
    await quiet();
    expect(resumed.rows()).toEqual([notice]);
    const later = client(restarted.registry.agents.get("deck")!.agent);
    await quiet();
    expect(later.rows()).toEqual([notice]);
}, 30_000);

/** Every session runs in a real worker process; a subagent reads `childScript`. */
async function workerHost(
    script: readonly AssistantMessage[],
    childScript: readonly AssistantMessage[] = [],
    hostOptions: Partial<AgentRegistryOptions> = {},
    resumedRoot?: string,
) {
    const root = resumedRoot ?? await mkdtemp(join(tmpdir(), "vera-worker-stop-"));
    const inbox = Inbox.open(join(root, "inbox.db"));
    const coordinator = new InboxDeliveryCoordinator(new ConsumerRegistry(inbox, "node-a"), {
        admission: new InboxAdmissionPolicy({ user: [], userConfigPath: join(root, "user-config.json") }),
    });
    const messageLog = join(root, "messages.log");
    const pidPath = (sessionId: string) => join(root, `${sessionId}.pid`);
    const registry = new AgentRegistry({
        createAdapter: () => { throw new Error("every session runs in a worker"); },
        workerAdapterSpec: ({ sessionId }) => ({
            module: join(import.meta.dir, "fixtures/worker-scripted-adapter.ts"),
            options: {
                script: sessionId === "deck" ? script : childScript,
                messageLogPath: messageLog,
                pidPath: pidPath(sessionId),
            },
        }),
        model: "faux/test",
        approvalMode: "auto",
        inboxDelivery: coordinator,
        includedExtensions: () => [{ id: supervisor.extensionId, path: supervisorDirectory, core: false }],
        ...hostOptions,
    });
    cleanups.push(async () => {
        await registry.close();
        inbox.close();
        await rm(root, { recursive: true, force: true });
    });
    return {
        root,
        registry,
        resume: async (id: string) => client(await registry.resume({ sessionPath: join(root, `${id}.jsonl`) })),
        requests: (): string[] => existsSync(messageLog) ? readFileSync(messageLog, "utf8").trim().split("\n") : [],
        workerPid: (sessionId: string): number => Number(readFileSync(pidPath(sessionId), "utf8")),
        stop: (sessionId: string, reason: string) => registry.stopSessionForExtension(supervisor, sessionId, reason),
        message: async (extensionId: string, sessionId: string, text: string, delivery: ExtensionMessageDelivery): Promise<void> => {
            expect(await registry.sendExtensionMessage(extensionId, sessionId, text, delivery)).toBe("queued");
        },
        // Stop notices the session has recorded, read by a turn or not.
        stops: async (sessionId: string): Promise<string[]> => {
            const store = registry.agents.get(sessionId)!.store;
            const delivered = (await readSessionSnapshot(store.path)).deliveredMessages;
            const all = new Map(
                [...delivered.values(), ...store.pendingDeliveries()].map((item) => [item.id, item]),
            );
            return [...all.values()]
                .filter((delivery) => delivery.id.startsWith("session-stop:"))
                .map((delivery) => delivery.content);
        },
        open: async (id: string) => {
            const agent = await registry.create({ id, workspace: root, sessionPath: join(root, `${id}.jsonl`) });
            return client(agent);
        },
    };
}

function client(agent: ResidentAgent) {
    const attachment: AgentAttachment = agent.attach();
    const seen: AgentUpdate[] = [];
    let read = 0;
    void (async () => {
        try {
            while (true) seen.push(await attachment.receive());
        } catch {
            // The attachment closes with the registry.
        }
    })();
    return {
        detach: (): void => attachment.detach(),
        // The delivery rows a client shows: a history replaces them, a live notice adds one.
        rows: (): string[] => seen.reduce<string[]>((rows, update) => {
            if (update.type === "task_notification") return [...rows, update.content];
            if (update.type !== "history") return rows;
            return update.entries.flatMap((entry) => entry.kind === "delivery" ? [entry.content] : []);
        }, []),
        send: (content: string): void => attachment.send({ type: "prompt", content }),
        abort: (): void => attachment.send({ type: "abort" }),
        release: (): void => attachment.send({ type: "release_queued_prompts", mode: "all" }),
        receive: async <T extends AgentUpdate["type"]>(type: T) => {
            const found = (): number => seen.findIndex((update, index) => index >= read && update.type === type);
            await until(() => found() >= 0);
            const at = found();
            read = at + 1;
            return seen[at] as Extract<AgentUpdate, { readonly type: T }>;
        },
    };
}

async function until(ready: () => boolean): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!ready()) {
        if (Date.now() > deadline) throw new Error("timed out");
        await Bun.sleep(20);
    }
}

async function quiet(): Promise<void> {
    await Bun.sleep(500);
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
