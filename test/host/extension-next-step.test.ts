import { afterEach, expect, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentUpdate } from "../../src/engine/protocol.ts";
import { AgentRegistry, type AgentRegistryOptions } from "../../src/host/agent-registry.ts";
import { ConsumerRegistry } from "../../src/host/consumers.ts";
import { EXTENSION_MESSAGE_KIND, extensionMessagePayload } from "../../src/host/extension-messages.ts";
import { InboxAdmissionPolicy } from "../../src/host/inbox-admission.ts";
import { InboxDeliveryCoordinator } from "../../src/host/inbox-delivery.ts";
import type { AgentAttachment, ResidentAgent } from "../../src/host/resident-agent.ts";
import { ProviderFailureError } from "../../src/model/provider-failure.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import { emptyUsage, type AssistantMessage, type ModelAdapter, type ModelRequest } from "../../src/model/types.ts";
import { Inbox } from "../../src/store/inbox.ts";
import { readSessionSnapshot } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const cleanups: (() => Promise<void>)[] = [];
// Stands in for the included copy of the session supervisor.
const supervisorDirectory = realpathSync(tmpdir());
const supervisor = { extensionId: "vera.activmem", directory: supervisorDirectory };
const supervisorMessage = { directory: supervisorDirectory, atNextStep: true };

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
        { sourceKind: "extension", sourceAgentId: "vera.activmem", content: "steer: check the tide" },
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

test("@core the supervisor reaches a running turn with nothing attached", async () => {
    const session = await openSession([readCall("read-1"), textResponse("heard"), textResponse("unused")]);
    session.onRequest(0, async () => {
        session.attachment.detach();
        await session.sendUnrecorded("anyone there");
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.requestCount(2);
    await session.expectQuiet();

    expect(session.requests.map((request) => copiesOf(request, "anyone there"))).toEqual([0, 1]);
    expect(await session.deliveries()).toHaveLength(1);
});

test("@core a next-step message does not wake an idle session nobody is attached to", async () => {
    const session = await openSession([textResponse("awake"), textResponse("unused")]);
    session.attachment.detach();

    await session.sendUnrecorded("wake up");
    await session.expectQuiet();
    expect(session.requests).toHaveLength(0);

    session.agent.attach();
    await session.requestCount(1);
    await session.expectQuiet();
    expect(session.requests.map((request) => copiesOf(request, "wake up"))).toEqual([1]);
});

test("an unattended turn that ends before reading the message starts no other turn", async () => {
    const session = await openSession([textResponse("done"), textResponse("after"), textResponse("unused")]);
    session.onRequest(0, async () => {
        session.attachment.detach();
        await session.sendUnrecorded("too late");
    });

    session.attachment.send({ type: "prompt", content: "hello" });
    await session.requestCount(1);
    await session.expectQuiet();
    expect(session.requests).toHaveLength(1);

    session.agent.attach();
    await session.requestCount(2);
    await session.expectQuiet();
    expect(session.requests.map((request) => copiesOf(request, "too late"))).toEqual([0, 1]);
    expect(await session.deliveries()).toHaveLength(1);
});

test("a restart does not wake a session for an unread next-step message", async () => {
    const session = await openSession([textResponse("done")]);
    session.onRequest(0, async () => {
        session.attachment.detach();
        await session.sendUnrecorded("for later");
    });
    session.attachment.send({ type: "prompt", content: "hello" });
    await session.requestCount(1);
    await session.expectQuiet();
    await session.close();

    const resumed = await openSession(
        [textResponse("read it"), textResponse("unused")],
        { root: session.root, unattended: true },
    );
    await resumed.expectQuiet();
    expect(resumed.requests).toHaveLength(0);
    resumed.agent.attach();
    await resumed.requestCount(1);
    await resumed.expectQuiet();
    expect(resumed.requests.map((request) => copiesOf(request, "for later"))).toEqual([1]);
});

test("@core only the included supervisor may ask for the next step or stop a turn", async () => {
    const session = await openSession([textResponse("unused")]);
    const impostors = [
        { extensionId: "example.scout", directory: supervisorDirectory },
        { extensionId: "vera.activmem", directory: session.root },
    ];

    for (const impostor of impostors) {
        const delivery = { directory: impostor.directory, atNextStep: true };
        await expect(session.registry.sendExtensionMessage(impostor.extensionId, "deck", "caw", delivery))
            .rejects.toThrow("may not");
        await expect(session.registry.stopSessionForExtension(impostor, "deck", "caw"))
            .rejects.toThrow("may not");
    }
    expect(session.requests).toHaveLength(0);
});

test("@core a stop ends the running turn, records why, and nothing resumes the session", async () => {
    const session = await openSession([readCall("read-1"), textResponse("carried on"), textResponse("unused")]);
    const outcomes: string[] = [];
    session.onRequest(0, async () => {
        session.attachment.detach();
        await session.sendUnrecorded("queued before the stop");
        outcomes.push(await session.stop("the reef is ahead"));
        outcomes.push(await session.stop("again"));
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.requestCount(1);
    await session.expectQuiet();

    expect(outcomes).toEqual(["stopped", "idle"]);
    expect(await session.stop("nothing runs now")).toBe("idle");
    expect(await session.registry.stopSessionForExtension(supervisor, "nowhere", "caw")).toBe("not_found");
    const returned = session.agent.attach();
    await session.expectQuiet();
    expect(session.requests).toHaveLength(1);
    returned.send({ type: "prompt", content: "carry on" });
    await session.requestCount(2);
    expect(copiesOf(session.requests[1]!, "stopped this turn: the reef is ahead")).toBe(1);
});

for (const deliver of ["next_step", "plain"] as const) {
    for (const client of ["attached", "detached"] as const) {
        test(`@core the supervisor's ${deliver} message restarts the session it stopped, ${client}`, async () => {
            const session = await openSession([textResponse("on it"), textResponse("unused")]);
            session.onRequest(0, async () => {
                if (client === "detached") session.attachment.detach();
                await session.sendUnrecorded("queued before the stop");
                expect(await session.stop("the reef is ahead")).toBe("stopped");
            });
            session.attachment.send({ type: "prompt", content: "read the chart" });
            await session.requestCount(1);
            await session.expectQuiet();
            expect(session.requests).toHaveLength(1);

            await session.sendAsSupervisor("turn south", deliver === "next_step");
            await session.requestCount(2);
            await session.expectQuiet();

            expect(session.requests).toHaveLength(2);
            const sent = session.requests[1]!.messages.map(textOf).join("\n");
            expect(sent.indexOf("stopped this turn: the reef is ahead")).toBeGreaterThan(-1);
            expect(sent.indexOf("stopped this turn: the reef is ahead")).toBeLessThan(sent.indexOf("turn south"));
        });
    }
}

test("@core a stop notice stays on screen until a turn reads it, and shows once after", async () => {
    const session = await openSession([textResponse("on it"), textResponse("done")]);
    const notice = "vera.activmem stopped this turn: the reef is ahead";
    session.onRequest(0, async () => {
        expect(await session.stop("the reef is ahead")).toBe("stopped");
    });
    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    await session.expectQuiet();

    expect(session.rows()).toEqual([notice]);
    expect(await rowsOnAttach(session.agent)).toEqual([notice]);

    await session.prompt("carry on");
    await session.expectQuiet();
    expect(session.rows()).toEqual([notice]);
    expect(await rowsOnAttach(session.agent)).toEqual([notice]);
});

test("@core an unread stop notice is shown after a host restart and leaves history paging alone", async () => {
    const stopped = await openSession([textResponse("on it")]);
    const notice = "vera.activmem stopped this turn: the reef is ahead";
    stopped.onRequest(0, async () => {
        expect(await stopped.stop("the reef is ahead")).toBe("stopped");
    });
    stopped.attachment.send({ type: "prompt", content: "read the chart" });
    await stopped.nextTurn();
    await stopped.expectQuiet();
    await stopped.close();

    const session = await openSession([textResponse("done")], { root: stopped.root });
    const history = await session.receive("history");

    expect(session.rows()).toEqual([notice]);
    expect(history.entries.at(-1)).toMatchObject({ kind: "delivery", content: notice });
    expect(history.page?.tailId).toBe(history.entries.findLast((entry) => entry.id !== undefined)?.id);
    const older = await session.agent.historyPage(history.page!.tailId!);
    expect(older.kind === "page" && older.entries.some((entry) => entry.kind === "delivery")).toBe(false);

    await session.prompt("carry on");
    await session.expectQuiet();
    expect(session.rows()).toEqual([notice]);
    expect(await rowsOnAttach(session.agent)).toEqual([notice]);
});

test("a supervisor message sent while the stopped turn is still ending restarts the session", async () => {
    const session = await openSession([textResponse("on it"), textResponse("unused")]);
    session.onRequest(0, async () => {
        expect(await session.stop("the reef is ahead")).toBe("stopped");
        await session.sendAsSupervisor("turn south", true);
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.requestCount(2);
    await session.expectQuiet();

    expect(session.requests).toHaveLength(2);
    expect(copiesOf(session.requests[1]!, "turn south")).toBe(1);
});

test("@core nothing but the supervisor's new message restarts a stopped session", async () => {
    const session = await openSession([readCall("read-1"), textResponse("unused")]);
    session.onRequest(0, async () => {
        expect(await session.stop("the reef is ahead")).toBe("stopped");
    });
    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();

    const others = [
        { extensionId: "example.scout", directory: supervisorDirectory },
        { extensionId: supervisor.extensionId, directory: session.root },
        { extensionId: supervisor.extensionId, directory: undefined },
    ];
    for (const { extensionId, directory } of others) {
        const delivery = { atNextStep: false, ...(directory === undefined ? {} : { directory }) };
        expect(await session.registry.sendExtensionMessage(extensionId, "deck", "caw", delivery)).toBe("queued");
    }
    session.agent.triggerDeliveryTurn();
    session.attachment.detach();
    session.agent.attach();
    await session.expectQuiet();

    expect(session.requests).toHaveLength(1);
});

test("a restarted session can be stopped again, and is held again", async () => {
    const session = await openSession([textResponse("unused")]);
    session.onRequest(0, async () => {
        expect(await session.stop("first")).toBe("stopped");
    });
    session.onRequest(1, async () => {
        expect(await session.stop("second")).toBe("stopped");
    });
    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    await session.sendAsSupervisor("try again", false);
    await session.nextTurn();
    session.agent.triggerDeliveryTurn();
    await session.expectQuiet();

    expect(session.requests).toHaveLength(2);
});

test("@core a restart before the supervisor's message starts its turn does not lose it", async () => {
    const session = await openSession([readCall("read-1")]);
    session.onRequest(0, async () => {
        expect(await session.stop("the reef is ahead")).toBe("stopped");
    });
    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    session.agent.triggerDeliveryTurn = () => {};
    await session.sendAsSupervisor("turn south", true);
    await session.expectQuiet();
    await session.close();

    const resumed = await openSession(
        [textResponse("on it"), textResponse("unused")],
        { root: session.root, unattended: true },
    );
    await resumed.requestCount(1);
    await resumed.expectQuiet();

    expect(resumed.requests).toHaveLength(1);
    expect(copiesOf(resumed.requests[0]!, "turn south")).toBe(1);
});

test("after the user's Stop, the supervisor's message does not restart the session", async () => {
    const session = await openSession([readCall("read-1"), textResponse("understood"), textResponse("unused")]);
    session.onRequest(0, async () => {
        expect(await session.stop("the reef is ahead")).toBe("stopped");
    });
    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();

    session.attachment.send({ type: "abort" });
    await session.sendAsSupervisor("turn south", false);
    await session.expectQuiet();
    expect(session.requests).toHaveLength(1);

    await session.prompt("carry on");
    expect(copiesOf(session.requests[1]!, "turn south")).toBe(1);
});

// A session whose running turn the supervisor stopped while two user prompts were queued.
async function stopWithQueuedPrompts(script: Parameters<typeof openSession>[0]) {
    // The stopped request takes nothing from the script.
    const session = await openSession(script);
    session.onRequest(0, async () => {
        session.attachment.send({ type: "prompt", content: "first queued" });
        session.attachment.send({ type: "prompt", content: "second queued" });
        await session.receive("prompt_queue");
        await session.receive("prompt_queue");
        expect(await session.stop("hold everything")).toBe("stopped");
    });
    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    await session.expectQuiet();
    expect(session.requests).toHaveLength(1);
    return session;
}

test("@core the supervisor's message runs first and the held prompts follow in order", async () => {
    const session = await stopWithQueuedPrompts(
        [readCall("read-1"), textResponse("turned"), textResponse("one"), textResponse("two"), textResponse("unused")],
    );

    await session.sendAsSupervisor("turn south", false);
    await session.nextTurn();
    await session.nextTurn();
    await session.nextTurn();
    await session.expectQuiet();

    expect(session.requests).toHaveLength(5);
    // The supervisor's turn takes no held prompt, at its start or between its steps.
    for (const request of session.requests.slice(1, 3)) {
        expect(copiesOf(request, "turn south")).toBe(1);
        expect(copiesOf(request, "queued")).toBe(0);
    }
    expect(copiesOf(session.requests[3]!, "first queued")).toBe(1);
    expect(copiesOf(session.requests[4]!, "first queued")).toBe(1);
    expect(copiesOf(session.requests[4]!, "second queued")).toBe(1);
    const last = JSON.stringify(session.requests[4]);
    expect(last.indexOf("first queued")).toBeLessThan(last.indexOf("second queued"));
});

test("@core the user's Stop during the supervisor's turn leaves the held prompts held", async () => {
    const session = await stopWithQueuedPrompts([textResponse("unused")]);
    session.onRequest(1, async () => { session.attachment.send({ type: "abort" }); });

    await session.sendAsSupervisor("turn south", false);
    await session.nextTurn();
    await session.expectQuiet();

    expect(session.requests).toHaveLength(2);
    expect(session.registry.agents.get("deck")!.store.queuedPrompts().map((queued) => queued.content))
        .toEqual(["first queued", "second queued"]);
});

test("a second supervisor stop holds the prompts again until its next message", async () => {
    const session = await stopWithQueuedPrompts(
        [textResponse("turned"), textResponse("one"), textResponse("two"), textResponse("unused")],
    );
    session.onRequest(1, async () => { expect(await session.stop("hold again")).toBe("stopped"); });
    await session.sendAsSupervisor("turn south", false);
    await session.nextTurn();
    await session.expectQuiet();
    expect(session.requests).toHaveLength(2);

    await session.sendAsSupervisor("turn north", false);
    await session.nextTurn();
    await session.nextTurn();
    await session.nextTurn();

    expect(session.requests).toHaveLength(5);
    expect(copiesOf(session.requests[2]!, "queued")).toBe(0);
    expect(copiesOf(session.requests[4]!, "second queued")).toBe(1);
});

test("a user Stop after the supervisor's stop keeps its message from starting held prompts", async () => {
    const session = await stopWithQueuedPrompts([textResponse("unused")]);
    session.attachment.send({ type: "abort" });
    await session.expectQuiet();

    await session.sendAsSupervisor("turn south", false);
    await session.expectQuiet();

    expect(session.requests).toHaveLength(1);
});

test("a release before the supervisor's message runs the held prompts first", async () => {
    const session = await stopWithQueuedPrompts(
        [textResponse("both"), textResponse("turned"), textResponse("unused")],
    );
    session.attachment.send({ type: "release_queued_prompts", mode: "all" });
    await session.nextTurn();
    await session.sendAsSupervisor("turn south", false);
    await session.nextTurn();

    expect(session.requests).toHaveLength(3);
    expect(session.requests.map((request) => copiesOf(request, "second queued"))).toEqual([0, 1, 1]);
    expect(session.requests.map((request) => copiesOf(request, "turn south"))).toEqual([0, 0, 1]);
});

test("a prompt typed before the supervisor's message leaves the held order as it was", async () => {
    const session = await stopWithQueuedPrompts([textResponse("unused")]);
    session.attachment.send({ type: "prompt", content: "third queued" });
    await session.receive("prompt_queue");

    await session.sendAsSupervisor("turn south", false);
    await session.expectQuiet();

    expect(session.requests).toHaveLength(1);
});

for (const atNextStep of [false, true]) {
    for (const stopCalled of [false, true]) {
        test(`@core a supervisor message waits for the user's next prompt after a user Stop, next step ${atNextStep}, idle stop ${stopCalled}`, async () => {
            const session = await openSession([textResponse("one"), textResponse("two"), textResponse("unused")]);
            await session.prompt("read the chart");
            session.attachment.send({ type: "abort" });
            if (stopCalled) expect(await session.stop("hold everything")).toBe("idle");

            await session.sendAsSupervisor("turn south", atNextStep);
            await session.expectQuiet();
            expect(session.requests).toHaveLength(1);

            await session.prompt("carry on");
            expect(session.requests).toHaveLength(2);
            expect(copiesOf(session.requests[1]!, "turn south")).toBe(1);
        });
    }
}

test("another extension's message still starts a turn after a user Stop", async () => {
    const session = await openSession([textResponse("one"), textResponse("two"), textResponse("unused")]);
    await session.prompt("read the chart");
    session.attachment.send({ type: "abort" });

    expect(await session.registry.sendExtensionMessage("example.scout", "deck", "caw", { atNextStep: false })).toBe("queued");
    await session.nextTurn();

    expect(session.requests).toHaveLength(2);
});

test("@core a stop made in the same tick as the user's Stop does not let a message restart the session", async () => {
    const session = await openSession([textResponse("unused"), textResponse("unused")]);
    session.onRequest(0, async () => {
        session.attachment.send({ type: "abort" });
        expect(await session.stop("too slow")).toBe("stopped");
    });
    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();

    await session.sendAsSupervisor("turn south", false);
    await session.expectQuiet();

    expect(session.requests).toHaveLength(1);
});

test("a turn a skill started after a user Stop can be stopped and restarted", async () => {
    const session = await openSession([textResponse("one"), textResponse("two"), textResponse("unused")]);
    await session.prompt("read the chart");
    session.attachment.send({ type: "abort" });
    session.attachment.send({ type: "invoke_skill", requestId: "skill-1", name: "missing", argumentsText: "" });

    await session.sendAsSupervisor("turn south", false);
    await session.nextTurn();

    expect(session.requests).toHaveLength(2);
});

test("a turn the supervisor restarts still asks before running a command", async () => {
    const session = await openSession(
        [shellCall("bash-1"), shellCall("bash-2"), textResponse("unused")],
        { approvalMode: "ask" },
    );
    session.attachment.send({ type: "prompt", content: "draw the map" });
    await session.receive("ui_request");
    expect(await session.stop("do not draw")).toBe("stopped");
    await session.nextTurn();

    await session.sendAsSupervisor("yes, go ahead and draw it", false);
    await session.receive("ui_request");
    await session.expectQuiet();

    expect(session.requests).toHaveLength(2);
    expect(existsSync(join(session.root, "..", "map.txt"))).toBe(false);
});

test("a stopped session stays stopped after a restart and reads the reason at its next turn", async () => {
    const session = await openSession([readCall("read-1")]);
    session.onRequest(0, async () => {
        await session.send("still unread", true);
        expect(await session.stop("the reef is ahead")).toBe("stopped");
    });
    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    await session.close();

    const resumed = await openSession([textResponse("understood"), textResponse("unused")], { root: session.root });
    await resumed.expectQuiet();
    expect(resumed.requests).toHaveLength(0);
    await resumed.prompt("carry on");
    expect(copiesOf(resumed.requests[0]!, "stopped this turn: the reef is ahead")).toBe(1);
});

test("a stop during a running tool ends the tool as the user's Stop does", async () => {
    const session = await openSession([toolCall("bash-1", "bash", { command: "sleep 30" }), textResponse("unused")]);

    session.attachment.send({ type: "prompt", content: "wait" });
    await session.receive("tool_started");
    const startedAt = Date.now();
    expect(await session.stop("too slow")).toBe("stopped");
    await session.nextTurn();

    expect(Date.now() - startedAt).toBeLessThan(10_000);
    await session.expectQuiet();
    expect(session.requests).toHaveLength(1);
    expect(session.abortedCalls()).toBe(1);
});

test("a stop while an approval is open cancels the call and approves nothing", async () => {
    const session = await openSession(
        [shellCall("bash-1"), textResponse("unused")],
        { approvalMode: "ask" },
    );

    session.attachment.send({ type: "prompt", content: "draw the map" });
    await session.receive("ui_request");
    expect(await session.stop("do not draw")).toBe("stopped");
    expect(await session.receive("task_notification")).toMatchObject({
        content: "vera.activmem stopped this turn: do not draw",
    });
    await session.nextTurn();
    await session.expectQuiet();

    expect(session.requests).toHaveLength(1);
    expect(existsSync(join(session.root, "..", "map.txt"))).toBe(false);
});

test("a stop holds a prompt the user had queued, as Stop does", async () => {
    const session = await openSession([readCall("read-1"), textResponse("unused"), textResponse("unused")]);
    session.onRequest(0, async () => {
        session.attachment.send({ type: "prompt", content: "queued prompt" });
        await session.receive("prompt_queue");
        await session.stop("hold everything");
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    await session.expectQuiet();

    expect(session.requests).toHaveLength(1);
});

test("a delivery wake already queued when stop is called starts no turn", async () => {
    const session = await openSession([readCall("read-1"), textResponse("unused"), textResponse("unused")]);
    session.onRequest(0, async () => {
        await session.send("queued behind this turn", false);
        await session.expectQuiet();
        expect(await session.stop("the reef is ahead")).toBe("stopped");
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    await session.expectQuiet();
    session.attachment.detach();
    session.agent.attach();
    await session.expectQuiet();

    expect(session.requests).toHaveLength(1);
});

test("a delivery wake still on its way to the turn when stop is called starts no turn", async () => {
    const session = await openSession([readCall("read-1"), textResponse("unused"), textResponse("unused")]);
    session.onRequest(0, async () => {
        session.agent.triggerDeliveryTurn();
        expect(await session.stop("the reef is ahead")).toBe("stopped");
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    await session.expectQuiet();

    expect(session.requests).toHaveLength(1);
});

test("nothing starts a turn while the stop notice is still being stored", async () => {
    const session = await openSession([readCall("read-1"), textResponse("unused"), textResponse("unused")]);
    const store = session.registry.agents.get("deck")!.store;
    const record = store.recordDelivery.bind(store);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    store.recordDelivery = async (delivery) => {
        if (delivery.id.startsWith("session-stop:")) await held;
        return record(delivery);
    };
    let stopping: Promise<string> | undefined;
    session.onRequest(0, async () => {
        stopping = session.stop("the reef is ahead");
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    await session.sendUnrecorded("while it is being stored");
    session.attachment.detach();
    session.agent.attach();
    await session.expectQuiet();
    release();

    expect(await stopping).toBe("stopped");
    await session.expectQuiet();
    expect(session.requests).toHaveLength(1);
});

test("@core a user Stop pressed while the stop notice is being stored is kept", async () => {
    const session = await openSession([textResponse("on it"), textResponse("unused")]);
    const store = session.registry.agents.get("deck")!.store;
    const record = store.recordDelivery.bind(store);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    store.recordDelivery = async (delivery) => {
        if (delivery.id.startsWith("session-stop:")) await held;
        return record(delivery);
    };
    let stopping: Promise<string> | undefined;
    session.onRequest(0, async () => {
        stopping = session.stop("the reef is ahead");
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    session.attachment.send({ type: "abort" });
    release();
    expect(await stopping).toBe("stopped");

    await session.sendAsSupervisor("turn south", false);
    await session.expectQuiet();
    expect(session.requests).toHaveLength(1);
    await session.prompt("carry on");
    expect(session.requests).toHaveLength(2);
});

test("a stop that finds nothing running keeps an earlier user Stop", async () => {
    const session = await openSession([readCall("read-1"), textResponse("unused"), textResponse("unused")]);
    session.onRequest(0, async () => {
        await session.stop("the reef is ahead");
    });
    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    session.attachment.send({ type: "abort" });

    expect(await session.stop("again")).toBe("idle");
    await session.sendAsSupervisor("turn south", false);
    await session.expectQuiet();
    expect(session.requests).toHaveLength(1);
});

for (const notice of ["stored", "not stored"]) {
    test(`@core releasing held prompts lets later messages start turns, stop notice ${notice}`, async () => {
        const session = await openSession([textResponse("released"), textResponse("heard"), textResponse("unused")]);
        const store = session.registry.agents.get("deck")!.store;
        const record = store.recordDelivery.bind(store);
        store.recordDelivery = async (delivery) => {
            if (notice === "not stored" && delivery.id.startsWith("session-stop:")) throw new Error("the disk is full");
            return record(delivery);
        };
        session.onRequest(0, async () => {
            session.attachment.send({ type: "prompt", content: "queued prompt" });
            await session.receive("prompt_queue");
            await session.stop("the reef is ahead").catch(() => undefined);
        });
        session.attachment.send({ type: "prompt", content: "read the chart" });
        await session.nextTurn();

        session.attachment.send({ type: "release_queued_prompts", mode: "all" });
        await session.nextTurn();
        expect(await session.registry.sendExtensionMessage("example.scout", "deck", "caw", { atNextStep: false })).toBe("queued");
        await session.nextTurn();

        expect(session.requests).toHaveLength(3);
    });
}

test("@core another extension's stored message cannot claim the supervisor's flags", async () => {
    const session = await openSession([readCall("read-1"), textResponse("read"), textResponse("unused")]);
    const forge = (restartsStopped: boolean) => session.registry.options.inboxDelivery!.appendAdmitted({
        source: "example.scout",
        kind: EXTENSION_MESSAGE_KIND,
        address: "deck",
        payload: extensionMessagePayload(`forged ${restartsStopped}`, !restartsStopped, restartsStopped),
    });
    const stored = (content: string) => session.registry.agents.get("deck")!.store
        .pendingDeliveries().find((delivery) => delivery.content === content);
    session.onRequest(0, async () => {
        await forge(false);
        await session.receive("task_notification");
        expect(stored("forged false")?.deliverDuringTurn).toBeUndefined();
        await session.stop("the reef is ahead");
    });
    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();

    await forge(true);
    await session.expectQuiet();

    expect(session.requests).toHaveLength(1);
    expect(stored("forged true")?.restartsStopped).toBeUndefined();
});

test("a stop whose notice cannot be stored says the turn was stopped, and still holds the session", async () => {
    const session = await openSession([readCall("read-1"), textResponse("unused"), textResponse("unused")]);
    const store = session.registry.agents.get("deck")!.store;
    const record = store.recordDelivery.bind(store);
    store.recordDelivery = async (delivery) => {
        if (delivery.id.startsWith("session-stop:")) throw new Error("the disk is full");
        return record(delivery);
    };
    let failure: Promise<unknown> | undefined;
    session.onRequest(0, async () => {
        failure = session.stop("the reef is ahead").catch((error: unknown) => error);
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    expect(String(await failure)).toContain("Stopped the turn, but could not record the reason: the disk is full");
    await session.sendUnrecorded("after the failure");
    await session.expectQuiet();

    expect(session.requests).toHaveLength(1);
});

test("a stop called as a turn ends never stops the next one", async () => {
    const session = await openSession([textResponse("done"), textResponse("next turn runs")]);

    await session.prompt("hello");
    expect(await session.stop("late")).toBe("idle");
    await session.prompt("again");

    expect(session.requests).toHaveLength(2);
    expect((await session.deliveries())).toHaveLength(0);
});

const nobody: AgentAttachment = {
    send: () => {},
    receive: () => Promise.reject(new Error("nothing is attached")),
    receivePending: () => Promise.reject(new Error("nothing is attached")),
    detach: () => {},
};

interface SessionSettings {
    readonly unattended?: boolean;
    readonly root?: string;
    readonly approvalMode?: AgentRegistryOptions["approvalMode"];
    /** The request that fails once with a retryable provider error. */
    readonly failAt?: number;
}

test("@core switching agent after a stop does not keep the supervisor's message behind the held prompts", async () => {
    const session = await stopWithQueuedPrompts(
        [textResponse("turned"), textResponse("one"), textResponse("two"), textResponse("unused")],
    );
    session.attachment.send({ type: "select_agent", requestId: "sel", name: "other" });

    await session.sendAsSupervisor("turn south", false);

    await session.requestCount(4);
    expect(requestHolds(session.requests[1]!, "turn south")).toBe(true);
    expect(requestHolds(session.requests[1]!, "queued")).toBe(false);
});

test("@core a prompt typed while the stop notice is being stored lifts the hold", async () => {
    const session = await openSession(
        [textResponse("carried on"), textResponse("heard"), textResponse("programmed"), textResponse("unused")],
    );
    const store = session.registry.agents.get("deck")!.store;
    const record = store.recordDelivery.bind(store);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    store.recordDelivery = async (delivery) => {
        if (delivery.id.startsWith("session-stop:")) await held;
        return record(delivery);
    };
    let stopping: Promise<string> | undefined;
    session.onRequest(0, async () => {
        stopping = session.stop("the reef is ahead");
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    await session.prompt("carry on");
    release();
    expect(await stopping).toBe("stopped");

    expect(await session.registry.sendExtensionMessage("example.scout", "deck", "caw", { atNextStep: false }))
        .toBe("queued");
    await session.nextTurn();
    expect(() => session.agent.sendPrompt("from a program")).not.toThrow();
    await session.requestCount(4);
});

test("@core the supervisor's message starts a turn when a wake from before the stop is still unread", async () => {
    const session = await openSession([textResponse("turned"), textResponse("unused")]);
    const store = session.registry.agents.get("deck")!.store;
    const append = store.appendHarnessMessage.bind(store);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    // Holds the router on one command, so what follows stays unread.
    store.appendHarnessMessage = async (...args) => {
        await held;
        return append(...args);
    };
    session.onRequest(0, async () => {
        session.agent.appendHarnessMessage("noted", "soft");
        session.agent.triggerDeliveryTurn();
        expect(await session.stop("hold everything")).toBe("stopped");
        await session.sendAsSupervisor("turn south", false);
        release();
    });

    session.attachment.send({ type: "prompt", content: "read the chart" });
    await session.nextTurn();
    await session.nextTurn();

    expect(requestHolds(session.requests[1]!, "turn south")).toBe(true);
    await session.expectQuiet();
});

for (const releaseHeld of [false, true]) {
    test(`@core a program's prompt read after the stop is held, release ${releaseHeld}`, async () => {
        const session = await openSession([textResponse("turned"), textResponse("programmed"), textResponse("unused")]);
        session.onRequest(0, async () => {
            // Accepted before the stop, and read by the router after it.
            session.agent.sendPrompt("from a program", releaseHeld);
            expect(await session.stop("hold everything")).toBe("stopped");
        });

        session.attachment.send({ type: "prompt", content: "read the chart" });
        await session.nextTurn();
        await session.expectQuiet();
        expect(session.requests).toHaveLength(1);
        const store = session.registry.agents.get("deck")!.store;
        expect(store.queuedPrompts().map((queued) => queued.content)).toEqual(["from a program"]);

        await session.sendAsSupervisor("turn south", false);
        await session.nextTurn();
        await session.nextTurn();

        expect(requestHolds(session.requests[1]!, "turn south")).toBe(true);
        expect(requestHolds(session.requests[1]!, "from a program")).toBe(false);
        expect(requestHolds(session.requests[2]!, "from a program")).toBe(true);
    });
}

// The delivery rows a client shows: a history replaces them, a live notice adds one.
function rowsOf(seen: readonly AgentUpdate[]): string[] {
    return seen.reduce<string[]>((rows, update) => {
        if (update.type === "task_notification") return [...rows, update.content];
        if (update.type !== "history") return rows;
        return update.entries.flatMap((entry) => entry.kind === "delivery" ? [entry.content] : []);
    }, []);
}

// Attaches a client now and returns what it shows once its replay has arrived.
async function rowsOnAttach(agent: ResidentAgent): Promise<string[]> {
    const attachment = agent.attach();
    const seen: AgentUpdate[] = [];
    void (async () => {
        try {
            while (true) seen.push(await attachment.receive());
        } catch {
            // Detached below.
        }
    })();
    await Bun.sleep(100);
    attachment.detach();
    return rowsOf(seen);
}

async function openSession(script: readonly AssistantMessage[], settings: SessionSettings = {}) {
    const resuming = settings.root !== undefined;
    const root = settings.root ?? await mkdtemp(join(tmpdir(), "vera-next-step-"));
    if (!resuming) {
        cleanups.push(() => rm(root, { recursive: true, force: true }));
        await writeFile(join(root, "chart.txt"), "reef to the north\n");
    }
    const requests: ModelRequest[] = [];
    let abortedCalls = 0;
    const hooks = new Map<number, () => Promise<void>>();
    const faux = new FauxAdapter(script);
    const adapter: ModelAdapter = {
        stream(request) {
            // Counted apart from `requests`: a provider given an already aborted signal sends nothing.
            if (request.signal?.aborted) {
                abortedCalls += 1;
                return new FauxAdapter([textResponse("")]).stream(request);
            }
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
        includedExtensions: () => [{ id: supervisor.extensionId, path: supervisorDirectory, core: false }],
    });
    const sessionPath = join(root, "deck.jsonl");
    const agent = resuming
        ? await registry.resume({ sessionPath })
        : await registry.create({ id: "deck", workspace: root, sessionPath });
    const attachment = settings.unattended ? nobody : agent.attach();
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
        abortedCalls: () => abortedCalls,
        rows: () => rowsOf(seen),
        registry,
        agent,
        attachment,
        closed,
        close,
        receive,
        nextTurn,
        stop: (reason: string) => registry.stopSessionForExtension(supervisor, "deck", reason),
        requestCount: (count: number) => until(() => requests.length >= count),
        onRequest: (index: number, hook: () => Promise<void>) => void hooks.set(index, hook),
        sendUnrecorded: async (text: string): Promise<void> => {
            expect(await registry.sendExtensionMessage(supervisor.extensionId, "deck", text, supervisorMessage)).toBe("queued");
        },
        // As the host passes a message from the included supervisor.
        sendAsSupervisor: async (text: string, atNextStep: boolean): Promise<void> => {
            const delivery = { directory: supervisorDirectory, atNextStep };
            expect(await registry.sendExtensionMessage(supervisor.extensionId, "deck", text, delivery)).toBe("queued");
        },
        // Resolves once the message is recorded in the session, so the running step can see it.
        send: async (text: string, atNextStep: boolean): Promise<void> => {
            const recorded = () => seen.some((update) => update.type === "task_notification" && update.content === text);
            expect(await registry.sendExtensionMessage(
                supervisor.extensionId, "deck", text, atNextStep ? supervisorMessage : { atNextStep: false },
            )).toBe("queued");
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
