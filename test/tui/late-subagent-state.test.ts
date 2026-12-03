import { expect, test } from "bun:test";
import { applyAgentUpdate, applyHistoryPage, beginTuiTurn, clearLateSubagentUpdates, createTuiState, isLateSubagentUpdate, queueTuiPrompt } from "../../clients/tui/state.ts";
import type { AgentUpdate, TranscriptEntry } from "../../src/engine/protocol.ts";

const notice = (id: string, kind?: "attention" | "completion" | "peer"): AgentUpdate => ({
    type: "task_notification", deliveryId: id, sourceAgentId: "crow", content: "Arrr, the map is ready", kind, seq: 1,
});
function finished() {
    let state = beginTuiTurn(createTuiState(), "Find the treasure");
    state = applyAgentUpdate(state, { type: "assistant_delta", text: "The treasure is aboard", seq: 1 });
    return applyAgentUpdate(state, { type: "turn_finished", seq: 2 });
}
const delivery = (id: string): TranscriptEntry => ({ kind: "delivery", id: `row-${id}`, deliveryId: id, sourceAgentId: "crow", deliveryKind: "attention", content: "Arrr, the map is ready" });

test("message all uses its origin and preserves exact text live and in history", () => {
    const content = "  Hoist the sails\n\nArrr, the map is ready  \n";
    const cases = [
        { facts: { type: "message_all", origin: "session", from: "Crow", session_id: "self" }, label: "Sent to all" },
        { facts: { type: "message_all", origin: "session", from: "Lookout", session_id: "other" }, label: "From Lookout, sent to all" },
        { facts: { type: "message_all", origin: "work", from: "ignored" }, label: "From Work, sent to all" },
        { facts: { type: "message_all", origin: "new_chat", from: "ignored" }, label: "From New Chat, sent to all" },
    ] as const;
    for (const { facts, label } of cases) {
        const initial = { ...finished(), sessionId: "self" };
        const update = { type: "task_notification", deliveryId: "all", sourceAgentId: "crow", kind: "attention", content, facts, seq: 1 } as AgentUpdate;
        expect(isLateSubagentUpdate(initial, update)).toBe(false);
        const live = applyAgentUpdate(initial, update);
        expect(live.lateSubagentUpdates).toBeUndefined();
        expect(live.entries.at(-1)?.text).toBe(`${label}\n${content}`);
        const row = { kind: "delivery", id: "row-all", deliveryId: "all", sourceAgentId: "crow", deliveryKind: "attention", content, facts } as TranscriptEntry;
        const history = applyAgentUpdate({ ...createTuiState(), sessionId: "self" }, { type: "history", entries: [row], seq: 1 });
        expect(history.entries.at(-1)?.text).toBe(`${label}\n${content}`);
        const paged = applyHistoryPage(applyAgentUpdate({ ...createTuiState(), sessionId: "self" }, { type: "history", entries: [{ kind: "user", id: "new", text: "Ahoy" }], page: { pageVersion: 1, hasMore: true, olderBefore: "new" }, seq: 1 }), { before: "new", entries: [row], page: { pageVersion: 1, hasMore: false } });
        expect(paged.entries.find((entry) => entry.kind === "notification")?.text).toBe(`${label}\n${content}`);
    }
});

test("ordinary peer delivery remains unchanged", () => {
    const state = applyAgentUpdate(createTuiState(), notice("peer", "peer"));
    expect(state.entries.at(-1)?.text).toBe("Message from crow");
});

test("before reply and during a turn are not late", () => {
    let state = applyAgentUpdate(createTuiState(), { type: "status", state: "idle", seq: 1 });
    expect(isLateSubagentUpdate(state, notice("one"))).toBe(false);
    state = beginTuiTurn(state, "Find the treasure");
    state = applyAgentUpdate(state, { type: "assistant_delta", text: "Arrr", seq: 2 });
    expect(isLateSubagentUpdate(state, notice("two"))).toBe(false);
});

test("an interrupted or tool-only turn does not finish a reply", () => {
    const started = applyAgentUpdate(beginTuiTurn(createTuiState(), "Find the treasure"), {
        type: "assistant_delta", text: "The crow is checking the map", seq: 1,
    });
    for (const finish of [
        { type: "turn_finished", outcome: "aborted", seq: 2 },
        { type: "turn_finished", outcome: "error", seq: 2 },
        { type: "turn_finished", error: "The crow lost the map", seq: 2 },
        { type: "turn_finished", empty: true, seq: 2 },
    ] as const) {
        expect(isLateSubagentUpdate(applyAgentUpdate(started, finish), notice("late"))).toBe(false);
    }
    const withTool = applyAgentUpdate(started, {
        type: "tool_started", tool: "read", args: { path: "crow-map.md" }, seq: 2,
    });
    const noReply = applyAgentUpdate(withTool, { type: "turn_finished", seq: 3 });
    expect(isLateSubagentUpdate(noReply, notice("late"))).toBe(false);
});

test("peer and extension notifications are excluded", () => {
    const state = finished();
    expect(isLateSubagentUpdate(state, notice("peer", "peer"))).toBe(false);
    expect(isLateSubagentUpdate(state, { ...notice("extension"), sourceKind: "extension" } as AgentUpdate)).toBe(false);
});

test("attention and completion coalesce and preserve full message", () => {
    let state = applyAgentUpdate(finished(), notice("one", "attention"));
    state = applyAgentUpdate(state, notice("two"));
    expect(state.lateSubagentUpdates).toEqual({ count: 2, attention: 1 });
    expect(state.entries.at(-2)?.text).toBe("Subagent update after the reply, may be out of date\ncrow:\nArrr, the map is ready");
    expect(state.entries.at(-1)?.text).toContain("Subagent completion after the reply");
    expect(clearLateSubagentUpdates(state).lateSubagentUpdates).toBeUndefined();
});

test("duplicate delivery does not count twice", () => {
    let state = applyAgentUpdate(finished(), notice("one", "attention"));
    expect(isLateSubagentUpdate(state, notice("one", "attention"))).toBe(false);
    state = applyAgentUpdate(state, notice("one", "attention"));
    expect(state.lateSubagentUpdates).toEqual({ count: 1, attention: 1 });
});

test("history refresh and paging retain live delivery identity", () => {
    let state = applyAgentUpdate(finished(), notice("one", "attention"));
    state = applyAgentUpdate(state, { type: "history", entries: [delivery("one")], page: { pageVersion: 1, hasMore: true, olderBefore: "row-one" }, seq: 3 });
    expect(state.entries.find((entry) => entry.kind === "notification")?.text).toContain("Subagent update after the reply");
    state = applyHistoryPage(state, { before: "row-one", entries: [{ kind: "user", id: "old", text: "Hoist the sails" }], page: { pageVersion: 1, hasMore: false } });
    expect(isLateSubagentUpdate(state, notice("one", "attention"))).toBe(false);
    expect(state.lateSubagentUpdates).toEqual({ count: 1, attention: 1 });
    expect(state.entries.find((entry) => entry.kind === "notification")?.text).toContain("Subagent update after the reply");
});

test("a stale history refresh retains a late delivery until history catches up", () => {
    let state = applyAgentUpdate(finished(), notice("one", "attention"));
    const reply: TranscriptEntry = { kind: "assistant", text: "The treasure is aboard" };
    state = applyAgentUpdate(state, { type: "history", entries: [reply], seq: 3 });
    expect(state.entries.filter((entry) => entry.kind === "notification")).toHaveLength(1);
    state = applyAgentUpdate(state, { type: "history", entries: [reply, delivery("one")], seq: 4 });
    const notices = state.entries.filter((entry) => entry.kind === "notification");
    expect(notices).toHaveLength(1);
    expect(notices[0]?.text).toContain("Subagent update after the reply, may be out of date");
});

test("new and queued prompts reset boundary and pending count", () => {
    const state = applyAgentUpdate(finished(), notice("one"));
    for (const next of [beginTuiTurn(state, "Hoist the sails"), queueTuiPrompt(state, "Hoist the sails"), applyAgentUpdate(state, { type: "user_prompt", content: "Hoist the sails", seq: 4 })]) {
        expect(next.finishedReply).toBe(false);
        expect(next.lateSubagentUpdates).toBeUndefined();
    }
});

test("history needs finished timing to establish a boundary", () => {
    const unknown = applyAgentUpdate(createTuiState(), { type: "history", entries: [{ kind: "assistant", text: "Arrr" }], seq: 1 });
    expect(isLateSubagentUpdate(unknown, notice("one"))).toBe(false);
    const known = applyAgentUpdate(createTuiState(), { type: "history", entries: [{ kind: "assistant", text: "Arrr", turnTiming: { finishedAt: 2, durationMs: 1 } }], seq: 1 });
    expect(isLateSubagentUpdate(known, notice("two"))).toBe(true);
    const blank = applyAgentUpdate(createTuiState(), { type: "history", entries: [{ kind: "assistant", text: "\n", turnTiming: { finishedAt: 2, durationMs: 1 } }], seq: 1 });
    expect(isLateSubagentUpdate(blank, notice("three"))).toBe(false);
});
