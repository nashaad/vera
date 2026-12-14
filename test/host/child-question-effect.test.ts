import { expect, test } from "bun:test";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { ChildQuestionRouting } from "../../src/host/agent-registry/child-question-routing.ts";
import { localAnswerSubagent, localAskParent } from "../../src/host/agent-registry/child-question-effect.ts";

function fixture() {
    const agents = new Map<string, any>([
        ["parent", { agent: { closed: false, failed: false }, kind: "interactive" }],
        ["child", { agent: { closed: false, failed: false }, kind: "background", parentId: "parent" }],
    ]);
    const reg = {
        agents,
        childQuestions: new ChildQuestionRouting({ agents } as Pick<AgentRegistry, "agents">),
        subagentSessions: { notifyParent: async () => true },
    } as unknown as AgentRegistry;
    return reg;
}

test("@core an ask_parent delivery names the agent that asked", async () => {
    const reg = fixture();
    (reg.agents.get("child") as { store?: unknown }).store = { selectedAgent: () => ({ name: "explorer" }) };
    const deliveries: unknown[] = [];
    (reg as unknown as { subagentSessions: { notifyParent: (parentId: string, delivery: unknown) => Promise<boolean> } }).subagentSessions = {
        notifyParent: async (_parentId, delivery) => {
            deliveries.push(delivery);
            return true;
        },
    };
    const pending = localAskParent(reg, "child", { type: "ask_parent", question: "Where?" }, new AbortController().signal);
    const request = reg.childQuestions.get("parent", "child")!;
    expect(deliveries).toEqual([{
        id: `attention:child:${request.requestId}`,
        sourceAgentId: "child",
        kind: "attention",
        content: `Subagent child asks (request ${request.requestId}): Where? Use answer_subagent to answer.`,
        agentName: "explorer",
    }]);
    await localAnswerSubagent(reg, "parent", { type: "answer_subagent", subagentId: "child", requestId: request.requestId, answer: "Aft" });
    await pending;
});

test("@core child question is answered only by its direct parent and settles once", async () => {
    const reg = fixture();
    const pending = localAskParent(reg, "child", { type: "ask_parent", question: "Where is the map?" }, new AbortController().signal);
    const request = reg.childQuestions.get("parent", "child")!;
    const effect = { type: "answer_subagent" as const, subagentId: "child", requestId: request.requestId, answer: "Aft" };
    expect((await localAnswerSubagent(reg, "other", effect)).isError).toBe(true);
    expect((await localAnswerSubagent(reg, "parent", { ...effect, requestId: "wrong" })).isError).toBe(true);
    expect((await localAnswerSubagent(reg, "parent", effect)).isError).toBe(false);
    expect(JSON.parse((await pending).output)).toEqual({ answer: "Aft" });
    expect(JSON.parse((await localAnswerSubagent(reg, "parent", effect)).output)).toMatchObject({ status: "already_answered" });
    const next = localAskParent(reg, "child", { type: "ask_parent", question: "Which mast?" }, new AbortController().signal);
    const nextRequest = reg.childQuestions.get("parent", "child")!;
    await localAnswerSubagent(reg, "parent", { ...effect, requestId: nextRequest.requestId });
    await next;
    expect((await localAnswerSubagent(reg, "parent", effect)).isError).toBe(true);
});

test("@core a second ask_parent while one is open returns an error and leaves the first waiting", async () => {
    const reg = fixture();
    const first = localAskParent(reg, "child", { type: "ask_parent", question: "Where is the map?" }, new AbortController().signal);
    const second = await localAskParent(reg, "child", { type: "ask_parent", question: "Which mast?" }, new AbortController().signal);
    expect(second.isError).toBe(true);
    expect(JSON.parse(second.output)).toEqual({ error: "question_already_open" });
    const request = reg.childQuestions.get("parent", "child")!;
    expect(request.question).toBe("Where is the map?");
    const answer = await localAnswerSubagent(reg, "parent", { type: "answer_subagent", subagentId: "child", requestId: request.requestId, answer: "Aft" });
    expect(answer.isError).toBe(false);
    expect(JSON.parse((await first).output)).toEqual({ answer: "Aft" });
});

test("@core child abort cancels its question", async () => {
    const reg = fixture();
    const controller = new AbortController();
    const pending = localAskParent(reg, "child", { type: "ask_parent", question: "Where?" }, controller.signal);
    const request = reg.childQuestions.get("parent", "child")!;
    controller.abort();
    expect(JSON.parse((await pending).output)).toEqual({ error: "cancelled" });
    expect(reg.childQuestions.get("parent", "child")).toBeUndefined();
    const late = await localAnswerSubagent(reg, "parent", { type: "answer_subagent", subagentId: "child", requestId: request.requestId, answer: "Aft" });
    expect(JSON.parse(late.output)).toMatchObject({ status: "cancelled" });
});

test("@core a timed out child question returns the approved timeout text", async () => {
    const originalSetTimeout = globalThis.setTimeout;
    let fire: (() => void) | undefined;
    globalThis.setTimeout = ((callback: () => void) => {
        fire = callback;
        return originalSetTimeout(() => {}, 60_000);
    }) as typeof setTimeout;
    try {
        const reg = fixture();
        const pending = localAskParent(reg, "child", { type: "ask_parent", question: "Where?" }, new AbortController().signal);
        const request = reg.childQuestions.get("parent", "child")!;
        fire!();
        const outcome = await pending;
        expect(outcome).toEqual({
            kind: "output",
            isError: true,
            output: "No answer within five minutes. Continue on a stated assumption, or finish and report the open question. Your parent may still reply later.",
        });
        expect(reg.childQuestions.get("parent", "child")).toBeUndefined();
        const late = await localAnswerSubagent(reg, "parent", { type: "answer_subagent", subagentId: "child", requestId: request.requestId, answer: "Aft" });
        expect(late.isError).toBe(false);
        expect(JSON.parse(late.output)).toMatchObject({ status: "timed_out" });
    } finally {
        globalThis.setTimeout = originalSetTimeout;
    }
});

test("@core a question that cannot be delivered ends at once", async () => {
    const reg = fixture();
    (reg as any).subagentSessions = { notifyParent: async () => false };
    const outcome = await localAskParent(reg, "child", { type: "ask_parent", question: "Where?" }, new AbortController().signal);
    expect(JSON.parse(outcome.output)).toEqual({ error: "parent_unavailable" });
    expect(reg.childQuestions.has("child")).toBe(false);
});
