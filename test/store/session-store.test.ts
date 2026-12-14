import { afterAll, expect, test } from "bun:test";
import {
    appendFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    SESSION_FORMAT_VERSION,
    readSessionIndexMetadata,
    readIndexedLiveContext,
    SessionStore,
} from "../../src/store/session-store.ts";
import { sessionProjectRolePath } from "../../src/store/session-metadata.ts";
import type { PermissionGrant } from "../../src/engine/permission-grants.ts";
import type { ModelTurnSettings } from "../../src/engine/model-settings.ts";
import { emptyUsage, type ModelMessage } from "../../src/model/types.ts";
import { collectSessionBranch, collectSessionEntries, collectSessionUsage } from "../support/session-entries.ts";
import type { SessionCompactionEntry, SessionImageAttachmentMetadata, SessionMessageEntry } from "../../src/store/session-store.ts";
import { projectTranscript, summarizeSessionModelUsage } from "../../src/engine/protocol.ts";
import { scanSessionLines, SESSION_SCAN_CHUNK_BYTES } from "../../src/store/session-lines.ts";
import { createSessionBranch } from "../../src/store/session-branch.ts";
import { sessionMetadataPath, sessionNamePath, writeSessionArchived, writeSessionName } from "../../src/store/session-metadata.ts";

const temporaryDirectories: string[] = [];

afterAll(() => {
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("session store creates a header and reloads one message chain", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "sessions", "session.jsonl");
    const times = dates(
        "2026-07-17T12:00:00.000Z",
        "2026-07-17T12:00:01.000Z",
        "2026-07-17T12:00:02.000Z",
        "2026-07-17T12:00:03.000Z",
    );
    const ids = values("message-1", "message-2", "message-3");
    const user: ModelMessage = {
        role: "user",
        content: [{ type: "text", text: "hello" }],
    };
    const assistant: ModelMessage = {
        role: "assistant",
        content: [{ type: "text", text: "hi" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const toolResult: ModelMessage = {
        role: "tool_result",
        toolCallId: "call-1",
        toolName: "read",
        content: [{ type: "text", text: "contents" }],
        isError: false,
        presentation: {
            kind: "unified_diff",
            path: "notes.txt",
            patch: "--- notes.txt\n+++ notes.txt\n@@ -1,1 +1,1 @@\n-old\n+new\n",
        },
    };

    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: "/work/vera",
        now: times,
        createId: ids,
    });
    await store.appendMessage(user);
    await store.appendMessage(assistant);
    await store.appendMessage(toolResult);

    expect(readLines(path)).toEqual([
        {
            type: "session",
            version: SESSION_FORMAT_VERSION,
            id: "session-1",
            timestamp: "2026-07-17T12:00:00.000Z",
            cwd: "/work/vera",
        },
        {
            type: "message",
            id: "message-1",
            parentId: null,
            timestamp: "2026-07-17T12:00:01.000Z",
            message: user,
        },
        {
            type: "message",
            id: "message-2",
            parentId: "message-1",
            timestamp: "2026-07-17T12:00:02.000Z",
            message: assistant,
        },
        {
            type: "message",
            id: "message-3",
            parentId: "message-2",
            timestamp: "2026-07-17T12:00:03.000Z",
            message: toolResult,
        },
    ]);

    const reopened = await SessionStore.open(path);
    expect(reopened.header.id).toBe("session-1");
    expect(reopened.messages()).toEqual([user, assistant, toolResult]);
});

test("first user facts and latest timestamp follow the active branch", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "facts.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "facts", cwd: directory, createId: values("internal", "first", "second", "replacement"),
        now: dates("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:01.000Z", "2026-01-01T00:00:02.000Z",
            "2026-01-01T00:00:03.000Z", "2026-01-01T00:00:04.000Z", "2026-01-01T00:00:05.000Z"),
    });
    await store.appendMessage({ role: "user", internal: true, content: [{ type: "text", text: "hidden" }] });
    await store.appendMessage(userMessage("  first\n prompt  "));
    await store.appendMessage(userMessage("second"));
    expect(store.firstUserFacts()).toEqual({ title: "first prompt" });
    expect(store.turnCount()).toBe(2);
    expect(store.latestMessageTimestamp()).toBe("2026-01-01T00:00:03.000Z");
    await store.rewindBefore("first");
    expect(store.firstUserFacts()).toBeUndefined();
    expect(store.turnCount()).toBe(0);
    expect(store.latestMessageTimestamp()).toBe("2026-01-01T00:00:01.000Z");
    await store.appendMessage(userMessage("  next  prompt  "));
    expect(store.firstUserFacts()).toEqual({ title: "next prompt" });
    expect(store.turnCount()).toBe(1);
    const reopened = await SessionStore.open(path);
    expect(reopened.firstUserFacts()).toEqual(store.firstUserFacts());
    expect(reopened.latestMessageTimestamp()).toBe(store.latestMessageTimestamp());
    expect(reopened.turnCount()).toBe(store.turnCount());
});

test("the first-user title keeps the same whitespace and truncation as the session list", async () => {
    const directory = temporaryDirectory();
    for (const [index, parts] of [[" ".repeat(1024), "a".repeat(79) + "   b"], ["  a  ", "", " b  "]].entries()) {
        const store = await SessionStore.create(join(directory, `title-${index}.jsonl`), { sessionId: `title-${index}`, cwd: directory });
        await store.appendMessage({ role: "user", content: parts.map((text) => ({ type: "text" as const, text })) });
        const expected = parts.join(" ").replaceAll(/\s+/g, " ").trim().slice(0, 80);
        expect(store.firstUserFacts()?.title).toBe(expected);
        expect((await SessionStore.open(store.path)).firstUserFacts()?.title).toBe(expected);
    }
});

test("session store reloads checklist and scratch diff presentations", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "sessions", "session.jsonl");
    const checklist: ModelMessage = {
        role: "tool_result",
        toolCallId: "call-1",
        toolName: "write",
        content: [{ type: "text", text: "Wrote todo.md" }],
        isError: false,
        presentation: {
            kind: "checklist",
            path: "/tmp/vera/session-1/todo.md",
            title: "Raid",
            items: [
                { text: "Chart the reef", done: true, justDone: true },
                { text: "Steal the lantern", done: false },
            ],
        },
    };
    const note: ModelMessage = {
        role: "tool_result",
        toolCallId: "call-2",
        toolName: "write",
        content: [{ type: "text", text: "Wrote findings.md" }],
        isError: false,
        presentation: {
            kind: "unified_diff",
            path: "/tmp/vera/session-1/findings.md",
            patch: "--- a\n+++ b\n@@ -0,0 +1,1 @@\n+gulls\n",
            scratch: true,
        },
    };
    const assistant: ModelMessage = {
        role: "assistant",
        content: [
            { type: "tool_call", id: "call-1", name: "write", input: {} },
            { type: "tool_call", id: "call-2", name: "write", input: {} },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };

    const store = await SessionStore.create(path, { sessionId: "session-1", cwd: "/work/vera" });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "raid" }] });
    await store.appendMessage(assistant);
    await store.appendMessage(checklist);
    await store.appendMessage(note);

    const reopened = await SessionStore.open(path);
    expect(reopened.messages().slice(2)).toEqual([checklist, note]);
});

test("@core session store reloads a tool notice with its page link", async () => {
    const path = join(temporaryDirectory(), "sessions", "session.jsonl");
    const notice: ModelMessage = {
        role: "tool_result",
        toolCallId: "call-1",
        toolName: "artifact_write",
        content: [{ type: "text", text: "Wrote raid." }],
        isError: false,
        presentation: {
            kind: "tool_notice",
            text: "Artifact page: http://127.0.0.1:8372/x/vera.artifacts/artifacts?session=s1&artifact=raid",
            link: { title: "Raid", page: "/x/vera.artifacts/artifacts", query: { session: "s1", artifact: "raid" } },
            action: "open_browser",
        },
    };
    const assistant: ModelMessage = {
        role: "assistant",
        content: [{ type: "tool_call", id: "call-1", name: "artifact_write", input: {} }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const store = await SessionStore.create(path, { sessionId: "session-1", cwd: "/work/vera" });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "write" }] });
    await store.appendMessage(assistant);
    await store.appendMessage(notice);
    expect((await SessionStore.open(path)).messages().slice(2)).toEqual([notice]);
});

test("context assembly mode persists in the session header", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "bare.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "bare-session",
        cwd: "/work/vera",
        contextAssemblyMode: "bare",
    });

    expect(store.header.contextAssemblyMode).toBe("bare");
    const reopened = await SessionStore.open(path);
    expect(reopened.header.contextAssemblyMode).toBe("bare");
    const header = JSON.parse(readFileSync(path, "utf8").split("\n")[0]!);
    expect(header.contextAssemblyMode).toBe("bare");
    expect(header.startupProfile).toBeUndefined();
});

test("the notes offer persists in the session header, is copied to a branch, and only true is accepted", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "offered.jsonl");
    const store = await SessionStore.create(path, { sessionId: "offered", cwd: "/work/vera", notesOffer: true });
    const plain = await SessionStore.create(join(directory, "plain.jsonl"), { sessionId: "plain", cwd: "/work/vera" });

    expect(store.header.notesOffer).toBe(true);
    expect("notesOffer" in plain.header).toBe(false);
    expect((await SessionStore.open(path)).header.notesOffer).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8").split("\n")[0]!).notesOffer).toBe(true);

    const branch = await createSessionBranch({ source: store, destinationPath: join(directory, "branch.jsonl"), sessionId: "branch", position: "at" });
    expect(branch.store.header.notesOffer).toBe(true);
    const plainBranch = await createSessionBranch({ source: plain, destinationPath: join(directory, "plain-branch.jsonl"), sessionId: "plain-branch", position: "at" });
    expect("notesOffer" in plainBranch.store.header).toBe(false);

    const lines = readFileSync(path, "utf8").split("\n");
    for (const value of [false, "yes", 1]) {
        const bad = join(directory, `bad-${String(value)}.jsonl`);
        writeFileSync(bad, `${JSON.stringify({ ...JSON.parse(lines[0]!), notesOffer: value })}\n`, { mode: 0o600 });
        await expect(SessionStore.open(bad)).rejects.toThrow();
    }
});

test("a header project role from a later build reads as absent and is not rewritten", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "future-role.jsonl");
    const created = await SessionStore.create(path, { sessionId: "future-role", cwd: "/work/vera" });
    await created.materialize();
    const header = JSON.parse(readFileSync(path, "utf8").split("\n")[0]!);
    for (const role of ["future-role", 42]) {
        writeFileSync(path, `${JSON.stringify({ ...header, projectRole: role })}\n`, { mode: 0o600 });
        const store = await SessionStore.open(path);
        expect(store.header.projectRole).toBeUndefined();
        expect(store.projectRole()).toBeUndefined();
        expect(store.header.id).toBe("future-role");
        expect(JSON.parse(readFileSync(path, "utf8").split("\n")[0]!).projectRole).toBe(role);
    }
});

test("a damaged project role file opens and resumes as an absent role", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "damaged-role.jsonl");
    const created = await SessionStore.create(path, { sessionId: "damaged-role", cwd: "/work/vera" });
    await created.materialize();
    const rolePath = sessionProjectRolePath(path);
    // Invalid JSON, an extra key, an unknown role, and a body past the byte cap.
    const damaged = [
        "{",
        JSON.stringify({ role: "coordinator", extra: true }),
        JSON.stringify({ role: "future-role" }),
        JSON.stringify({ role: "coordinator", padding: "x".repeat(128) }),
    ];
    for (const text of damaged) {
        writeFileSync(rolePath, text, { mode: 0o600 });
        const opened = await SessionStore.open(path);
        expect(opened.header.id).toBe("damaged-role");
        expect(opened.projectRole()).toBeUndefined();
        const resumed = await SessionStore.open(path);
        expect(resumed.header.id).toBe("damaged-role");
        expect(resumed.projectRole()).toBeUndefined();
        expect(readFileSync(rolePath, "utf8")).toBe(text);
    }
});

test("old startupProfile header field still loads as context assembly mode", async () => {    const directory = temporaryDirectory();
    const path = join(directory, "legacy.jsonl");
    writeFileSync(
        path,
        `${JSON.stringify({
            type: "session",
            version: 1,
            id: "legacy-session",
            timestamp: "2026-08-31T00:00:00.000Z",
            cwd: "/work/vera",
            startupProfile: "bare",
        })}\n`,
        { mode: 0o600 },
    );
    const store = await SessionStore.open(path);
    expect(store.header.contextAssemblyMode).toBe("bare");
    expect(store.header).not.toHaveProperty("startupProfile");
});

test("delegation provenance and its model boundary survive reopening", async () => {
    const path = join(temporaryDirectory(), "delegated.jsonl");
    const delegation = {
        kind: "subagent" as const,
        parentId: "parent-session",
        models: [{
            provider: "openrouter",
            model: "worker",
            reasoningEffort: "low" as const,
        }],
    };
    const store = await SessionStore.create(path, {
        sessionId: "child-session",
        cwd: "/work/vera",
        parentId: delegation.parentId,
        delegation,
    });

    expect(store.header.delegation).toEqual(delegation);
    expect((await SessionStore.open(path)).header.delegation).toEqual(delegation);
});

test("harness messages replay outside model history", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "harness.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "harness",
        cwd: "/work/vera",
    });
    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "hello" }],
    });
    await store.appendHarnessMessage("Model changed.", "soft");

    const reopened = await SessionStore.open(path);
    expect(reopened.messages()).toEqual([{
        role: "user",
        content: [{ type: "text", text: "hello" }],
    }]);
    expect(reopened.projectedHarnessMessages()).toEqual([{
        afterMessage: 1,
        id: "harness:0",
        text: "Model changed.",
        tone: "soft",
    }]);
});

test("a harness marker after synchronized context follows the next user message", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "context-harness.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "context-harness",
        cwd: "/work/vera",
    });
    await store.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "inherited" }],
        internal: true,
        source: { provider: "test", api: "test", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    });
    await store.appendHarnessMessage("Caught up.", "soft");
    expect(store.projectedHarnessMessages()).toEqual([]);

    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "follow up" }],
    });
    expect(store.projectedHarnessMessages()).toEqual([{
        afterMessage: 2,
        id: "harness:0",
        text: "Caught up.",
        tone: "soft",
    }]);
});

test("session index metadata finds a title without loading the store", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "sessions", "indexed.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "indexed",
        cwd: directory,
    });
    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "  Find   this conversation  " }],
    });

    expect(await readSessionIndexMetadata(path)).toMatchObject({
        header: { id: "indexed", cwd: directory },
        title: "Find this conversation",
    });
});

test("@core session index keeps late names and clears to the first prompt", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "late-name.jsonl");
    const store = await SessionStore.create(path, { sessionId: "late-name", cwd: directory });
    await store.appendMessage(userMessage("  The crow's first   map  "));
    await store.appendName("Old name");
    await store.appendMessage(userMessage("x".repeat(100_000)));
    await store.appendName("The crow's new map");
    expect(store.name()).toBe("The crow's new map");
    expect((await readSessionIndexMetadata(path)).title).toBe("The crow's new map");
    await store.appendName(null);
    expect(JSON.parse(readFileSync(sessionNamePath(path), "utf8"))).toEqual({ name: null });
    expect((await readSessionIndexMetadata(path)).title).toBe("The crow's first map");
    expect(await store.appendFirstName("Automatic name")).toBeUndefined();
});

test("@core writable open heals missing or stale session names without read-only writes", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "heal-name.jsonl");
    const metadataPath = sessionMetadataPath(path);
    const namePath = sessionNamePath(path);
    const store = await SessionStore.create(path, { sessionId: "heal-name", cwd: directory });
    await store.appendMessage(userMessage("First map"));
    await store.appendName("Old map");
    await store.appendMessage(userMessage("x".repeat(100_000)));
    await store.setArchived(true);
    appendFileSync(path, `${JSON.stringify({ type: "session_name", timestamp: new Date().toISOString(), name: "New map" })}\n`);
    const stale = readFileSync(namePath, "utf8");
    const snapshot = await SessionStore.openReadOnly(path);
    expect(snapshot.name()).toBe("New map");
    await snapshot.closeReadOnly();
    expect(readFileSync(namePath, "utf8")).toBe(stale);
    expect((await SessionStore.open(path)).name()).toBe("New map");
    expect(JSON.parse(readFileSync(namePath, "utf8"))).toEqual({ name: "New map" });
    expect(JSON.parse(readFileSync(metadataPath, "utf8"))).toEqual({ archived: true });
    expect((await readSessionIndexMetadata(path)).title).toBe("New map");

    rmSync(namePath);
    const missingSnapshot = await SessionStore.openReadOnly(path);
    await missingSnapshot.closeReadOnly();
    expect(existsSync(namePath)).toBe(false);
    expect((await readSessionIndexMetadata(path)).title).toBe("Old map");
    await SessionStore.open(path);
    expect((await readSessionIndexMetadata(path)).title).toBe("New map");
    expect(JSON.parse(readFileSync(namePath, "utf8"))).toEqual({ name: "New map" });
    appendFileSync(path, `${JSON.stringify({ type: "session_name", timestamp: new Date().toISOString(), name: null })}\n`);
    await SessionStore.open(path);
    expect(JSON.parse(readFileSync(namePath, "utf8"))).toEqual({ name: null });
    expect((await readSessionIndexMetadata(path)).title).toBe("First map");
});

test("@core a failed name-index heal does not prevent opening a session", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, `${"c".repeat(210)}.jsonl`);
    const metadataPath = sessionMetadataPath(path);
    const namePath = sessionNamePath(path);
    const store = await SessionStore.create(path, { sessionId: "heal-failure", cwd: directory });
    await store.appendMessage(userMessage("First map"));
    appendFileSync(path, `${JSON.stringify({ type: "session_name", timestamp: new Date().toISOString(), name: "New map" })}\n`);
    writeFileSync(metadataPath, JSON.stringify({ archived: true }));
    writeFileSync(namePath, JSON.stringify({ name: "Old map" }));
    await expect(writeSessionName(path, "New map")).rejects.toThrow();
    const opened = await SessionStore.open(path);
    expect(opened.name()).toBe("New map");
    expect(opened.archived()).toBe(true);
    expect(JSON.parse(readFileSync(namePath, "utf8"))).toEqual({ name: "Old map" });

    const shortPath = join(directory, "short.jsonl");
    renameSync(path, shortPath);
    renameSync(metadataPath, sessionMetadataPath(shortPath));
    renameSync(namePath, sessionNamePath(shortPath));
    const healed = await SessionStore.open(shortPath);
    expect(healed.name()).toBe("New map");
    expect(JSON.parse(readFileSync(sessionNamePath(shortPath), "utf8"))).toEqual({ name: "New map" });
});

test("@core concurrent archive and rename keep both sidecar fields", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "concurrent.jsonl");
    const store = await SessionStore.create(path, { sessionId: "concurrent", cwd: directory });
    await store.appendMessage(userMessage("First map"));
    await Promise.all([store.appendName("Crow's map"), writeSessionArchived(path, true)]);
    expect(JSON.parse(readFileSync(sessionNamePath(path), "utf8"))).toEqual({ name: "Crow's map" });
    expect(JSON.parse(readFileSync(sessionMetadataPath(path), "utf8"))).toEqual({ archived: true });
    await store.appendName(null);
    expect(JSON.parse(readFileSync(sessionNamePath(path), "utf8"))).toEqual({ name: null });
    expect(JSON.parse(readFileSync(sessionMetadataPath(path), "utf8"))).toEqual({ archived: true });
    const indexed = await readSessionIndexMetadata(path);
    expect(indexed.title).toBe("First map");
    expect(indexed.archived).toBe(true);
});

test("@core a failed name index write is repaired on the next writable open", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "failed-name.jsonl");
    const namePath = sessionNamePath(path);
    const store = await SessionStore.create(path, { sessionId: "failed-name", cwd: directory });
    await store.appendMessage(userMessage("First map"));
    await store.appendMessage(userMessage("x".repeat(100_000)));
    mkdirSync(namePath);
    await expect(store.appendName("Recovered map")).rejects.toThrow();
    expect(store.name()).toBe("Recovered map");
    expect(await store.appendFirstName("Automatic map")).toBeUndefined();
    expect(readFileSync(path, "utf8")).toContain('"name":"Recovered map"');
    rmSync(namePath, { recursive: true });
    expect((await SessionStore.open(path)).name()).toBe("Recovered map");
    expect((await readSessionIndexMetadata(path)).title).toBe("Recovered map");
});

test("@core a deferred rename publishes the session before its sidecar", async () => {
    const directory = temporaryDirectory();
    for (const foreign of [false, true]) {
        const path = join(directory, `deferred-name-${foreign}.jsonl`);
        const namePath = sessionNamePath(path);
        let atAppend: { session: boolean; sidecar: boolean } | undefined;
        const store = await SessionStore.create(path, {
            sessionId: `deferred-${foreign}`,
            cwd: directory,
            deferFile: true,
            onRecordAppended: (_line, record) => {
                if (record.type === "session_name") atAppend = { session: existsSync(path), sidecar: existsSync(namePath) };
            },
        });
        await store.appendApprovalMode("ask");
        expect(store.isMaterialized()).toBe(false);
        expect(existsSync(path)).toBe(false);
        expect(existsSync(namePath)).toBe(false);
        if (foreign) {
            await store.appendForeignRecord({ type: "session_name", timestamp: new Date().toISOString(), name: "Crow's map" });
        } else {
            await store.appendName("Crow's map");
            expect(atAppend).toEqual({ session: true, sidecar: false });
        }
        expect(store.isMaterialized()).toBe(true);
        expect(JSON.parse(readFileSync(namePath, "utf8"))).toEqual({ name: "Crow's map" });
        await store.appendMessage(userMessage("First prompt"));
        expect((await readSessionIndexMetadata(path)).title).toBe("Crow's map");
        await store.appendName(null);
        expect(JSON.parse(readFileSync(namePath, "utf8"))).toEqual({ name: null });
        expect((await readSessionIndexMetadata(path)).title).toBe("First prompt");
    }
});

test("@core deferred rename retries after removing a blocked sidecar", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "deferred-named-failure.jsonl");
    const namePath = sessionNamePath(path);
    const store = await SessionStore.create(path, { sessionId: "deferred-named-failure", cwd: directory, deferFile: true });
    await store.appendApprovalMode("ask");
    mkdirSync(namePath);
    await expect(store.appendName("Crow's map")).rejects.toThrow();
    expect(store.isMaterialized()).toBe(false);
    expect(existsSync(path)).toBe(false);
    expect(store.name()).toBeUndefined();
    rmSync(namePath, { recursive: true });
    await store.appendName("Crow's map");
    expect(JSON.parse(readFileSync(namePath, "utf8"))).toEqual({ name: "Crow's map" });
    expect((await readSessionIndexMetadata(path)).title).toBe("Crow's map");
});

test("@core a failed deferred name-index write leaves the durable session usable", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, `${"c".repeat(200)}.jsonl`);
    const temporary = `${path}.${"a".repeat(36)}.tmp`;
    writeFileSync(temporary, "");
    rmSync(temporary);
    const store = await SessionStore.create(path, { sessionId: "deferred-index-failure", cwd: directory, deferFile: true });
    await expect(writeSessionName(path, "Crow's map")).rejects.toThrow();
    await expect(store.appendName("Crow's map")).rejects.toThrow();
    expect(store.isMaterialized()).toBe(true);
    expect(existsSync(path)).toBe(true);
    expect(existsSync(sessionNamePath(path))).toBe(false);
    expect(store.name()).toBe("Crow's map");
    expect((await SessionStore.open(path)).name()).toBe("Crow's map");
    expect(store.pendingRecords()).toEqual([]);
});

test("deferred creation discards an orphaned name before publishing the session", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "deferred.jsonl");
    writeFileSync(sessionMetadataPath(path), '{"archived":true}');
    writeFileSync(sessionNamePath(path), '{"name":"Old map"}');
    const store = await SessionStore.create(path, { sessionId: "deferred", cwd: directory, deferFile: true });
    await store.appendMessage(userMessage("New map"));
    expect((await readSessionIndexMetadata(path)).title).toBe("New map");
    expect((await readSessionIndexMetadata(path)).archived).toBe(false);
    await store.appendName("Crow's map");
    expect((await readSessionIndexMetadata(path)).title).toBe("Crow's map");
});

test("deferred creation rolls back if it cannot remove an orphaned sidecar", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "deferred-failure.jsonl");
    const namePath = sessionNamePath(path);
    mkdirSync(namePath);
    const store = await SessionStore.create(path, { sessionId: "deferred-failure", cwd: directory, deferFile: true });
    await expect(store.appendMessage(userMessage("New map"))).rejects.toThrow();
    expect(existsSync(path)).toBe(false);
    rmSync(namePath, { recursive: true });
    await store.appendMessage(userMessage("New map"));
    expect((await readSessionIndexMetadata(path)).title).toBe("New map");
});

test("@core foreign names update the indexed-live store and session index", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "foreign-name.jsonl");
    const store = await SessionStore.create(path, { sessionId: "foreign", cwd: directory });
    await store.appendMessage(userMessage("First map"));
    await store.appendMessage(userMessage("x".repeat(100_000)));
    const name = { type: "session_name" as const, timestamp: new Date().toISOString(), name: "Crow's map" };
    const line = await store.appendForeignRecord(name);
    expect(store.name()).toBe("Crow's map");
    expect(await store.readRecord(line - 1)).toEqual(name);
    const records = [];
    for await (const item of store.walkRecords("session_name")) records.push(item.record);
    expect(records).toEqual([name]);
    expect((await readIndexedLiveContext(path)).name).toEqual(name);
    expect((await readSessionIndexMetadata(path)).title).toBe("Crow's map");
});

test("session origins persist an immutable branch parent edge", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "child.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "child",
        cwd: directory,
        origin: {
            sessionId: "parent",
            entryId: "message-2",
            position: "before",
        },
    });

    expect(store.header.origin).toEqual({
        sessionId: "parent",
        entryId: "message-2",
        position: "before",
    });
    expect((await SessionStore.open(path)).header.origin)
        .toEqual(store.header.origin);
    await expect(SessionStore.create(join(directory, "invalid.jsonl"), {
        sessionId: "invalid",
        cwd: directory,
        origin: {
            sessionId: "",
            entryId: null,
            position: "at",
        },
    })).rejects.toThrow("invalid origin");
});

test("agent failures are durable and idempotent", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "failure.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "failed-session",
        cwd: "/work/vera",
        now: dates(
            "2026-07-22T19:00:00.000Z",
            "2026-07-22T19:01:00.000Z",
        ),
    });
    const failure = await store.appendAgentFailure(
        "failure-1",
        "Resident agent stopped unexpectedly",
    );
    expect(await store.appendAgentFailure(
        "failure-1",
        "Resident agent stopped unexpectedly",
    )).toEqual(failure);
    await expect(store.appendAgentFailure("failure-2", "different"))
        .rejects.toThrow("different agent failure");
    await expect(store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "too late" }],
    })).rejects.toThrow("Cannot append after the terminal agent failure");

    expect((await SessionStore.open(path)).agentFailure()).toEqual(failure);
    expect(readLines(path).filter((entry) => entry.type === "agent_failure"))
        .toHaveLength(1);

    appendFileSync(path, `${JSON.stringify({
        ...failure,
        timestamp: "2026-07-22T19:02:00.000Z",
    })}\n`);
    expect((await SessionStore.open(path)).agentFailure()).toEqual(failure);
});

test("session store ignores removed file checkpoint records", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const user: ModelMessage = {
        role: "user",
        content: [{ type: "text", text: "keep the conversation" }],
    };
    const assistant: ModelMessage = {
        role: "assistant",
        content: [{ type: "text", text: "kept" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    writeFileSync(path, [
        JSON.stringify({
            type: "session",
            version: SESSION_FORMAT_VERSION,
            id: "session-1",
            timestamp: "2026-07-19T12:00:00.000Z",
            cwd: directory,
        }),
        JSON.stringify({
            type: "message",
            id: "message-1",
            parentId: null,
            timestamp: "2026-07-19T12:00:01.000Z",
            message: user,
        }),
        JSON.stringify({
            type: "checkpoint",
            timestamp: "2026-07-19T12:00:02.000Z",
            checkpointId: "removed-checkpoint",
            path: join(directory, "changed.txt"),
            existedBefore: true,
            tool: "edit",
            userMessageId: "message-1",
            beforeSha256: "a".repeat(64),
            afterSha256: "b".repeat(64),
        }),
        JSON.stringify({
            type: "message",
            id: "message-2",
            parentId: "message-1",
            timestamp: "2026-07-19T12:00:03.000Z",
            message: assistant,
        }),
        "",
    ].join("\n"));

    const reopened = await SessionStore.open(path);

    expect(reopened.messages()).toEqual([user, assistant]);
    expect((await collectSessionEntries(reopened))).toHaveLength(2);
});

test("session store rejects malformed removed checkpoint records", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    writeFileSync(path, [
        JSON.stringify({
            type: "session",
            version: SESSION_FORMAT_VERSION,
            id: "session-1",
            timestamp: "2026-07-19T12:00:00.000Z",
            cwd: directory,
        }),
        JSON.stringify({
            type: "checkpoint",
            timestamp: "2026-07-19T12:00:01.000Z",
            checkpointId: "broken-checkpoint",
        }),
        "",
    ].join("\n"));

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 2 is not a valid removed checkpoint entry",
    );
});

test("session store serializes concurrent appends into one chain", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        now: dates(
            "2026-07-17T12:00:00.000Z",
            "2026-07-17T12:00:01.000Z",
            "2026-07-17T12:00:02.000Z",
        ),
        createId: values("message-1", "message-2"),
    });
    const first: ModelMessage = {
        role: "user",
        content: [{ type: "text", text: "first" }],
    };
    const second: ModelMessage = {
        role: "user",
        content: [{ type: "text", text: "second" }],
    };

    await Promise.all([
        store.appendMessage(first),
        store.appendMessage(second),
    ]);

    expect((await collectSessionEntries(store)).map((entry) => entry.parentId)).toEqual([
        null,
        "message-1",
    ]);
    expect((await SessionStore.open(path)).messages()).toEqual([first, second]);
});

test("conversation rewind keeps the physical tail and survives restart", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const firstUser: ModelMessage = {
        role: "user",
        content: [{ type: "text", text: "first request" }],
    };
    const firstAssistant = assistantMessage("first answer");
    const secondUser: ModelMessage = {
        role: "user",
        content: [{ type: "text", text: "second request" }],
    };
    const secondAssistant = assistantMessage("second answer");
    const replacementUser: ModelMessage = {
        role: "user",
        content: [{ type: "text", text: "replacement request" }],
    };
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        now: dates(
            "2026-07-19T12:00:00.000Z",
            "2026-07-19T12:00:01.000Z",
            "2026-07-19T12:00:02.000Z",
            "2026-07-19T12:00:03.000Z",
            "2026-07-19T12:00:04.000Z",
            "2026-07-19T12:00:05.000Z",
            "2026-07-19T12:00:06.000Z",
        ),
        createId: values(
            "message-1",
            "message-2",
            "message-3",
            "message-4",
            "message-5",
        ),
    });
    await store.appendMessage(firstUser);
    await store.appendMessage(firstAssistant);
    const secondBoundary = await store.appendMessage(secondUser);
    await store.appendMessage(secondAssistant);

    const rewind = await store.rewindBefore(secondBoundary.id);

    expect(rewind).toEqual({
        type: "rewind",
        timestamp: "2026-07-19T12:00:05.000Z",
        userMessageId: "message-3",
        previousHeadId: "message-4",
        headId: "message-2",
    });
    expect(store.activeHeadId()).toBe("message-2");
    expect(store.activeEntries().map((entry) => entry.id)).toEqual([
        "message-1",
        "message-2",
    ]);
    expect(store.messages()).toEqual([firstUser, firstAssistant]);
    expect((await collectSessionEntries(store))).toHaveLength(4);
    expect(readLines(path).map((line) => line.type)).toEqual([
        "session",
        "message",
        "message",
        "message",
        "message",
        "rewind",
    ]);
    await expect(store.rewindBefore(secondBoundary.id)).rejects.toThrow(
        "Rewind boundary message-3 is not an active user message",
    );

    const replacement = await store.appendMessage(replacementUser);

    expect(replacement.parentId).toBe("message-2");
    expect(store.messages()).toEqual([
        firstUser,
        firstAssistant,
        replacementUser,
    ]);

    const reopened = await SessionStore.open(path, {
        now: dates("2026-07-19T12:00:07.000Z"),
    });
    expect(reopened.header.id).toBe("session-1");
    expect(reopened.activeHeadId()).toBe("message-5");
    expect(reopened.messages()).toEqual([
        firstUser,
        firstAssistant,
        replacementUser,
    ]);
    expect((await collectSessionEntries(reopened)).map((entry) => entry.id)).toEqual([
        "message-1",
        "message-2",
        "message-3",
        "message-4",
        "message-5",
    ]);

    expect(await reopened.rewindBefore("message-1")).toEqual({
        type: "rewind",
        timestamp: "2026-07-19T12:00:07.000Z",
        userMessageId: "message-1",
        previousHeadId: "message-5",
        headId: null,
    });
    const rewoundAgain = await SessionStore.open(path);
    expect(rewoundAgain.activeHeadId()).toBeNull();
    expect(rewoundAgain.messages()).toEqual([]);
    expect(await collectSessionEntries(rewoundAgain)).toHaveLength(5);
});

test("session store rejects a rewind record from an inactive head", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    writeFileSync(path, [
        JSON.stringify({
            type: "session",
            version: SESSION_FORMAT_VERSION,
            id: "session-1",
            timestamp: "2026-07-19T12:00:00.000Z",
            cwd: directory,
        }),
        JSON.stringify({
            type: "message",
            id: "message-1",
            parentId: null,
            timestamp: "2026-07-19T12:00:01.000Z",
            message: {
                role: "user",
                content: [{ type: "text", text: "first request" }],
            },
        }),
        JSON.stringify({
            type: "message",
            id: "message-2",
            parentId: "message-1",
            timestamp: "2026-07-19T12:00:02.000Z",
            message: assistantMessage("answer"),
        }),
        JSON.stringify({
            type: "rewind",
            timestamp: "2026-07-19T12:00:03.000Z",
            userMessageId: "message-1",
            previousHeadId: "message-1",
            headId: null,
        }),
        "",
    ].join("\n"));

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 4 rewinds from inactive head message-1",
    );
});

test("session store rejects a message that jumps onto an abandoned tail", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    writeFileSync(path, [
        JSON.stringify({
            type: "session",
            version: SESSION_FORMAT_VERSION,
            id: "session-1",
            timestamp: "2026-07-19T12:00:00.000Z",
            cwd: directory,
        }),
        JSON.stringify({
            type: "message",
            id: "message-1",
            parentId: null,
            timestamp: "2026-07-19T12:00:01.000Z",
            message: {
                role: "user",
                content: [{ type: "text", text: "first request" }],
            },
        }),
        JSON.stringify({
            type: "message",
            id: "message-2",
            parentId: "message-1",
            timestamp: "2026-07-19T12:00:02.000Z",
            message: assistantMessage("answer"),
        }),
        JSON.stringify({
            type: "rewind",
            timestamp: "2026-07-19T12:00:03.000Z",
            userMessageId: "message-1",
            previousHeadId: "message-2",
            headId: null,
        }),
        JSON.stringify({
            type: "message",
            id: "message-3",
            parentId: "message-2",
            timestamp: "2026-07-19T12:00:04.000Z",
            message: assistantMessage("jumped back"),
        }),
        "",
    ].join("\n"));

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 5 does not extend the active head",
    );
});

test("model settings records restore the latest complete selection", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        now: dates(
            "2026-07-17T12:00:00.000Z",
            "2026-07-17T12:00:01.000Z",
            "2026-07-17T12:00:02.000Z",
        ),
    });

    await store.appendModelSettings({
        model: "first-model",
        reasoningEffort: "high",
    });
    await store.appendModelSettings({ model: "second-model" });

    expect(store.modelSettings()).toEqual({ model: "second-model" });
    expect(readLines(path).slice(1)).toEqual([
        {
            type: "model_settings",
            timestamp: "2026-07-17T12:00:01.000Z",
            settings: {
                model: "first-model",
                reasoningEffort: "high",
            },
        },
        {
            type: "model_settings",
            timestamp: "2026-07-17T12:00:02.000Z",
            settings: { model: "second-model" },
        },
    ]);

    const reopened = await SessionStore.open(path);
    expect(reopened.modelSettings()).toEqual({ model: "second-model" });
    expect(reopened.messages()).toEqual([]);
});

test("model settings persist the provider and survive reopening", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        now: dates(
            "2026-07-17T12:00:00.000Z",
            "2026-07-17T12:00:01.000Z",
        ),
    });

    await store.appendModelSettings({
        provider: "openai-codex",
        model: "gpt-5.6-sol",
        reasoningEffort: "medium",
    });

    expect(readLines(path).slice(1)).toEqual([
        {
            type: "model_settings",
            timestamp: "2026-07-17T12:00:01.000Z",
            settings: {
                provider: "openai-codex",
                model: "gpt-5.6-sol",
                reasoningEffort: "medium",
            },
        },
    ]);

    const reopened = await SessionStore.open(path);
    expect(reopened.modelSettings()).toEqual({
        provider: "openai-codex",
        model: "gpt-5.6-sol",
        reasoningEffort: "medium",
    });
});

test("model settings written before providers were persisted stay unrecorded", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    appendFileSync(path, `${JSON.stringify({
        type: "model_settings",
        timestamp: "2026-07-17T12:00:01.000Z",
        settings: { model: "legacy-model", reasoningEffort: "high" },
    })}\n`);

    const reopened = await SessionStore.open(path);
    const settings = reopened.modelSettings();
    expect(settings).toEqual({
        model: "legacy-model",
        reasoningEffort: "high",
    });
    // The resume path distinguishes an unrecorded provider from a recorded
    // one, so the key must be absent rather than present and undefined.
    expect(Object.keys(settings ?? {})).not.toContain("provider");
});

test("session store rejects invalid model settings before writing", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });

    await expect(store.appendModelSettings({ model: "" })).rejects.toThrow(
        "Cannot append invalid model settings",
    );
    await expect(store.appendModelSettings({
        model: "test",
        reasoningEffort: "",
    } as unknown as ModelTurnSettings)).rejects.toThrow(
        "Cannot append invalid model settings",
    );
    expect(readLines(path)).toHaveLength(1);
});

test("session names are append-only and clearing restores the fallback", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        now: dates(
            "2026-07-23T12:00:00.000Z",
            "2026-07-23T12:00:01.000Z",
            "2026-07-23T12:00:02.000Z",
        ),
    });

    await store.appendName("  Release planning  ");
    expect(store.name()).toBe("Release planning");

    await store.appendName(null);
    expect(store.name()).toBeUndefined();
    expect(readLines(path).slice(1)).toEqual([
        {
            type: "session_name",
            timestamp: "2026-07-23T12:00:01.000Z",
            name: "Release planning",
        },
        {
            type: "session_name",
            timestamp: "2026-07-23T12:00:02.000Z",
            name: null,
        },
    ]);

    const reopened = await SessionStore.open(path);
    expect(reopened.name()).toBeUndefined();
});

test("a first name is written only when the session was never named", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });

    const [renamed, suggested] = await Promise.all([
        store.appendName("Captain's choice"),
        store.appendFirstName("Crow's guess"),
    ]);
    expect(renamed.name).toBe("Captain's choice");
    expect(suggested).toBeUndefined();
    expect(store.name()).toBe("Captain's choice");

    await store.appendName(null);
    expect(await store.appendFirstName("Crow's guess")).toBeUndefined();
    expect(store.name()).toBeUndefined();

    const freshPath = join(directory, "fresh.jsonl");
    const fresh = await SessionStore.create(freshPath, {
        sessionId: "session-2",
        cwd: directory,
    });
    expect((await fresh.appendFirstName("Shiny button heist"))?.name)
        .toBe("Shiny button heist");
    expect(await fresh.appendFirstName("Second guess")).toBeUndefined();

    const reopened = await SessionStore.open(freshPath);
    expect(reopened.name()).toBe("Shiny button heist");
    expect(await reopened.appendFirstName("Third guess")).toBeUndefined();
});

test("session names reject empty, oversized, and malformed values", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });

    await expect(store.appendName("   ")).rejects.toThrow(
        "Session name must be 1 to 200 UTF-8 bytes",
    );
    await expect(store.appendName("a".repeat(201))).rejects.toThrow(
        "Session name must be 1 to 200 UTF-8 bytes",
    );
    expect(readLines(path)).toHaveLength(1);

    appendFileSync(path, `${JSON.stringify({
        type: "session_name",
        timestamp: "2026-07-23T12:00:01.000Z",
        name: 42,
    })}\n`);
    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 2 is not a valid session name entry",
    );
});

test("session identity is durable, immutable, and model-visible only", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    await store.appendIdentity({
        name: "calm-wren:0001",
        key: "calm-wren:0001",
    });
    await store.appendMessage(userMessage("visible request"));

    const identityMessage: ModelMessage = {
        role: "user",
        internal: true,
        content: [{
            type: "text",
            text: "Your session identity is calm-wren:0001.",
        }],
    };
    expect(store.identity()).toMatchObject({
        name: "calm-wren:0001",
        key: "calm-wren:0001",
    });
    expect(store.messages()).toEqual([userMessage("visible request")]);
    expect(store.modelContext()).toEqual([
        identityMessage,
        userMessage("visible request"),
    ]);
    expect(store.activeEntries()).toHaveLength(1);
    await expect(store.appendIdentity({
        name: "other-wren:0002",
        key: "other-wren:0002",
    })).rejects.toThrow("Session identity is already recorded");

    await store.appendHarnessMessage("After the request.", "soft");
    expect(projectTranscript(
        store.messages(),
        undefined,
        store.activeMessageStamps(),
        store.projectedHarnessMessages(),
    )).toMatchObject([
        { kind: "user", text: "visible request" },
        { kind: "harness", text: "After the request.", tone: "soft" },
    ]);

    const reopened = await SessionStore.open(path);
    expect(reopened.identity()).toEqual(store.identity());
    expect(reopened.modelContext()[0]).toEqual(identityMessage);
});

test("a classifier failure that ended a turn survives a reopen and replays as facts", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const classifierFailure = {
        tool: "write",
        classifier: "openai-codex/gpt-6-luna",
        kind: "rate_limit" as const,
        detail: "OpenAI Codex usage limit reached: The usage limit has been reached",
        resetsAt: 1792103726000,
    };
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    await store.appendMessage(userMessage("save the crow's map"));
    await store.appendMessage({
        role: "assistant",
        content: [],
        source: { provider: "vera", api: "review", model: "test" },
        usage: emptyUsage(),
        stopReason: "error",
        errorMessage: "The approval classifier failed.",
        classifierFailure,
    });

    const reopened = await SessionStore.open(path);

    expect(projectTranscript(reopened.messages()).at(-1)).toEqual({
        kind: "error",
        outcome: "error",
        detail: "The approval classifier failed.",
        classifierFailure,
    });
});

test("withheld calls, their classifier outcomes and a model failure survive a reopen", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    const denial = {
        kind: "denied" as const,
        riskLevel: "high" as const,
        reason: "Deletes the crow's nest, which the user never asked for.",
    };
    await store.appendMessage(userMessage("burn the nest, then hang the lantern"));
    await store.appendMessage({
        role: "assistant",
        content: [
            { type: "tool_call", id: "call-burn", name: "bash", input: { command: "rm -rf ~/crows-nest" } },
            { type: "tool_call", id: "call-lantern", name: "write", input: { path: "lantern.md", content: "lit" } },
        ],
        source: { provider: "vera", api: "review", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    });
    await store.appendMessage({
        role: "tool_result",
        toolCallId: "call-burn",
        toolName: "bash",
        content: [{ type: "text", text: denial.reason }],
        isError: true,
        withheld: true,
        classifierOutcome: denial,
    });
    await store.appendMessage({
        role: "tool_result",
        toolCallId: "call-lantern",
        toolName: "write",
        content: [{ type: "text", text: "The turn was cancelled before classification finished." }],
        isError: true,
        withheld: true,
        classifierOutcome: { kind: "cancelled" },
    });
    const modelFailure = {
        model: "faux/crow-main",
        kind: "invalid_request" as const,
        statusCode: 400,
        providerMessage: "The crow dropped the request in a storm.",
    };
    await store.appendMessage({
        role: "assistant",
        content: [],
        source: { provider: "faux", api: "openai-completions", model: "crow-main" },
        usage: emptyUsage(),
        stopReason: "error",
        errorMessage: "faux returned HTTP 400",
        modelFailure,
    });

    const reopened = await SessionStore.open(path);
    const replayed = projectTranscript(reopened.messages());

    expect(replayed
        .filter((entry) => entry.kind === "tool_result")
        .map((entry) => entry.kind === "tool_result"
            ? { withheld: entry.withheld, outcome: entry.classifierOutcome }
            : undefined))
        .toEqual([
            { withheld: true, outcome: denial },
            { withheld: true, outcome: { kind: "cancelled" } },
        ]);
    expect(replayed.at(-1)).toMatchObject({ kind: "error", modelFailure });
    await expect(store.appendMessage({
        role: "tool_result",
        toolCallId: "call-burn",
        toolName: "bash",
        content: [{ type: "text", text: "denied" }],
        isError: true,
        withheld: false,
    } as unknown as ModelMessage)).rejects.toThrow("Cannot append an invalid model message");
    await expect(store.appendMessage({
        role: "tool_result",
        toolCallId: "call-burn",
        toolName: "bash",
        content: [{ type: "text", text: "denied" }],
        isError: true,
        classifierOutcome: { kind: "denied", riskLevel: "dire", reason: "No." },
    } as unknown as ModelMessage)).rejects.toThrow("Cannot append an invalid model message");
});

test("permission records restore the latest mode outside message history", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        now: dates(
            "2026-07-17T12:00:00.000Z",
            "2026-07-17T12:00:01.000Z",
            "2026-07-17T12:00:02.000Z",
        ),
    });

    await store.appendApprovalMode("ask");
    await store.appendApprovalMode("full_access");

    expect(store.approvalMode()).toBe("full_access");
    expect(readLines(path).slice(1)).toEqual([
        {
            type: "permissions",
            timestamp: "2026-07-17T12:00:01.000Z",
            mode: "ask",
        },
        {
            type: "permissions",
            timestamp: "2026-07-17T12:00:02.000Z",
            mode: "full_access",
        },
    ]);

    const reopened = await SessionStore.open(path);
    expect(reopened.approvalMode()).toBe("full_access");
    expect(reopened.messages()).toEqual([]);
});

test("session store rejects invalid permissions before writing", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });

    await expect(store.appendApprovalMode(
        "../always-allow" as "full_access",
    )).rejects.toThrow("Cannot append invalid permissions mode");
    expect(readLines(path)).toHaveLength(1);
});

test("session store migrates the former automatic mode name", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    appendFileSync(path, `${JSON.stringify({
        type: "permissions",
        timestamp: "2026-07-23T12:00:01.000Z",
        mode: "approve_for_me",
    })}\n`);

    expect((await SessionStore.open(path)).approvalMode()).toBe("auto");
});

test("permission grants survive reopening the durable session", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        now: dates(
            "2026-07-17T12:00:00.000Z",
            "2026-07-17T12:00:01.000Z",
        ),
        createId: values("grant-1"),
    });

    const proposal = {
        kind: "action",
        when: { operation: "git.push" },
        scope: "session",
        lifetime: "session",
    } as const;
    await store.appendPermissionGrants([proposal]);
    expect(store.permissionGrants()).toEqual([{
        ...proposal,
        id: "grant-1:0",
    }]);
    expect(readLines(path).at(-1)).toEqual({
        type: "permission_grants",
        id: "grant-1",
        timestamp: "2026-07-17T12:00:01.000Z",
        grants: [{ ...proposal, id: "grant-1:0" }],
    });

    const reopened = await SessionStore.open(path);
    expect(reopened.permissionGrants()).toEqual([{
        ...proposal,
        id: "grant-1:0",
    }]);
});

test("revoking a grant appends rather than edits, and outlives a reopen", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        now: dates(
            "2026-07-25T12:00:00.000Z",
            "2026-07-25T12:00:01.000Z",
            "2026-07-25T12:00:02.000Z",
        ),
        createId: values("grant-1"),
    });

    const proposal = {
        kind: "action",
        when: { operation: "git.push" },
        scope: "session",
        lifetime: "session",
    } as const;
    await store.appendPermissionGrants([proposal]);
    expect(await store.revokePermissionGrant("grant-1:0")).toBe(true);
    expect(store.permissionGrants()).toEqual([]);

    // The grant entry is still on disk. An append-only log cannot delete it, so
    // the revocation is its own entry that the read subtracts.
    const lines = readLines(path);
    expect(lines.at(-2)).toMatchObject({ type: "permission_grants" });
    expect(lines.at(-1)).toEqual({
        type: "permission_grant_revocation",
        timestamp: "2026-07-25T12:00:02.000Z",
        ids: ["grant-1:0"],
    });

    // The property that matters: a revoked grant must not come back on resume.
    const reopened = await SessionStore.open(path);
    expect(reopened.permissionGrants()).toEqual([]);
});

test("revoking an unknown or already revoked grant writes nothing", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        createId: values("grant-1"),
    });
    await store.appendPermissionGrants([{
        kind: "action",
        when: { operation: "git.push" },
        scope: "session",
        lifetime: "session",
    }]);

    expect(await store.revokePermissionGrant("not-a-grant")).toBe(false);
    const afterUnknown = readLines(path).length;
    expect(await store.revokePermissionGrant("grant-1:0")).toBe(true);
    // A client retrying a stale ID must not be able to grow the log.
    expect(await store.revokePermissionGrant("grant-1:0")).toBe(false);
    expect(readLines(path).length).toBe(afterUnknown + 1);
});

test("a revocation naming a migrated-away grant still loads", async () => {
    // Rejecting it would make an old session unopenable over a permission the
    // user had already given up.
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    appendFileSync(path, `${JSON.stringify({
        type: "permission_grant_revocation",
        timestamp: "2026-07-25T12:00:02.000Z",
        ids: ["grant-that-no-longer-exists"],
    })}\n`);

    const store = await SessionStore.open(path);
    expect(store.permissionGrants()).toEqual([]);
});

test("a revocation entry with no IDs is rejected", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    appendFileSync(path, `${JSON.stringify({
        type: "permission_grant_revocation",
        timestamp: "2026-07-25T12:00:02.000Z",
        ids: [],
    })}\n`);

    await expect(SessionStore.open(path)).rejects.toThrow(
        /permission grant revocation entry/,
    );
});

test("legacy claim-shaped grants migrate when the meaning is preserved", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    appendFileSync(path, `${JSON.stringify({
        type: "permission_grants",
        id: "grant-1",
        timestamp: "2026-07-17T12:00:01.000Z",
        grants: [
            {
                id: "grant-1:0",
                kind: "capability",
                when: { capability: "write", pathScope: "workspace" },
                scope: "session",
                lifetime: "session",
            },
            {
                id: "grant-1:1",
                kind: "capability",
                when: { capability: "delete", recursive: true },
                scope: "session",
                lifetime: "session",
            },
            {
                id: "grant-1:2",
                kind: "capability",
                when: { capability: "network", confidence: "exact" },
                scope: "session",
                lifetime: "session",
            },
        ],
    })}\n`);

    expect((await SessionStore.open(path)).permissionGrants()).toEqual([{
        id: "grant-1:0",
        kind: "action",
        when: { verb: "write", scope: "workspace" },
        scope: "session",
        lifetime: "session",
    }]);
});

test("session grants saved with a verb but no tool are dropped on load", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    const scoped: PermissionGrant = {
        id: "grant-1:1",
        kind: "action",
        when: { tool: "shanty_write", verb: "unknown" },
        scope: "session",
        lifetime: "session",
    };
    appendFileSync(path, `${JSON.stringify({
        type: "permission_grants",
        id: "grant-1",
        timestamp: "2026-07-17T12:00:01.000Z",
        grants: [
            {
                id: "grant-1:0",
                kind: "action",
                when: { verb: "unknown" },
                scope: "session",
                lifetime: "session",
            },
            scoped,
        ],
    })}\n`);

    expect((await SessionStore.open(path)).permissionGrants()).toEqual([scoped]);
});

test("legacy command-prefix records remain readable but grant no authority", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    appendFileSync(path, `${JSON.stringify({
        type: "command_prefix",
        timestamp: "2026-07-17T12:00:01.000Z",
        prefix: { tokens: ["git", "push", "origin"] },
    })}\n`);

    expect((await SessionStore.open(path)).permissionGrants()).toEqual([]);
});

test("session store rejects malformed permission grants", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });

    await expect(store.appendPermissionGrants([])).rejects.toThrow(
        "Cannot append invalid permission grants",
    );
    expect(readLines(path)).toHaveLength(1);
});

test("a peer delivery keeps its sender label and message id across a restart", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const delivery = {
        id: "peer:crow:3",
        sourceAgentId: "crow",
        content: "The treasure map is under the parrot.",
        kind: "peer" as const,
        peer: { replyTo: 2, messageId: 3, fromLabel: "Plunder (crow)" },
    };
    const store = await SessionStore.create(path, {
        sessionId: "parent-1",
        cwd: directory,
        now: dates("2026-07-17T12:00:00.000Z", "2026-07-17T12:00:01.000Z"),
    });
    await expect(store.recordDelivery({ ...delivery, id: "bad-kind", kind: "attention" }))
        .rejects.toThrow("delivery peer facts need kind peer");
    await expect(store.recordDelivery({ ...delivery, id: "bad-id", peer: { fromLabel: "crow", messageId: 0 } }))
        .rejects.toThrow("delivery peer facts need kind peer");
    expect(await store.recordDelivery(delivery)).toBe(true);

    const reopened = await SessionStore.open(path);
    expect(reopened.pendingDeliveries()).toEqual([{
        type: "delivery",
        ...delivery,
        peer: { fromLabel: "Plunder (crow)", messageId: 3, replyTo: 2 },
        timestamp: "2026-07-17T12:00:01.000Z",
    }]);
    expect(await reopened.recordDelivery(delivery)).toBe(false);
    await expect(reopened.recordDelivery({ ...delivery, peer: { fromLabel: "crow", messageId: 3 } }))
        .rejects.toThrow("Delivery peer:crow:3 conflicts with its stored payload");
});

test("pending deliveries are idempotent and survive restart until injected", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const delivery = {
        id: "delivery-1",
        sourceAgentId: "background-1",
        content: "Async subagent finished: tests pass.",
    };
    const store = await SessionStore.create(path, {
        sessionId: "parent-1",
        cwd: directory,
        now: dates(
            "2026-07-17T12:00:00.000Z",
            "2026-07-17T12:00:01.000Z",
        ),
    });

    expect(await Promise.all([
        store.recordDelivery(delivery),
        store.recordDelivery(delivery),
    ])).toEqual([true, false]);
    expect(store.pendingDeliveries()).toEqual([{
        type: "delivery",
        ...delivery,
        timestamp: "2026-07-17T12:00:01.000Z",
    }]);
    appendFileSync(
        path,
        '{"type":"message","id":"torn","deliveryId":"delivery-1"',
    );

    const reopened = await SessionStore.open(path, {
        now: dates("2026-07-17T12:00:02.000Z"),
        createId: values("message-1"),
    });
    expect(reopened.pendingDeliveries()).toHaveLength(1);
    const notification: ModelMessage = {
        role: "user",
        internal: true,
        content: [{ type: "text", text: "background result" }],
    };
    await expect(reopened.appendDeliveryMessage(delivery.id, {
        role: "user",
        content: [{ type: "text", text: "not internal" }],
    })).rejects.toThrow("A delivery message must be an internal user message");
    expect(await reopened.appendDeliveryMessage(
        delivery.id,
        notification,
    )).toEqual({
        type: "message",
        id: "message-1",
        parentId: null,
        timestamp: "2026-07-17T12:00:02.000Z",
        deliveryId: "delivery-1",
        message: notification,
    });
    await expect(reopened.appendDeliveryMessage(
        delivery.id,
        notification,
    )).rejects.toThrow("Delivery delivery-1 is not pending");
    expect(await reopened.recordDelivery(delivery)).toBe(false);
    await expect(reopened.recordDelivery({
        ...delivery,
        content: "Conflicting result",
    })).rejects.toThrow(
        "Delivery delivery-1 conflicts with its stored payload",
    );
    expect(reopened.pendingDeliveries()).toEqual([]);

    const afterSecondRestart = await SessionStore.open(path);
    expect(afterSecondRestart.pendingDeliveries()).toEqual([]);
    expect(readLines(path).map((line) => line.type)).toEqual([
        "session",
        "delivery",
        "message",
    ]);
});

test("rewind requeues only a delivery abandoned with its message", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const firstUser: ModelMessage = {
        role: "user",
        content: [{ type: "text", text: "first request" }],
    };
    const secondUser: ModelMessage = {
        role: "user",
        content: [{ type: "text", text: "second request" }],
    };
    const notification: ModelMessage = {
        role: "user",
        internal: true,
        content: [{ type: "text", text: "background result" }],
    };
    const delivery = {
        id: "delivery-1",
        sourceAgentId: "background-1",
        content: "Async subagent finished.",
    };
    const store = await SessionStore.create(path, {
        sessionId: "parent-1",
        cwd: directory,
        now: dates(
            "2026-07-19T12:00:00.000Z",
            "2026-07-19T12:00:01.000Z",
            "2026-07-19T12:00:02.000Z",
            "2026-07-19T12:00:03.000Z",
            "2026-07-19T12:00:04.000Z",
            "2026-07-19T12:00:05.000Z",
            "2026-07-19T12:00:06.000Z",
            "2026-07-19T12:00:07.000Z",
            "2026-07-19T12:00:08.000Z",
        ),
        createId: values(
            "message-1",
            "message-2",
            "message-3",
            "message-4",
            "message-5",
        ),
    });
    const firstBoundary = await store.appendMessage(firstUser);
    await store.appendMessage(assistantMessage("first answer"));
    await store.recordDelivery(delivery);
    await store.appendDeliveryMessage(delivery.id, notification);
    const secondBoundary = await store.appendMessage(secondUser);
    await store.appendMessage(assistantMessage("second answer"));

    expect(store.pendingDeliveries()).toEqual([]);
    await store.rewindBefore(secondBoundary.id);
    expect(store.pendingDeliveries()).toEqual([]);

    await store.rewindBefore(firstBoundary.id);
    const rewound = await SessionStore.open(path, {
        now: dates("2026-07-19T12:00:09.000Z"),
        createId: values("message-6"),
    });
    expect(rewound.pendingDeliveries()).toEqual([{
        type: "delivery",
        ...delivery,
        timestamp: "2026-07-19T12:00:03.000Z",
    }]);

    const reinjected = await rewound.appendDeliveryMessage(
        delivery.id,
        notification,
    );
    expect(reinjected.parentId).toBeNull();
    expect(reinjected.deliveryId).toBe(delivery.id);
    expect(rewound.pendingDeliveries()).toEqual([]);

    const reopened = await SessionStore.open(path);
    expect(reopened.pendingDeliveries()).toEqual([]);
    expect(reopened.activeEntries().map((entry) => entry.id)).toEqual([
        "message-6",
    ]);
    expect((await collectSessionEntries(reopened))).toHaveLength(6);
});

test("session store still reads legacy delivery receipts", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    writeFileSync(path, [
        JSON.stringify({
            type: "session",
            version: SESSION_FORMAT_VERSION,
            id: "parent-1",
            timestamp: "2026-07-17T12:00:00.000Z",
            cwd: directory,
        }),
        JSON.stringify({
            type: "delivery",
            id: "delivery-1",
            sourceAgentId: "background-1",
            content: "Finished.",
            timestamp: "2026-07-17T12:00:01.000Z",
        }),
        JSON.stringify({
            type: "delivery_receipt",
            deliveryId: "delivery-1",
            timestamp: "2026-07-17T12:00:02.000Z",
        }),
        "",
    ].join("\n"));

    expect((await SessionStore.open(path)).pendingDeliveries()).toEqual([]);
});

test("rewind requeues a legacy receipt linked by its record position", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const notification: ModelMessage = {
        role: "user",
        internal: true,
        content: [{ type: "text", text: "old background result" }],
    };
    writeFileSync(path, [
        JSON.stringify({
            type: "session",
            version: SESSION_FORMAT_VERSION,
            id: "parent-1",
            timestamp: "2026-07-17T12:00:00.000Z",
            cwd: directory,
        }),
        JSON.stringify({
            type: "message",
            id: "message-1",
            parentId: null,
            timestamp: "2026-07-17T12:00:01.000Z",
            message: {
                role: "user",
                content: [{ type: "text", text: "first request" }],
            },
        }),
        JSON.stringify({
            type: "message",
            id: "message-2",
            parentId: "message-1",
            timestamp: "2026-07-17T12:00:02.000Z",
            message: assistantMessage("first answer"),
        }),
        JSON.stringify({
            type: "delivery",
            id: "delivery-1",
            sourceAgentId: "background-1",
            content: "Finished.",
            timestamp: "2026-07-17T12:00:03.000Z",
        }),
        JSON.stringify({
            type: "message",
            id: "message-3",
            parentId: "message-2",
            timestamp: "2026-07-17T12:00:04.000Z",
            message: notification,
        }),
        JSON.stringify({
            type: "delivery_receipt",
            deliveryId: "delivery-1",
            timestamp: "2026-07-17T12:00:05.000Z",
        }),
        JSON.stringify({
            type: "message",
            id: "message-4",
            parentId: "message-3",
            timestamp: "2026-07-17T12:00:06.000Z",
            message: {
                role: "user",
                content: [{ type: "text", text: "second request" }],
            },
        }),
        JSON.stringify({
            type: "message",
            id: "message-5",
            parentId: "message-4",
            timestamp: "2026-07-17T12:00:07.000Z",
            message: assistantMessage("second answer"),
        }),
        JSON.stringify({
            type: "rewind",
            timestamp: "2026-07-17T12:00:08.000Z",
            userMessageId: "message-1",
            previousHeadId: "message-5",
            headId: null,
        }),
        "",
    ].join("\n"));

    const reopened = await SessionStore.open(path, {
        now: dates("2026-07-17T12:00:09.000Z"),
        createId: values("message-6"),
    });
    expect(reopened.pendingDeliveries()).toHaveLength(1);
    await reopened.appendDeliveryMessage("delivery-1", notification);
    expect(reopened.pendingDeliveries()).toEqual([]);
    expect((await SessionStore.open(path)).pendingDeliveries()).toEqual([]);
});

test("session store removes one unterminated crash fragment before appending", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const user: ModelMessage = {
        role: "user",
        content: [{ type: "text", text: "kept" }],
    };
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        now: dates("2026-07-17T12:00:00.000Z", "2026-07-17T12:00:01.000Z"),
        createId: values("message-1"),
    });
    await store.appendMessage(user);
    appendFileSync(path, '{"type":"message","id":"torn');

    const reopened = await SessionStore.open(path, {
        now: dates("2026-07-17T12:00:02.000Z"),
        createId: values("message-2"),
    });
    expect(reopened.messages()).toEqual([user]);
    await reopened.appendMessage({
        role: "user",
        content: [{ type: "text", text: "after restart" }],
    });

    expect(readLines(path).map((line) => line.type)).toEqual([
        "session",
        "message",
        "message",
    ]);
    expect(readFileSync(path, "utf8")).not.toContain('"id":"torn');
});

test("session store rejects malformed complete entries", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    writeFileSync(path, [
        JSON.stringify({
            type: "session",
            version: SESSION_FORMAT_VERSION,
            id: "session-1",
            timestamp: "2026-07-17T12:00:00.000Z",
            cwd: directory,
        }),
        JSON.stringify({
            type: "message",
            id: "message-1",
            parentId: "missing",
            timestamp: "2026-07-17T12:00:01.000Z",
            message: {
                role: "user",
                content: [{ type: "text", text: "hello" }],
            },
        }),
        "",
    ].join("\n"));

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 2 references missing parent missing",
    );
});

test("session store rejects invalid delivery message links", async () => {
    const directory = temporaryDirectory();
    const header = {
        type: "session",
        version: SESSION_FORMAT_VERSION,
        id: "session-1",
        timestamp: "2026-07-17T12:00:00.000Z",
        cwd: directory,
    };
    const delivery = {
        type: "delivery",
        id: "delivery-1",
        sourceAgentId: "background-1",
        content: "Finished.",
        timestamp: "2026-07-17T12:00:01.000Z",
    };
    const notification = {
        type: "message",
        id: "message-1",
        parentId: null,
        timestamp: "2026-07-17T12:00:02.000Z",
        deliveryId: "delivery-1",
        message: {
            role: "user",
            internal: true,
            content: [{ type: "text", text: "background result" }],
        },
    };
    const cases = [
        {
            name: "missing-delivery",
            records: [notification],
            error: "line 2 references missing delivery delivery-1",
        },
        {
            name: "non-internal",
            records: [
                delivery,
                {
                    ...notification,
                    message: {
                        role: "user",
                        content: [{ type: "text", text: "not internal" }],
                    },
                },
            ],
            error: "line 3 has a non-internal delivery message",
        },
        {
            name: "active-duplicate",
            records: [
                delivery,
                notification,
                {
                    ...notification,
                    id: "message-2",
                    parentId: "message-1",
                    timestamp: "2026-07-17T12:00:03.000Z",
                },
            ],
            error: "line 4 repeats active delivery delivery-1",
        },
    ];

    for (const candidate of cases) {
        const path = join(directory, `${candidate.name}.jsonl`);
        writeFileSync(path, [
            JSON.stringify(header),
            ...candidate.records.map((record) => JSON.stringify(record)),
            "",
        ].join("\n"));
        await expect(SessionStore.open(path)).rejects.toThrow(candidate.error);
    }
});

test("session store rejects messages that only resemble engine types", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    writeFileSync(path, [
        JSON.stringify({
            type: "session",
            version: SESSION_FORMAT_VERSION,
            id: "session-1",
            timestamp: "2026-07-17T12:00:00.000Z",
            cwd: directory,
        }),
        JSON.stringify({
            type: "message",
            id: "message-1",
            parentId: null,
            timestamp: "2026-07-17T12:00:01.000Z",
            message: {
                role: "assistant",
                content: [{ type: "text", text: "hello" }],
                source: {},
                usage: {},
                stopReason: "invented",
            },
        }),
        "",
    ].join("\n"));

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 2 is not a valid message entry",
    );
});

test("attachment metadata is durable, bounded, and idempotent", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
        now: dates(
            "2026-07-22T12:00:00.000Z",
            "2026-07-22T12:00:01.000Z",
        ),
    });
    const attachment = imageAttachment();
    const expected = { ...attachment };

    const append = store.appendAttachment(attachment);
    (attachment as { name: string }).name = "mutated.png";
    expect(await append).toEqual(expected);
    expect(await store.appendAttachment({
        ...expected,
        name: "same-bytes-different-name.png",
    })).toEqual(expected);
    expect(readLines(path).at(-1)).toEqual({
        type: "attachment",
        timestamp: "2026-07-22T12:00:01.000Z",
        attachment: expected,
    });

    const reopened = await SessionStore.open(path);
    const loaded = reopened.attachmentRecords();
    expect(loaded).toEqual([expected]);
    (loaded[0] as { name: string }).name = "changed.png";
    expect(reopened.attachmentRecords()).toEqual([expected]);
});

test("user messages may reference only attachment metadata already in the session", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    const attachment = imageAttachment();
    const message: ModelMessage = {
        role: "user",
        content: [
            { type: "text", text: "inspect it" },
            { type: "image_attachment", attachmentId: attachment.id },
        ],
    };

    await expect(store.appendMessage(message)).rejects.toThrow(
        `Image attachment ${attachment.id} is not in this session`,
    );
    await store.appendAttachment(attachment);
    await store.appendMessage(message);

    expect((await SessionStore.open(path)).messages()).toEqual([message]);
});

test("attachment IDs reject conflicting metadata", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    const attachment = imageAttachment();
    await store.appendAttachment(attachment);

    await expect(store.appendAttachment({
        ...attachment,
        width: attachment.width + 1,
    })).rejects.toThrow("conflicts with stored metadata");
    expect(readLines(path)).toHaveLength(2);
});

test("session replay tolerates an identical attachment record after retry", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    const attachment = imageAttachment();
    await store.appendAttachment(attachment);
    const record = readLines(path).at(-1)!;
    appendFileSync(path, `${JSON.stringify({
        ...record,
        timestamp: "2026-07-22T12:00:02.000Z",
    })}\n`);

    expect((await SessionStore.open(path)).attachmentRecords())
        .toEqual([attachment]);
});

test("session store rejects malformed attachment records", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const header = JSON.stringify({
        type: "session",
        version: SESSION_FORMAT_VERSION,
        id: "session-1",
        timestamp: "2026-07-22T12:00:00.000Z",
        cwd: directory,
    });
    const attachment = imageAttachment();
    const candidates = [
        { ...attachment, id: "../outside.png" },
        { ...attachment, name: "/private/source.png" },
        { ...attachment, name: " " },
        { ...attachment, name: "bad\0name.png" },
        { ...attachment, sha256: "not-a-hash" },
        { ...attachment, bytes: 0 },
    ];

    for (const candidate of candidates) {
        writeFileSync(path, `${header}\n${JSON.stringify({
            type: "attachment",
            timestamp: "2026-07-22T12:00:01.000Z",
            attachment: candidate,
        })}\n`);
        await expect(SessionStore.open(path)).rejects.toThrow(
            "line 2 is not a valid attachment entry",
        );
    }
});

test("session store rejects an invalid message before writing", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: directory,
    });
    const invalid = {
        role: "assistant",
        content: [{ type: "text", text: "hello" }],
        source: {},
        usage: {},
        stopReason: "invented",
    } as unknown as ModelMessage;

    await expect(store.appendMessage(invalid)).rejects.toThrow(
        "Cannot append an invalid model message",
    );
    expect(readLines(path)).toHaveLength(1);
});

test("a compaction replaces the model context without touching the transcript", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await countedStore(path, directory);
    const first = userMessage("first request");
    const firstAnswer = assistantMessage("first answer");
    const second = userMessage("second request");
    const secondAnswer = assistantMessage("second answer");
    for (const message of [first, firstAnswer, second, secondAnswer]) {
        await store.appendMessage(message);
    }
    const summary = assistantMessage("summary of the first exchange");

    await store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: "message-3",
        projection: [summary],
        measured: { inputTokens: 40, contextWindow: 1_000, estimated: true },
    });

    // The originals are what the user said, so they stay exactly as recorded;
    // only what the model is sent changes.
    expect((await collectSessionBranch(store)).map((entry) => entry.message)).toEqual([first, firstAnswer, second, secondAnswer]);
    expect(store.modelContext()).toEqual([summary, second, secondAnswer]);
    expect(await store.readApplicableCompaction()).toEqual(store.latestCompaction());
    const reopened = await SessionStore.open(path);
    expect(reopened.modelContext()).toEqual([summary, second, secondAnswer]);
    expect(await reopened.readApplicableCompaction()).toEqual(reopened.latestCompaction());
    await reopened.rewindBefore("message-3");
    expect(await reopened.readApplicableCompaction()).toEqual(reopened.latestCompaction());
});

test("indexed live context follows compaction and an abandoned branch", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "live-context.jsonl");
    const store = await countedStore(path, directory);
    const first = await store.appendMessage(userMessage("first"));
    const firstAnswer = await store.appendMessage(assistantMessage("first answer"));
    const abandoned = await store.appendMessage(userMessage("abandoned"));
    const abandonedAnswer = await store.appendMessage(assistantMessage("abandoned answer"));
    await store.appendCompaction({ boundaryMessageId: firstAnswer.id, firstRetainedMessageId: abandoned.id,
        projection: [assistantMessage("old summary")], measured: { inputTokens: 20, estimated: true } });
    await store.rewindBefore(abandoned.id);
    const active = await store.appendMessage(userMessage("replacement"));
    const newAnswer = await store.appendMessage(assistantMessage("new answer"));
    await store.appendCompaction({ boundaryMessageId: firstAnswer.id, firstRetainedMessageId: active.id,
        projection: [assistantMessage("new summary")], measured: { inputTokens: 20, estimated: true } });

    const live = await readIndexedLiveContext(path);
    expect(live.headId).toBe(store.activeHeadId());
    expect(live.compaction).toEqual(store.latestCompaction());
    expect([...live.compaction!.projection, ...live.entries.map((entry) => entry.message)]).toEqual([...store.modelContext()]);
    expect(live.entries.map((entry) => entry.id)).toEqual([active.id, newAnswer.id]);
    expect(live.tail.map((entry) => entry.id)).toEqual((await collectSessionBranch(store)).map((entry) => entry.id));
    expect(live.tail.at(-1)).toBe(live.entries.at(-1));
    expect((await store.readMessageEntry(abandoned.id))?.message).toEqual(userMessage("abandoned"));
    const reopened = await SessionStore.open(path);
    const resident = Reflect.get(reopened, "projection") as {
        activeMessageEntries: SessionMessageEntry[];
        compactionEntries: SessionCompactionEntry[];
        contextMeasurementEntries: unknown[];
    };
    expect(resident.activeMessageEntries.map((entry) => entry.id)).toEqual([active.id, newAnswer.id]);
    expect(resident.compactionEntries).toEqual([live.compaction!]);
    expect(resident.contextMeasurementEntries.length).toBeLessThanOrEqual(1);
    for (const entry of [first, firstAnswer, abandoned, abandonedAnswer, active, newAnswer]) {
        expect(await reopened.readMessageEntry(entry.id)).toEqual(entry);
    }
    const extra = await reopened.appendMessage(userMessage("after open"));
    await reopened.appendCompaction({ boundaryMessageId: newAnswer.id, firstRetainedMessageId: extra.id,
        projection: [assistantMessage("latest summary")], measured: { inputTokens: 12, estimated: true } });
    expect(reopened.liveMessageEntries().map((entry) => entry.id)).toEqual([extra.id]);
    expect(reopened.modelContext()).toEqual([assistantMessage("latest summary"), extra.message]);
    await reopened.rewindBefore(extra.id);
    expect(reopened.modelContext()).toEqual([assistantMessage("new summary"), active.message, newAnswer.message]);
});

test("indexed live context reads current settings and identity by offset", async () => {
    const directory = temporaryDirectory();
    const store = await countedStore(join(directory, "live-facts.jsonl"), directory);
    await store.appendName("first name");
    await store.appendName("current name");
    await store.appendModelSettings({ provider: "faux", model: "old" });
    await store.appendModelSettings({ provider: "faux", model: "current" });
    await store.appendApprovalMode("ask");
    await store.appendIdentity({ name: "calm-wren:0001", key: "calm-wren:0001" });
    const live = await readIndexedLiveContext(store.path);
    expect(live.name?.name).toBe(store.name());
    expect(live.settings?.settings).toEqual(store.modelSettings());
    expect(live.permissions?.mode).toBe(store.approvalMode());
    expect(live.identity).toEqual(store.identity());
    expect(live.entries).toEqual([]);
});

test("indexed usage counts abandoned replies, compactions and asks in the existing order", async () => {
    const directory = temporaryDirectory();
    const store = await countedStore(join(directory, "usage.jsonl"), directory);
    const reply = (text: string, cost?: number): ModelMessage => ({
        role: "assistant", content: [{ type: "text", text }], source: { provider: "faux", api: "scripted", model: "test" },
        usage: { ...emptyUsage(), inputTokens: 10, totalTokens: 10,
            ...(cost === undefined ? {} : { cost, cacheWriteInputTokens: 5 }) }, stopReason: "stop",
    });
    await store.appendMessage(userMessage("first"));
    const firstAnswer = await store.appendMessage(reply("first answer"));
    const abandoned = await store.appendMessage(userMessage("abandoned"));
    await store.appendMessage(reply("abandoned answer", 0.2));
    await store.appendCompaction({ boundaryMessageId: firstAnswer.id, firstRetainedMessageId: abandoned.id,
        projection: [assistantMessage("summary".repeat(12_000))], measured: { inputTokens: 20, estimated: true },
        billed: { provider: "faux", model: "test", usage: { ...emptyUsage(), cost: 0.3 } } });
    await store.rewindBefore(abandoned.id);
    await store.appendMessage(userMessage("replacement"));
    await store.appendMessage(reply("new answer", 0.4));
    await store.appendAskBilling({ provider: "faux", model: "test", usage: { ...emptyUsage(), cost: 0.5 } });
    const actual = (await readIndexedLiveContext(store.path)).usage;
    const expected = summarizeSessionModelUsage(await collectSessionUsage(store));
    expect(actual).toEqual(expected);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    expect(JSON.stringify(store.usageSummary())).toBe(JSON.stringify(expected));
    expect(JSON.stringify((await SessionStore.open(store.path)).usageSummary())).toBe(JSON.stringify(expected));
    const mutable = store.usageSummary().rows[0] as { calls: number };
    mutable.calls = -1;
    expect(JSON.stringify(store.usageSummary())).toBe(JSON.stringify(expected));
});

test("the measured assistant timestamp follows the active branch even if the clock moves backwards", async () => {
    const directory = temporaryDirectory();
    const dates = ["2026-01-01", "2026-01-02", "2030-01-01", "2026-01-03", "2027-01-01", "2026-01-04", "2026-01-05"];
    const store = await SessionStore.create(join(directory, "timestamps.jsonl"), {
        sessionId: "timestamps", cwd: directory, now: () => new Date(dates.shift()!),
    });
    const first = await store.appendMessage(userMessage("first"));
    const future = assistantMessage("future");
    if (future.role !== "assistant") throw new Error("Expected an assistant message");
    await store.appendMessage({ ...future, usage: { ...emptyUsage(), inputTokens: 1 } });
    const second = await store.appendMessage(userMessage("second"));
    const earlier = assistantMessage("earlier");
    if (earlier.role !== "assistant") throw new Error("Expected an assistant message");
    await store.appendMessage({ ...earlier, usage: { ...emptyUsage(), inputTokens: 1 } });
    expect(store.latestMeasuredAssistantTimestamp()).toBe("2030-01-01T00:00:00.000Z");
    expect((await SessionStore.open(store.path)).latestMeasuredAssistantTimestamp()).toBe("2030-01-01T00:00:00.000Z");
    expect((await readIndexedLiveContext(store.path)).latestMeasuredAssistantTimestamp).toBe("2030-01-01T00:00:00.000Z");
    await store.rewindBefore(second.id);
    expect(store.latestMeasuredAssistantTimestamp()).toBe("2030-01-01T00:00:00.000Z");
    expect((await readIndexedLiveContext(store.path)).latestMeasuredAssistantTimestamp).toBe("2030-01-01T00:00:00.000Z");
    await store.rewindBefore(first.id);
    expect(store.latestMeasuredAssistantTimestamp()).toBeUndefined();
    expect((await readIndexedLiveContext(store.path)).latestMeasuredAssistantTimestamp).toBeUndefined();
});

test("a new tool result restores the earlier applicable compaction", async () => {
    const directory = temporaryDirectory();
    const store = await countedStore(join(directory, "compaction-successor.jsonl"), directory);
    const first = await store.appendMessage(userMessage("first"));
    const answer = await store.appendMessage(assistantMessage("answer"));
    await store.appendCompaction({ boundaryMessageId: first.id, firstRetainedMessageId: answer.id,
        projection: [assistantMessage("first summary")], measured: { inputTokens: 1, estimated: true } });
    await store.appendCompaction({ boundaryMessageId: answer.id, firstRetainedMessageId: null,
        projection: [assistantMessage("second summary")], measured: { inputTokens: 1, estimated: true } });
    const result: ModelMessage = { role: "tool_result", toolCallId: "call", toolName: "read",
        content: [{ type: "text", text: "result" }], isError: false };
    await store.appendMessage(result);
    expect(store.modelContext()).toEqual([assistantMessage("first summary"), answer.message, result]);
    expect((await SessionStore.open(store.path)).modelContext()).toEqual([...store.modelContext()]);
});

test("the resident entry accessor keeps the active head after compaction", async () => {
    const directory = temporaryDirectory();
    const store = await countedStore(join(directory, "resident-head.jsonl"), directory);
    const first = await store.appendMessage(userMessage("first"));
    const last = await store.appendMessage(assistantMessage("last"));
    await store.appendCompaction({ boundaryMessageId: last.id, firstRetainedMessageId: null,
        projection: [assistantMessage("summary")], measured: { inputTokens: 20, estimated: true } });
    expect(store.entries().map((entry) => entry.id)).toEqual([last.id]);
    expect((await collectSessionEntries(store)).map((entry) => entry.id)).toEqual([first.id, last.id]);
});

test("session identity remains in model context after compaction", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await countedStore(path, directory);
    await store.appendIdentity({
        name: "calm-wren:0001",
        key: "calm-wren:0001",
    });
    await store.appendMessage(userMessage("first request"));
    await store.appendMessage(assistantMessage("first answer"));
    await store.appendMessage(userMessage("second request"));
    await store.appendMessage(assistantMessage("second answer"));
    const summary = assistantMessage("summary of the first exchange");
    await store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: "message-3",
        projection: [summary],
        measured: { inputTokens: 40, contextWindow: 1_000, estimated: true },
    });

    expect(store.modelContext()).toEqual([
        {
            role: "user",
            internal: true,
            content: [{
                type: "text",
                text: "Your session identity is calm-wren:0001.",
            }],
        },
        summary,
        userMessage("second request"),
        assistantMessage("second answer"),
    ]);
});

test("aged tool results inside a compaction projection are assembled too", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const spillPath = join(directory, "projected-tool.txt");
    const original = "src/a.ts:12:needle\n".repeat(200);
    writeFileSync(spillPath, original);
    const store = await countedStore(path, directory);
    await store.appendMessage(userMessage("first"));
    await store.appendMessage(assistantMessage("first answer"));
    await store.appendMessage(userMessage("second"));
    await store.appendMessage(assistantMessage("second answer"));
    await store.appendMessage(userMessage("third"));
    await store.appendMessage(assistantMessage("third answer"));
    await store.appendMessage(userMessage("fourth"));

    const call: ModelMessage = {
        role: "assistant",
        content: [{ type: "tool_call", id: "projected-call", name: "grep", input: {
            pattern: "needle",
            path: ".",
        } }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const result: ModelMessage = {
        role: "tool_result",
        toolCallId: "projected-call",
        toolName: "grep",
        content: [{ type: "text", text: original }],
        isError: false,
        toolResultSource: {
            originalBytes: Buffer.byteLength(original, "utf8"),
            spillPath,
        },
    };
    await store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: "message-3",
        projection: [call, result],
        measured: { inputTokens: 40, contextWindow: 1_000, estimated: true },
    });

    const projected = store.modelContext(PRESSURED).find((message) =>
        message.role === "tool_result"
    );
    expect(projected?.role === "tool_result" && projected.content[0]?.text)
        .toContain("Digest of older grep");
    expect((await SessionStore.open(path)).modelContext(PRESSURED).find((message) =>
        message.role === "tool_result"
    )).toEqual(projected);
});

test("compacting again summarizes the previous projection's span", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await countedStore(path, directory);
    const thirdUser = userMessage("three");
    const thirdAnswer = assistantMessage("third answer");
    for (const message of [
        userMessage("one"),
        assistantMessage("first answer"),
        userMessage("two"),
        assistantMessage("second answer"),
        thirdUser,
        thirdAnswer,
    ]) {
        await store.appendMessage(message);
    }
    const firstSummary = assistantMessage("summary through one");
    const secondSummary = assistantMessage("summary through two");

    await store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: "message-3",
        projection: [firstSummary],
        measured: { inputTokens: 40, contextWindow: 1_000, estimated: true },
    });
    await store.appendCompaction({
        boundaryMessageId: "message-4",
        firstRetainedMessageId: "message-5",
        projection: [secondSummary],
        measured: { inputTokens: 30, contextWindow: 1_000, estimated: true },
    });

    // The later record wins without the earlier one being removed: both are
    // still in the file, and a session that rewinds can fall back to the first.
    expect(store.modelContext())
        .toEqual([secondSummary, thirdUser, thirdAnswer]);
    expect((await SessionStore.open(path)).modelContext())
        .toEqual([secondSummary, thirdUser, thirdAnswer]);
});

test("rewinding past the boundary retires the compaction without deleting it", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await countedStore(path, directory);
    const first = userMessage("first request");
    const firstAnswer = assistantMessage("first answer");
    const second = userMessage("second request");
    const secondAnswer = assistantMessage("second answer");
    for (const message of [first, firstAnswer, second, secondAnswer]) {
        await store.appendMessage(message);
    }
    await store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: "message-3",
        projection: [assistantMessage("summary")],
        measured: { inputTokens: 40, contextWindow: 1_000, estimated: true },
    });

    await store.rewindBefore("message-1");

    expect(store.latestCompaction()).toBeUndefined();
    expect(store.modelContext()).toEqual([]);
    // The record is still on disk. It stopped applying because the history it
    // described is no longer on the active branch, not because it was removed.
    expect(readFileSync(path, "utf8")).toContain("\"type\":\"compaction\"");
    expect((await SessionStore.open(path)).latestCompaction()).toBeUndefined();
});

test("a compaction cannot split a tool call from its result", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await countedStore(path, directory);
    const request = userMessage("read the note");
    const call: ModelMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call-1",
            name: "read",
            input: { path: "note.txt" },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const result: ModelMessage = {
        role: "tool_result",
        toolCallId: "call-1",
        toolName: "read",
        content: [{ type: "text", text: "contents" }],
        isError: false,
    };
    for (const message of [request, call, result]) {
        await store.appendMessage(message);
    }

    // Retaining the result alone would send a provider an answer to a call it
    // cannot see, which it rejects outright.
    await expect(store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: "message-3",
        projection: [assistantMessage("summary")],
        measured: { inputTokens: 40, contextWindow: 1_000, estimated: true },
    })).rejects.toThrow("retains a tool result");

    await expect(store.appendCompaction({
        boundaryMessageId: "message-1",
        firstRetainedMessageId: null,
        projection: [call],
        measured: { inputTokens: 40, contextWindow: 1_000, estimated: true },
    })).rejects.toThrow("leaves tool call call-1 unanswered");
});

test("a compaction record cannot cross a model-context barrier", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await countedStore(path, directory);
    await store.appendMessage(userMessage("inherited"));
    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "boundary" }],
        internal: true,
        compactionBarrier: true,
    });
    await store.appendMessage(userMessage("side request"));

    await expect(store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: "message-3",
        projection: [assistantMessage("invalid summary")],
        measured: { inputTokens: 20, estimated: true },
    })).rejects.toThrow("cannot cross a model-context barrier");

    await store.appendCompaction({
        boundaryMessageId: "message-1",
        firstRetainedMessageId: "message-2",
        projection: [assistantMessage("inherited summary")],
        measured: { inputTokens: 20, estimated: true },
    });
    expect(await store.readApplicableCompaction()).toEqual(store.latestCompaction());
    expect(store.modelContext().map((message) => message.content.flatMap(
        (content) => content.type === "text" ? [content.text] : [],
    ).join("\n")))
        .toEqual(["inherited summary", "boundary", "side request"]);
});

test("a compaction is refused unless its anchors are on the active branch", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await countedStore(path, directory);
    await store.appendMessage(userMessage("first request"));
    await store.appendMessage(assistantMessage("first answer"));
    const measured = { inputTokens: 40, contextWindow: 1_000, estimated: true };

    await expect(store.appendCompaction({
        boundaryMessageId: "message-9",
        firstRetainedMessageId: null,
        projection: [assistantMessage("summary")],
        measured,
    })).rejects.toThrow("is not an active message");
    await expect(store.appendCompaction({
        boundaryMessageId: "message-1",
        firstRetainedMessageId: null,
        projection: [assistantMessage("summary")],
        measured,
    })).rejects.toThrow("must retain the message following its boundary");
    await expect(store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: null,
        projection: [],
        measured,
    })).rejects.toThrow("cannot be empty");
    await expect(store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: null,
        projection: [assistantMessage("summary")],
        measured: { inputTokens: 40, contextWindow: 0, estimated: true },
    })).rejects.toThrow("not a usable reading");
    // NaN survives as a number in memory but serializes to null, which the
    // loader rejects, so accepting it would write a session that cannot open.
    await expect(store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: null,
        projection: [{
            ...(assistantMessage("summary") as ModelMessage & {
                role: "assistant";
            }),
            usage: { ...emptyUsage(), inputTokens: Number.NaN },
        }],
        measured,
    })).rejects.toThrow("invalid message");
    // The projection outlives the strategy that made it, so a reference to an
    // attachment the session never stored would fail on every later turn.
    await expect(store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: null,
        projection: [{
            role: "user",
            content: [{ type: "image_attachment", attachmentId: "missing" }],
        }],
        measured,
    })).rejects.toThrow("not in this session");
});

test("a session carrying an unreadable compaction does not load", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await countedStore(path, directory);
    await store.appendMessage(userMessage("first request"));
    appendFileSync(
        path,
        `${JSON.stringify({
            type: "compaction",
            id: "compaction-1",
            timestamp: "2026-07-28T12:00:00.000Z",
            boundaryMessageId: "message-1",
            firstRetainedMessageId: null,
            projection: [],
            measured: { inputTokens: 1, contextWindow: 2, estimated: true },
        })}\n`,
    );

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 3 is not a valid compaction entry",
    );
});

test("turns after a compaction are still sent to the model", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await countedStore(path, directory);
    const first = userMessage("first request");
    const firstAnswer = assistantMessage("first answer");
    for (const message of [first, firstAnswer]) {
        await store.appendMessage(message);
    }
    const summary = assistantMessage("summary of the first exchange");
    await store.appendCompaction({
        boundaryMessageId: "message-2",
        firstRetainedMessageId: null,
        projection: [summary],
        measured: { inputTokens: 40, contextWindow: 1_000, estimated: true },
    });

    const next = userMessage("second request");
    const nextAnswer = assistantMessage("second answer");
    for (const message of [next, nextAnswer]) {
        await store.appendMessage(message);
    }

    // A record describes its prefix. Everything said after it is still owed to
    // the model, including messages that did not exist when it was written.
    expect(store.modelContext()).toEqual([summary, next, nextAnswer]);
    expect((await SessionStore.open(path)).modelContext())
        .toEqual([summary, next, nextAnswer]);
});

test("a compaction cannot leave a gap between its boundary and its suffix", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await countedStore(path, directory);
    for (const message of [
        userMessage("one"),
        assistantMessage("first answer"),
        userMessage("two"),
        assistantMessage("second answer"),
    ]) {
        await store.appendMessage(message);
    }

    // Retaining from message-3 while compacting only through message-1 would
    // drop message-2 with nothing recording that it went missing.
    await expect(store.appendCompaction({
        boundaryMessageId: "message-1",
        firstRetainedMessageId: "message-3",
        projection: [assistantMessage("summary")],
        measured: { inputTokens: 40, contextWindow: 1_000, estimated: true },
    })).rejects.toThrow("must retain the message following its boundary");
});

test("aged tool results are an assembly overlay that survives reopen and rewind", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const spillPath = join(directory, "old-tool-output.txt");
    const original = "src/a.ts:12:needle\nsrc/a.ts:20:other\n".repeat(100);
    writeFileSync(spillPath, original);
    const store = await countedStore(path, directory);
    await store.appendMessage(userMessage("find it"));
    await store.appendMessage({
        role: "assistant",
        content: [{ type: "tool_call", id: "call-1", name: "grep", input: {
            pattern: "needle",
            path: ".",
        } }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    });
    const result: ModelMessage = {
        role: "tool_result",
        toolCallId: "call-1",
        toolName: "grep",
        content: [{ type: "text", text: original }],
        isError: false,
        toolResultSource: {
            originalBytes: Buffer.byteLength(original, "utf8"),
            spillPath,
        },
    };
    await store.appendMessage(result);
    await store.appendMessage(assistantMessage("first answer"));
    await store.appendMessage(userMessage("second"));
    await store.appendMessage(assistantMessage("second answer"));
    const thirdUser = await store.appendMessage(userMessage("third"));
    await store.appendMessage(assistantMessage("third answer"));
    await store.appendMessage(userMessage("fourth"));

    const assembled = store.modelContext(PRESSURED);
    const assembledResult = assembled.find((message) =>
        message.role === "tool_result"
    );
    expect(assembledResult?.role === "tool_result"
        && assembledResult.content[0]?.text).toContain("Digest of older grep");
    expect(store.messages().find((message) => message.role === "tool_result"))
        .toEqual(result);
    expect((await SessionStore.open(path)).modelContext(PRESSURED).find((message) =>
        message.role === "tool_result"
    )).toEqual(assembledResult);

    await store.rewindBefore(thirdUser.id);
    const rewoundResult = store.modelContext(PRESSURED).find((message) =>
        message.role === "tool_result"
    );
    expect(rewoundResult).toEqual(result);
    expect(store.messages()).toContainEqual(result);
});

test("a message is rejected when its parent has not been seen yet", async () => {
    const path = sessionFile([
        message("message-2", "message-1", userMessage("out of order")),
        message("message-1", null, userMessage("first")),
    ]);

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 2 references missing parent message-1",
    );
});

test("a repeated message ID is rejected", async () => {
    const path = sessionFile([
        message("message-1", null, userMessage("first")),
        message("message-1", "message-1", assistantMessage("answer")),
    ]);

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 3 repeats entry ID message-1",
    );
});

test("a malformed record part way through the file is rejected", async () => {
    const path = sessionFile([
        message("message-1", null, userMessage("first")),
        { type: "message" },
        message("message-2", "message-1", assistantMessage("answer")),
    ]);

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 3 is not a valid message entry",
    );
});

test("an unknown record type is rejected", async () => {
    const path = sessionFile([{ type: "not_a_real_record" }]);

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 2 is not a valid session entry",
    );
});

test("a record after the terminal agent failure is rejected", async () => {
    const path = sessionFile([
        message("message-1", null, userMessage("first")),
        agentFailure("boom"),
        message("message-2", "message-1", assistantMessage("answer")),
    ]);

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 4 follows the terminal agent failure",
    );
});

test("an identical repeat of the terminal agent failure is tolerated", async () => {
    const path = sessionFile([
        message("message-1", null, userMessage("first")),
        agentFailure("boom"),
        agentFailure("boom"),
    ]);

    const store = await SessionStore.open(path);
    expect(store.agentFailure()?.detail).toBe("boom");
});

test("a differing repeat of the terminal agent failure is rejected", async () => {
    const path = sessionFile([
        message("message-1", null, userMessage("first")),
        agentFailure("boom"),
        agentFailure("different"),
    ]);

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 4 follows the terminal agent failure",
    );
});

test("a message referencing an attachment recorded later is rejected", async () => {
    const attachment = imageAttachment();
    const path = sessionFile([
        message("message-1", null, {
            role: "user",
            content: [{ type: "image_attachment", attachmentId: attachment.id }],
        }),
        { type: "attachment", timestamp: TIMESTAMP, attachment },
    ]);

    await expect(SessionStore.open(path)).rejects.toThrow(
        `line 2 references missing attachment ${attachment.id}`,
    );
});

test("a repeated attachment ID with different content is rejected", async () => {
    const attachment = imageAttachment();
    const path = sessionFile([
        { type: "attachment", timestamp: TIMESTAMP, attachment },
        {
            type: "attachment",
            timestamp: TIMESTAMP,
            attachment: { ...attachment, bytes: 456 },
        },
    ]);

    await expect(SessionStore.open(path)).rejects.toThrow(
        `line 3 repeats attachment ID ${attachment.id}`,
    );
});

test("a repeated attachment ID with identical content is tolerated", async () => {
    const attachment = imageAttachment();
    const path = sessionFile([
        { type: "attachment", timestamp: TIMESTAMP, attachment },
        { type: "attachment", timestamp: TIMESTAMP, attachment },
    ]);

    const store = await SessionStore.open(path);
    expect(store.attachmentRecords()).toEqual([attachment]);
});

test("a delivery receipt for an unseen delivery is rejected", async () => {
    const path = sessionFile([
        { type: "delivery_receipt", timestamp: TIMESTAMP, deliveryId: "d1" },
    ]);

    await expect(SessionStore.open(path)).rejects.toThrow(
        "line 2 references missing delivery d1",
    );
});

test("a context recipe survives reopen so resume can name the files", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "sessions", "session.jsonl");
    const times = dates(
        "2026-08-30T21:00:00.000Z",
        "2026-08-30T21:00:01.000Z",
        "2026-08-30T21:00:02.000Z",
    );
    const ids = values("message-1");
    const store = await SessionStore.create(path, {
        sessionId: "session-1",
        cwd: "/work/vera",
        now: times,
        createId: ids,
    });
    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "hi" }],
    });
    const measurement = {
        tokens: 4_600,
        estimated: true as const,
        projection: {
            estimatedTokens: 4_600,
            components: [{
                kind: "prompt_contribution" as const,
                id: "core.project-instructions",
                owner: "core",
                source: "contextual",
                displayName: "Project instructions",
                count: 1,
                estimatedTokens: 4_600,
                parts: [{
                    id: "agents-local",
                    displayName: "AGENTS.local.md",
                    scope: "project" as const,
                    bytes: 18_000,
                    estimatedTokens: 4_600,
                }],
            }],
        },
    };
    await store.appendContextMeasurement(measurement);

    const reopened = await SessionStore.open(path);
    expect(
        reopened.latestContextMeasurement()?.projection?.components[0]
            ?.parts?.[0]?.displayName,
    ).toBe("AGENTS.local.md");
});

test("a pre-rename agent_wear record still loads as the selected agent", async () => {
    const path = sessionFile([{
        type: "agent_wear",
        timestamp: TIMESTAMP,
        name: "plan",
        snapshot: { name: "plan", instructions: "plan first" },
    }]);
    const store = await SessionStore.open(path);
    expect(store.selectedAgent()).toMatchObject({
        type: "agent_select",
        name: "plan",
        snapshot: { name: "plan", instructions: "plan first" },
    });
});

const TIMESTAMP = "2026-07-19T12:00:01.000Z";

function sessionFile(records: readonly object[]): string {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const header = {
        type: "session",
        version: SESSION_FORMAT_VERSION,
        id: "session-1",
        timestamp: "2026-07-19T12:00:00.000Z",
        cwd: directory,
    };
    writeFileSync(
        path,
        [header, ...records].map((record) => JSON.stringify(record)).join("\n")
            + "\n",
    );
    return path;
}

function message(
    id: string,
    parentId: string | null,
    body: ModelMessage,
): object {
    return { type: "message", id, parentId, timestamp: TIMESTAMP, message: body };
}

function agentFailure(detail: string): object {
    return {
        type: "agent_failure",
        id: "failure-1",
        timestamp: TIMESTAMP,
        detail,
    };
}

/** Every aging level's gate sits below this context, so age alone decides. */
const PRESSURED = { capacity: 1 } as const;

async function countedStore(
    path: string,
    cwd: string,
): Promise<SessionStore> {
    let sequence = 0;
    return await SessionStore.create(path, {
        sessionId: "session-1",
        cwd,
        now: () => new Date("2026-07-28T12:00:00.000Z"),
        createId: () => {
            sequence += 1;
            return `message-${sequence}`;
        },
    });
}

test("@core recent reads stop at their bounds and forwarded words are not person prompts", async () => {
    const directory = temporaryDirectory();
    const store = await SessionStore.create(join(directory, "recent.jsonl"), {
        sessionId: "recent",
        cwd: "/work/vera",
    });
    for (let index = 0; index < 60; index += 1) {
        await store.appendMessage(userMessage(`prompt ${index}`));
        await store.appendMessage(assistantMessage(`answer ${index}`));
    }
    const marked = await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "the coordinator briefed this" }],
        sourceAgentId: "coordinator-9",
    });
    const forwarded = await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "the coordinator quoted this" }],
        forwardedFrom: "project_chat",
    });

    const recent = await store.readRecentSessionMessages(50, 500, 1_000_000);
    expect(recent[0]?.text).toBe("prompt 10");
    expect(recent.some((entry) => entry.forwardedFrom === "project_chat")).toBe(true);
    expect(recent.filter((entry) => entry.role === "user").at(-1)?.text)
        .toBe("the coordinator quoted this");

    const capped = await store.readRecentSessionMessages(50, 500, 20, ["user", "assistant"], 1_000);
    expect(capped).toHaveLength(1);
    expect(capped[0]?.text).toBe("the coordinator quoted this");

    expect((await store.readActiveMessageEntry(marked.id))?.message).toMatchObject({
        role: "user",
        sourceAgentId: "coordinator-9",
    });
    expect((await store.readActiveMessageEntry(forwarded.id))?.message).toMatchObject({
        role: "user",
        forwardedFrom: "project_chat",
    });
    expect(await store.readActiveMessageEntry("missing-message")).toBeUndefined();
});

test("@core malformed source agent markers are rejected on append and replay", async () => {
    const directory = temporaryDirectory();
    const store = await SessionStore.create(join(directory, "marker.jsonl"), {
        sessionId: "marker",
        cwd: directory,
    });
    const malformed = ["", 7] as const;
    for (const marker of malformed) {
        await expect(store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Carry on." }],
            sourceAgentId: marker,
        } as unknown as ModelMessage)).rejects.toThrow("Cannot append an invalid model message");
        await expect(store.appendQueuedPrompt(`bad-${String(marker)}`, {
            content: "Carry on.",
            sourceAgentId: marker,
        } as never)).rejects.toThrow("Cannot append an invalid queued prompt");
    }
    expect(store.queuedPrompts()).toEqual([]);

    for (const marker of malformed) {
        const messagePath = sessionFile([
            message("message-1", null, {
                role: "user",
                content: [{ type: "text", text: "Carry on." }],
                sourceAgentId: marker,
            } as unknown as ModelMessage),
        ]);
        await expect(SessionStore.open(messagePath)).rejects.toThrow(
            "line 2 is not a valid message entry",
        );
        const queuePath = sessionFile([{
            type: "queued_prompt",
            id: "queued-1",
            timestamp: TIMESTAMP,
            content: "Carry on.",
            sourceAgentId: marker,
        }]);
        await expect(SessionStore.open(queuePath)).rejects.toThrow(
            "line 2 is not a valid queued prompt",
        );
    }
});

function userMessage(text: string): ModelMessage {
    return { role: "user", content: [{ type: "text", text }] };
}

function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-session-store-"));
    temporaryDirectories.push(directory);
    return directory;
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

function imageAttachment(): SessionImageAttachmentMetadata {
    const sha256 = "a".repeat(64);
    return {
        id: `${sha256}.png`,
        name: "screenshot.png",
        mediaType: "image/png",
        bytes: 123,
        width: 10,
        height: 20,
        sha256,
    };
}

function readLines(path: string): Array<Record<string, unknown>> {
    return readFileSync(path, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function dates(...timestamps: string[]): () => Date {
    const next = values(...timestamps);
    return () => new Date(next());
}

function values<T>(...items: T[]): () => T {
    return () => {
        const item = items.shift();
        if (item === undefined) {
            throw new Error("No scripted value remains");
        }
        return item;
    };
}

test("a cleared model selection survives reopening until a new model is selected", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "cleared-model", cwd: directory });
    const cleared = { provider: "removed-provider", model: "previous", selectionCleared: true };
    await store.appendModelSettings(cleared);
    const reopened = await SessionStore.open(path);
    expect(reopened.modelSettings()).toEqual(cleared);
    await reopened.appendModelSettings({ provider: "openrouter", model: "next" });
    expect((await SessionStore.open(path)).modelSettings()).toEqual({ provider: "openrouter", model: "next" });
});

test("hook context messages need a known source phase and an internal flag", async () => {
    const directory = temporaryDirectory();
    const open = async (message: object) => {
        const path = join(directory, `${crypto.randomUUID()}.jsonl`);
        writeFileSync(path, [
            JSON.stringify({
                type: "session",
                version: SESSION_FORMAT_VERSION,
                id: "session-1",
                timestamp: "2026-10-09T12:00:00.000Z",
                cwd: directory,
            }),
            JSON.stringify({
                type: "message",
                id: "message-1",
                parentId: null,
                timestamp: "2026-10-09T12:00:01.000Z",
                message,
            }),
            "",
        ].join("\n"));
        return SessionStore.open(path);
    };
    const palm = {
        role: "user",
        internal: true,
        contextSource: "pre_turn",
        hookSource: "lookout",
        content: [{ type: "text", text: "the crow buried it under the third palm" }],
    };

    expect((await open(palm)).messages()).toEqual([palm as ModelMessage]);
    await expect(open({ ...palm, internal: undefined })).rejects.toThrow();
    await expect(open({ ...palm, contextSource: "guess" })).rejects.toThrow();
    await expect(open({ ...palm, hookSource: "" })).rejects.toThrow();
    const { contextSource: _phase, ...sourceOnly } = palm;
    await expect(open(sourceOnly)).rejects.toThrow();

    const shown = { ...palm, hookDisplay: "Spotted: treasure under the third palm" };
    expect((await open(shown)).messages()).toEqual([shown as ModelMessage]);
    await expect(open({ ...shown, hookDisplay: "" })).rejects.toThrow();
    await expect(open({ ...shown, hookDisplay: "two\nlines" })).rejects.toThrow();
    await expect(open({ ...shown, contextSource: "session_start" })).rejects.toThrow();
});

test("a turn_ending continuation reopens as an internal hook message", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "lookout", cwd: directory });
    const nudge = {
        role: "user" as const,
        internal: true,
        contextSource: "turn_ending" as const,
        hookSource: "lookout",
        hookDisplay: "Back to digging: no map drawn",
        content: [{ type: "text" as const, text: "no map, no treasure" }],
    };
    await store.appendMessage(nudge);

    expect((await SessionStore.open(path)).messages()).toEqual([nudge]);
});

test("@core streamed open indexes UTF-8, long lines, rewinds and later appends by byte offset", async () => {
    const path = join(temporaryDirectory(), "stream.jsonl");
    const store = await SessionStore.create(path, { sessionId: "stream", cwd: "/work" });
    const headerBytes = readFileSync(path).length;
    const prefix = JSON.stringify({ type: "message", id: "boundary", parentId: null,
        timestamp: "2026-01-01T00:00:00.000Z", message: { role: "user", content: [{ type: "text", text: "" }] } });
    const textStart = prefix.indexOf('"text":""') + '"text":"'.length;
    const padding = SESSION_SCAN_CHUNK_BYTES - 1 - headerBytes - textStart;
    const text = "a".repeat(padding) + "🦜" + "b".repeat(SESSION_SCAN_CHUNK_BYTES * 2);
    await store.appendForeignRecord({ type: "message", id: "boundary", parentId: null,
        timestamp: "2026-01-01T00:00:00.000Z", message: userMessage(text) });
    const next = await store.appendMessage(userMessage("before rewind"));
    appendFileSync(path, '{"type":"unfinished", "text":"🦜');
    const reopened = await SessionStore.open(path);
    expect((await reopened.readIndexedMessage("boundary"))?.message).toEqual(userMessage(text));
    expect(await reopened.readIndexedMessage("missing")).toBeUndefined();
    await reopened.rewindBefore(next.id);
    const after = await reopened.appendMessage(userMessage("after 🦜"));
    expect((await reopened.readIndexedMessage(next.id))?.message).toEqual(userMessage("before rewind"));
    expect((await reopened.readIndexedMessage(after.id))?.message).toEqual(userMessage("after 🦜"));
    const abandoned = [];
    for await (const entry of reopened.walkMessageAncestors(next.id)) abandoned.push(entry);
    expect(abandoned.map((entry) => entry.message)).toEqual([userMessage("before rewind"), userMessage(text)]);
    const active = [];
    for await (const entry of reopened.walkMessageAncestors(after.id)) active.push(entry);
    expect(active.map((entry) => entry.message)).toEqual([userMessage("after 🦜"), userMessage(text)]);
    expect(await reopened.readMessageEntry(next.id)).toEqual(abandoned[0]);
    expect(await reopened.readMessageEntry("missing")).toBeUndefined();
    const forward = [];
    for await (const entry of reopened.walkMessageBranch(next.id)) forward.push(entry);
    expect(forward).toEqual(abandoned.toReversed());
    const again = await SessionStore.open(path);
    expect((await again.readIndexedMessage(after.id))?.message).toEqual(userMessage("after 🦜"));
    expect(again.recordIndexStats().records).toBe(5);
});

test("streamed open preserves malformed and duplicate record errors with a partial tail", async () => {
    const path = join(temporaryDirectory(), "bad.jsonl");
    const store = await SessionStore.create(path, { sessionId: "bad", cwd: "/work" });
    const entry = await store.appendMessage(userMessage("valid"));
    const lines = readFileSync(path, "utf8").trimEnd().split("\n");
    appendFileSync(path, `${lines[1]}\nunfinished`);
    await expect(SessionStore.open(path)).rejects.toThrow(`repeats entry ID ${entry.id}`);
    expect(readFileSync(path, "utf8").endsWith("\n")).toBe(true);
    writeFileSync(path, `${lines[0]}\n{bad}\nunfinished`);
    await expect(SessionStore.open(path)).rejects.toThrow("line 2 is not valid JSON");
    expect(readFileSync(path, "utf8").endsWith("\n")).toBe(true);
});


test("reopening an externally replaced session indexes the replacement", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const old = await SessionStore.create(path, { sessionId: "old", cwd: "/work" });
    await old.appendMessage(userMessage("old"));
    const replacement = await SessionStore.create(join(directory, "replacement.jsonl"), {
        sessionId: "new", cwd: "/work",
    });
    const entry = await replacement.appendMessage(userMessage("new 🦜"));
    renameSync(replacement.path, path);
    const reopened = await SessionStore.open(path);
    expect(reopened.header.id).toBe("new");
    expect((await reopened.readIndexedMessage(entry.id))?.message).toEqual(userMessage("new 🦜"));
    expect(old.messages()).toEqual([userMessage("old")]);
});


test("@core the open turn start follows the latest turn-start message", async () => {
    const directory = temporaryDirectory();
    const store = await SessionStore.create(join(directory, "turn.jsonl"), {
        sessionId: "turn",
        cwd: directory,
    });
    expect(await store.readOpenTurnStartMessage()).toBeUndefined();
    const first = await store.appendMessage(userMessage("the person's words"), { turnStart: true });
    await store.appendMessage(userMessage("a message that joined mid-turn"));
    expect((await store.readOpenTurnStartMessage())?.id).toBe(first.id);
    const next = await store.appendMessage(userMessage("the next turn"), { turnStart: true });
    expect((await store.readOpenTurnStartMessage())?.id).toBe(next.id);
    const reopened = await SessionStore.open(store.path);
    expect((await reopened.readOpenTurnStartMessage())?.id).toBe(next.id);
});

test("a scan keeps reading its original file if the path is replaced", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const replacement = join(directory, "replacement.jsonl");
    const original = "x".repeat(SESSION_SCAN_CHUNK_BYTES * 2);
    writeFileSync(path, `header\n${original}\nend\n`);
    writeFileSync(replacement, "replacement\n");
    const lines: string[] = [];
    await scanSessionLines(path, (line) => {
        lines.push(line.text);
        if (lines.length === 1) renameSync(replacement, path);
    });
    expect(lines).toEqual(["header", original, "end"]);
    expect(readFileSync(path, "utf8")).toBe("replacement\n");
});
