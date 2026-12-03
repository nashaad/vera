import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fullSummaryStrategy, FULL_SUMMARY_MODEL_SLOT } from "../../src/engine/compaction-full-summary.ts";
import { compactSession } from "../../src/engine/compaction-scheduler.ts";
import { measureMessages } from "../../src/engine/context-measurement.ts";
import { emptyUsage, type ModelMessage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const prompt = "Crow plots the course to the hidden cove.";

function assistant(stopReason: "stop" | "tool_use"): ModelMessage {
    return {
        role: "assistant", content: [{ type: "text", text: "Chart detail ".repeat(1000) }],
        source: { provider: "test", api: "test", model: "test" },
        usage: emptyUsage(), stopReason,
    };
}

test("@core repeated compactions carry a running prompt once, then copy it into history", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-repeat-carry-"));
    try {
        const store = await SessionStore.create(join(directory, "session.jsonl"), {
            sessionId: "crow", cwd: directory,
        });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: prompt }] });
        for (let step = 0; step < 4; step += 1) {
            await store.appendMessage(assistant(step === 3 ? "stop" : "tool_use"));
            const result = await compactSession({
                store, strategy: fullSummaryStrategy, retainedUserTurns: 0,
                models: { [FULL_SUMMARY_MODEL_SLOT]: async () => ({ text: "The crow charts the course.", model: "test", provider: "test" }) },
            }, {
                tokens: measureMessages(store.modelContext()), capacity: 40_000,
                estimated: true, overheadTokens: 0,
            }, new AbortController().signal);
            expect(result.outcome).toBe("compacted");
            const projection = store.latestCompaction()!.projection;
            const occurrences = projection.flatMap((message) => message.content.flatMap((block) =>
                block.type === "text" && block.text.includes(prompt) ? [block.text] : []));
            expect(occurrences).toHaveLength(1);
            expect(occurrences[0]).toBe(step === 3 ? `User:\n${prompt}` : prompt);
            expect(projection.some((message) => message.role === "user" && message.internal !== true
                && message.content.some((block) => block.type === "text" && block.text === prompt)))
                .toBe(step < 3);
        }
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
