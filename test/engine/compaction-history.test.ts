import { expect, test } from "bun:test";
import { selectHistory } from "../../src/engine/compaction-history.ts";
import { fullSummaryStrategy, FULL_SUMMARY_MODEL_SLOT } from "../../src/engine/compaction-full-summary.ts";
import { measureMessages } from "../../src/engine/context-measurement.ts";
import { dropOldestStrategy } from "../../src/engine/compaction-drop-oldest.ts";
import { validateProposal } from "../../src/engine/compaction.ts";
import { emptyUsage, type ModelMessage } from "../../src/model/types.ts";
import { stillLoadedText } from "../../src/tools/on-demand.ts";

function user(text: string): ModelMessage {
    return { role: "user", content: [{ type: "text", text }] };
}

function assistant(text: string, stopReason: "stop" | "tool_use" = "stop"): ModelMessage {
    return { role: "assistant", content: [{ type: "text", text }], stopReason,
        source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage() };
}

function blocks(message: ModelMessage | undefined): string[] {
    return message?.content.flatMap((block) => block.type === "text" ? [block.text] : []) ?? [];
}

// Never copied; it keeps the quarter-of-span copy limit from binding before the limit under test.
const PADDING = assistant("P".repeat(64_000), "tool_use");

async function compact(messages: readonly ModelMessage[], targetTokens = 8_000, carriedMessageIndex?: number) {
    let prompt = "";
    let system = "";
    const proposal = await fullSummaryStrategy.compact({
        messages: [...messages, PADDING], targetTokens, sessionLogPath: "/a folder/log.jsonl", carriedMessageIndex,
        models: { [FULL_SUMMARY_MODEL_SLOT]: async (request) => {
            system = request.systemPrompt;
            prompt = blocks(request.messages[0])[0] ?? "";
            return { text: "# Task\nThe crow has a map.", model: "test" };
        } },
    }, new AbortController().signal);
    return { proposal, prompt, system };
}

test("@core copies only user messages, closing replies and answered questions", async () => {
    const messages: ModelMessage[] = [
        user("  Keep this wording.\n"),
        { role: "user", content: [{ type: "text", text: "internal" }], internal: true },
        { role: "user", content: [{ type: "text", text: "hook" }], contextSource: "session_start" },
        { role: "user", content: [{ type: "text", text: "barrier" }], compactionBarrier: true },
        assistant("not final", "tool_use"),
        { role: "assistant", stopReason: "tool_use", source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(),
            content: [{ type: "tool_call", id: "q", name: "ask_user", input: { question: "Which flag?", choices: [{ id: "red", label: "Red" }, { id: "blue", label: "Blue" }] } }] },
        { role: "tool_result", toolCallId: "q", toolName: "ask_user", content: [{ type: "text", text: '{"choice_id":"red","label":"Red","notes":"Use the old one"}' }], isError: false },
        assistant("The voyage is finished."),
    ];
    const { proposal, prompt, system } = await compact(messages);
    const history = blocks(proposal.projection[0]);
    expect(history[0]).toContain("The session log is at /a folder/log.jsonl.");
    expect(history[1]).toBe("User:\n  Keep this wording.\n");
    expect(history[2]).toBe("You asked:\nWhich flag?\nRed\nBlue\nThe user answered:\nRed\nUse the old one");
    expect(history[3]).toBe("You:\nThe voyage is finished.");
    expect(history.join("\n")).not.toContain("not final");
    expect(history.join("\n")).not.toContain("internal");
    expect(history.join("\n")).not.toContain("barrier");
    expect(prompt).toContain("## User [kept]");
    expect(prompt).toContain("## Assistant [kept]");
    expect(system).toContain("Messages marked [kept]");
});

test("a normal user prompt beginning with the history sentence is still copied", async () => {
    const result = await compact([user("This session has been compacted. What happened?")]);
    expect(blocks(result.proposal.projection[0])[1]).toBe("User:\nThis session has been compacted. What happened?");
});

test("a cut question and answer remain complete in the summarizer transcript", async () => {
    const question = "A".repeat(5_000) + "MIDDLE-QUESTION" + "Z".repeat(5_000);
    const answer = "B".repeat(5_000) + "MIDDLE-ANSWER" + "Y".repeat(5_000);
    const call: ModelMessage = { role: "assistant", stopReason: "tool_use", source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(),
        content: [{ type: "tool_call", id: "q", name: "ask_user", input: { question } }] };
    const result: ModelMessage = { role: "tool_result", toolCallId: "q", toolName: "ask_user", content: [{ type: "text", text: JSON.stringify({ custom: true, text: answer }) }], isError: false };
    const compacted = await compact([user("first"), call, result], 40_000);
    expect(compacted.prompt).toContain("## Assistant [cut]");
    expect(compacted.prompt).toContain("## User [cut]");
    expect(compacted.prompt).toContain("MIDDLE-QUESTION");
    expect(compacted.prompt).toContain("MIDDLE-ANSWER");
});

test("without a session path the intro omits its path sentence", () => {
    const selected = selectHistory([user("first")], undefined, 2_000, undefined, undefined, true);
    expect(blocks(selected.message)[0]).not.toContain("The session log is at");
});

test("long copies keep precisely the prescribed ends and carry the cut mark", async () => {
    const text = "A".repeat(3_000) + "M".repeat(62_000) + "Z".repeat(5_000);
    const { proposal, prompt } = await compact([user(text)], 40_000);
    const copy = blocks(proposal.projection[0])[1] ?? "";
    expect(copy).toBe(`User:\n${"A".repeat(3_000)}\n[62000 characters omitted here. The full message is in the session log.]\n${"Z".repeat(5_000)}`);
    expect(prompt).toContain("## User [cut]");
});

test("@core a first message too large for a 400-token target is dropped into the summary", async () => {
    const { proposal, prompt } = await compact([user("C".repeat(70_000))], 400);
    expect(proposal.projection).toHaveLength(1);
    expect(blocks(proposal.projection[0])[0]).toContain("summary of the earlier part");
    expect(prompt).toContain("## User [dropped]");
    expect(prompt).toContain("C".repeat(70_000));
});

test("@core a 400-token target with hello falls back to summary only", async () => {
    const { proposal, prompt } = await compact([user("hello")], 400);
    expect(proposal.projection).toHaveLength(1);
    expect(blocks(proposal.projection[0])[0]).toContain("summary of the earlier part");
    expect(prompt).toContain("## User [dropped]\nhello");
});

test("note headroom drops the oldest closing while retaining the copies that fit", async () => {
    const messages = [user("first"), assistant("A".repeat(100)), user("newer"), assistant("B".repeat(100))];
    const copiesAtCap = selectHistory(messages, undefined, 480, "/a folder/log.jsonl", undefined, true);
    expect(blocks(copiesAtCap.message).join("\n")).toContain("A".repeat(100));
    const { proposal, prompt } = await compact(messages, 480);
    const history = blocks(proposal.projection[0]);
    expect(history[1]).toBe("User:\nfirst");
    expect(history[2]).toBe("[1 earlier messages omitted here.]");
    expect(history[3]).toBe("User:\nnewer");
    expect(history[4]).toBe(`You:\n${"B".repeat(100)}`);
    expect(prompt).toContain(`## Assistant [dropped]\n${"A".repeat(100)}`);
    expect(prompt).toContain("at most 120 words");
});

test("oldest closings fall before user messages and consecutive gaps merge", () => {
    const selected = selectHistory([
        user("first"), assistant("A".repeat(900)), user("second"), assistant("B".repeat(900)),
        user("third"), assistant("C".repeat(900)),
    ], undefined, 1_200, undefined, undefined, true);
    const history = blocks(selected.message);
    expect(history.join("\n")).toContain("User:\nfirst");
    expect(history.join("\n")).toContain("User:\nsecond");
    expect(history.join("\n")).toContain("User:\nthird");
    expect(history.join("\n")).not.toContain("A".repeat(900));
    expect(history.join("\n")).not.toContain("B".repeat(900));
    expect(history.join("\n")).toContain("[1 earlier messages omitted here.]");
    expect(history.slice(1).reduce((n, b) => n + b.length, 0)).toBeLessThanOrEqual(1_200);
});

test("after closings, older users and exchanges drop in time order while the first fits", () => {
    const question: ModelMessage = { role: "assistant", stopReason: "tool_use", source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(),
        content: [{ type: "tool_call", id: "q", name: "ask_user", input: { question: "Q".repeat(250) } }] };
    const response: ModelMessage = { role: "tool_result", toolCallId: "q", toolName: "ask_user", isError: false,
        content: [{ type: "text", text: JSON.stringify({ custom: true, text: "answer" }) }] };
    const selected = selectHistory([user("first"), user("A".repeat(300)), question, response, user("B".repeat(300))], undefined, 400, undefined, undefined, true);
    const result = blocks(selected.message).join("\n");
    expect(result).toContain("User:\nfirst");
    expect(result).not.toContain("A".repeat(300));
    expect(result).not.toContain("Q".repeat(250));
    expect(result).toContain("B".repeat(300));
    expect(result).toContain("[2 earlier messages omitted here.]");
});

test("the copy budget is capped at twenty thousand tokens on large targets", () => {
    const messages = Array.from({ length: 120 }, (_, index) => user(`${index}:` + "x".repeat(995)));
    const selected = selectHistory(messages, undefined, 200_000, undefined, undefined, true);
    const copies = blocks(selected.message).slice(1);
    expect(copies.reduce((sum, text) => sum + text.length, 0)).toBeLessThanOrEqual(80_000);
    expect(copies.join("\n")).toContain("User:\n0:");
    expect(copies.join("\n")).toContain("earlier messages omitted here.");
});

test("attachments are omitted and mid-turn text is copied", () => {
    const messages: ModelMessage[] = [{ role: "user", arrivedDuringTurn: true, content: [
        { type: "text", text: "steer" }, { type: "image_attachment", attachmentId: "image-1" },
    ] }];
    const selected = selectHistory(messages, undefined, 2_000, undefined, undefined, true);
    expect(blocks(selected.message)[1]).toBe("User:\nsteer");
    expect(JSON.stringify(selected.message)).not.toContain("image-1");
});

test("three compactions carry copies and offer newly dropped old copies to the summarizer", async () => {
    const first = await compact([user("first request"), assistant("A".repeat(1_000))], 10_000);
    const second = await compact([...first.proposal.projection, user("second request"), assistant("B".repeat(1_000))], 10_000);
    const third = await compact([...second.proposal.projection, user("third request"), assistant("C".repeat(1_000))], 3_000);
    const history = blocks(third.proposal.projection[0]).join("\n");
    expect(history).toContain("first request");
    expect(history).toContain("second request");
    expect(history).toContain("third request");
    expect(history).not.toContain("A".repeat(1_000));
    expect(third.prompt).toContain("## Assistant [dropped]\nYou:\n" + "A".repeat(1_000));
    expect(third.prompt).not.toContain("## User [kept]\nfirst request");
    expect(third.prompt).toContain("<summary>");
});

test("a legacy summary updates without a prior history message", async () => {
    const legacy: ModelMessage = user("This is a summary of the earlier part of this session, which is no longer available in full. Treat it as context, not as a new request.\n\n# Task\nOld note");
    const result = await compact([legacy, user("new request")]);
    expect(result.prompt).toContain("<summary>\n# Task\nOld note");
    expect(blocks(result.proposal.projection[0])[1]).toBe("User:\nnew request");
});

test("the scheduler-carried prompt is not copied to history", async () => {
    const result = await compact([user("same"), assistant("finished"), user("same")], 8_000, 2);
    expect(blocks(result.proposal.projection[0]).filter((block) => block === "User:\nsame")).toHaveLength(1);
    expect(result.prompt).toContain("## User\nsame");
});

test("drop-oldest accepts a leading history and keeps a valid latest turn", async () => {
    const first = await compact([user("first request"), assistant("first reply")]);
    const messages = [...first.proposal.projection, user("latest request"), assistant("latest reply")];
    const request = { messages, targetTokens: 10_000, models: {}, previousProjectionCount: 2 };
    const proposal = await dropOldestStrategy.compact(request, new AbortController().signal);
    const result = validateProposal(proposal, request);
    expect(result.some((message) => blocks(message).includes("latest request"))).toBe(true);
    expect(result.some((message) => blocks(message).includes("latest reply"))).toBe(true);
});

test("the note budget accounts for the whole history message", async () => {
    const small = await compact([user("A".repeat(100))], 4_000);
    const large = await compact([user("A".repeat(2_000))], 4_000);
    const words = (prompt: string) => Number(/at most (\d+) words/.exec(prompt)?.[1]);
    expect(words(large.prompt)).toBeLessThan(words(small.prompt));
    expect(measureMessages(large.proposal.projection)).toBeLessThan(4_000);
});

test("questions that share a call id keep their own answers", async () => {
    const ask = (question: string): ModelMessage => ({ ...assistant("", "tool_use"),
        content: [{ type: "tool_call", id: "q", name: "ask_user", input: { question } }] } as ModelMessage);
    const answer = (text: string): ModelMessage => ({ role: "tool_result", toolCallId: "q", toolName: "ask_user",
        content: [{ type: "text", text: JSON.stringify({ custom: true, text }) }], isError: false });
    const { proposal } = await compact([
        user("Plan the voyage."), ask("Which flag?"), answer("Red"), ask("Which map?"), answer("The old one"),
    ]);
    const history = blocks(proposal.projection[0]).join("\n");
    expect(history).toContain("Which flag?\nThe user answered:\nRed");
    expect(history).toContain("Which map?\nThe user answered:\nThe old one");
});

test("answered questions and touched files are read through call_tool", async () => {
    const wrapped = (id: string, name: string, args: Record<string, unknown>) =>
        ({ type: "tool_call" as const, id, name: "call_tool", input: { name, arguments: args } });
    const messages: ModelMessage[] = [
        user("first"),
        { role: "assistant", stopReason: "tool_use", source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(),
            content: [wrapped("q", "ask_user", { question: "Which flag?" }), wrapped("e", "edit", { path: "src/sail.ts" })] },
        { role: "tool_result", toolCallId: "q", toolName: "ask_user", content: [{ type: "text", text: '{"custom":true,"text":"The red one"}' }], isError: false },
        { role: "tool_result", toolCallId: "e", toolName: "edit", content: [{ type: "text", text: "ok" }], isError: false },
        assistant("Done."),
    ];
    const history = blocks((await compact(messages)).proposal.projection[0]).join("\n");
    expect(history).toContain("You asked:\nWhich flag?\nThe user answered:\nThe red one");
    const summary = JSON.stringify((await compact(messages)).proposal.projection[1]);
    expect(summary).toContain("src/sail.ts");
});

test("tool definitions given back after a compaction are shortened for the next summary", async () => {
    const tools = Array.from({ length: 40 }, (_, index) => ({
        name: `gull_${index}`, description: "D".repeat(2_000), inputSchema: { type: "object" },
    }));
    const text = stillLoadedText([{ key: "mcp:gulls", name: "gulls", tools }], [{ group: "gulls" }], undefined, [])!;
    const definitions: ModelMessage = { role: "user", internal: true, content: [{ type: "text", text }] };
    const typed = user(text);
    const { prompt } = await compact([user("first"), definitions, assistant("Done.")]);
    expect(prompt).toContain("These tool groups are still loaded.");
    expect(prompt).toContain("characters omitted]");
    expect(prompt).not.toContain("gull_20");
    expect((await compact([typed, assistant("Done.")])).prompt).toContain("gull_20");
});
