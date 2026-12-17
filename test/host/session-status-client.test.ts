import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readSessionStatusThroughHost } from "../../src/host/session-status-client.ts";
import { sendPromptThroughHost } from "../../src/host/session-control-client.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startHostServer } from "../../src/host/server.ts";
import { HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT } from "../../src/host/capabilities.ts";
import { socketTest } from "../support/socket-probe.ts";

type EngineInput = Parameters<ResidentAgent["engine"]["send"]>[0];

async function withAgent(
    run: (agent: ResidentAgent, socketPath: string) => Promise<void>,
    backgroundCommands = 0,
): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-status-client-"));
    const agent = new ResidentAgent("agent-status", "/work/status");
    const server = await startHostServer({
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        capabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
        findAgent: () => agent,
        readBackgroundCommandCount: () => backgroundCommands,
    });
    try {
        await run(agent, server.socketPath);
    } finally {
        agent.close();
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
}

function usageRow(model: string, cost: number): Record<string, unknown> {
    return {
        provider: "faux", model, calls: 1, durationMs: 1, callsWithoutCost: 0,
        inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 2, cost,
    };
}

function emit(agent: ResidentAgent, update: unknown): void {
    agent.engine.send(update as EngineInput);
}

socketTest("status reads an idle session with no pending item", async () => {
    await withAgent(async (_agent, socketPath) => {
        expect(await readSessionStatusThroughHost(socketPath, "agent-status")).toEqual({
            state: "idle",
            subagentsRunning: 0,
            backgroundCommands: 0,
            queuedPrompts: 0,
            heldPrompts: 0,
        });
    });
});

socketTest("status reports a working session's context and summed cost", async () => {
    await withAgent(async (agent, socketPath) => {
        emit(agent, {
            type: "history",
            seq: 0,
            entries: [],
            status: "working",
            context: { tokens: 1_200, capacity: 8_000, estimated: false },
            usage: {
                rows: [
                    usageRow("a", 0.25),
                    usageRow("b", 0.5),
                ],
            },
        });
        const status = await readSessionStatusThroughHost(socketPath, "agent-status");
        expect(status).toMatchObject({
            state: "working",
            contextTokens: 1_200,
            contextCapacity: 8_000,
            spendUsd: 0.75,
        });
        expect(status.pending).toBeUndefined();
    });
});

socketTest("status reports a waiting approval with its tool and input", async () => {
    await withAgent(async (agent, socketPath) => {
        emit(agent, {
            type: "ui_request",
            requestId: "req-approve",
            seq: 1,
            request: {
                type: "tool_approval",
                toolCall: { id: "call-1", name: "bash", input: { command: "ls" } },
                reason: "Runs a shell command.",
                warning: "",
            },
        });
        const status = await readSessionStatusThroughHost(socketPath, "agent-status");
        expect(status.state).toBe("waiting");
        expect(status.pending).toEqual({
            requestId: "req-approve",
            kind: "approval",
            summary: "bash {\"command\":\"ls\"}",
        });
    });
});

socketTest("status cuts a long question to 200 characters and marks the cut", async () => {
    await withAgent(async (agent, socketPath) => {
        const question = "Which map? ".repeat(40);
        emit(agent, {
            type: "ui_request",
            requestId: "req-question",
            seq: 1,
            request: {
                type: "user_question",
                question,
                choices: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
            },
        });
        const status = await readSessionStatusThroughHost(socketPath, "agent-status");
        expect(status.pending).toEqual({
            requestId: "req-question",
            kind: "question",
            summary: `${question.slice(0, 199)}…`,
        });
    });
});

socketTest("status counts no held prompts and no failure while a turn runs", async () => {
    await withAgent(async (agent, socketPath) => {
        emit(agent, {
            type: "history",
            entries: [{ kind: "user", text: "chart a course" }, { kind: "error", outcome: "error", detail: "the reef ate the request" }],
            seq: 0,
        });
        emit(agent, { type: "status", state: "working", seq: 1 });
        emit(agent, {
            type: "prompt_queue",
            queue: { prompts: [{ content: "then find the rum", state: "held" }], draining: false },
            seq: 2,
        });
        const status = await readSessionStatusThroughHost(socketPath, "agent-status");
        expect(status).toMatchObject({ state: "working", queuedPrompts: 1, heldPrompts: 0 });
        expect(status.failure).toBeUndefined();
    });
});

socketTest("@core status right after send reports working before the turn starts", async () => {
    await withAgent(async (agent, socketPath) => {
        const outcome = sendPromptThroughHost(socketPath, agent.id, "hoist the sails");
        const command = await agent.engine.receive();
        if (command.type !== "prompt" || command.requestId === undefined) throw new Error("expected a prompt with a requestId");
        emit(agent, { type: "prompt_admission", requestId: command.requestId, content: command.content, status: "accepted", seq: 1 });
        expect(await outcome).toBe("started");
        expect((await readSessionStatusThroughHost(socketPath, agent.id)).state).toBe("working");
    });
});
