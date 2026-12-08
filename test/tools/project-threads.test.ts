import { expect, test } from "bun:test";

import {
    closeThreadTool,
    messageThreadTool,
    readThreadTool,
    startThreadTool,
    threadStatusTool,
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

test("start_thread rejects a whitespace-only brief", async () => {
    await expect(run(startThreadTool, {
        title: "Crow fix",
        brief: "   ",
    })).rejects.toThrow("brief must be 1 to 32768 bytes.");
});

test("message_thread rejects a whitespace-only message when nothing is forwarded", async () => {
    await expect(run(messageThreadTool, {
        thread_id: "thread-1",
        message: "  \n  ",
    })).rejects.toThrow("Give message or forwarded.");
});

test("thread tools commit trimmed message and brief", async () => {
    expect(effect(await run(startThreadTool, {
        title: "Crow fix",
        brief: "  Do the work.  ",
    }))).toMatchObject({ brief: "Do the work." });
    expect(effect(await run(messageThreadTool, {
        thread_id: "thread-1",
        message: "  Carry on.  ",
    }))).toMatchObject({ message: "Carry on." });
});

test("thread tools report existing agent operations", () => {
    expect({
        start_thread: startThreadTool.permissionOperation,
        message_thread: messageThreadTool.permissionOperation,
        read_thread: readThreadTool.permissionOperation,
        thread_status: threadStatusTool.permissionOperation,
        close_thread: closeThreadTool.permissionOperation,
    }).toEqual({
        start_thread: "agent.spawn",
        message_thread: "agent.message",
        read_thread: "agent.roster",
        thread_status: "agent.roster",
        close_thread: "agent.close",
    });
    expect(startThreadTool.permissionInputs).toEqual([{ field: "folder", kind: "path", verb: "write" }]);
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
