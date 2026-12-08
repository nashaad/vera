import { expect, test } from "bun:test";

import { parseAgentUpdate, parseAgentUpdateFrame } from "../../src/host/agent-update-wire.ts";

test("history carries structured unsent prompts and rejects malformed facts", () => {
    const history = {
        type: "history" as const, seq: 0, entries: [],
        unsentPrompts: [{ content: "Inspect the deck", attachmentIds: ["image-1"] }],
    };
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({ ...history, unsentPrompts: [{ content: 4 }] })).toBeUndefined();
    expect(parseAgentUpdate({ ...history, unsentPrompts: [{ content: "deck", attachmentIds: [4] }] })).toBeUndefined();
    expect(parseAgentUpdateFrame({ type: "future_update", seq: 1 })).toEqual({ kind: "unknown", seq: 1 });
});

test("history carries a forwarded label on an unsent prompt", () => {
    const forwarded = { content: "the tide turns at noon", from: "project_chat" as const };
    const history = {
        type: "history" as const, seq: 0, entries: [],
        unsentPrompts: [{ content: "", forwarded }],
    };
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({
        ...history,
        unsentPrompts: [{ content: "", forwarded: { content: 4, from: "project_chat" } }],
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...history,
        unsentPrompts: [{ content: "", forwarded: { content: "words", from: "elsewhere" } }],
    })).toBeDefined();
    expect(parseAgentUpdate({
        ...history,
        unsentPrompts: [{ content: "", forwarded: { content: "words", from: "" } }],
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...history,
        unsentPrompts: [{ content: "words", sourceAgentId: "coordinator-1" }],
    })).toBeDefined();
    expect(parseAgentUpdate({
        ...history,
        unsentPrompts: [{ content: "words", sourceAgentId: "" }],
    })).toBeUndefined();
});

test("prompt queue items carry a forwarded label", () => {
    const forwarded = { content: "the tide turns at noon", from: "project_chat" as const };
    const queue = {
        type: "prompt_queue" as const,
        seq: 2,
        queue: {
            draining: false,
            prompts: [{ content: "check the sails", forwarded, state: "held" as const }],
        },
    };
    expect(parseAgentUpdate(queue)).toEqual(queue);
    expect(parseAgentUpdate({
        ...queue,
        queue: {
            draining: false,
            prompts: [{ content: "check the sails", forwarded: { content: "words" }, state: "held" }],
        },
    })).toBeUndefined();
});

test("prompt admission validates its acknowledgement and rejection", () => {
    const accepted = { type: "prompt_admission" as const, seq: 1, requestId: "one", content: "deck", status: "accepted" as const };
    expect(parseAgentUpdate(accepted)).toEqual(accepted);
    expect(parseAgentUpdate({ ...accepted, status: "rejected", reason: "Could not save the queued prompt." })).toBeDefined();
    expect(parseAgentUpdate({ ...accepted, status: "rejected" })).toBeUndefined();
    expect(parseAgentUpdate({ ...accepted, requestId: 3 })).toBeUndefined();
});
