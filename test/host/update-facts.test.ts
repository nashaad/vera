import { expect, test } from "bun:test";

import type { EngineEvent } from "../../src/engine/events.ts";
import type { AgentUpdate } from "../../src/engine/protocol.ts";
import { EngineUpdateFacts } from "../../src/host/update-facts.ts";

function startEvent(id: string, name: string, input: Record<string, unknown>): EngineEvent {
    return { type: "tool_execution_started", toolCall: { type: "tool_call", id, name, input } } as unknown as EngineEvent;
}

function finishEvent(id: string, name: string, input: Record<string, unknown>, output: string, isError = false): EngineEvent {
    return {
        type: "tool_execution_finished",
        toolCall: { type: "tool_call", id, name, input },
        result: { role: "tool", toolCallId: id, toolName: name, content: [{ type: "text", text: output }], isError },
        durationMs: 1,
    } as unknown as EngineEvent;
}

function turnEvent(text: string): EngineEvent {
    return {
        type: "turn_finished",
        message: { role: "assistant", content: [{ type: "text", text }] },
    } as unknown as EngineEvent;
}

const started = (tool: string, args: Record<string, unknown>): AgentUpdate =>
    ({ type: "tool_started", tool, args, seq: 0 }) as unknown as AgentUpdate;
const finished = (tool: string, output: string, isError = false): AgentUpdate =>
    ({ type: "tool_finished", tool, output, isError, seq: 0 }) as unknown as AgentUpdate;
const turnDone = (): AgentUpdate => ({ type: "turn_finished", seq: 0 }) as unknown as AgentUpdate;

test("tool_started pairs parallel same-tool calls by their arguments", () => {
    const facts = new EngineUpdateFacts();
    facts.observe(startEvent("call_a", "read", { path: "a" }));
    facts.observe(startEvent("call_b", "read", { path: "b" }));
    expect(facts.annotate(started("read", { path: "a" }))).toMatchObject({ toolCallId: "call_a" });
    expect(facts.annotate(started("read", { path: "b" }))).toMatchObject({ toolCallId: "call_b" });
});

test("tool_started pairs identical calls in event order", () => {
    const facts = new EngineUpdateFacts();
    facts.observe(startEvent("call_1", "read", { path: "x" }));
    facts.observe(startEvent("call_2", "read", { path: "x" }));
    expect(facts.annotate(started("read", { path: "x" }))).toMatchObject({ toolCallId: "call_1" });
    expect(facts.annotate(started("read", { path: "x" }))).toMatchObject({ toolCallId: "call_2" });
});

test("an event without an update is skipped rather than shifting later pairs", () => {
    const facts = new EngineUpdateFacts();
    facts.observe(startEvent("call_lost", "read", { path: "a" }));
    facts.observe(startEvent("call_b", "read", { path: "b" }));
    expect(facts.annotate(started("read", { path: "b" }))).toMatchObject({ toolCallId: "call_b" });
});

test("an update without a matching event carries no fields and leaves the queue alone", () => {
    const facts = new EngineUpdateFacts();
    const update = started("read", { path: "z" });
    expect(facts.annotate(update)).toEqual(update);
    facts.observe(startEvent("call_z", "read", { path: "z" }));
    expect(facts.annotate(started("read", { path: "z" }))).toMatchObject({ toolCallId: "call_z" });
});

test("tool_finished pairs id, truncation and subagent name from its event", () => {
    const facts = new EngineUpdateFacts();
    const input = { agent: "reviewer" };
    facts.observe({
        ...(finishEvent("call_s", "subagent", input, "ok") as object),
        truncation: { originalBytes: 90_000, retainedBytes: 4_096, spillPath: "/tmp/spill" },
    } as EngineEvent);
    expect(facts.annotate(finished("subagent", "ok"))).toEqual({
        type: "tool_finished", tool: "subagent", output: "ok", isError: false, seq: 0,
        toolCallId: "call_s",
        truncation: { originalBytes: 90_000, retainedBytes: 4_096, spillPath: "/tmp/spill" },
        agentName: "reviewer",
    } as unknown as AgentUpdate);
});

test("tool_finished omits agentName for non-subagent tools and empty agent names", () => {
    const facts = new EngineUpdateFacts();
    facts.observe(finishEvent("call_r", "read", { agent: "reviewer" }, "text"));
    facts.observe(finishEvent("call_e", "subagent", { agent: "" }, "text"));
    const annotated = facts.annotate(finished("read", "text")) as unknown as Record<string, unknown>;
    expect(annotated.agentName).toBeUndefined();
    expect(annotated.toolCallId).toBe("call_r");
    expect(facts.annotate(finished("subagent", "text"))).not.toHaveProperty("agentName");
});

test("turn_finished carries final text and clears leftover tool entries", () => {
    const facts = new EngineUpdateFacts();
    facts.observe(startEvent("call_a", "read", { path: "a" }));
    facts.observe(turnEvent("Done."));
    expect(facts.annotate(turnDone())).toMatchObject({ finalText: "Done." });
    expect(facts.annotate(started("read", { path: "a" }))).not.toHaveProperty("toolCallId");
});

test("turn_finished omits finalText when the message has no text", () => {
    const facts = new EngineUpdateFacts();
    facts.observe(turnEvent("   "));
    expect(facts.annotate(turnDone())).not.toHaveProperty("finalText");
});

test("an empty call id is omitted from both updates", () => {
    const facts = new EngineUpdateFacts();
    facts.observe(startEvent("", "read", { path: "a" }));
    facts.observe(finishEvent("", "read", { path: "a" }, "ok"));
    expect(facts.annotate(started("read", { path: "a" }))).not.toHaveProperty("toolCallId");
    expect(facts.annotate(finished("read", "ok"))).not.toHaveProperty("toolCallId");
});
