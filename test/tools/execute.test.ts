import { expect, test } from "bun:test";
import {
    mkdir,
    mkdtemp,
    readFile,
    realpath,
    rm,
    stat,
    symlink,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ToolCallContent } from "../../src/model/types.ts";
import {
    executeToolCall,
    executeToolHandler,
    toolDefinitionsForCapabilities,
} from "../../src/tools/execute.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { resolveFileToolPermissionCall } from "../../src/tools/files.ts";
import { editDiffPresentation } from "../../src/tools/diff-presentation.ts";

test("oversized edit diffs become bounded notices", () => {
    const before = Array.from(
        { length: 500 },
        (_, index) => `before ${index}`,
    ).join("\n");
    const after = Array.from(
        { length: 500 },
        (_, index) => `after ${index}`,
    ).join("\n");

    expect(editDiffPresentation("large.txt", before, after)).toEqual({
        kind: "tool_notice",
        text: expect.stringContaining("-500 +500 lines"),
    });
});

test("a destructive oversized diff notice points at the pre-image stash", () => {
    const before = Array.from(
        { length: 500 },
        (_, index) => `line ${index}`,
    ).join("\n");

    const destructive = editDiffPresentation(
        "large.txt",
        before,
        "stub",
        "/stash/session-1",
    );
    expect(destructive).toEqual({
        kind: "tool_notice",
        text: expect.stringContaining("pre-image saved in /stash/session-1"),
    });

    const grown = editDiffPresentation(
        "large.txt",
        before,
        `${before}\n${before}`,
        "/stash/session-1",
    );
    expect(grown).toEqual({
        kind: "tool_notice",
        text: expect.not.stringContaining("pre-image"),
    });
});

test("subagent is exposed only when the engine can apply effects", async () => {
    const ordinary = toolDefinitionsForCapabilities([]).map((tool) => tool.name);
    const withSubagent = toolDefinitionsForCapabilities([
        "spawn_subagent",
    ]).map((tool) => tool.name);
    const withAllEffects = toolDefinitionsForCapabilities([
        "spawn_subagent",
        "spawn_async_subagent",
        "message_subagent",
        "notify_parent",
    ]).map((tool) => tool.name);

    expect(ordinary).not.toContain("subagent");
    expect(ordinary).not.toContain("async_subagent");
    expect(withSubagent).toContain("subagent");
    expect(withSubagent).not.toContain("async_subagent");
    expect(withAllEffects).toContain("subagent");
    expect(withAllEffects).toContain("async_subagent");
    expect(withAllEffects).toContain("message_subagent");
    expect(withAllEffects).toContain("notify_parent");

    const result = await executeToolHandler(
        toolCall("call_subagent", "subagent", {
            description: "Trace the request path",
        }),
        new ToolRuntime("/workspace"),
        new AbortController().signal,
    );

    expect(result).toEqual({
        kind: "effect",
        effect: {
            type: "spawn_subagent",
            description: "Trace the request path",
        },
    });
});

test("file tools read and write inside the workspace", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-files-"));
    const runtime = new ToolRuntime(workspace);

    try {
        const writeResult = await executeToolCall(toolCall(
            "call_write",
            "write",
            { path: "notes.txt", content: "hello from Vera" },
        ), runtime);
        const readResult = await executeToolCall(toolCall(
            "call_read",
            "read",
            { path: "notes.txt" },
        ), runtime);

        expect(writeResult).toMatchObject({
            role: "tool_result",
            toolCallId: "call_write",
            toolName: "write",
            isError: false,
        });
        expect(writeResult.content[0]?.text).toBe(
            "Wrote 1 line (15 bytes) to notes.txt (new file)",
        );
        expect(readResult).toMatchObject({
            role: "tool_result",
            toolCallId: "call_read",
            toolName: "read",
            isError: false,
        });
        expect(readResult.content[0]?.text).toBe(
            "1\thello from Vera\n[vera] Showing lines 1-1 of 1.",
        );
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("write presents a diff: all additions for a new file, changes on overwrite", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-write-diff-"));
    const runtime = new ToolRuntime(workspace);

    try {
        const created = await executeToolCall(toolCall(
            "call_write_new",
            "write",
            { path: "notes.txt", content: "alpha\nbeta\n" },
        ), runtime);
        expect(created.presentation).toMatchObject({
            kind: "unified_diff",
            path: "notes.txt",
        });
        if (created.presentation?.kind !== "unified_diff") {
            throw new Error("expected an inline write diff");
        }
        expect(created.presentation.patch).toContain("+alpha");
        expect(created.presentation.patch).toContain("+beta");
        expect(created.presentation.patch).not.toContain("-alpha");

        const overwritten = await executeToolCall(toolCall(
            "call_write_again",
            "write",
            { path: "notes.txt", content: "alpha\ngamma\n" },
        ), runtime);
        if (overwritten.presentation?.kind !== "unified_diff") {
            throw new Error("expected an inline overwrite diff");
        }
        expect(overwritten.presentation.patch).toContain("-beta");
        expect(overwritten.presentation.patch).toContain("+gamma");
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("write and edit stash the pre-image before the first mutation", async () => {
    const workspace = await realpath(
        await mkdtemp(join(tmpdir(), "vera-files-")),
    );
    const captured: Array<{ path: string; content: string }> = [];
    const runtime = new ToolRuntime(workspace, async (path, content) => {
        captured.push({ path, content });
    });

    try {
        await executeToolCall(toolCall(
            "call_create",
            "write",
            { path: "notes.txt", content: "original" },
        ), runtime);
        expect(captured).toEqual([]);

        await executeToolCall(toolCall(
            "call_replace",
            "write",
            { path: "notes.txt", content: "replacement" },
        ), runtime);
        expect(captured).toEqual([
            { path: join(workspace, "notes.txt"), content: "original" },
        ]);

        await executeToolCall(toolCall(
            "call_edit",
            "edit",
            {
                path: "notes.txt",
                edits: [{ old_string: "replacement", new_string: "edited" }],
            },
        ), runtime);
        expect(captured[1]).toEqual({
            path: join(workspace, "notes.txt"),
            content: "replacement",
        });
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("a failing pre-image recorder does not fail the write", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-files-"));
    const runtime = new ToolRuntime(workspace, () => {
        throw new Error("stash unavailable");
    });

    try {
        await executeToolCall(toolCall(
            "call_create",
            "write",
            { path: "notes.txt", content: "original" },
        ), runtime);
        const result = await executeToolCall(toolCall(
            "call_replace",
            "write",
            { path: "notes.txt", content: "replacement" },
        ), runtime);
        expect(result.isError).toBe(false);
        expect(await Bun.file(join(workspace, "notes.txt")).text())
            .toBe("replacement");
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("file tool guidance describes its permission-gated path reach", () => {
    const definitions = toolDefinitionsForCapabilities([]);
    expect(definitions.find((tool) => tool.name === "read")?.description).toBe(
        "Read a UTF-8 text file at any path available to Vera. Relative "
            + "paths resolve from the workspace. Output is line-numbered as "
            + "`N<TAB>line`, starting from the requested offset. `offset` and "
            + "`limit` are 1-indexed line numbers; a read returns at most 1000 "
            + "lines and names the offset to continue with when more remain.",
    );
    expect(definitions.find((tool) => tool.name === "write")?.description).toBe(
        "Create a new UTF-8 text file, or completely replace an existing one. Replacement is total: any existing content not included in this call is destroyed. To modify an existing file (append, insert, or change part of it), use edit instead. Relative paths resolve from the workspace.",
    );
});

test("file tools execute resolved paths outside the workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-files-"));
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    await writeFile(join(root, "outside.txt"), "secret");
    await symlink(root, join(workspace, "outside-link"));
    const runtime = new ToolRuntime(workspace);

    try {
        const parentRead = await executeToolCall(toolCall(
            "call_1",
            "read",
            { path: "../outside.txt" },
        ), runtime);
        const parentWrite = await executeToolCall(toolCall(
            "call_2",
            "write",
            { path: "../escape.txt", content: "parent" },
        ), runtime);
        const symlinkRead = await executeToolCall(toolCall(
            "call_3",
            "read",
            { path: "outside-link/outside.txt" },
        ), runtime);
        const symlinkWrite = await executeToolCall(toolCall(
            "call_4",
            "write",
            { path: "outside-link/symlink.txt", content: "symlink" },
        ), runtime);
        const parentEdit = await executeToolCall(toolCall(
            "call_5",
            "edit",
            {
                path: "../outside.txt",
                edits: [{ old_string: "secret", new_string: "edited" }],
            },
        ), runtime);

        expect(parentRead.isError).toBe(false);
        expect(parentRead.content[0]?.text).toBe(
            "1\tsecret\n[vera] Showing lines 1-1 of 1.",
        );
        expect(parentWrite.isError).toBe(false);
        expect(symlinkRead.isError).toBe(false);
        expect(symlinkRead.content[0]?.text).toBe(
            "1\tsecret\n[vera] Showing lines 1-1 of 1.",
        );
        expect(symlinkWrite.isError).toBe(false);
        expect(parentEdit.isError).toBe(false);
        expect(await readFile(join(root, "outside.txt"), "utf8")).toBe("edited");
        expect(await readFile(join(root, "escape.txt"), "utf8")).toBe("parent");
        expect(await readFile(join(root, "symlink.txt"), "utf8")).toBe("symlink");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("file permission preflight resolves symlinks to their effective target", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-file-preflight-"));
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    await writeFile(join(root, "outside.txt"), "secret");
    await symlink(root, join(workspace, "outside-link"));

    try {
        const resolved = await resolveFileToolPermissionCall(workspace, {
            id: "call_1",
            name: "write",
            input: {
                path: "outside-link/outside.txt",
                content: "updated",
            },
        });
        expect(resolved.input.path).toBe(
            join(await realpath(root), "outside.txt"),
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("edit applies ordered replacements after writing the file", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-edit-"));
    const runtime = new ToolRuntime(workspace);

    try {
        await executeToolCall(toolCall(
            "call_write",
            "write",
            { path: "notes.txt", content: "alpha\n" },
        ), runtime);
        const result = await executeToolCall(toolCall(
            "call_edit",
            "edit",
            {
                path: "notes.txt",
                edits: [
                    { old_string: "alpha", new_string: "beta" },
                    { old_string: "beta", new_string: "gamma" },
                ],
            },
        ), runtime);

        expect(result.isError).toBe(false);
        expect(result.content[0]?.text).toBe("Applied 2 edits to notes.txt");
        expect(result.presentation).toMatchObject({
            kind: "unified_diff",
            path: "notes.txt",
        });
        if (result.presentation?.kind !== "unified_diff") {
            throw new Error("expected an inline edit diff");
        }
        expect(result.presentation.patch).toContain("-alpha");
        expect(result.presentation.patch).toContain("+gamma");
        expect(await readFile(join(workspace, "notes.txt"), "utf8")).toBe("gamma\n");

        const followUp = await executeToolCall(toolCall(
            "call_edit_again",
            "edit",
            {
                path: "notes.txt",
                edits: [{ old_string: "gamma", new_string: "delta" }],
            },
        ), runtime);
        expect(followUp.isError).toBe(false);
        expect(await readFile(join(workspace, "notes.txt"), "utf8")).toBe("delta\n");
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("edit batches are all-or-nothing when a later replacement fails", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-edit-"));
    const runtime = new ToolRuntime(workspace);
    const path = join(workspace, "notes.txt");
    await writeFile(path, "alpha beta\n");

    try {
        await executeToolCall(toolCall(
            "call_read",
            "read",
            { path: "notes.txt" },
        ), runtime);
        const result = await executeToolCall(toolCall(
            "call_edit",
            "edit",
            {
                path: "notes.txt",
                edits: [
                    { old_string: "alpha", new_string: "ALPHA" },
                    { old_string: "missing", new_string: "present" },
                ],
            },
        ), runtime);

        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toContain(
            "edits[1].old_string matched 0 times",
        );
        expect(await readFile(path, "utf8")).toBe("alpha beta\n");
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("edit reports an ambiguous match count without changing the file", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-edit-"));
    const runtime = new ToolRuntime(workspace);
    const path = join(workspace, "notes.txt");
    await writeFile(path, "same\nsame\n");

    try {
        await executeToolCall(toolCall(
            "call_read",
            "read",
            { path: "notes.txt" },
        ), runtime);
        const result = await executeToolCall(toolCall(
            "call_edit",
            "edit",
            {
                path: "notes.txt",
                edits: [{ old_string: "same", new_string: "changed" }],
            },
        ), runtime);

        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toContain(
            "edits[0].old_string matched 2 times",
        );
        expect(await readFile(path, "utf8")).toBe("same\nsame\n");
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("edit rejects a stale read and leaves the newer content intact", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-edit-"));
    const runtime = new ToolRuntime(workspace);
    const path = join(workspace, "notes.txt");
    await writeFile(path, "before\n");

    try {
        await executeToolCall(toolCall(
            "call_read",
            "read",
            { path: "notes.txt" },
        ), runtime);
        await writeFile(path, "changed elsewhere\n");
        const result = await executeToolCall(toolCall(
            "call_edit",
            "edit",
            {
                path: "notes.txt",
                edits: [{ old_string: "before", new_string: "after" }],
            },
        ), runtime);

        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
            "File changed since it was read: notes.txt",
        );
        expect(await readFile(path, "utf8")).toBe("changed elsewhere\n");
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("edit rejects an empty batch and requires a prior read", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-edit-"));
    const runtime = new ToolRuntime(workspace);
    await writeFile(join(workspace, "notes.txt"), "before\n");

    try {
        const empty = await executeToolCall(toolCall(
            "call_empty",
            "edit",
            { path: "notes.txt", edits: [] },
        ), runtime);
        const unread = await executeToolCall(toolCall(
            "call_unread",
            "edit",
            {
                path: "notes.txt",
                edits: [{ old_string: "before", new_string: "after" }],
            },
        ), runtime);

        expect(empty.isError).toBe(true);
        expect(empty.content[0]?.text).toBe(
            "edit tool requires a non-empty edits array",
        );
        expect(unread.isError).toBe(true);
        expect(unread.content[0]?.text).toBe(
            "Read notes.txt with the read tool through its last line before editing it.",
        );
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("edit rejects empty old_string and unsupported fields", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-edit-"));
    const runtime = new ToolRuntime(workspace);

    try {
        const emptyOldString = await executeToolCall(toolCall(
            "call_empty_string",
            "edit",
            {
                path: "notes.txt",
                edits: [{ old_string: "", new_string: "content" }],
            },
        ), runtime);
        const replaceAll = await executeToolCall(toolCall(
            "call_replace_all",
            "edit",
            {
                path: "notes.txt",
                edits: [{
                    old_string: "before",
                    new_string: "after",
                    replace_all: true,
                }],
            },
        ), runtime);

        expect(emptyOldString.isError).toBe(true);
        expect(emptyOldString.content[0]?.text).toBe(
            "edits[0].old_string must not be empty",
        );
        expect(replaceAll.isError).toBe(true);
        expect(replaceAll.content[0]?.text).toBe(
            "edits[0] does not allow replace_all",
        );
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("edit points a top-level old_string and new_string at the edits array", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-edit-"));
    const runtime = new ToolRuntime(workspace);
    const placement = "edit tool takes old_string and new_string inside edits:"
        + ` { "path": ..., "edits": [{ "old_string": ..., "new_string": ... }] }`;

    try {
        const topLevel = await executeToolCall(toolCall("call_top_level", "edit", {
            path: "notes.txt",
            old_string: "before",
            new_string: "after",
        }), runtime);
        const replaceAll = await executeToolCall(toolCall("call_top_level_replace_all", "edit", {
            path: "notes.txt",
            replace_all: true,
        }), runtime);
        // Other unexpected fields keep the plain refusal.
        const offset = await executeToolCall(toolCall("call_offset", "edit", {
            path: "notes.txt",
            offset: 1,
        }), runtime);

        expect(topLevel.isError).toBe(true);
        expect(topLevel.content[0]?.text).toBe(
            `${placement}\nIgnored unknown arguments: old_string, new_string. `
                + "edit accepts: path, edits",
        );
        expect(replaceAll.isError).toBe(true);
        expect(replaceAll.content[0]?.text).toBe(
            `${placement}\nIgnored unknown argument: replace_all. `
                + "edit accepts: path, edits",
        );
        expect(offset.isError).toBe(true);
        expect(offset.content[0]?.text).toBe(
            "edit tool does not allow offset\n"
                + "Ignored unknown argument: offset. edit accepts: path, edits",
        );
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("bash reports a working folder that no longer exists", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-gone-"));
    const runtime = new ToolRuntime(workspace);
    try {
        await rm(workspace, { recursive: true });

        const result = await executeToolCall(
            toolCall("call_bash", "bash", { command: "echo hi" }),
            runtime,
        );

        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
            `The working folder ${workspace} does not exist.`,
        );
        await expect(stat(workspace)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
        await runtime.close();
        await rm(workspace, { recursive: true, force: true });
    }
});

test("file tools report a working folder that no longer exists and do not recreate it", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-gone-"));
    const runtime = new ToolRuntime(workspace);
    try {
        await writeFile(join(workspace, "kept.txt"), "kept\n");
        await rm(workspace, { recursive: true });
        const expected = `The working folder ${workspace} does not exist.`;
        const calls: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
            ["read", { path: "kept.txt" }],
            ["list", { path: "." }],
            ["grep", { pattern: "kept", path: "." }],
            ["write", { path: "nested/new.txt", content: "new\n" }],
            ["write", { path: "new.txt", content: "new\n" }],
            ["edit", {
                path: "kept.txt",
                edits: [{ old_string: "kept", new_string: "lost" }],
            }],
        ];

        for (const [name, input] of calls) {
            const result = await executeToolCall(
                toolCall(`call_${name}`, name, input),
                runtime,
            );
            expect(result.isError).toBe(true);
            expect(result.content[0]?.text).toBe(expected);
        }

        await expect(stat(workspace)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
        await runtime.close();
        await rm(workspace, { recursive: true, force: true });
    }
});

test("a path missing inside an existing working folder keeps its own error", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-present-"));
    const runtime = new ToolRuntime(workspace);
    try {
        const result = await executeToolCall(
            toolCall("call_read", "read", { path: "absent.txt" }),
            runtime,
        );

        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toContain("Path not found: absent.txt");
    } finally {
        await runtime.close();
        await rm(workspace, { recursive: true, force: true });
    }
});

test("unknown top-level arguments are noted after the tool result", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-args-"));
    const runtime = new ToolRuntime(workspace);
    try {
        const ok = await executeToolCall(toolCall("call_bash", "bash", {
            command: "printf hello",
            yield_time_ms: 25,
        }), runtime);
        expect(ok.isError).toBe(false);
        expect(ok.content[0]?.text).toBe(
            "hello\nIgnored unknown argument: yield_time_ms. "
                + "bash accepts: command, description, yield_after",
        );

        const failed = await executeToolCall(toolCall("call_bash_fail", "bash", {
            command: "printf boom >&2; exit 3",
            yield_time_ms: 25,
        }), runtime);
        expect(failed.isError).toBe(true);
        expect(failed.exitCode).toBe(3);
        expect(failed.content[0]?.text?.endsWith(
            "\nIgnored unknown argument: yield_time_ms. "
                + "bash accepts: command, description, yield_after",
        )).toBe(true);

        const thrown = await executeToolCall(toolCall("call_bash_missing", "bash", {
            timeout: 1000,
        }), runtime);
        expect(thrown.isError).toBe(true);
        expect(thrown.content[0]?.text).toBe(
            "bash tool requires a string command\n"
                + "Ignored unknown argument: timeout. "
                + "bash accepts: command, description, yield_after",
        );
    } finally {
        await runtime.close();
        await rm(workspace, { recursive: true, force: true });
    }
});

test("unknown arguments on disabled interactions and effects are noted too", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-args-"));
    const runtime = new ToolRuntime(workspace);
    try {
        const ask = await executeToolCall(toolCall("call_ask", "ask_user", {
            question: "Pick one",
            choices: [
                { id: "a", label: "A" },
                { id: "b", label: "B" },
            ],
            extra: true,
        }), runtime);
        expect(ask.isError).toBe(true);
        expect(ask.content[0]?.text).toBe(
            "User interaction is not enabled in this agent\n"
                + "Ignored unknown argument: extra. "
                + "ask_user accepts: question, choices",
        );

        const roster = await executeToolCall(toolCall("call_roster", "agent_roster", {
            details: true,
            extra: true,
        }), runtime);
        expect(roster.isError).toBe(true);
        expect(roster.content[0]?.text).toBe(
            "Tool effects are not enabled in this agent\n"
                + "Ignored unknown argument: extra. "
                + "agent_roster accepts: details",
        );
    } finally {
        await runtime.close();
        await rm(workspace, { recursive: true, force: true });
    }
});

test("unknown argument notes follow the tool schema and stay top-level", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-args-"));
    const runtime = new ToolRuntime(workspace);
    const signal = new AbortController().signal;
    const jsonTool = (name: string, inputSchema: Readonly<Record<string, unknown>>): RegisteredTool =>
        registeredTool(name, inputSchema, async (input) => ({
            kind: "output",
            output: JSON.stringify({ echoed: input.text ?? null }),
            isError: false,
        }));
    const closed = jsonTool("closed_echo", {
        type: "object",
        properties: {
            text: { type: "string" },
            nested: {
                type: "object",
                properties: { known: { type: "string" } },
                additionalProperties: false,
            },
        },
        additionalProperties: false,
    });
    const open = jsonTool("open_echo", {
        type: "object",
        properties: { text: { type: "string" } },
        additionalProperties: true,
    });
    const defaultOpen = jsonTool("default_echo", {
        type: "object",
        properties: { text: { type: "string" } },
    });
    const tools = [closed, open, defaultOpen];

    try {
        const closedResult = await executeToolHandler(toolCall(
            "call_closed",
            "closed_echo",
            { text: "hi", extra: true },
        ), runtime, signal, tools);
        expect(closedResult.kind).toBe("output");
        if (closedResult.kind !== "output") throw new Error("expected output");
        expect(closedResult.output).toBe(
            '{"echoed":"hi"}\nIgnored unknown argument: extra. '
                + "closed_echo accepts: text, nested",
        );
        expect(JSON.parse(closedResult.output.split("\n")[0]!)).toEqual({ echoed: "hi" });

        const openResult = await executeToolHandler(toolCall(
            "call_open",
            "open_echo",
            { text: "hi", extra: true },
        ), runtime, signal, tools);
        expect(openResult.kind).toBe("output");
        if (openResult.kind !== "output") throw new Error("expected output");
        expect(openResult.output).toBe('{"echoed":"hi"}');

        const defaultResult = await executeToolHandler(toolCall(
            "call_default",
            "default_echo",
            { text: "hi", extra: true },
        ), runtime, signal, tools);
        expect(defaultResult.kind).toBe("output");
        if (defaultResult.kind !== "output") throw new Error("expected output");
        expect(defaultResult.output).toBe('{"echoed":"hi"}');

        const nestedUnknown = await executeToolHandler(toolCall(
            "call_nested",
            "closed_echo",
            { text: "hi", nested: { known: "a", extra: true } },
        ), runtime, signal, tools);
        expect(nestedUnknown.kind).toBe("output");
        if (nestedUnknown.kind !== "output") throw new Error("expected output");
        expect(nestedUnknown.output).toBe('{"echoed":"hi"}');

        const topLevelUnknown = await executeToolHandler(toolCall(
            "call_top",
            "closed_echo",
            { text: "hi", nested: { known: "a" }, outside: 1 },
        ), runtime, signal, tools);
        expect(topLevelUnknown.kind).toBe("output");
        if (topLevelUnknown.kind !== "output") throw new Error("expected output");
        expect(topLevelUnknown.output).toBe(
            '{"echoed":"hi"}\nIgnored unknown argument: outside. '
                + "closed_echo accepts: text, nested",
        );
    } finally {
        await runtime.close();
        await rm(workspace, { recursive: true, force: true });
    }
});

test("unknown argument notes bound echoed names", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-args-"));
    const runtime = new ToolRuntime(workspace);
    const signal = new AbortController().signal;
    const properties: Record<string, unknown> = {};
    for (let index = 0; index < 30; index += 1) {
        properties[`property_${index}_${"p".repeat(80)}`] = { type: "string" };
    }
    const tool = registeredTool("bounded_echo", {
        type: "object",
        properties,
        additionalProperties: false,
    }, async () => ({ kind: "output", output: "ok", isError: true }));
    const input: Record<string, unknown> = {};
    for (let index = 0; index < 30; index += 1) {
        input[`unknown_${index}_${"u".repeat(200)}`] = index;
    }

    try {
        const result = await executeToolHandler(toolCall(
            "call_bounded",
            "bounded_echo",
            input,
        ), runtime, signal, [tool]);
        expect(result.kind).toBe("output");
        if (result.kind !== "output") throw new Error("expected output");
        expect(result.isError).toBe(true);
        expect(result.output.startsWith(
            "ok\nIgnored unknown arguments: unknown_0_",
        )).toBe(true);
        expect(result.output).toContain("…");
        expect(result.output).not.toContain("u".repeat(200));
        expect(result.output).not.toContain("p".repeat(80));
        expect(result.output.length).toBeLessThan(1200);
        expect(result.output.split("unknown_").length - 1).toBe(5);
        expect(result.output.split("property_").length - 1).toBe(12);
    } finally {
        await runtime.close();
        await rm(workspace, { recursive: true, force: true });
    }
});

function registeredTool(
    name: string,
    inputSchema: Readonly<Record<string, unknown>>,
    execute: RegisteredTool["execute"],
): RegisteredTool {
    return {
        definition: { name, description: name, inputSchema },
        parallel: true,
        execute,
    };
}

function toolCall(
    id: string,
    name: string,
    input: Readonly<Record<string, unknown>>,
): ToolCallContent {
    return {
        type: "tool_call",
        id,
        name,
        input,
    };
}
