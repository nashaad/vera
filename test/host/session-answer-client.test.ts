import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    AnswerRefusedError,
    answerThroughHost,
    type SessionAnswer,
} from "../../src/host/session-answer-client.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startHostServer } from "../../src/host/server.ts";
import { socketTest } from "../support/socket-probe.ts";

type EngineInput = Parameters<ResidentAgent["engine"]["send"]>[0];

const APPROVAL = {
    type: "ui_request",
    requestId: "req-approval-1",
    seq: 1,
    request: {
        type: "tool_approval",
        toolCall: { id: "call-1", name: "bash", input: { command: "ls" } },
        reason: "Runs a shell command.",
        warning: "",
    },
};

function question(overrides: Record<string, unknown> = {}): unknown {
    return {
        type: "ui_request",
        requestId: "req-question-1",
        seq: 1,
        request: {
            type: "user_question",
            question: "Which map?",
            choices: [
                { id: "north", label: "North Shore" },
                { id: "south", label: "South Bay" },
            ],
            ...overrides,
        },
    };
}

// Runs one answer against an open request and returns what the host received.
async function answer(
    open: unknown,
    input: SessionAnswer,
    requestPrefix?: string,
): Promise<unknown> {
    const root = await mkdtemp(join(tmpdir(), "vera-answer-client-"));
    const agent = new ResidentAgent("agent-answer", "/work/answer");
    const server = await startHostServer({
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        findAgent: () => agent,
    });
    try {
        agent.engine.send(open as EngineInput);
        const sent = agent.engine.receive();
        const done = answerThroughHost(server.socketPath, "agent-answer", input, requestPrefix);
        const command = await sent;
        agent.engine.send({ type: "ui_request_closed", requestId: (open as { requestId: string }).requestId, seq: 2 } as unknown as EngineInput);
        await done;
        return command;
    } finally {
        agent.close();
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
}

async function refusal(
    open: unknown | undefined,
    input: SessionAnswer,
    requestPrefix?: string,
): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "vera-answer-refusal-"));
    const agent = new ResidentAgent("agent-refuse", "/work/answer");
    const server = await startHostServer({
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        findAgent: () => agent,
    });
    try {
        if (open !== undefined) agent.engine.send(open as EngineInput);
        const error = await answerThroughHost(server.socketPath, "agent-refuse", input, requestPrefix)
            .then(() => undefined, (failure: unknown) => failure);
        expect(error).toBeInstanceOf(AnswerRefusedError);
        return (error as Error).message;
    } finally {
        agent.close();
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
}

socketTest("@core approve sends allow_once to the open approval and waits for it to close", async () => {
    expect(await answer(APPROVAL, { kind: "approve" })).toEqual({
        type: "ui_response",
        requestId: "req-approval-1",
        response: { type: "tool_approval", decision: "allow_once" },
    });
});

socketTest("@core choice matches a question label case-insensitively and sends the choice id", async () => {
    expect(await answer(question({ allowNotes: true }), { kind: "choice", choice: "south bay", notes: "closer to the dock" })).toEqual({
        type: "ui_response",
        requestId: "req-question-1",
        response: { type: "user_question", outcome: "selected", choiceId: "south", notes: "closer to the dock" },
    });
});

socketTest("deny sends the deny decision with its notes", async () => {
    expect(await answer(APPROVAL, { kind: "deny", notes: "use ls -la" })).toEqual({
        type: "ui_response",
        requestId: "req-approval-1",
        response: { type: "tool_approval", decision: "deny", notes: "use ls -la" },
    });
});

socketTest("text sends a custom answer when the question allows custom answers", async () => {
    expect(await answer(question({ allowCustom: true }), { kind: "text", text: "The lake" })).toEqual({
        type: "ui_response",
        requestId: "req-question-1",
        response: { type: "user_question", outcome: "custom", text: "The lake" },
    });
});

socketTest("refuses when nothing is waiting", async () => {
    expect(await refusal(undefined, { kind: "approve" })).toBe("nothing is waiting for an answer");
});

socketTest("refuses when the open request does not start with the given prefix", async () => {
    expect(await refusal(APPROVAL, { kind: "approve" }, "req-old-")).toBe("that request is no longer open");
});

socketTest("refuses choice and text on an approval", async () => {
    const message = "this is an approval: answer approve or deny";
    expect(await refusal(APPROVAL, { kind: "choice", choice: "north" })).toBe(message);
    expect(await refusal(APPROVAL, { kind: "text", text: "hi" })).toBe(message);
});

socketTest("approve and deny on a question name a choice", async () => {
    expect(await refusal(question(), { kind: "approve" }))
        .toBe("no choice matches \"approve\"; choices are: north (North Shore), south (South Bay)");
    expect(await refusal(question(), { kind: "deny" }))
        .toBe("no choice matches \"deny\"; choices are: north (North Shore), south (South Bay)");
});

socketTest("refuses a choice that matches nothing and lists the choices", async () => {
    expect(await refusal(question(), { kind: "choice", choice: "west" }))
        .toBe("no choice matches \"west\"; choices are: north (North Shore), south (South Bay)");
});

socketTest("refuses notes on a question that does not take them", async () => {
    expect(await refusal(question(), { kind: "choice", choice: "north", notes: "past the reef" }))
        .toBe("this question does not take notes");
});

socketTest("refuses notes on an approval that does not take them", async () => {
    const open = { ...APPROVAL, request: { ...APPROVAL.request, allowNotes: false } };
    expect(await refusal(open, { kind: "deny", notes: "use ls -la" }))
        .toBe("this approval does not take notes");
});

socketTest("refuses text when the question does not allow custom answers", async () => {
    expect(await refusal(question(), { kind: "text", text: "The lake" }))
        .toBe("this question does not take a custom answer");
});

socketTest("reports when the session sends no close for the answer", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-answer-silent-"));
    const agent = new ResidentAgent("agent-silent", "/work/answer");
    const server = await startHostServer({
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        findAgent: () => agent,
    });
    try {
        agent.engine.send(APPROVAL as EngineInput);
        const sent = agent.engine.receive();
        const error = await answerThroughHost(server.socketPath, "agent-silent", { kind: "approve" })
            .then(() => undefined, (failure: unknown) => failure);
        expect(await sent).toMatchObject({ type: "ui_response", requestId: "req-approval-1" });
        expect((error as Error).message).toBe("the session did not take the answer");
    } finally {
        agent.close();
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
});
