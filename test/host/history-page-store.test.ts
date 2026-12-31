import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { emptyUsage, type ModelMessage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { projectTranscript } from "../../src/engine/protocol.ts";
import { historyPageAroundFromStore, historyPageFromEntries, historyPageFromStore, overviewFromStore } from "../../src/host/history-page.ts";
import { walkSessionTranscript } from "../../src/session-transcript.ts";

const temporaryDirectories: string[] = [];

afterAll(() => {
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-history-page-"));
    temporaryDirectories.push(directory);
    return directory;
}

function userMessage(text: string): ModelMessage {
    return { role: "user", content: [{ type: "text", text }] };
}

function assistantMessage(text: string): ModelMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

function scripted<T>(...items: T[]): () => T {
    return () => {
        const item = items.shift();
        if (item === undefined) throw new Error("No scripted value remains");
        return item;
    };
}

test("a rewound cursor pages its own chain and reports the active head", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        now: () => new Date("2026-11-04T12:00:00.000Z"),
        createId: scripted(
            "message-1",
            "message-2",
            "message-3",
            "message-4",
            "message-5",
        ),
    });
    await store.appendMessage(userMessage("one"));
    await store.appendMessage(assistantMessage("two"));
    await store.appendMessage(userMessage("three"));
    await store.appendMessage(assistantMessage("four"));
    await store.rewindBefore("message-3");
    await store.appendMessage(userMessage("replacement"));

    expect(store.activeHeadId()).toBe("message-5");
    const abandoned = [];
    for await (const entry of store.walkMessageBranch("message-4")) abandoned.push(entry.message);
    expect(abandoned.map((message) =>
        message.content[0]?.type === "text" ? message.content[0].text : ""
    )).toEqual(["one", "two", "three", "four"]);
    expect(await store.readMessageEntry("missing")).toBeUndefined();

    const page = await historyPageFromStore(store, "message-3#0");
    if (page.kind !== "page") throw new Error("expected a page");
    expect(page.entries.map((entry) => entry.id)).toEqual([
        "message-1#0",
        "message-2#0",
    ]);
    expect(page.page).toEqual({
        pageVersion: 1,
        hasMore: false,
        headId: "message-5",
        tailId: "message-2#0",
    });

    expect(await historyPageFromStore(store, "missing#0")).toEqual({
        kind: "cursor_not_found",
    });
});

test("a reopened store returns reasoning in its host history page", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "reasoning.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "reasoning-session",
        cwd: directory,
        createId: scripted("user-one", "reply-one", "user-two"),
    });
    await store.appendMessage(userMessage("find the island"));
    await store.appendMessage({
        role: "assistant",
        content: [
            { type: "thinking", text: "follow the stars", signature: "opaque" },
            { type: "text", text: "sail north" },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    });
    await store.appendMessage(userMessage("continue"));
    const reopened = await SessionStore.open(path);
    const page = await historyPageFromStore(reopened, "user-two#0");
    if (page.kind !== "page") throw new Error("expected a page");
    expect(page.entries.map(({ kind }) => kind)).toEqual(["user", "reasoning", "assistant"]);
    expect(page.entries[1]).toMatchObject({ kind: "reasoning", id: "reply-one#r0", text: "follow the stars" });
    expect(page.entries[2]).toMatchObject({ kind: "assistant", id: "reply-one#0", text: "sail north" });
    expect(JSON.stringify(page)).not.toContain("opaque");
});

test("a reopened store pages through a split turn without dropping its prefix", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "long-turn.jsonl");
    let nextId = 0;
    const store = await SessionStore.create(path, {
        sessionId: "long-turn",
        cwd: directory,
        createId: () => `message-${nextId++}`,
    });
    await store.appendMessage(userMessage("find the island"));
    for (let index = 0; index < 125; index += 1) {
        await store.appendMessage({
            role: "assistant",
            content: [{ type: "tool_call", id: `call-${index}`, name: "read", input: {} }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "tool_use",
        });
        await store.appendMessage({
            role: "tool_result",
            toolCallId: `call-${index}`,
            toolName: "read",
            content: [{ type: "text", text: "charted" }],
            isError: false,
        });
    }
    const reopened = await SessionStore.open(path);
    const entries = projectTranscript(reopened.messages(), undefined, reopened.activeMessageStamps());
    let page = historyPageFromEntries(entries);
    if (page.kind !== "page") throw new Error("expected a tail page");
    const pages = [page.entries];
    while (page.page.hasMore) {
        const before = page.page.olderBefore;
        if (before === undefined) throw new Error("missing page cursor");
        page = await historyPageFromStore(reopened, before);
        if (page.kind !== "page") throw new Error(`expected a page, got ${page.kind}`);
        pages.unshift(page.entries);
    }
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flat().map((entry) => entry.id)).toEqual(entries.map((entry) => entry.id));
}, 30_000);

test("@core indexed pages match the full transcript without reading the whole chain", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "many.jsonl");
    const created = await SessionStore.create(path, { sessionId: "many", cwd: directory });
    const records: object[] = [created.header];
    for (let number = 0; number < 1200; number += 1) {
        const message = number % 47 === 0 ? userMessage(`turn ${number}`) : assistantMessage(`reply ${number}`);
        records.push({ type: "message", id: `entry-${number}`, parentId: number === 0 ? null : `entry-${number - 1}`,
            timestamp: "2026-11-04T12:00:00.000Z", message });
    }
    await Bun.write(path, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
    const store = await SessionStore.open(path);
    const full = projectTranscript(store.messages(), undefined, store.activeMessageStamps());
    const original = store.walkMessageAncestors.bind(store);
    let reads = 0;
    store.walkMessageAncestors = async function* (id) {
        for await (const entry of original(id)) {
            reads += 1;
            yield entry;
        }
    };
    for (const number of [1199, 998, 700, 321, 1]) {
        reads = 0;
        const cursor = `entry-${number}#0`;
        const end = full.findLastIndex((entry) => entry.id?.startsWith(`entry-${number}#`)) + 1;
        const expected = historyPageFromEntries(full.slice(0, end), cursor, { headId: store.activeHeadId()! });
        expect(await historyPageFromStore(store, cursor)).toEqual(expected);
        if (number === 1199) expect(reads).toBeLessThan(600);
    }
});

test("@core historyPageAroundFromStore returns a bounded page for entries older than the latest page", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "around-store.jsonl");
    const created = await SessionStore.create(path, { sessionId: "around-store", cwd: directory });
    const timestamp = "2026-11-04T12:00:00.000Z";
    const records: object[] = [created.header];
    for (let number = 0; number < 320; number += 1) {
        const message: ModelMessage = number % 2 === 0
            ? userMessage(number === 10 ? "NEEDLE_DEEP_HISTORY" : `user ${number}`)
            : assistantMessage(`reply ${number}`);
        records.push({
            type: "message",
            id: `entry-${number}`,
            parentId: number === 0 ? null : `entry-${number - 1}`,
            timestamp,
            message,
        });
    }
    await Bun.write(path, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
    const store = await SessionStore.open(path);

    const latest = await historyPageFromStore(store);
    if (latest.kind !== "page") throw new Error("expected latest page");
    expect(latest.entries.some((entry) => entry.id === "entry-10#0")).toBe(false);

    const found = await historyPageAroundFromStore(store, "entry-10#0");
    if (found.kind !== "page") throw new Error("expected around page");
    expect(found.entries.some((entry) => entry.id === "entry-10#0")).toBe(true);
    expect(found.entries.length).toBeLessThanOrEqual(240);

    expect(await historyPageAroundFromStore(store, "missing#0")).toEqual({ kind: "cursor_not_found" });
});

test("indexed pages preserve harness placement and abandoned branches", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "harness.jsonl");
    const created = await SessionStore.create(path, { sessionId: "harness", cwd: directory });
    const timestamp = "2026-11-04T12:00:00.000Z";
    const records: object[] = [created.header, { type: "harness_message", timestamp, afterMessageId: null, text: "initial", tone: "soft" }];
    for (let number = 0; number < 600; number += 1) {
        const message: ModelMessage = number % 40 === 0 ? userMessage(`turn ${number}`)
            : number % 17 === 0 ? { role: "user", internal: true, content: [{ type: "text", text: "hidden" }] }
            : assistantMessage(`reply ${number}`);
        records.push({ type: "message", id: `entry-${number}`, parentId: number === 0 ? null : `entry-${number - 1}`, timestamp, message });
        if (number % 17 === 0 || number % 31 === 0) {
            records.push({ type: "harness_message", timestamp, afterMessageId: `entry-${number}`,
                text: `notice ${number}`, tone: "soft", ...(number % 62 === 0 ? { crashCut: true } : {}) });
        }
    }
    records.push({ type: "rewind", timestamp, userMessageId: "entry-560", previousHeadId: "entry-599", headId: "entry-559" });
    records.push({ type: "message", id: "replacement", parentId: "entry-559", timestamp, message: userMessage("replacement") });
    await Bun.write(path, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
    const store = await SessionStore.open(path);
    const full = projectTranscript(store.messages(), undefined, store.activeMessageStamps(), store.projectedHarnessMessages(), store.deliveredMessages());
    const streamed = [];
    for await (const entry of walkSessionTranscript(store, store.activeHeadId(), store.appendedLineCount())) streamed.push(entry);
    expect(streamed).toEqual([...full]);
    const original = store.walkMessageAncestors.bind(store);
    let reads = 0;
    store.walkMessageAncestors = async function* (id) {
        for await (const entry of original(id)) { reads += 1; yield entry; }
    };
    for (const id of ["replacement", "entry-559", "entry-480", "entry-321", "entry-1"]) {
        reads = 0;
        const cursor = `${id}#0`;
        const last = full.findLastIndex((entry) => entry.id?.startsWith(`${id}#`));
        let end = last + 1;
        while (end < full.length && full[end]!.id?.startsWith("harness:")) end += 1;
        const expected = historyPageFromEntries(full.slice(0, end), cursor, { headId: "replacement" });
        expect(await historyPageFromStore(store, cursor)).toEqual(expected);
        if (id === "replacement") expect(reads).toBeLessThan(500);
    }
    const abandoned = await historyPageFromStore(store, "entry-599#0");
    const rewindAt = records.findIndex((record) => Reflect.get(record, "type") === "rewind");
    const abandonedPath = join(directory, "abandoned.jsonl");
    await Bun.write(abandonedPath, `${records.slice(0, rewindAt).map((record) => JSON.stringify(record)).join("\n")}\n`);
    const abandonedStore = await SessionStore.open(abandonedPath);
    const abandonedFull = projectTranscript(abandonedStore.messages(), undefined, abandonedStore.activeMessageStamps(),
        abandonedStore.projectedHarnessMessages(), abandonedStore.deliveredMessages());
    expect(abandoned).toEqual(historyPageFromEntries(abandonedFull, "entry-599#0", { headId: "replacement" }));
    if (abandoned.kind === "page") {
        expect(abandoned.page.headId).toBe("replacement");
        expect(abandoned.entries.some((entry) => entry.id === "entry-598#0")).toBe(true);
    }
});

test("indexed pages preserve turn grouping at the byte limit", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "byte-pages.jsonl");
    const created = await SessionStore.create(path, { sessionId: "bytes", cwd: directory });
    const timestamp = "2026-11-04T12:00:00.000Z";
    const records: object[] = [created.header];
    for (let number = 0; number < 420; number += 1) {
        const message: ModelMessage = number % 53 === 0 ? userMessage(`turn ${number}`)
            : number % 13 === 0 ? { role: "user", internal: true, content: [{ type: "text", text: "internal" }] }
            : { role: "assistant", source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "stop", content: [
                { type: "thinking", text: `reason ${number}`, signature: "opaque" },
                { type: "text", text: "x".repeat((number % 7 + 1) * 3000) },
            ] };
        records.push({ type: "message", id: `entry-${number}`, parentId: number === 0 ? null : `entry-${number - 1}`, timestamp, message });
        if (number % 37 === 0) records.push({ type: "harness_message", timestamp, afterMessageId: `entry-${number}`, text: `notice ${number}`, tone: "soft" });
    }
    await Bun.write(path, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
    const store = await SessionStore.open(path);
    const full = projectTranscript(store.messages(), undefined, store.activeMessageStamps(), store.projectedHarnessMessages());
    for (const number of [419, 398, 370, 301, 250, 190, 107, 54, 1]) {
        const id = `entry-${number}`;
        const cursor = `${id}#0`;
        const last = full.findLastIndex((entry) => entry.id?.startsWith(`${id}#`));
        let end = last + 1;
        while (end < full.length && full[end]!.id?.startsWith("harness:")) end += 1;
        const expected = historyPageFromEntries(full.slice(0, end), cursor, { headId: "entry-419" });
        expect(await historyPageFromStore(store, cursor)).toEqual(expected);
    }
});

test("@core overview reads the active branch, so a rewound image is gone", async () => {
    const directory = temporaryDirectory();
    const store = await SessionStore.create(join(directory, "overview-rewind.jsonl"), {
        sessionId: "overview-rewind",
        cwd: directory,
        now: () => new Date("2026-11-04T12:00:00.000Z"),
        createId: scripted("message-1", "message-2", "message-3"),
    });
    const sha256 = "b".repeat(64);
    const attachmentId = `${sha256}.png`;
    await store.appendAttachment({ id: attachmentId, name: "old.png", mediaType: "image/png", bytes: 10, width: 1, height: 1, sha256 });
    await store.appendMessage(userMessage("start"));
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "look" }, { type: "image_attachment", attachmentId }] });
    await store.appendMessage(assistantMessage("done"));
    const before = await overviewFromStore(store, { sourceOffset: 0, sourceLimit: 8, editLimit: 10 });
    expect(before.sources.map((image) => image.name)).toEqual(["old.png"]);
    expect(before.sourceTotal).toBe(1);
    await store.rewindBefore("message-2");
    const after = await overviewFromStore(store, { sourceOffset: 0, sourceLimit: 8, editLimit: 10 });
    expect(after.sources).toEqual([]);
    expect(after.sourceTotal).toBe(0);
});

test("overview reads edited paths across compaction and a reopen", async () => {
    const directory = temporaryDirectory();
    const store = await SessionStore.create(join(directory, "overview-compaction.jsonl"), {
        sessionId: "overview-compaction",
        cwd: directory,
        now: () => new Date("2026-11-04T12:00:00.000Z"),
        createId: scripted("message-1", "message-2", "message-3", "message-4", "message-5", "message-6", "message-7", "message-8"),
    });
    const sha256 = "c".repeat(64);
    const attachmentId = `${sha256}.png`;
    await store.appendAttachment({ id: attachmentId, name: "kept.png", mediaType: "image/png", bytes: 10, width: 1, height: 1, sha256 });
    await store.appendMessage(userMessage("start"));
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "look" }, { type: "image_attachment", attachmentId }] });
    await store.appendMessage(assistantMessage("looking"));
    const diff = (toolCallId: string, path: string): ModelMessage => ({
        role: "tool_result",
        toolCallId,
        toolName: "edit",
        content: [{ type: "text", text: "ok" }],
        isError: false,
        presentation: { kind: "unified_diff", path, patch: "+x" },
    });
    await store.appendMessage(diff("call-1", "src/a.ts"));
    await store.appendMessage(diff("call-2", "src/a.ts"));
    await store.appendMessage(diff("call-3", "src/b.ts"));
    await store.appendMessage(assistantMessage("done"));
    expect(await overviewFromStore(store, { sourceOffset: 0, sourceLimit: 8, editLimit: 10 })).toEqual({
        sources: [{ id: attachmentId, name: "kept.png" }],
        sourceTotal: 1,
        editedPaths: ["src/b.ts", "src/a.ts"],
        editedPathTotal: 2,
    });
    await store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: "message-3",
        projection: [assistantMessage("summary")],
        measured: { inputTokens: 40, contextWindow: 1_000, estimated: true },
    });
    // The image is before the compaction boundary: it stays on disk but leaves the active transcript.
    const stored = await store.readMessageEntry("message-2");
    expect(stored?.message.role === "user"
        && stored.message.content.some((part) => part.type === "image_attachment")).toBe(true);
    const expected = {
        sources: [],
        sourceTotal: 0,
        editedPaths: ["src/b.ts", "src/a.ts"],
        editedPathTotal: 2,
    };
    expect(await overviewFromStore(store, { sourceOffset: 0, sourceLimit: 8, editLimit: 10 })).toEqual(expected);
    expect(await overviewFromStore(store, { sourceOffset: 1, sourceLimit: 8, editLimit: 1 })).toEqual({
        sources: [],
        sourceTotal: 0,
        editedPaths: ["src/b.ts"],
        editedPathTotal: 2,
    });
    const reopened = await SessionStore.open(store.path);
    expect(await overviewFromStore(reopened, { sourceOffset: 0, sourceLimit: 8, editLimit: 10 })).toEqual(expected);
});

test("overview scans a 50k-message store in under 50 ms", async () => {
    const directory = temporaryDirectory();
    const store = await SessionStore.create(join(directory, "overview-scale.jsonl"), {
        sessionId: "overview-scale",
        cwd: directory,
    });
    const imageId = (number: number): string => `${number.toString(16).padStart(64, "0")}.png`;
    for (let index = 0; index < 500; index += 1) {
        const id = imageId(index);
        await store.appendAttachment({ id, name: `image-${index}.png`, mediaType: "image/png", bytes: 10, width: 1, height: 1, sha256: id.slice(0, 64) });
    }
    // 50k messages is 10x a long 5k-message session: 500 images with their own records, 500 edits, the rest text.
    for (let index = 0; index < 50_000; index += 1) {
        if (index % 100 === 0) {
            const attachmentId = imageId(index / 100);
            await store.appendMessage({ role: "user", content: [{ type: "text", text: `look ${index}` }, { type: "image_attachment", attachmentId }] });
        } else if (index % 100 === 1) {
            await store.appendMessage({
                role: "tool_result",
                toolCallId: `call-${index}`,
                toolName: "edit",
                content: [{ type: "text", text: "ok" }],
                isError: false,
                presentation: { kind: "unified_diff", path: `src/file-${index}.ts`, patch: "+x" },
            });
        } else if (index % 2 === 0) {
            await store.appendMessage(userMessage(`prompt ${index}`));
        } else {
            await store.appendMessage(assistantMessage(`reply ${index}`));
        }
    }
    // The whole scan runs inside store.exclusively, so each timing is the hold on appends.
    for (const [label, request, sources, edits] of [
        ["many", { sourceOffset: 0, sourceLimit: 8, editLimit: 1_000 }, 8, 500],
        ["few", { sourceOffset: 496, sourceLimit: 8, editLimit: 2 }, 4, 2],
        ["none", { sourceOffset: 100_000, sourceLimit: 8, editLimit: 0 }, 0, 0],
    ] as const) {
        const started = performance.now();
        const result = await overviewFromStore(store, request);
        const elapsed = performance.now() - started;
        expect(result.sources).toHaveLength(sources);
        expect(result.editedPaths).toHaveLength(edits);
        expect(result.sourceTotal).toBe(500);
        expect(result.editedPathTotal).toBe(500);
        expect(elapsed, `${label} matches took ${elapsed.toFixed(1)} ms`).toBeLessThan(50);
    }
}, 30_000);

test("indexed pages render attachment names and deliveries from disk", async () => {
    const directory = temporaryDirectory();
    const store = await SessionStore.create(join(directory, "decorations.jsonl"), {
        sessionId: "decorations", cwd: directory, createId: scripted("user", "delivered", "reply", "cursor"),
    });
    const sha256 = "a".repeat(64);
    const attachmentId = `${sha256}.png`;
    await store.appendAttachment({ id: attachmentId, name: "map.png", mediaType: "image/png", bytes: 123, width: 10, height: 20, sha256 });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "look" }, { type: "image_attachment", attachmentId }] });
    await store.recordDelivery({ id: "delivery", sourceAgentId: "source", content: "report" });
    await store.appendDeliveryMessage("delivery", { role: "user", internal: true, content: [{ type: "text", text: "report" }] });
    await store.appendMessage(assistantMessage("done"));
    await store.appendMessage(userMessage("next"));
    const reopened = await SessionStore.open(store.path);
    const full = projectTranscript(reopened.messages(), (id) => id === attachmentId ? "map.png" : undefined,
        reopened.activeMessageStamps(), reopened.projectedHarnessMessages(), reopened.deliveredMessages());
    const streamed = [];
    for await (const entry of walkSessionTranscript(reopened, reopened.activeHeadId(), reopened.appendedLineCount())) streamed.push(entry);
    expect(streamed).toEqual([...full]);
    const expected = historyPageFromEntries(full, "cursor#0", { headId: "cursor" });
    expect(await historyPageFromStore(reopened, "cursor#0")).toEqual(expected);
    const limit = reopened.appendedLineCount();
    await reopened.appendHarnessMessage("later", "soft");
    const snapshot = [];
    for await (const entry of walkSessionTranscript(reopened, "cursor", limit)) snapshot.push(entry);
    expect(snapshot).toEqual([...full]);
});
