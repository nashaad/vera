import { expect, test } from "bun:test";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { emptyUsage } from "../../src/model/types.ts";
import { completedProjectHead, completedProjectPage } from "../../src/store/session-branch.ts";
import { ProjectContextCursorStore } from "../../src/store/project-context-cursors.ts";
import { SessionStore } from "../../src/store/session-store.ts";

test("a stale cursor on an abandoned branch scans 20,000 records within budget", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-stale-"));
    let created = 0;
    let tick = 0;
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: () => `m${created++}`,
        now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, tick++)),
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });

    const started = performance.now();
    for (let turn = 0; turn < 5_000; turn += 1) {
        await store.appendMessage(user(`question ${turn} ${"q".repeat(120)}`));
        await store.appendMessage({
            role: "assistant",
            content: [{ type: "tool_call", id: `call-${turn}`, name: "read", input: {} }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "tool_use",
        });
        await store.appendMessage({
            role: "tool_result",
            toolCallId: `call-${turn}`,
            toolName: "read",
            content: [{ type: "text", text: "contents" }],
            isError: false,
        });
        await store.appendMessage(answer(`answer ${turn} ${"a".repeat(120)}`));
    }
    const abandonedPrompt = await store.appendMessage(user("abandoned prompt"));
    const abandonedAnswer = await store.appendMessage(answer("abandoned answer"));
    await store.rewindBefore(abandonedPrompt.id);
    await store.appendMessage(user("replacement prompt"));
    await store.appendMessage(answer("replacement answer"));
    const filled = performance.now() - started;

    const pageStarted = performance.now();
    const page = await completedProjectPage(store, abandonedAnswer.id, {
        afterTimestamp: abandonedAnswer.timestamp,
        pageEntries: 256,
    });
    const pageMs = performance.now() - pageStarted;
    console.log(JSON.stringify({
        turns: 5_000,
        entries: 20_004,
        staleFillMs: Math.round(filled),
        stalePageMs: Math.round(pageMs * 100) / 100,
    }));
    expect(page.status).toBe("ready");
    if (page.status === "ready") {
        expect(page.turns[0]).toMatchObject({ person: "replacement prompt", reply: "replacement answer" });
    }
    expect(pageMs).toBeLessThan(50);
}, 120_000);

test("project context paging stays bounded on a 10,000-turn thread", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-scale-"));
    let created = 0;
    let tick = 0;
    const store = await SessionStore.create(join(root, "thread.jsonl"), {
        sessionId: "thread",
        cwd: root,
        createId: () => `m${created++}`,
        now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, tick++)),
    });
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });

    const started = performance.now();
    for (let turn = 0; turn < 10_000; turn += 1) {
        await store.appendMessage(user(`question ${turn} ${"q".repeat(120)}`));
        await store.appendMessage(answer(`answer ${turn} ${"a".repeat(120)}`));
    }
    const filled = performance.now() - started;

    const firstPageStarted = performance.now();
    const first = await completedProjectPage(store, null, { pageEntries: 256 });
    const firstPage = performance.now() - firstPageStarted;
    expect(first.status).toBe("ready");
    if (first.status === "ready") expect(first.turns).toHaveLength(128);

    const lastCursor = "m19997";
    const lastPageStarted = performance.now();
    const last = await completedProjectPage(store, lastCursor, { pageEntries: 256 });
    const lastPage = performance.now() - lastPageStarted;
    expect(last.status).toBe("ready");
    if (last.status === "ready") {
        expect(last.turns).toEqual([{ person: expect.any(String), reply: expect.any(String) }]);
        expect(last.nextCursor).toBe("m19999");
    }

    const headStarted = performance.now();
    expect((await completedProjectHead(store))?.id).toBe("m19999");
    const head = performance.now() - headStarted;

    const cursors = new ProjectContextCursorStore(join(root, "project-context"));
    const cursorStart = performance.now();
    for (let index = 0; index < 200; index += 1) {
        await cursors.update("coordinator", "project-1", `thread-${index}`, {
            messageId: `message-${index}`,
            timestamp: "2026-01-01T00:00:00.000Z",
        });
    }
    const cursorWrites = performance.now() - cursorStart;
    const cursorReadStarted = performance.now();
    const file = await cursors.read("coordinator");
    const cursorRead = performance.now() - cursorReadStarted;
    expect(Object.keys(file.projects["project-1"] ?? {})).toHaveLength(200);
    expect((await stat(join(root, "project-context", "coordinator.json"))).size)
        .toBeLessThanOrEqual(32 * 1024);

    console.log(JSON.stringify({
        turns: 10_000,
        entries: 20_000,
        fillMs: Math.round(filled),
        firstPage256Ms: Math.round(firstPage * 100) / 100,
        lastPageMs: Math.round(lastPage * 100) / 100,
        headMs: Math.round(head * 100) / 100,
        cursorWrites200Ms: Math.round(cursorWrites * 100) / 100,
        cursorReadMs: Math.round(cursorRead * 100) / 100,
    }));
    expect(firstPage).toBeLessThan(50);
    expect(lastPage).toBeLessThan(50);
    expect(head).toBeLessThan(50);
    expect(cursorRead).toBeLessThan(50);
}, 60_000);
