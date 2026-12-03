import { expect, test } from "bun:test";

import {
    FULL_SUMMARY_MODEL_SLOT,
    fullSummaryStrategy,
    MAX_SUMMARY_WORDS,
    MIN_NOTE_TOKENS,
    summaryWordBudget,
} from "../../src/engine/compaction-full-summary.ts";
import { CompactionRejectedError } from "../../src/engine/compaction.ts";
import {
    CompletionUnavailableError,
    type CompleteText,
} from "../../src/engine/completion-service.ts";
import { emptyUsage, type ModelMessage } from "../../src/model/types.ts";

test("the word budget is capped however much room the window has", async () => {
    const { words } = await compact(span(), () => "the note", 200_000);

    expect(words).toBe(MAX_SUMMARY_WORDS);
    expect(summaryWordBudget(90_000)).toBe(MAX_SUMMARY_WORDS);
    expect(summaryWordBudget(2_000)).toBeLessThan(MAX_SUMMARY_WORDS);
});

test("the projection places the history before the labelled summary", async () => {
    const { proposal } = await compact(span(), () => "the note");

    expect(proposal.projection.length).toBe(2);
    expect(text(proposal.projection[0])).toStartWith("This session has been compacted.");
    const message = proposal.projection[1];
    expect(message?.role).toBe("user");
    expect(text(message)).toContain("summary of the earlier part");
    expect(text(message)).toContain("the note");
});

test("no assistant turn is invented to carry the summary", async () => {
    const { proposal } = await compact(span(), () => "the note");

    expect(
        proposal.projection.some((message) => message.role === "assistant"),
    ).toBe(false);
});

test("the transcript carries every message in the span", async () => {
    const { prompt } = await compact(span(), () => "the note");

    expect(prompt).toContain("first question");
    expect(prompt).toContain("an answer");
    expect(prompt).toContain("read");
    expect(prompt).toContain("file contents");
    expect(prompt).toContain("last question");
});

test("an oversized tool result is clamped, and the clamp says so", async () => {
    const messages: ModelMessage[] = [
        user("do it"),
        {
            role: "tool_result",
            toolCallId: "call_1",
            toolName: "bash",
            content: [{
                type: "text",
                text: `START${"x".repeat(20_000)}FINISH`,
            }],
            isError: false,
        },
    ];
    const { prompt } = await compact(messages, () => "the note");

    expect(prompt).toContain("characters omitted");
    // Tail-biased, because a command's outcome is at its end.
    expect(prompt).toContain("START");
    expect(prompt).toContain("FINISH");
});

test("an empty summary is refused rather than appended", async () => {
    await expect(compact(span(), () => "   ")).rejects.toBeInstanceOf(
        CompactionRejectedError,
    );
});

test("a missing model slot is refused before any transcript is built", async () => {
    await expect(
        fullSummaryStrategy.compact(
            { messages: span(), targetTokens: 2_000, models: {} },
            new AbortController().signal,
        ),
    ).rejects.toBeInstanceOf(CompactionRejectedError);
});

test("an unavailable model stays unavailable, not a rejection", async () => {
    // The scheduler tells these apart: one says the strategy answered badly,
    // the other says no model answered at all.
    await expect(
        compact(span(), () => {
            throw new CompletionUnavailableError("no route");
        }),
    ).rejects.toBeInstanceOf(CompletionUnavailableError);
});

test("the word budget stays under the token target it will be checked against", async () => {
    const { words } = await compact(span(), () => "the note", 3_000);

    expect(words).toBeGreaterThan(0);
    expect(words).toBeLessThan(3_000);
});

test("the heading and the file list come off the target before the note is sized", async () => {
    // The strategy writes both, and the target has to hold all three. Sizing
    // the note to the whole target is how a boundary attempt that measured as viable
    // comes back over it.
    const small = await compact(span(), () => "the note", 900);
    const large = await compact(span(), () => "the note", 2_000);

    expect(small.words).toBeLessThan(summaryWordBudget(900));
    expect(large.words).toBeLessThan(summaryWordBudget(2_000));
});

test("a target too small to hold a note is refused as room related", async () => {
    // Rejected rather than attempted: a looser boundary attempt has the room, and it is
    // the only thing that recovers.
    const error = await compact(span(), () => "the note", MIN_NOTE_TOKENS)
        .then(() => undefined, (thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(CompactionRejectedError);
    expect((error as CompactionRejectedError).roomRelated).toBe(true);
});

async function compact(
    messages: readonly ModelMessage[],
    respond: () => string,
    targetTokens = 2_000,
): Promise<{
    proposal: Awaited<ReturnType<typeof fullSummaryStrategy.compact>>;
    prompt: string;
    words: number;
}> {
    let prompt = "";
    const complete: CompleteText = async (request) => {
        const block = request.messages[0]?.content[0];
        prompt = block !== undefined && block.type === "text" ? block.text : "";
        return { text: respond(), model: "test" };
    };
    const proposal = await fullSummaryStrategy.compact(
        {
            messages,
            targetTokens,
            models: { [FULL_SUMMARY_MODEL_SLOT]: complete },
        },
        new AbortController().signal,
    );
    const match = /at most (\d+) words/.exec(prompt);
    return { proposal, prompt, words: Number(match?.[1] ?? 0) };
}

function span(): ModelMessage[] {
    return [
        user("first question"),
        {
            role: "assistant",
            content: [
                { type: "text", text: "an answer" },
                { type: "tool_call", id: "call_1", name: "read", input: {} },
            ],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "tool_use",
        },
        {
            role: "tool_result",
            toolCallId: "call_1",
            toolName: "read",
            // Long enough that both question copies fit within a quarter of the span.
            content: [{ type: "text", text: "file contents\n" + "line of the file\n".repeat(120) }],
            isError: false,
        },
        user("last question"),
    ];
}

function user(text: string): ModelMessage {
    return { role: "user", content: [{ type: "text", text }] };
}

function text(message: ModelMessage | undefined): string {
    const block = message?.content[0];
    return block !== undefined && block.type === "text" ? block.text : "";
}

test("a word cap lowers the note budget and never raises it", () => {
    expect(summaryWordBudget(90_000, 250)).toBe(250);
    // The cap is a ceiling, not a target: a room-derived budget already under
    // it stays where it is.
    expect(summaryWordBudget(2_000, MAX_SUMMARY_WORDS))
        .toBe(summaryWordBudget(2_000));
});
