import { expect, test } from "bun:test";
import { EngineEventBus, type EngineEvent } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import type { RegisteredAgentEntry } from "../../src/host/agent-registry/support.ts";
import { localAnswerSubagentApproval } from "../../src/host/agent-registry/answer-subagent-approval.ts";
import { registerChildApprovalRelay } from "../../src/host/agent-registry/approval-relay.ts";
import type { ToolApprovalUiRequestUpdate } from "../../src/engine/protocol.ts";

function fixture(options: { gate?: boolean; restrictedChoices?: boolean; reviewDenied?: boolean } = {}) {
    const parentChannel = createInProcessChannel();
    const childChannel = createInProcessChannel();
    const childEvents = new EngineEventBus();
    const parent = new InboundCommandRouter(parentChannel.engine, new EngineEventBus());
    const child = new InboundCommandRouter(childChannel.engine, childEvents);
    let childRequest: ToolApprovalUiRequestUpdate | undefined;
    childEvents.subscribe((event: EngineEvent) => {
        if (event.type === "ui_request" && event.request.type === "tool_approval") childRequest = event as ToolApprovalUiRequestUpdate;
    });
    const call = { id: "call", name: "bash", input: { command: "pwd" } };
    let parentId = "";
    const parentResult = parent.requestToolApproval(call, "approval", { timeoutMs: 5_000, onRequestId: (id) => { parentId = id; } });
    const childResult = child.requestToolApproval(call, "approval", {
        timeoutMs: 5_000,
        ...(options.restrictedChoices ? { restrictedChoices: true as const } : {}),
        ...(options.reviewDenied ? {
            allowNotes: false as const,
            review: { decision: "deny" as const, reason: "review", riskLevel: "high" as const },
        } : {}),
    });
    const request = childRequest!;
    const parentEntry = { agent: { id: "parent", closed: false, failed: false }, inbound: parent, allowChildApprovals: options.gate } as unknown as RegisteredAgentEntry;
    const childEntry = { agent: { id: "child", closed: false, failed: false }, kind: "background", parentId: "parent", inbound: child } as unknown as RegisteredAgentEntry;
    const reg = { agents: new Map([["parent", parentEntry], ["child", childEntry]]) } as unknown as AgentRegistry;
    const unregister = registerChildApprovalRelay(reg, "parent", "child", request.requestId, { router: parent, parentRequestId: parentId, request: request.request });
    const base = { type: "answer_subagent_approval" as const, subagentId: "child", requestId: request.requestId };
    return { reg, parent, child, parentResult, childResult, base, unregister };
}

async function close(f: ReturnType<typeof fixture>) {
    f.unregister();
    await f.parent.stopReceivingCommands();
    await f.child.stopReceivingCommands();
    await f.parentResult;
    await f.childResult;
}

test("@core a parent denial settles the actual child request with attribution", async () => {
    const f = fixture();
    try {
        const out = await localAnswerSubagentApproval(f.reg, "parent", { ...f.base, decision: "deny", reason: "not now" });
        expect(JSON.parse(out.output)).toEqual({ status: "answered" });
        expect(await f.childResult).toEqual({ behavior: "deny", reason: "not now", parentApprovalAnswer: { sessionId: "parent", requestId: f.base.requestId, decision: "deny" } });
        const late = await localAnswerSubagentApproval(f.reg, "parent", { ...f.base, decision: "deny" });
        expect(JSON.parse(late.output)).toMatchObject({ status: "not_found" });
    } finally { await close(f); }
});

test("unknown and unacknowledged approvals do not claim a withdrawal", async () => {
    const f = fixture();
    try {
        const unknown = await localAnswerSubagentApproval(f.reg, "parent", { ...f.base, requestId: "missing", decision: "deny" });
        expect(JSON.parse(unknown.output)).toMatchObject({ status: "not_found" });
        f.child.settleToolApproval(f.base.requestId, { behavior: "deny", reason: "other answer" });
        const late = await localAnswerSubagentApproval(f.reg, "parent", { ...f.base, decision: "deny" });
        expect(JSON.parse(late.output).status).toBe("not_found");
    } finally { await close(f); }
});

test("@core parent allows are gated and restricted choices remain human-only", async () => {
    for (const options of [{}, { gate: true, restrictedChoices: true }, { gate: true, reviewDenied: true }]) {
        const f = fixture(options);
        try {
            const out = await localAnswerSubagentApproval(f.reg, "parent", { ...f.base, decision: "allow_once" });
            expect(JSON.parse(out.output)).toEqual({ status: "forbidden" });
            expect(f.child.ownsUiRequest(f.base.requestId)).toBe(true);
        } finally { await close(f); }
    }
});

test("@core a parent denial carries its reason through review mediation", async () => {
    const f = fixture({ gate: true, reviewDenied: true });
    try {
        const out = await localAnswerSubagentApproval(f.reg, "parent", { ...f.base, decision: "deny", reason: "not now" });
        expect(JSON.parse(out.output)).toEqual({ status: "answered" });
        expect(await f.childResult).toMatchObject({ behavior: "deny", reason: "not now" });
    } finally { await close(f); }
});

test("@core parent answer validates byte limits and direct ownership", async () => {
    const f = fixture({ gate: true });
    try {
        expect(JSON.parse((await localAnswerSubagentApproval(f.reg, "parent", { ...f.base, decision: "allow_once", reason: "no" })).output)).toEqual({ status: "invalid_input" });
        expect(JSON.parse((await localAnswerSubagentApproval(f.reg, "parent", { ...f.base, decision: "deny", reason: "é".repeat(2049) })).output)).toEqual({ status: "invalid_input" });
        expect(JSON.parse((await localAnswerSubagentApproval(f.reg, "stranger", { ...f.base, decision: "deny" })).output).status).toBe("not_found");
        expect(f.child.ownsUiRequest(f.base.requestId)).toBe(true);
        const out = await localAnswerSubagentApproval(f.reg, "parent", { ...f.base, decision: "allow_once" });
        expect(JSON.parse(out.output)).toEqual({ status: "answered" });
        expect((await f.childResult).behavior).toBe("allow");
    } finally { await close(f); }
});
