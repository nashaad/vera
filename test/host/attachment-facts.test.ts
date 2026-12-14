import { expect, test } from "bun:test";

import { AttachmentUpdateQueue } from "../../src/host/attachment-update-queue.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import type { AgentUpdate } from "../../src/engine/protocol.ts";

const FULL_TOOL_FINISHED = {
    type: "tool_finished", tool: "subagent", output: "ok", isError: false, seq: 1,
    toolCallId: "call_1",
    truncation: { originalBytes: 90_000, retainedBytes: 4_096 },
    agentName: "reviewer",
} as unknown as AgentUpdate;

const FULL_TURN_FINISHED = {
    type: "turn_finished", seq: 2,
    finalText: "Done.", requestId: "r1", joinedRequestIds: ["r2"], output: { gold: 3 },
    limits: { toolCalls: 2, spendUsd: 0.1, unpricedCalls: 0 },
} as unknown as AgentUpdate;

const facts = (overrides: Partial<Record<"turnResult" | "toolCallIds" | "toolTruncation" | "subagentName" | "unattended" | "outputSchema" | "limits", boolean>>) => ({
    turnResult: false, toolCallIds: false, toolTruncation: false, subagentName: false, unattended: false, outputSchema: false, limits: false,
    ...overrides,
});

async function received(filter: Parameters<typeof queueWith>[0], update: AgentUpdate): Promise<Record<string, unknown>> {
    const queue = queueWith(filter);
    queue.push(update);
    return await queue.receive() as unknown as Record<string, unknown>;
}

function queueWith(filter: { facts?: ReturnType<typeof facts> } | undefined) {
    return new AttachmentUpdateQueue({}, filter ?? {});
}

test("with no facts filter every host-added field is kept", async () => {
    expect(await received(undefined, FULL_TOOL_FINISHED)).toEqual(FULL_TOOL_FINISHED as unknown as Record<string, unknown>);
    expect(await received(undefined, FULL_TURN_FINISHED)).toEqual(FULL_TURN_FINISHED as unknown as Record<string, unknown>);
});

test("with no negotiated capabilities every host-added field is removed", async () => {
    const tool = await received({ facts: facts({}) }, FULL_TOOL_FINISHED);
    expect(tool).toEqual({ type: "tool_finished", tool: "subagent", output: "ok", isError: false, seq: 1 });
    const turn = await received({ facts: facts({}) }, FULL_TURN_FINISHED);
    expect(turn).toEqual({ type: "turn_finished", seq: 2 });
});

test("each capability alone keeps only its own fields", async () => {
    expect(await received({ facts: facts({ toolCallIds: true }) }, FULL_TOOL_FINISHED))
        .toMatchObject({ toolCallId: "call_1" });
    const truncationOnly = await received({ facts: facts({ toolTruncation: true }) }, FULL_TOOL_FINISHED);
    expect(truncationOnly).toMatchObject({ truncation: { originalBytes: 90_000, retainedBytes: 4_096 } });
    expect(truncationOnly).not.toHaveProperty("toolCallId");
    expect(truncationOnly).not.toHaveProperty("agentName");
    const nameOnly = await received({ facts: facts({ subagentName: true }) }, FULL_TOOL_FINISHED);
    expect(nameOnly).toMatchObject({ agentName: "reviewer" });
    expect(nameOnly).not.toHaveProperty("truncation");
    const turn = await received({ facts: facts({ turnResult: true }) }, FULL_TURN_FINISHED);
    expect(turn).toMatchObject({ finalText: "Done.", requestId: "r1", joinedRequestIds: ["r2"] });
    expect(turn).not.toHaveProperty("output");
    const output = await received({ facts: facts({ outputSchema: true }) }, FULL_TURN_FINISHED);
    expect(output).toEqual({ type: "turn_finished", seq: 2, output: { gold: 3 } });
    const limits = await received({ facts: facts({ limits: true }) }, FULL_TURN_FINISHED);
    expect(limits).toEqual({ type: "turn_finished", seq: 2, limits: { toolCalls: 2, spendUsd: 0.1, unpricedCalls: 0 } });
    const failed = { type: "turn_finished", seq: 2, outputError: "the final text has no JSON value" } as unknown as AgentUpdate;
    expect(await received({ facts: facts({ outputSchema: true }) }, failed)).toHaveProperty("outputError");
    expect(await received({ facts: facts({ turnResult: true }) }, failed)).not.toHaveProperty("outputError");
});

test("tool_started loses toolCallId without the capability", async () => {
    const update = { type: "tool_started", tool: "read", args: {}, seq: 1, toolCallId: "call_1" } as unknown as AgentUpdate;
    expect(await received({ facts: facts({}) }, update)).toEqual({ type: "tool_started", tool: "read", args: {}, seq: 1 });
    expect(await received({ facts: facts({ toolCallIds: true }) }, update)).toMatchObject({ toolCallId: "call_1" });
});

test("ui_request keeps timeoutMs only for an attachment that negotiated the unattended capability", async () => {
    const request = {
        type: "ui_request", requestId: "req-1", seq: 1, timeoutMs: 1_000,
        request: { type: "user_question", question: "Which map?", choices: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] },
    } as unknown as AgentUpdate;
    expect(await received({ facts: facts({}) }, request)).not.toHaveProperty("timeoutMs");
    expect(await received({ facts: facts({ toolCallIds: true }) }, request)).not.toHaveProperty("timeoutMs");
    expect(await received({ facts: facts({ unattended: true }) }, request)).toMatchObject({ timeoutMs: 1_000 });
});

test("updates without host fields pass through unchanged", async () => {
    const plain = { type: "tool_finished", tool: "read", output: "x", isError: false, seq: 3 } as unknown as AgentUpdate;
    expect(await received({ facts: facts({}) }, plain)).toEqual(plain as unknown as Record<string, unknown>);
});

test("replayed updates lose host fields the attachment did not negotiate", async () => {
    const agent = new ResidentAgent("agent-facts", "/work/facts");
    try {
        agent.engine.send({
            type: "tool_finished", tool: "read", output: "x", isError: false, seq: 1,
            toolCallId: "call_1",
        } as unknown as Parameters<typeof agent.engine.send>[0]);
        const bare = agent.attach(0, undefined, { facts: facts({}) });
        await bare.receive();
        expect(await bare.receive()).toEqual({ type: "tool_finished", tool: "read", output: "x", isError: false, seq: 1 });
        bare.detach();
        const negotiated = agent.attach(0, undefined, { facts: facts({ toolCallIds: true }) });
        await negotiated.receive();
        expect(await negotiated.receive()).toMatchObject({ type: "tool_finished", toolCallId: "call_1" });
        negotiated.detach();
    } finally {
        agent.close();
    }
});

test("replayed ui_request carries timeoutMs only to an attachment that negotiated the unattended capability", async () => {
    const agent = new ResidentAgent("agent-unattended-facts", "/work/facts", { unattended: { answerTimeoutMs: 1_000 } });
    try {
        agent.engine.send({
            type: "ui_request", requestId: "req-1", seq: 1,
            request: { type: "user_question", questions: [{ id: "q1", question: "Which map?" }] },
        } as unknown as Parameters<typeof agent.engine.send>[0]);
        const bare = agent.attach(0, undefined, { facts: facts({}) });
        await bare.receive();
        expect(await bare.receive()).not.toHaveProperty("timeoutMs");
        bare.detach();
        const negotiated = agent.attach(0, undefined, { facts: facts({ unattended: true }) });
        await negotiated.receive();
        expect(await negotiated.receive()).toMatchObject({ type: "ui_request", requestId: "req-1", timeoutMs: 1_000 });
        negotiated.detach();
    } finally {
        agent.close();
    }
});

const TASK_NOTIFICATION = {
    type: "task_notification", deliveryId: "completion:c1", sourceAgentId: "c1",
    content: "Reviewed.", kind: "completion", seq: 3, agentName: "reviewer",
} as unknown as AgentUpdate;

test("task_notification keeps agentName only for an attachment that negotiated the subagent name capability", async () => {
    expect(await received({ facts: facts({ subagentName: true }) }, TASK_NOTIFICATION))
        .toMatchObject({ agentName: "reviewer", deliveryId: "completion:c1" });
    const withoutCapability = await received({ facts: facts({}) }, TASK_NOTIFICATION);
    expect(withoutCapability).not.toHaveProperty("agentName");
    expect(withoutCapability).toMatchObject({ deliveryId: "completion:c1", content: "Reviewed." });
    expect(await received(undefined, TASK_NOTIFICATION)).toEqual(TASK_NOTIFICATION as unknown as Record<string, unknown>);
});
