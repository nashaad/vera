import { expect, test } from "bun:test";

import {
    messageThreadTool,
    startThreadTool,
} from "../../src/tools/project-threads.ts";
import type { ToolEffect } from "../../src/tools/types.ts";

const signal = new AbortController().signal;

function effect(result: Awaited<ReturnType<typeof startThreadTool.execute>>): ToolEffect {
    if (result.kind !== "effect") throw new Error("Expected an effect");
    return result.effect;
}

function run(tool: typeof startThreadTool | typeof messageThreadTool, input: Record<string, unknown>) {
    return tool.execute(input, {} as never, signal);
}

test("start_thread rejects a blank forwarded value", async () => {
    await expect(run(startThreadTool, {
        title: "Crow fix",
        brief: "Do the work.",
        forwarded: "   ",
    })).rejects.toThrow("forwarded must be the person's exact words.");
});

test("message_thread rejects a blank forwarded value", async () => {
    await expect(run(messageThreadTool, {
        thread_id: "thread-1",
        forwarded: "",
    })).rejects.toThrow("forwarded must be the person's exact words.");
});

test("message_thread still requires a message or forwarded words", async () => {
    await expect(run(messageThreadTool, {
        thread_id: "thread-1",
        message: "",
    })).rejects.toThrow("Give message or forwarded.");
});

test("thread tools commit trimmed forwarded words", async () => {
    expect(effect(await run(startThreadTool, {
        title: "Crow fix",
        brief: "Do the work.",
        forwarded: "  the tide turns at noon  ",
    }))).toEqual({
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
        forwarded: "the tide turns at noon",
    });
    expect(effect(await run(messageThreadTool, {
        thread_id: "thread-1",
        forwarded: "\n the tide turns at noon \n",
    }))).toEqual({
        type: "message_thread",
        threadId: "thread-1",
        forwarded: "the tide turns at noon",
    });
});
