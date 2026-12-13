import { expect, test } from "bun:test";

import { PromptRequestIds } from "../../src/host/prompt-request-ids.ts";

function submit(ids: PromptRequestIds, content: string, requestId?: string, forwarded?: string): void {
    ids.recordPrompt({ content, ...(requestId === undefined ? {} : { requestId }), ...(forwarded === undefined ? {} : { forwarded }) });
}

test("a single prompt names its turn", () => {
    const ids = new PromptRequestIds();
    submit(ids, "hi", "r1");
    ids.userPrompt("hi", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r1" });
});

test("queued prompts each name their own turn", () => {
    const ids = new PromptRequestIds();
    submit(ids, "a", "r1");
    submit(ids, "b", "r2");
    ids.userPrompt("a", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r1" });
    ids.userPrompt("b", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r2" });
});

test("several prompts joined into one turn are listed in order", () => {
    const ids = new PromptRequestIds();
    submit(ids, "a", "r1");
    submit(ids, "b", "r2");
    submit(ids, "c", "r3");
    ids.userPrompt("a", false);
    ids.userPrompt("b", false);
    ids.userPrompt("c", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r1", joinedRequestIds: ["r2", "r3"] });
});

test("a prompt without a requestId between two with one keeps the others aligned", () => {
    const ids = new PromptRequestIds();
    submit(ids, "a", "r1");
    submit(ids, "b");
    submit(ids, "c", "r3");
    ids.userPrompt("a", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r1" });
    ids.userPrompt("b", false);
    expect(ids.finishTurn()).toEqual({});
    ids.userPrompt("c", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r3" });
});

test("equal texts are claimed in submission order", () => {
    const ids = new PromptRequestIds();
    submit(ids, "x", "r1");
    submit(ids, "x", "r2");
    ids.userPrompt("x", false);
    ids.userPrompt("x", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r1", joinedRequestIds: ["r2"] });
});

test("a rejected admission removes the last prompt with that requestId", () => {
    const ids = new PromptRequestIds();
    submit(ids, "a", "r1");
    submit(ids, "a", "r2");
    ids.rejectPrompt("r2");
    ids.userPrompt("a", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r1" });
    ids.userPrompt("a", false);
    expect(ids.finishTurn()).toEqual({});
});

test("a withdrawn prompt is removed from the end of the queue", () => {
    const ids = new PromptRequestIds();
    submit(ids, "a", "r1");
    submit(ids, "a", "r2");
    ids.withdrawPrompt("r2");
    ids.userPrompt("a", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r1" });
    ids.userPrompt("a", false);
    expect(ids.finishTurn()).toEqual({});
});

test("a failed queue save removes the last prompt that has no requestId", () => {
    const ids = new PromptRequestIds();
    submit(ids, "a");
    submit(ids, "b", "r2");
    submit(ids, "c");
    ids.saveFailed();
    ids.userPrompt("a", false);
    expect(ids.finishTurn()).toEqual({});
    ids.userPrompt("b", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r2" });
    ids.userPrompt("c", false);
    expect(ids.finishTurn()).toEqual({});
});

test("a delivery turn names no request and does not claim a waiting prompt", () => {
    const ids = new PromptRequestIds();
    submit(ids, "a", "r1");
    ids.deliveryTurnStarted();
    expect(ids.finishTurn()).toEqual({});
    ids.userPrompt("a", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r1" });
});

test("an aborted or failing turn still ends its request", () => {
    const ids = new PromptRequestIds();
    submit(ids, "a", "r1");
    ids.userPrompt("a", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r1" });
    submit(ids, "b", "r2");
    expect(ids.finishTurn()).toEqual({ requestId: "r2" });
});

test("clearing pending prompts drops unclaimed requests", () => {
    const ids = new PromptRequestIds();
    submit(ids, "a", "r1");
    ids.clearPending();
    expect(ids.finishTurn()).toEqual({});
});

test("a prompt with content and forwarded text names one turn across its two turn starts", () => {
    const ids = new PromptRequestIds();
    submit(ids, "own text", "r1", "forwarded text");
    ids.userPrompt("forwarded text", true);
    ids.userPrompt("own text", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r1" });
});

test("a content plus forwarded prompt joining a running turn lists its requestId once", () => {
    const ids = new PromptRequestIds();
    submit(ids, "first", "r0");
    ids.userPrompt("first", false);
    submit(ids, "own text", "r1", "forwarded text");
    ids.userPrompt("forwarded text", true);
    ids.userPrompt("own text", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r0", joinedRequestIds: ["r1"] });
});

test("a forwarded-only prompt is named by its forwarded update and ignored by a plain one", () => {
    const ids = new PromptRequestIds();
    submit(ids, "", "r1", "forwarded only");
    ids.userPrompt("forwarded only", false);
    expect(ids.finishTurn()).toEqual({});
    ids.userPrompt("forwarded only", true);
    expect(ids.finishTurn()).toEqual({ requestId: "r1" });
});

test("a forwarded update with no matching prompt does not open a turn", () => {
    const ids = new PromptRequestIds();
    submit(ids, "plain", "r1");
    ids.userPrompt("unknown", true);
    ids.userPrompt("plain", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r1" });
});

test("a forwarded text equal to another prompt's own text is matched by kind", () => {
    const ids = new PromptRequestIds();
    submit(ids, "x", "r2");
    submit(ids, "", "r1", "x");
    ids.userPrompt("x", true);
    expect(ids.finishTurn()).toEqual({ requestId: "r1" });
    ids.userPrompt("x", false);
    expect(ids.finishTurn()).toEqual({ requestId: "r2" });
});

test("a turn uses the latest schema its prompts carried, and the next turn starts without one", () => {
    const ids = new PromptRequestIds();
    const first = { type: "object" };
    const second = { type: "array" };
    ids.recordPrompt({ content: "a", outputSchema: first });
    ids.recordPrompt({ content: "b", outputSchema: second });
    ids.recordPrompt({ content: "c" });
    ids.recordPrompt({ content: "d" });
    ids.userPrompt("a", false);
    expect(ids.outputSchema).toBe(first);
    ids.userPrompt("b", false);
    ids.userPrompt("c", false);
    expect(ids.outputSchema).toBe(second);
    ids.finishTurn();
    ids.userPrompt("d", false);
    expect(ids.outputSchema).toBeUndefined();
});

test("a withdrawn prompt takes its schema with it", () => {
    const ids = new PromptRequestIds();
    ids.recordPrompt({ content: "a", requestId: "r1", outputSchema: { type: "object" } });
    ids.withdrawPrompt("r1");
    ids.deliveryTurnStarted();
    expect(ids.outputSchema).toBeUndefined();
});
