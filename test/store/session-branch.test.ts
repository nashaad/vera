import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AttachmentStore } from "../../src/attachments/store.ts";
import { emptyUsage, type ModelMessage } from "../../src/model/types.ts";
import { completedBranchDelta, completedProjectPage, createSessionBranch } from "../../src/store/session-branch.ts";
import { SessionStore } from "../../src/store/session-store.ts";

test("fork copies history before one prompt and resets execution authority", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-fork-store-"));
    const sourcePath = join(root, "source.jsonl");
    const source = await SessionStore.create(sourcePath, {
        sessionId: "source",
        cwd: root,
        createId: values("grant-1", "user-1", "assistant-1", "user-2"),
    });
    await source.appendModelSettings({
        provider: "openrouter",
        model: "test-model",
        reasoningEffort: "high",
    });
    await source.appendApprovalMode("full_access");
    await source.appendPermissionGrants([{
        kind: "action",
        when: { operation: "git.push" },
        scope: "session",
        lifetime: "session",
    }]);
    await source.appendName("Source name");
    await source.appendMessage({
        role: "user",
        content: [{ type: "text", text: "first" }],
    });
    await source.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "answer" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    });
    await source.appendMessage({
        role: "user",
        content: [{ type: "text", text: "edit me" }],
    });

    const branch = await createSessionBranch({
        source,
        destinationPath: join(root, "fork.jsonl"),
        sessionId: "fork",
        position: "before",
        entryId: "user-2",
    });

    expect(branch.store.messages()).toEqual(source.messages().slice(0, 2));
    expect(branch.prompt).toEqual({
        role: "user",
        content: [{ type: "text", text: "edit me" }],
    });
    expect(branch.store.header.origin).toEqual({
        sessionId: "source",
        entryId: "user-2",
        position: "before",
    });
    expect(branch.store.modelSettings()).toEqual(source.modelSettings());
    expect(branch.store.approvalMode()).toBeUndefined();
    expect(branch.store.permissionGrants()).toEqual([]);
    expect(branch.store.name()).toBeUndefined();
});

test("clone copies the active branch and referenced attachment bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-clone-store-"));
    const sourcePath = join(root, "source.jsonl");
    const source = await SessionStore.create(sourcePath, {
        sessionId: "source",
        cwd: root,
        createId: values("user-1"),
    });
    const bytes = new Uint8Array([1, 2, 3]);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const stored = await new AttachmentStore(sourcePath).saveImage(bytes, {
        mediaType: "image/png",
        bytes: bytes.byteLength,
        width: 1,
        height: 1,
        sha256,
    }, "source.png");
    await source.appendAttachment(stored);
    await source.appendMessage({
        role: "user",
        content: [
            { type: "text", text: "inspect" },
            { type: "image_attachment", attachmentId: stored.id },
        ],
    });

    const branch = await createSessionBranch({
        source,
        destinationPath: join(root, "clone.jsonl"),
        sessionId: "clone",
        position: "at",
    });

    expect(branch.store.messages()).toEqual(source.messages());
    expect(branch.prompt).toBeUndefined();
    expect(branch.store.header.origin).toEqual({
        sessionId: "source",
        entryId: "user-1",
        position: "at",
    });
    const copied = branch.store.attachmentRecords()[0]!;
    expect(await new AttachmentStore(branch.store.path).readImage(copied))
        .toEqual(bytes);
    expect(await readFile(sourcePath, "utf8")).toContain("\"id\":\"source\"");
});

test("branch sync reads completed messages after its cursor and rejects abandoned cursors", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-sync-store-"));
    const store = await SessionStore.create(join(root, "source.jsonl"), {
        sessionId: "source", cwd: root, createId: values("u1", "a1", "u2", "a2", "u3", "u4", "a4"),
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string) => ({
        role: "assistant" as const, content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "stop" as const,
    });
    await store.appendMessage(user("one"));
    await store.appendMessage(answer("first"));
    await store.appendMessage(user("two"));
    await store.appendMessage(answer("second"));
    const trailing = await store.appendMessage(user("unfinished"));
    const delta = await completedBranchDelta(store, "a1");
    expect(delta.status).toBe("ready");
    if (delta.status === "ready") {
        expect(delta.entries.map((entry) => entry.id)).toEqual(["u2", "a2"]);
        expect(delta.turns).toBe(1);
    }
    expect(await completedBranchDelta(store, trailing.id)).toEqual({ status: "stale_cursor" });
    await store.rewindBefore("u2");
    await store.appendMessage(user("replacement"));
    await store.appendMessage(answer("new answer"));
    expect(await completedBranchDelta(store, "a2")).toEqual({ status: "stale_cursor" });
});

test("@core project context page groups completed turns and skips delivery prompts", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("u1", "a1", "dm1", "a2", "u3", "a3"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const internalUser = (text: string) => ({
        role: "user" as const,
        internal: true as const,
        content: [{ type: "text" as const, text }],
    });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });
    await store.appendMessage(user("ask"));
    await store.appendMessage(answer("answer"));
    expect(await store.recordDelivery({
        id: "delivery-1",
        sourceAgentId: "peer",
        kind: "peer",
        content: "notice",
    })).toBe(true);
    await store.appendDeliveryMessage("delivery-1", internalUser("peer words"), { turnStart: true });
    await store.appendMessage(answer("reply to peer"));
    await store.appendMessage(user("next"));
    await store.appendMessage(answer("next answer"));

    const first = await completedProjectPage(store, null);
    expect(first.status).toBe("ready");
    if (first.status === "ready") {
        expect(first.turns).toEqual([
            { person: "ask", reply: "answer" },
            { person: null, reply: "reply to peer" },
            { person: "next", reply: "next answer" },
        ]);
        expect(first.nextCursor).toBe("a3");
    }
    const afterAnswer = await completedProjectPage(store, "a1");
    expect(afterAnswer.status).toBe("ready");
    if (afterAnswer.status === "ready") {
        expect(afterAnswer.turns).toEqual([
            { person: null, reply: "reply to peer" },
            { person: "next", reply: "next answer" },
        ]);
    }
});

test("@core project context page keeps a mid-turn delivery inside its turn", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("u1", "tool-a", "tool-result", "delivery-message", "a2"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const internalUser = (text: string) => ({
        role: "user" as const,
        internal: true as const,
        content: [{ type: "text" as const, text }],
    });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });
    await store.appendMessage(user("PERSON ASK"));
    await store.appendMessage({
        role: "assistant",
        content: [
            { type: "text", text: "I will read it" },
            { type: "tool_call", id: "call-1", name: "read", input: {} },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    });
    await store.appendMessage({
        role: "tool_result",
        toolCallId: "call-1",
        toolName: "read",
        content: [{ type: "text", text: "tool output" }],
        isError: false,
    });
    expect(await store.recordDelivery({
        id: "delivery-1",
        sourceAgentId: "child",
        kind: "completion",
        content: "completion notice",
    })).toBe(true);
    await store.appendDeliveryMessage("delivery-1", internalUser("completion notice"));
    await store.appendMessage(answer("FINAL REPLY"));

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "PERSON ASK", reply: "FINAL REPLY" }]);
    }
});

test("@core project context page keeps the final reply across hook and length continuations", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("hook-ask", "hook-first", "hook-second", "length-ask", "length-first", "length-second"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string, stopReason: "stop" | "length" = "stop") => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason,
    });
    await store.appendMessage(user("hook ask"));
    await store.appendMessage(answer("first hook reply"));
    await store.appendMessage(answer("second hook reply"));
    await store.appendMessage(user("length ask"));
    await store.appendMessage(answer("length part one", "length"));
    await store.appendMessage(answer(" and part two"));

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([
            { person: "hook ask", reply: "second hook reply" },
            { person: "length ask", reply: "length part one and part two" },
        ]);
    }
});

test("@core project context page joins every direct length continuation", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("ask", "part-one", "part-two", "part-three"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string, stopReason: "stop" | "length" = "stop") => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason,
    });
    await store.appendMessage(user("length ask"));
    await store.appendMessage(answer("part one", "length"));
    await store.appendMessage(answer(" part two", "length"));
    await store.appendMessage(answer(" part three"));

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "length ask", reply: "part one part two part three" }]);
    }
});

test("@core project context page joins text parts in one message with nothing", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("ask", "answer"),
        now,
    });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "ask" }] });
    await store.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "alpha" }, { type: "text", text: "beta" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    });

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "ask", reply: "alphabeta" }]);
    }
});

test("@core project context page joins length parts across the engine continue prompt", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    let nextId = 0;
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: () => `m${nextId++}`,
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const internalUser = (text: string) => ({
        role: "user" as const,
        internal: true as const,
        content: [{ type: "text" as const, text }],
    });
    const answer = (text: string, stopReason: "stop" | "length" = "stop") => ({
        role: "assistant" as const,
        content: text === "" ? [] : [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason,
    });
    const thinking = (stopReason: "stop" | "length") => ({
        role: "assistant" as const,
        content: [{ type: "thinking" as const, text: "still reasoning" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason,
    });
    const resume = () => internalUser("Output token limit hit. Resume directly.");

    await store.appendMessage(user("direct"));
    await store.appendMessage(answer("one", "length"));
    await store.appendMessage(resume());
    await store.appendMessage(answer(" two"));

    await store.appendMessage(user("twice"));
    await store.appendMessage(answer("three", "length"));
    await store.appendMessage(resume());
    await store.appendMessage(answer(" four", "length"));
    await store.appendMessage(resume());
    await store.appendMessage(answer(" five"));

    await store.appendMessage(user("empty"));
    await store.appendMessage(answer("six", "length"));
    await store.appendMessage(resume());
    await store.appendMessage(thinking("length"));
    await store.appendMessage(resume());
    await store.appendMessage(answer(" seven"));

    await store.appendMessage(user("space"));
    await store.appendMessage(answer("eight", "length"));
    await store.appendMessage(resume());
    await store.appendMessage(answer("\n", "length"));
    await store.appendMessage(resume());
    await store.appendMessage(answer(" nine"));

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([
            { person: "direct", reply: "one two" },
            { person: "twice", reply: "three four five" },
            { person: "empty", reply: "six seven" },
            { person: "space", reply: "eight\n nine" },
        ]);
    }
});

test("@core project context page copies only the final answer after a continued tool call", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("ask", "part", "continue", "tool", "result", "final"),
        now,
    });
    const answer = (text: string, stopReason: "stop" | "length" = "stop") => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason,
    });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "ASK" }] });
    await store.appendMessage(answer("part one cut mid sen", "length"));
    await store.appendMessage({
        role: "user",
        internal: true,
        content: [{ type: "text", text: "Output token limit hit. Resume directly." }],
    });
    await store.appendMessage({
        role: "assistant",
        content: [
            { type: "text", text: "I will read it" },
            { type: "tool_call", id: "call-1", name: "read", input: {} },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    });
    await store.appendMessage({
        role: "tool_result",
        toolCallId: "call-1",
        toolName: "read",
        content: [{ type: "text", text: "tool output" }],
        isError: false,
    });
    await store.appendMessage(answer("Final answer."));

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "ASK", reply: "Final answer." }]);
    }
});

test("@core project context page keeps an earlier reply when a hook ends at a tool call", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("ask", "answer", "hook", "tool"),
        now,
    });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "ask one" }] });
    await store.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "answer one" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    });
    await store.appendMessage({
        role: "user",
        internal: true,
        content: [{ type: "text", text: "hook says continue" }],
    });
    await store.appendMessage({
        role: "assistant",
        content: [{ type: "tool_call", id: "c1", name: "read", input: {} }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    });

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "ask one", reply: "answer one" }]);
    }
});

test("@core project context page copies a tool-call turn once a later prompt follows", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("ask", "tool", "result", "next", "answer"),
        now,
    });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "ask one" }] });
    await store.appendMessage({
        role: "assistant",
        content: [{ type: "tool_call", id: "c1", name: "read", input: {} }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    });
    await store.appendMessage({
        role: "tool_result",
        toolCallId: "c1",
        toolName: "read",
        content: [{ type: "text", text: "tool output" }],
        isError: false,
    });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "next" }] });
    await store.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "next answer" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    });

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([
            { person: "ask one", reply: null },
            { person: "next", reply: "next answer" },
        ]);
    }
});

test("@core project context page leaves the cursor on a tool-ended turn's result", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("ask-one", "tool-one", "result-one", "ask-two", "tool-two", "result-two", "answer-two"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const toolCall = (id: string) => ({
        role: "assistant" as const,
        content: [{ type: "tool_call" as const, id, name: "read", input: {} }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use" as const,
    });
    const toolResult = (id: string) => ({
        role: "tool_result" as const,
        toolCallId: id,
        toolName: "read",
        content: [{ type: "text" as const, text: "tool output" }],
        isError: false,
    });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });

    await store.appendMessage(user("ask one"));
    await store.appendMessage(toolCall("c1"));
    await store.appendMessage(toolResult("c1"));
    await store.appendMessage(user("ask two"));
    await store.appendMessage(toolCall("c2"));

    const first = await completedProjectPage(store, null);
    expect(first.status).toBe("ready");
    if (first.status === "ready") {
        expect(first.turns).toEqual([{ person: "ask one", reply: null }]);
        expect(first.nextCursor).toBe("result-one");
    }

    const again = await completedProjectPage(store, first.nextCursor);
    expect(again.status).toBe("unchanged");
    if (again.status === "unchanged") expect(again.nextCursor).toBe("result-one");

    await store.appendMessage(toolResult("c2"));
    await store.appendMessage(answer("two done"));
    const later = await completedProjectPage(store, first.nextCursor);
    expect(later.status).toBe("ready");
    if (later.status === "ready") {
        expect(later.turns).toEqual([{ person: "ask two", reply: "two done" }]);
        expect(later.nextCursor).toBe("answer-two");
    }
});

test("@core project context page waits for a turn that ends at a tool call", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("ask", "tool", "result"),
        now,
    });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "ask one" }] });
    await store.appendMessage({
        role: "assistant",
        content: [{ type: "tool_call", id: "c1", name: "read", input: {} }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    });
    await store.appendMessage({
        role: "tool_result",
        toolCallId: "c1",
        toolName: "read",
        content: [{ type: "text", text: "tool output" }],
        isError: false,
    });

    expect((await completedProjectPage(store, null)).status).toBe("unchanged");
});

test("@core project context page replaces a cut reply after a hidden assistant message", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("ask", "cut", "hidden", "final"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string, stopReason: "stop" | "length" = "stop") => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason,
    });
    await store.appendMessage(user("ask"));
    await store.appendMessage(answer("part one cut mid sen", "length"));
    await store.appendMessage({ ...answer("hidden"), internal: true });
    await store.appendMessage(answer("Final answer."));

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "ask", reply: "Final answer." }]);
    }
});

test("@core project context page replaces a cut reply after a tool call", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("ask", "cut", "tool", "result", "final"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string, stopReason: "stop" | "length" = "stop") => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason,
    });
    await store.appendMessage(user("ASK"));
    await store.appendMessage(answer("part one cut mid sen", "length"));
    await store.appendMessage({
        role: "assistant",
        content: [
            { type: "text", text: "I will read it" },
            { type: "tool_call", id: "call-1", name: "read", input: {} },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    });
    await store.appendMessage({
        role: "tool_result",
        toolCallId: "call-1",
        toolName: "read",
        content: [{ type: "text", text: "tool output" }],
        isError: false,
    });
    await store.appendMessage(answer("Final answer."));

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "ASK", reply: "Final answer." }]);
    }
});

test("@core project context page keeps text when a later assistant message is empty", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("ask", "first", "empty"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: text === "" ? [] : [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });
    await store.appendMessage(user("ASK"));
    await store.appendMessage(answer("first answer"));
    await store.appendMessage(answer(""));

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "ASK", reply: "first answer" }]);
    }
});

test("@core project context page skips forwarded person words", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("forwarded", "brief", "answer", "brief-two", "forwarded-two", "answer-two"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });
    await store.appendMessage({ ...user("forwarded words"), forwardedFrom: "project_chat" });
    await store.appendMessage(user("brief"));
    await store.appendMessage(answer("first reply"));
    await store.appendMessage(user("brief two"));
    await store.appendMessage({
        ...user("forwarded mid-turn"),
        forwardedFrom: "project_chat",
        arrivedDuringTurn: true,
    });
    await store.appendMessage(answer("second reply"));

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([
            { person: "brief", reply: "first reply" },
            { person: "brief two", reply: "second reply" },
        ]);
    }
});

test("@core project context page skips a marked prompt and keeps its reply", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("marked", "reply"),
        now,
    });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });
    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "coordinator brief" }],
        sourceAgentId: "coordinator",
    }, { turnStart: true });
    // Marked at runtime so a guard that skips every marked entry fails here.
    await store.appendMessage({
        ...answer("reply"),
        sourceAgentId: "coordinator",
    } as unknown as ModelMessage);

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: null, reply: "reply" }]);
    }
});

test("@core project context page keeps person text for a typed prompt", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("marked", "reply", "typed", "reply-two"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });
    await store.appendMessage({
        ...user("coordinator brief"),
        sourceAgentId: "coordinator",
    }, { turnStart: true });
    await store.appendMessage(answer("first reply"));
    await store.appendMessage(user("typed words"));
    await store.appendMessage(answer("second reply"));

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([
            { person: null, reply: "first reply" },
            { person: "typed words", reply: "second reply" },
        ]);
    }
});

test("@core project context page keeps only typed text in a mixed turn", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("marked", "typed", "reply"),
        now,
    });
    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "coordinator brief" }],
        sourceAgentId: "coordinator",
    }, { turnStart: true });
    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "typed words" }],
        arrivedDuringTurn: true,
    });
    await store.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "reply" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    });

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "typed words", reply: "reply" }]);
    }
});

test("@core project context page skips a marked prompt that carries forwarded words", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("marked", "reply"),
        now,
    });
    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "forwarded words" }],
        forwardedFrom: "project_chat",
        sourceAgentId: "coordinator",
    }, { turnStart: true });
    await store.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "reply" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    });

    const page = await completedProjectPage(store, null);
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: null, reply: "reply" }]);
    }
});

test("project context page ends a page at a completed turn and seeds first sight at the head", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("u1", "a1", "u2", "a2", "u3"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });
    await store.appendMessage(user("one"));
    await store.appendMessage(answer("first"));
    await store.appendMessage(user("two"));
    await store.appendMessage(answer("second"));
    const trailing = await store.appendMessage(user("unfinished"));

    const page = await completedProjectPage(store, null, { pageEntries: 2 });
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "one", reply: "first" }]);
        expect(page.nextCursor).toBe("a1");
    }
    const second = await completedProjectPage(store, "a1", { pageEntries: 2 });
    expect(second.status).toBe("ready");
    if (second.status === "ready") {
        expect(second.turns).toEqual([{ person: "two", reply: "second" }]);
        expect(second.nextCursor).toBe("a2");
    }
    expect((await completedProjectPage(store, trailing.id)).status).toBe("unchanged");

    const sight = await completedProjectPage(store, null, { firstSight: true });
    expect(sight.status).toBe("ready");
    if (sight.status === "ready") {
        expect(sight.turns).toEqual([]);
        expect(sight.nextCursor).toBe("a2");
        expect(sight.nextTimestamp).toBe("2026-01-01T00:00:04.000Z");
    }
    expect((await completedProjectPage(store, "a2")).status).toBe("unchanged");
});

test("@core project context page restarts a stale cursor from its timestamp after a rewind", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("u1", "a1", "u2", "a2", "u3", "a3"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });
    await store.appendMessage(user("one"));
    const first = await store.appendMessage(answer("first"));
    await store.appendMessage(user("two"));
    const abandoned = await store.appendMessage(answer("abandoned"));
    await store.rewindBefore("u2");
    await store.appendMessage(user("replacement"));
    await store.appendMessage(answer("new answer"));

    const page = await completedProjectPage(store, abandoned.id, {
        afterTimestamp: abandoned.timestamp,
    });
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "replacement", reply: "new answer" }]);
    }
    expect(first.id).toBe("a1");
});

test("@core project context page starts a null cursor at the first turn after its time", async () => {
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const root = await mkdtemp(join(tmpdir(), "vera-project-page-"));
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: values("u1", "a1", "u2", "a2"),
        now,
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });
    await store.appendMessage(user("one"));
    const first = await store.appendMessage(answer("first"));
    await store.appendMessage(user("two"));
    await store.appendMessage(answer("second"));

    const page = await completedProjectPage(store, null, { afterTimestamp: first.timestamp });
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns).toEqual([{ person: "two", reply: "second" }]);
    }
});

function values(...items: string[]): () => string {
    let index = 0;
    return () => items[index++]!;
}
