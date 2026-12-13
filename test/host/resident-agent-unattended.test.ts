import { expect, test } from "bun:test";

import type { UiRequest } from "../../src/engine/events.ts";
import type { AgentUpdate } from "../../src/engine/protocol.ts";
import { ResidentAgent, type ResidentAgentOptions } from "../../src/host/resident-agent.ts";
import { UNATTENDED_APPROVAL_NOTES, UNATTENDED_TOOL_APPROVAL_CAP_MS } from "../../src/host/unattended.ts";

type Client = ReturnType<ResidentAgent["attach"]>;
type Command = Record<string, unknown>;

const QUESTION: UiRequest = {
    type: "user_question",
    questions: [{ id: "q1", question: "Which map?" }],
} as unknown as UiRequest;

const APPROVAL: UiRequest = {
    type: "tool_approval",
    reason: "Run a command",
    warning: "",
    review: { kind: "none" },
    toolCall: { id: "call-1", name: "bash", input: { command: "ls" } },
} as unknown as UiRequest;

const APPROVAL_NO_NOTES: UiRequest = {
    ...APPROVAL,
    allowNotes: false,
} as unknown as UiRequest;

const CONFIGURATION: UiRequest = {
    type: "configuration_required",
    reason: "Pick a model",
    destination: { kind: "models" },
    pendingAction: { id: "launch-1", kind: "subagent_launch", count: 1 },
} as unknown as UiRequest;

function unattendedAgent(id: string, unattended: NonNullable<ResidentAgentOptions["unattended"]>): ResidentAgent {
    return new ResidentAgent(id, "/work/unattended", { unattended });
}

function uiRequest(requestId: string, request: UiRequest, seq: number): AgentUpdate {
    return { type: "ui_request", requestId, request, seq } as unknown as AgentUpdate;
}

async function nextOfType(client: Client, type: string): Promise<Record<string, unknown>> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
        const update = await client.receive() as unknown as Record<string, unknown>;
        if (update.type === type) return update;
    }
    throw new Error(`no ${type} update arrived`);
}

// Fails the test with a clear message instead of hanging when no command arrives.
async function nextCommand(agent: ResidentAgent, withinMs = 5_000): Promise<Command> {
    const command = await Promise.race([
        agent.engine.receive(),
        Bun.sleep(withinMs).then((): never => { throw new Error("no command reached the engine"); }),
    ]);
    return command as unknown as Command;
}

test("@core an unattended user question with no wait is cancelled at once and shown as a request with timeoutMs 0", async () => {
    const agent = unattendedAgent("no-wait-question", {});
    const client = agent.attach();
    try {
        agent.engine.send(uiRequest("q-1", QUESTION, 1));
        expect(await nextOfType(client, "ui_request")).toMatchObject({ requestId: "q-1", timeoutMs: 0 });
        expect(await nextCommand(agent)).toEqual({
            type: "ui_response",
            requestId: "q-1",
            response: { type: "user_question", outcome: "cancelled" },
        });
        agent.engine.send({ type: "ui_request_closed", requestId: "q-1", seq: 2 } as unknown as AgentUpdate);
        expect(await nextOfType(client, "ui_request_closed")).toMatchObject({ requestId: "q-1" });
    } finally {
        client.detach();
        agent.close();
    }
});

test("@core an unattended tool approval with no wait is denied at once, with the unattended note", async () => {
    const agent = unattendedAgent("no-wait-approval", {});
    const client = agent.attach();
    try {
        agent.engine.send(uiRequest("a-1", APPROVAL, 1));
        expect(await nextCommand(agent)).toEqual({
            type: "ui_response",
            requestId: "a-1",
            response: { type: "tool_approval", decision: "deny", notes: UNATTENDED_APPROVAL_NOTES },
        });
        agent.engine.send({ type: "ui_request_closed", requestId: "a-1", seq: 2 } as unknown as AgentUpdate);
        expect(await nextOfType(client, "ui_request_closed")).toMatchObject({ requestId: "a-1" });
    } finally {
        client.detach();
        agent.close();
    }
});

test("@core a tool approval that refuses notes is denied without them", async () => {
    const agent = unattendedAgent("no-wait-no-notes", {});
    const client = agent.attach();
    try {
        agent.engine.send(uiRequest("a-2", APPROVAL_NO_NOTES, 1));
        expect(await nextCommand(agent)).toEqual({
            type: "ui_response",
            requestId: "a-2",
            response: { type: "tool_approval", decision: "deny" },
        });
        await nextOfType(client, "ui_request");
    } finally {
        client.detach();
        agent.close();
    }
});

test("@core an unattended configuration request with no wait is answered unavailable at once", async () => {
    const agent = unattendedAgent("no-wait-config", {});
    const client = agent.attach();
    try {
        agent.engine.send(uiRequest("c-1", CONFIGURATION, 1));
        expect(await nextCommand(agent)).toEqual({
            type: "ui_response",
            requestId: "c-1",
            response: { type: "configuration_required", outcome: "unavailable" },
        });
        await nextOfType(client, "ui_request");
    } finally {
        client.detach();
        agent.close();
    }
});

test("@core with a wait, the request shows timeoutMs and the same outcome is sent when the wait ends", async () => {
    const agent = unattendedAgent("timed-question", { answerTimeoutMs: 40 });
    const client = agent.attach();
    try {
        agent.engine.send(uiRequest("q-2", QUESTION, 1));
        expect(await nextOfType(client, "ui_request")).toMatchObject({ timeoutMs: 40 });
        expect(await nextCommand(agent)).toEqual({
            type: "ui_response",
            requestId: "q-2",
            response: { type: "user_question", outcome: "cancelled" },
        });
    } finally {
        client.detach();
        agent.close();
    }
});

test("@core a tool approval wait is capped at the engine's approval timeout", async () => {
    const agent = unattendedAgent("capped-approval", { answerTimeoutMs: UNATTENDED_TOOL_APPROVAL_CAP_MS * 5 });
    const client = agent.attach();
    try {
        agent.engine.send(uiRequest("a-3", APPROVAL, 1));
        expect(await nextOfType(client, "ui_request")).toMatchObject({ timeoutMs: UNATTENDED_TOOL_APPROVAL_CAP_MS });
        agent.engine.send({ type: "ui_request_closed", requestId: "a-3", seq: 2 } as unknown as AgentUpdate);
    } finally {
        client.detach();
        agent.close();
    }
});

test("an answer given in time is the only answer, and the timer does not send another", async () => {
    const agent = unattendedAgent("answer-in-time", { answerTimeoutMs: 200 });
    const client = agent.attach();
    try {
        agent.engine.send(uiRequest("q-3", QUESTION, 1));
        await nextOfType(client, "ui_request");
        client.send({
            type: "ui_response",
            requestId: "q-3",
            response: { type: "user_question", outcome: "answered", answers: [] },
        } as unknown as Parameters<Client["send"]>[0]);
        const answer = await nextCommand(agent);
        expect(answer).toMatchObject({ type: "ui_response", requestId: "q-3" });
        agent.engine.send({ type: "ui_request_closed", requestId: "q-3", seq: 2 } as unknown as AgentUpdate);
        agent.engine.send({ type: "user_prompt", content: "next", seq: 3 } as unknown as AgentUpdate);
        expect(await nextOfType(client, "ui_request_closed")).toMatchObject({ requestId: "q-3" });
        await Bun.sleep(400);
        client.send({ type: "prompt", content: "after the wait", requestId: "p-1" });
        expect(await nextCommand(agent)).toMatchObject({ type: "prompt", content: "after the wait" });
    } finally {
        client.detach();
        agent.close();
    }
});

test("a request closed before its wait ends gets no answer from the host", async () => {
    const agent = unattendedAgent("closed-early", { answerTimeoutMs: 200 });
    const client = agent.attach();
    try {
        agent.engine.send(uiRequest("q-4", QUESTION, 1));
        await nextOfType(client, "ui_request");
        agent.engine.send({ type: "ui_request_closed", requestId: "q-4", seq: 2 } as unknown as AgentUpdate);
        await nextOfType(client, "ui_request_closed");
        await Bun.sleep(400);
        client.send({ type: "prompt", content: "after close", requestId: "p-2" });
        expect(await nextCommand(agent)).toMatchObject({ type: "prompt", content: "after close" });
    } finally {
        client.detach();
        agent.close();
    }
});

test("closing the agent while a wait runs sends no answer", async () => {
    const agent = unattendedAgent("closed-running", { answerTimeoutMs: 100 });
    const client = agent.attach();
    try {
        agent.engine.send(uiRequest("q-5", QUESTION, 1));
        await nextOfType(client, "ui_request");
    } finally {
        client.detach();
        agent.close();
    }
    await Bun.sleep(300);
    // The close itself queues an abort; the check is that no unattended answer follows it.
    const received = await Promise.race([
        agent.engine.receive().then((command) => command, () => "closed"),
        Bun.sleep(100).then(() => "none"),
    ]);
    expect(typeof received === "string" || (received as unknown as Command).type !== "ui_response").toBe(true);
});

test("an attended agent sends no answer of its own and keeps timeoutMs off the wire", async () => {
    const agent = new ResidentAgent("attended-question", "/work/unattended");
    const client = agent.attach();
    try {
        agent.engine.send(uiRequest("q-6", QUESTION, 1));
        const update = await nextOfType(client, "ui_request");
        expect(update).not.toHaveProperty("timeoutMs");
        const racing = await Promise.race([
            agent.engine.receive().then(() => "command"),
            Bun.sleep(100).then(() => "none"),
        ]);
        expect(racing).toBe("none");
    } finally {
        client.detach();
        agent.close();
    }
});
