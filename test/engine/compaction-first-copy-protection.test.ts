import { expect, test } from "bun:test";

import { fullSummaryStrategy, FULL_SUMMARY_MODEL_SLOT } from "../../src/engine/compaction-full-summary.ts";
import { selectHistory } from "../../src/engine/compaction-history.ts";
import { emptyUsage, type ModelMessage, type UserMessage } from "../../src/model/types.ts";

function texts(message: ModelMessage | undefined): string[] {
    return message?.content.flatMap((block) => block.type === "text" ? [block.text] : []) ?? [];
}

function user(text: string, arrivedDuringTurn = false): UserMessage {
    return { role: "user", content: [{ type: "text", text }], ...(arrivedDuringTurn ? { arrivedDuringTurn: true } : {}) };
}

function assistant(stopReason: "stop" | "tool_use"): ModelMessage {
    return {
        role: "assistant", content: [{ type: "text", text: "The crow checks the chart." }],
        source: { provider: "test", api: "test", model: "test" }, usage: emptyUsage(), stopReason,
    };
}

test("@core first history copy is protected when the first prompt was carried", async () => {
    const prompt = user("Crow plots the route. " + "P".repeat(300));
    const steer = user("Crow changes the flag. " + "S".repeat(300), true);
    const models = { [FULL_SUMMARY_MODEL_SLOT]: async () => ({ text: "The crow charts the course.", model: "test" }) };
    const signal = new AbortController().signal;
    // Never copied; it keeps the quarter-of-span copy limit from binding.
    const padding: ModelMessage = {
        role: "assistant", content: [{ type: "text", text: "P".repeat(16_000) }],
        source: { provider: "test", api: "test", model: "test" }, usage: emptyUsage(), stopReason: "tool_use",
    };
    const first = await fullSummaryStrategy.compact({
        messages: [prompt, assistant("tool_use"), steer, assistant("tool_use"), padding],
        targetTokens: 8_000, models, carriedMessageIndex: 0,
    }, signal);
    expect(texts(first.projection[0])).toContain(`User:\n${texts(steer)[0]}`);
    expect(texts(first.projection[0])).not.toContain(`User:\n${texts(prompt)[0]}`);

    const second = await fullSummaryStrategy.compact({
        messages: [...first.projection, prompt, assistant("stop"), padding],
        previousProjectionCount: first.projection.length, targetTokens: 8_000, models,
    }, signal);
    const history = second.projection[0] as UserMessage;
    const steerCopy = `User:\n${texts(steer)[0]}`;
    const promptCopy = `User:\n${texts(prompt)[0]}`;
    const copies = texts(history);
    expect(copies.indexOf(steerCopy)).toBeGreaterThan(0);
    expect(copies.indexOf(promptCopy)).toBeGreaterThan(copies.indexOf(steerCopy));

    const selected = selectHistory([], history, 400, undefined, undefined, true);
    const constrained = texts(selected.message);
    expect(constrained).toContain(steerCopy);
    expect(constrained).not.toContain(promptCopy);
    expect(constrained).toContain("[2 earlier messages omitted here.]");
});
