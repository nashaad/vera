import { expect, test } from "bun:test";
import {
    answerSubagentTool,
    askParentTool,
    interruptSubagentTool,
    listSubagentsTool,
    readSubagentTool,
} from "../../src/tools/subagent-control.ts";
import {
    decodeSubagentCursor,
    encodeSubagentHistoryCursor,
} from "../../src/tools/subagent-cursor.ts";
import { toolDefinitionsForCapabilities } from "../../src/tools/execute.ts";
import type { ToolRuntime } from "../../src/tools/runtime.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";
import type { ReverseSessionCursor } from "../../src/store/session-reverse-page.ts";

const TOOLS: readonly RegisteredTool[] = [
    listSubagentsTool,
    readSubagentTool,
    interruptSubagentTool,
    answerSubagentTool,
    askParentTool,
];

const DESCRIPTIONS = {
    list_subagents: "List your background subagents and their status, up to 40 at a time. Pass next_cursor as cursor to get more.",
    read_subagent: "Read one of your background subagents: its status, current tool, any question or approval it is waiting on, and its recent activity, newest first. Pass next as cursor to read older activity. Pass request_id to read a waiting approval in full.",
    interrupt_subagent: "Stop the current turn of one of your background subagents. Its session stays open, and you can send it more work with message_subagent.",
    answer_subagent: "Answer a question one of your background subagents asked with ask_parent. If the question has timed out, use message_subagent instead.",
    ask_parent: "Ask your parent one question and wait up to five minutes for the answer. Use it only when you cannot continue without the answer.",
} as const;

async function effect(tool: RegisteredTool, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const result = await tool.execute(input, {} as ToolRuntime, new AbortController().signal);
    if (result.kind !== "effect") throw new Error(`Expected an effect, got ${JSON.stringify(result)}`);
    return result.effect as unknown as Record<string, unknown>;
}

async function error(tool: RegisteredTool, input: Record<string, unknown>): Promise<string> {
    const result = await tool.execute(input, {} as ToolRuntime, new AbortController().signal);
    if (result.kind !== "output" || !result.isError) throw new Error(`Expected an error, got ${JSON.stringify(result)}`);
    return JSON.parse(result.output).error;
}

test("@core the five tools use the approved names and descriptions", () => {
    expect(TOOLS.map((tool) => tool.definition.name)).toEqual([
        "list_subagents",
        "read_subagent",
        "interrupt_subagent",
        "answer_subagent",
        "ask_parent",
    ]);
    for (const tool of TOOLS) {
        expect(tool.definition.description).toBe(DESCRIPTIONS[tool.definition.name as keyof typeof DESCRIPTIONS]);
    }
    const names = toolDefinitionsForCapabilities(
        ["list_subagents", "read_subagent", "interrupt_subagent", "answer_subagent", "ask_parent", "answer_subagent_approval"],
        false,
        [],
        "top_level",
        undefined,
        ["subagent", "async_subagent"],
    ).map((definition) => definition.name);
    expect(names).not.toContain("answer_subagent_approval");
    expect(names.filter((name) => name in DESCRIPTIONS)).toEqual(TOOLS.map((tool) => tool.definition.name));
});

test("@core the four parent tools require a tool that can start subagents", () => {
    const effects = ["list_subagents", "read_subagent", "interrupt_subagent", "answer_subagent", "ask_parent"] as const;
    const relevant = (allowedTools: readonly string[] | undefined, agentName?: string) =>
        toolDefinitionsForCapabilities(effects, false, [], "top_level", agentName, allowedTools)
            .map((definition) => definition.name)
            .filter((name) => name in DESCRIPTIONS);
    expect(relevant(undefined)).toEqual(TOOLS.map((tool) => tool.definition.name));
    expect(relevant(["async_subagent"])).toEqual(TOOLS.map((tool) => tool.definition.name));
    expect(relevant(["read"], "chat")).toEqual(["ask_parent"]);
});

test("@core list_subagents parses a cursor and limit", async () => {
    expect(await effect(listSubagentsTool, {})).toEqual({ type: "list_subagents" });
    expect(await effect(listSubagentsTool, { cursor: "child-9", limit: 10 }))
        .toEqual({ type: "list_subagents", cursor: "child-9", limit: 10 });
    expect(await error(listSubagentsTool, { cursor: 7 })).toBe("invalid_page");
    expect(await error(listSubagentsTool, { cursor: "" })).toBe("invalid_page");
    expect(await error(listSubagentsTool, { limit: 0 })).toBe("invalid_limit");
    expect(await error(listSubagentsTool, { limit: 1.5 })).toBe("invalid_limit");
});

test("@core read_subagent maps request and history cursors to offsets", async () => {
    const history = encodeSubagentHistoryCursor({
        position: 12,
        before: 3,
        device: 4,
        inode: 5,
        observedSize: 100,
        anchor: { offset: 40, length: 8, id: "message-1" },
    });
    expect(await effect(readSubagentTool, { subagent_id: "child" }))
        .toEqual({ type: "read_subagent", subagentId: "child" });
    expect(await effect(readSubagentTool, { subagent_id: "child", request_id: "q1" }))
        .toEqual({ type: "read_subagent", subagentId: "child", requestId: "q1", requestOffset: 0 });
    expect(await effect(readSubagentTool, { subagent_id: "child", request_id: "q1", cursor: "r1.16" }))
        .toEqual({ type: "read_subagent", subagentId: "child", requestId: "q1", requestOffset: 16 });
    expect(await effect(readSubagentTool, { subagent_id: "child", cursor: "q1.40" }))
        .toEqual({ type: "read_subagent", subagentId: "child", requestsOffset: 40 });
    expect(await effect(readSubagentTool, { subagent_id: "child", cursor: history, limit: 5 }))
        .toEqual({ type: "read_subagent", subagentId: "child", cursor: history, limit: 5 });
    expect(await error(readSubagentTool, {})).toBe("invalid_input");
    expect(await error(readSubagentTool, { subagent_id: "child", request_id: 7 })).toBe("invalid_input");
    expect(await error(readSubagentTool, { subagent_id: "child", cursor: "" })).toBe("invalid_cursor");
    expect(await error(readSubagentTool, { subagent_id: "child", cursor: "nope" })).toBe("invalid_cursor");
    expect(await error(readSubagentTool, { subagent_id: "child", request_id: "q1", cursor: "q1.40" })).toBe("invalid_cursor");
    expect(await error(readSubagentTool, { subagent_id: "child", cursor: "r1.16" })).toBe("invalid_cursor");
    expect(await error(readSubagentTool, { subagent_id: "child", limit: 0 })).toBe("invalid_limit");
});

test("@core answer_subagent maps request_id to the request it answers", async () => {
    expect(await effect(answerSubagentTool, { subagent_id: "child", request_id: "q1", answer: "" }))
        .toEqual({ type: "answer_subagent", subagentId: "child", requestId: "q1", answer: "" });
    expect(await error(answerSubagentTool, { subagent_id: "child", request_id: "q1" })).toBe("invalid_input");
    expect(await error(answerSubagentTool, { subagent_id: "child", request_id: "", answer: "Aft" })).toBe("invalid_input");
    expect(await error(answerSubagentTool, { subagent_id: "", request_id: "q1", answer: "Aft" })).toBe("invalid_input");
});

test("@core interrupt_subagent and ask_parent require non-empty strings", async () => {
    expect(await effect(interruptSubagentTool, { subagent_id: "child" }))
        .toEqual({ type: "interrupt_subagent", subagentId: "child" });
    expect(await error(interruptSubagentTool, { subagent_id: "" })).toBe("invalid_input");
    expect(await effect(askParentTool, { question: "Where is the map?" }))
        .toEqual({ type: "ask_parent", question: "Where is the map?" });
    expect(await error(askParentTool, { question: "   " })).toBe("invalid_input");
    expect(await error(askParentTool, {})).toBe("invalid_input");
});

test("@core the opaque history cursor round-trips", () => {
    const cursor: ReverseSessionCursor = {
        position: 12,
        before: 3,
        device: 4,
        inode: 5,
        observedSize: 100,
        anchor: { offset: 40, length: 8, id: "message-1" },
        skip: "tail",
    };
    const encoded = encodeSubagentHistoryCursor(cursor);
    expect(encoded.startsWith("h1.")).toBe(true);
    expect(decodeSubagentCursor(encoded)).toEqual({ kind: "history", cursor });
    expect(decodeSubagentCursor("h1.!!!")).toBeUndefined();
});
