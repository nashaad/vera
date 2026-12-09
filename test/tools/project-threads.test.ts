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

test("thread tools describe the host-attached person message", () => {
    expect(startThreadTool.definition.description).toBe(
        "Start a thread for one piece of project work. A thread is a full session, not a subagent. Give it a title and a brief for what it should do. Vera attaches the person's message from this turn to the thread as written, so do not copy or restate it.",
    );
    expect(messageThreadTool.definition.description).toBe(
        "Send a message to a thread in this project. Put your own context in message. Vera attaches the person's message from this turn to the thread as written, so do not copy or restate it. A thread that is not running is resumed.",
    );
    expect(Object.keys(startThreadTool.definition.inputSchema.properties ?? {})).toEqual([
        "title",
        "brief",
        "folder",
    ]);
    expect(Object.keys(messageThreadTool.definition.inputSchema.properties ?? {})).toEqual([
        "thread_id",
        "message",
    ]);
    expect(startThreadTool.definition.inputSchema.required).toEqual(["title", "brief"]);
    expect(messageThreadTool.definition.inputSchema.required).toEqual(["thread_id", "message"]);
});

test("start_thread rejects a whitespace-only brief", async () => {
    await expect(run(startThreadTool, {
        title: "Crow fix",
        brief: "   ",
    })).rejects.toThrow("brief must be 1 to 32768 bytes.");
});

test("message_thread requires its own message", async () => {
    await expect(run(messageThreadTool, {
        thread_id: "thread-1",
    })).rejects.toThrow("message must be a string.");
    await expect(run(messageThreadTool, {
        thread_id: "thread-1",
        message: "  \n  ",
    })).rejects.toThrow("message must be 1 to 32768 bytes.");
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
