import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    CRASH_CUT_MESSAGE,
    CRASH_QUEUED_PROMPT_MESSAGE,
    CRASH_QUEUED_PROMPTS_MESSAGE,
    readSessionTurnState,
    SessionStore,
} from "../../src/store/session-store.ts";
import { emptyUsage } from "../../src/model/types.ts";

test("starting a queued turn records and consumes the prompt in one append", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-start-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendQueuedPrompt("next", { content: "check the sails" });
        await store.appendMessage(
            { role: "user", content: [{ type: "text", text: "check the sails" }] },
            { turnStart: true, queuedPromptId: "next" },
        );
        const records = (await readFile(path, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
        expect(records.at(-1)).toMatchObject({ type: "turn_start", queuedPromptId: "next" });
        const reopened = await SessionStore.open(path);
        expect(reopened.queuedPrompts()).toEqual([]);
        expect(await reopened.repairCrashedTurn()).toBe(true);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual([{ content: "check the sails" }]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("forwarded-only queued prompts join on append and reopen", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-forwarded-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "first" }] }, { turnStart: true });
        await store.appendQueuedPrompt("started", {
            content: "",
            forwarded: { content: "Please fix the crow.", from: "project_chat" },
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Please fix the crow." }],
            forwardedFrom: "project_chat",
        }, { turnStart: true, queuedPromptId: "started" });
        await store.appendQueuedPrompt("mid-turn", {
            content: "",
            forwarded: { content: "And check the sails.", from: "project_chat" },
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "And check the sails." }],
            forwardedFrom: "project_chat",
            arrivedDuringTurn: true,
        }, { queuedPromptId: "mid-turn" });
        expect(store.queuedPrompts()).toEqual([]);

        const reopened = await SessionStore.open(path);
        expect(reopened.queuedPrompts()).toEqual([]);
        expect(reopened.messages().slice(-2)).toMatchObject([
            { role: "user", forwardedFrom: "project_chat", content: [{ type: "text", text: "Please fix the crow." }] },
            { role: "user", forwardedFrom: "project_chat", content: [{ type: "text", text: "And check the sails." }] },
        ]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("sourceAgentId survives committed messages and queued prompts across reopen", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-source-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Carry on." }],
            sourceAgentId: "coordinator-1",
        }, { turnStart: true });
        await store.appendQueuedPrompt("next", {
            content: "Check the sails.",
            sourceAgentId: "coordinator-1",
        });
        const reopened = await SessionStore.open(path);
        expect(reopened.messages().at(-1)).toMatchObject({ sourceAgentId: "coordinator-1" });
        expect(reopened.queuedPrompts()).toEqual([{
            type: "queued_prompt",
            id: "next",
            timestamp: expect.any(String),
            content: "Check the sails.",
            sourceAgentId: "coordinator-1",
        }]);
        await reopened.repairCrashedTurn();
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual([
            { content: "Carry on.", sourceAgentId: "coordinator-1" },
            { content: "Check the sails.", sourceAgentId: "coordinator-1" },
        ]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("a thread brief survives a reopen on the committed message and an invalid one is refused", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-brief-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Do the work." }],
            sourceAgentId: "coordinator-1",
            brief: { descriptionPath: "/home/crow/description.md" },
        }, { turnStart: true });
        await expect(store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Again." }],
            brief: { descriptionPath: "" },
        })).rejects.toThrow();
        const reopened = await SessionStore.open(path);
        expect(reopened.messages()).toEqual([{
            role: "user",
            content: [{ type: "text", text: "Do the work." }],
            sourceAgentId: "coordinator-1",
            brief: { descriptionPath: "/home/crow/description.md" },
        }]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("a thread brief survives crash replay as a queued prompt and as an unanswered prompt", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-brief-replay-"));
    const path = join(root, "crow.jsonl");
    const brief = { descriptionPath: "/home/crow/projects/proj_1/description.md" };
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Carry on." }],
            sourceAgentId: "coordinator-1",
        }, { turnStart: true });
        await store.appendQueuedPrompt("brief", {
            content: "Count to ten.\nProject description: /home/crow/projects/proj_1/description.md",
            sourceAgentId: "coordinator-1",
            brief,
        });
        const reopened = await SessionStore.open(path);
        expect(reopened.queuedPrompts()).toEqual([expect.objectContaining({ id: "brief", brief })]);
        expect(await reopened.repairCrashedTurn()).toBe(true);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual([
            { content: "Carry on.", sourceAgentId: "coordinator-1" },
            {
                content: "Count to ten.\nProject description: /home/crow/projects/proj_1/description.md",
                sourceAgentId: "coordinator-1",
                brief,
            },
        ]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
    const startedRoot = await mkdtemp(join(tmpdir(), "vera-brief-started-"));
    const second = join(startedRoot, "crow.jsonl");
    try {
        const store = await SessionStore.create(second, { sessionId: "crow", cwd: startedRoot });
        await store.appendQueuedPrompt("started", {
            content: "Count to ten.",
            sourceAgentId: "coordinator-1",
            brief,
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Count to ten." }],
            sourceAgentId: "coordinator-1",
            brief,
        }, { turnStart: true, queuedPromptId: "started" });
        const reopened = await SessionStore.open(second);
        expect(reopened.messages().at(-1)).toMatchObject({ brief });
        expect(await reopened.repairCrashedTurn()).toBe(true);
        expect((await SessionStore.open(second)).unsentPrompts()).toEqual([
            { content: "Count to ten.", sourceAgentId: "coordinator-1", brief },
        ]);
    } finally {
        await rm(startedRoot, { recursive: true, force: true });
    }
});

test("repair drops a dangling forwarded message when the queued prompt has the same words", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-forwarded-duplicate-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendQueuedPrompt("brief", {
            content: "Carry on.",
            forwarded: { content: "Please fix the crow.", from: "project_chat" },
            sourceAgentId: "coordinator-1",
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Please fix the crow." }],
            forwardedFrom: "project_chat",
        }, { turnStart: true });
        expect(await store.repairCrashedTurn()).toBe(true);
        expect(store.unsentPrompts()).toEqual([{
            content: "Carry on.",
            forwarded: { content: "Please fix the crow.", from: "project_chat" },
            sourceAgentId: "coordinator-1",
        }]);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(store.unsentPrompts());
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair keeps a repeated forwarded-only prompt and its queued copy", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-forwarded-repeat-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendQueuedPrompt("next", {
            content: "",
            forwarded: { content: "Please fix the crow.", from: "project_chat" },
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Please fix the crow." }],
            forwardedFrom: "project_chat",
        }, { turnStart: true });
        expect(await store.repairCrashedTurn()).toBe(true);
        const repeated = [
            { content: "", forwarded: { content: "Please fix the crow.", from: "project_chat" } },
            { content: "", forwarded: { content: "Please fix the crow.", from: "project_chat" } },
        ];
        expect(store.unsentPrompts()).toEqual(repeated);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(repeated);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair keeps a completed forwarded-only prompt apart from a queued repeat", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-forwarded-complete-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendQueuedPrompt("first", {
            content: "",
            forwarded: { content: "Please fix the crow.", from: "project_chat" },
        });
        await store.appendQueuedPrompt("second", {
            content: "",
            forwarded: { content: "Please fix the crow.", from: "project_chat" },
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Please fix the crow." }],
            forwardedFrom: "project_chat",
        }, { turnStart: true, queuedPromptId: "first" });
        expect(await store.repairCrashedTurn()).toBe(true);
        const kept = [
            { content: "", forwarded: { content: "Please fix the crow.", from: "project_chat" } },
            { content: "", forwarded: { content: "Please fix the crow.", from: "project_chat" } },
        ];
        expect(store.unsentPrompts()).toEqual(kept);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(kept);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair keeps a queued forwarded-only message apart from an unrelated prompt", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-forwarded-separate-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendQueuedPrompt("forwarded", {
            content: "",
            forwarded: { content: "Please fix the crow.", from: "project_chat" },
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Please fix the crow." }],
            forwardedFrom: "project_chat",
        }, { turnStart: true, queuedPromptId: "forwarded" });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "other" }],
            arrivedDuringTurn: true,
        });
        expect(await store.repairCrashedTurn()).toBe(true);
        expect(store.unsentPrompts()).toEqual([
            { content: "", forwarded: { content: "Please fix the crow.", from: "project_chat" } },
            { content: "other" },
        ]);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(store.unsentPrompts());
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair keeps a completed forwarded-only prompt before an unrelated arrival", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-forwarded-id-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "first" }],
        }, { turnStart: true });
        await store.appendQueuedPrompt("forwarded", {
            content: "",
            forwarded: { content: "Please fix the crow.", from: "project_chat" },
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Please fix the crow." }],
            forwardedFrom: "project_chat",
            arrivedDuringTurn: true,
        }, { queuedPromptId: "forwarded" });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "other" }],
            arrivedDuringTurn: true,
        });
        expect(await store.repairCrashedTurn()).toBe(true);
        const kept = [
            { content: "first" },
            { content: "", forwarded: { content: "Please fix the crow.", from: "project_chat" } },
            { content: "other" },
        ];
        expect(store.unsentPrompts()).toEqual(kept);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(kept);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair keeps an idle forwarded-only prompt before an unrelated arrival", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-forwarded-idle-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "Please fix the crow." }],
            forwardedFrom: "project_chat",
        }, { turnStart: true });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "other" }],
            arrivedDuringTurn: true,
        });
        expect(await store.repairCrashedTurn()).toBe(true);
        const kept = [
            { content: "", forwarded: { content: "Please fix the crow.", from: "project_chat" } },
            { content: "other" },
        ];
        expect(store.unsentPrompts()).toEqual(kept);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(kept);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair keeps a completed forwarded-only prompt before a brief with the same forwarded words", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-forwarded-same-words-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "first" }],
        }, { turnStart: true });
        await store.appendQueuedPrompt("forwarded", {
            content: "",
            forwarded: { content: "ok", from: "project_chat" },
        });
        await store.appendQueuedPrompt("brief", {
            content: "also check X",
            forwarded: { content: "ok", from: "project_chat" },
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "ok" }],
            forwardedFrom: "project_chat",
            arrivedDuringTurn: true,
        }, { queuedPromptId: "forwarded" });
        expect(await store.repairCrashedTurn()).toBe(true);
        const kept = [
            { content: "first" },
            { content: "", forwarded: { content: "ok", from: "project_chat" } },
            { content: "also check X", forwarded: { content: "ok", from: "project_chat" } },
        ];
        expect(store.unsentPrompts()).toEqual(kept);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(kept);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair joins a forwarded message and its brief into one marked prompt", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-joined-brief-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "first" }],
        }, { turnStart: true });
        await store.appendQueuedPrompt("brief", {
            content: "brief",
            forwarded: { content: "words", from: "project_chat" },
            sourceAgentId: "agent-1",
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "words" }],
            forwardedFrom: "project_chat",
            arrivedDuringTurn: true,
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "brief" }],
            arrivedDuringTurn: true,
            sourceAgentId: "agent-1",
        }, { queuedPromptId: "brief" });
        expect(await store.repairCrashedTurn()).toBe(true);
        const kept = [
            { content: "first" },
            {
                content: "brief",
                forwarded: { content: "words", from: "project_chat" },
                sourceAgentId: "agent-1",
            },
        ];
        expect(store.unsentPrompts()).toEqual(kept);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(kept);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair reads the queue head when a dangling forwarded message matches a later brief", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-head-read-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "first" }],
        }, { turnStart: true });
        await store.appendQueuedPrompt("unrelated", { content: "unrelated" });
        await store.appendQueuedPrompt("brief", {
            content: "brief A",
            forwarded: { content: "words A", from: "project_chat" },
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "words A" }],
            forwardedFrom: "project_chat",
            arrivedDuringTurn: true,
        });
        expect(await store.repairCrashedTurn()).toBe(true);
        const kept = [
            { content: "first" },
            { content: "", forwarded: { content: "words A", from: "project_chat" } },
            { content: "unrelated" },
            { content: "brief A", forwarded: { content: "words A", from: "project_chat" } },
        ];
        expect(store.unsentPrompts()).toEqual(kept);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(kept);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair keeps a joined brief when the queued head repeats its forwarded words", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-joined-brief-duplicate-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "first" }],
        }, { turnStart: true });
        await store.appendQueuedPrompt("brief-b", {
            content: "brief B",
            forwarded: { content: "words", from: "project_chat" },
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "words" }],
            forwardedFrom: "project_chat",
            arrivedDuringTurn: true,
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "brief A" }],
            arrivedDuringTurn: true,
        });
        expect(await store.repairCrashedTurn()).toBe(true);
        const kept = [
            { content: "first" },
            { content: "brief A", forwarded: { content: "words", from: "project_chat" } },
            { content: "brief B", forwarded: { content: "words", from: "project_chat" } },
        ];
        expect(store.unsentPrompts()).toEqual(kept);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(kept);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair does not carry pending forwarded words onto a later prompt", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-forwarded-reset-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "first" }],
        }, { turnStart: true });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "words one" }],
            forwardedFrom: "project_chat",
            arrivedDuringTurn: true,
        });
        await store.appendQueuedPrompt("forwarded-two", {
            content: "",
            forwarded: { content: "words two", from: "project_chat" },
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "words two" }],
            forwardedFrom: "project_chat",
            arrivedDuringTurn: true,
        }, { queuedPromptId: "forwarded-two" });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "later" }],
            arrivedDuringTurn: true,
        });
        expect(await store.repairCrashedTurn()).toBe(true);
        const kept = [
            { content: "first" },
            { content: "", forwarded: { content: "words two", from: "project_chat" } },
            { content: "later" },
        ];
        expect(store.unsentPrompts()).toEqual(kept);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(kept);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair drops an idle forwarded message when the queued head repeats its words", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-idle-repeat-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendQueuedPrompt("brief", {
            content: "second brief",
            forwarded: { content: "ok", from: "project_chat" },
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "ok" }],
            forwardedFrom: "project_chat",
        }, { turnStart: true });
        expect(await store.repairCrashedTurn()).toBe(true);
        // The queued brief repeats the same words, so the dropped copy loses nothing.
        const kept = [
            { content: "second brief", forwarded: { content: "ok", from: "project_chat" } },
        ];
        expect(store.unsentPrompts()).toEqual(kept);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual(kept);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("a forwarded-only queued prompt cannot carry attachments", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-forwarded-image-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await expect(store.appendQueuedPrompt("bad", {
            content: "",
            forwarded: { content: "Please fix the crow.", from: "project_chat" },
            attachmentIds: ["missing.png"],
        })).rejects.toThrow("Cannot append an invalid queued prompt");
        expect(store.queuedPrompts()).toEqual([]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("a forwarded-only queued prompt cannot carry a source agent marker", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-forwarded-marker-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await expect(store.appendQueuedPrompt("bad", {
            content: "",
            forwarded: { content: "Please fix the crow.", from: "project_chat" },
            sourceAgentId: "coordinator-1",
        })).rejects.toThrow("Cannot append an invalid queued prompt");
        expect(store.queuedPrompts()).toEqual([]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("queued prompts join atomically, can be removed, and survive a crash in order", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-store-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "first" }] }, { turnStart: true });
        await store.appendQueuedPrompt("joined", { content: "joined" });
        await store.appendQueuedPrompt("removed", { content: "removed" });
        await store.appendQueuedPrompt("held", { content: "held" });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "joined" }], arrivedDuringTurn: true }, { queuedPromptId: "joined" });
        await store.removeQueuedPrompt("removed");
        expect((await SessionStore.open(path)).queuedPrompts().map((entry) => entry.content)).toEqual(["held"]);
        expect(await store.repairCrashedTurn()).toBe(true);
        expect(store.unsentPrompts()).toEqual([{ content: "first" }, { content: "joined" }, { content: "held" }]);
        const repaired = await readFile(path, "utf8");
        expect(repaired.split(CRASH_CUT_MESSAGE)).toHaveLength(2);
        expect(repaired).not.toContain(CRASH_QUEUED_PROMPTS_MESSAGE);
        const reopened = await SessionStore.open(path);
        expect(reopened.unsentPrompts()).toEqual(store.unsentPrompts());
        expect(reopened.queuedPrompts()).toEqual([]);
        expect(await reopened.repairCrashedTurn()).toBe(false);
        expect(await readFile(path, "utf8")).toBe(repaired);
        await reopened.appendMessage({ role: "user", internal: true, content: [{ type: "text", text: "session context" }] });
        expect(reopened.unsentPrompts()).toEqual(store.unsentPrompts());
        expect(await reopened.repairCrashedTurn()).toBe(false);
        await reopened.appendMessage({ role: "user", content: [{ type: "text", text: "next" }] }, { turnStart: true });
        expect(reopened.unsentPrompts()).toEqual([]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("repair keeps attachments and does not re-offer a prompt that received an assistant reply", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-image-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        const sha256 = "a".repeat(64);
        const id = `${sha256}.png`;
        await store.appendAttachment({ id, name: "crow.png", mediaType: "image/png", bytes: 123, width: 10, height: 20, sha256 });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "inspect" }] }, { turnStart: true });
        await store.appendMessage({
            role: "assistant", content: [{ type: "tool_call", id: "call", name: "read", input: {} }],
            source: { provider: "stub", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "tool_use",
        });
        await store.appendQueuedPrompt("image", { content: "look", attachmentIds: [id] });
        expect(await store.repairCrashedTurn()).toBe(true);
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual([{ content: "look", attachmentIds: [id] }]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

for (const count of [1, 2]) {
    test(`${count} queued ${count === 1 ? "prompt survives" : "prompts survive"} a crash after a completed reply`, async () => {
        const root = await mkdtemp(join(tmpdir(), "vera-queue-between-turns-"));
        const path = join(root, "crow.jsonl");
        try {
            const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
            await store.appendMessage({ role: "user", content: [{ type: "text", text: "inspect" }] }, { turnStart: true });
            await store.appendMessage({
                role: "assistant", content: [{ type: "tool_call", id: "read-1", name: "read", input: {} }],
                source: { provider: "stub", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "tool_use",
            });
            await store.appendMessage({
                role: "tool_result", toolCallId: "read-1", toolName: "read",
                content: [{ type: "text", text: "clear" }], isError: false,
            });
            for (let index = 0; index < count; index += 1) {
                await store.appendQueuedPrompt(`held-${index}`, { content: `check sails ${index}` });
            }
            const reply = await store.appendMessage({
                role: "assistant", content: [{ type: "text", text: "clear" }],
                source: { provider: "stub", api: "scripted", model: "test" }, usage: emptyUsage(),
                stopReason: "stop", turnTiming: { durationMs: 1, finishedAt: 1 },
            });
            await store.appendMessage({ role: "user", internal: true, content: [{ type: "text", text: "context" }] });
            const beforeMessages = store.messages();
            expect(await readSessionTurnState(path)).toMatchObject({ turnOpen: false, needsQueueRecovery: true });
            expect(await store.repairCrashedTurn()).toBe(true);
            expect(store.messages()).toEqual(beforeMessages);
            const expected = Array.from({ length: count }, (_, index) => ({ content: `check sails ${index}` }));
            const message = count === 1 ? CRASH_QUEUED_PROMPT_MESSAGE : CRASH_QUEUED_PROMPTS_MESSAGE;
            expect(store.projectedHarnessMessages()).toEqual([{ afterMessage: 4, id: "harness:0", text: message, tone: "soft" }]);
            const repaired = await readFile(path, "utf8");
            const record = JSON.parse(repaired.trimEnd().split("\n").at(-1)!);
            expect(record).toMatchObject({
                type: "harness_message", afterMessageId: reply.id, text: message, tone: "soft", unsentPrompts: expected,
            });
            expect(record.crashCut).toBeUndefined();
            expect(repaired).not.toContain(CRASH_CUT_MESSAGE);
            const reopened = await SessionStore.open(path);
            expect(reopened.queuedPrompts()).toEqual([]);
            expect(reopened.unsentPrompts()).toEqual(expected);
            expect(await reopened.repairCrashedTurn()).toBe(false);
            expect(await readFile(path, "utf8")).toBe(repaired);
            await reopened.appendMessage({ role: "user", content: [{ type: "text", text: "reference" }] });
            expect(reopened.unsentPrompts()).toEqual(expected);
            await reopened.appendMessage({
                role: "user", ...(count === 2 ? { internal: true } : {}),
                content: [{ type: "text", text: "next" }],
            }, { turnStart: true });
            expect(reopened.unsentPrompts()).toEqual([]);
            expect((await SessionStore.open(path)).unsentPrompts()).toEqual([]);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
}

test("an unanswered cut prompt retains its image attachment", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-cut-image-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        const sha256 = "b".repeat(64);
        const id = `${sha256}.png`;
        await store.appendAttachment({ id, name: "chart.png", mediaType: "image/png", bytes: 123, width: 10, height: 20, sha256 });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "inspect" }, { type: "image_attachment", attachmentId: id }] }, { turnStart: true });
        await store.repairCrashedTurn();
        expect((await SessionStore.open(path)).unsentPrompts()).toEqual([{ content: "inspect", attachmentIds: [id] }]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("a commit must match the queued prompt's source agent marker", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-queue-marker-match-"));
    const path = join(root, "crow.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
        await store.appendQueuedPrompt("plain", {
            content: "Carry on.",
            sourceAgentId: "coordinator-1",
        });
        const plain = (sourceAgentId?: string) => ({
            role: "user" as const,
            content: [{ type: "text" as const, text: "Carry on." }],
            ...(sourceAgentId === undefined ? {} : { sourceAgentId }),
        });
        await expect(store.appendMessage(plain(), {
            turnStart: true,
            queuedPromptId: "plain",
        })).rejects.toThrow("The message does not match its queued prompt");
        await expect(store.appendMessage(plain("coordinator-2"), {
            turnStart: true,
            queuedPromptId: "plain",
        })).rejects.toThrow("The message does not match its queued prompt");
        await store.appendMessage(plain("coordinator-1"), {
            turnStart: true,
            queuedPromptId: "plain",
        });

        await store.appendQueuedPrompt("forwarded", {
            content: "",
            forwarded: { content: "Please fix the crow.", from: "project_chat" },
        });
        const forwarded = (sourceAgentId?: string) => ({
            role: "user" as const,
            content: [{ type: "text" as const, text: "Please fix the crow." }],
            forwardedFrom: "project_chat",
            ...(sourceAgentId === undefined ? {} : { sourceAgentId }),
        });
        await expect(store.appendMessage(forwarded("coordinator-1"), {
            queuedPromptId: "forwarded",
        })).rejects.toThrow("The message does not match its queued prompt");
        await store.appendMessage(forwarded(), { queuedPromptId: "forwarded" });
        expect(store.queuedPrompts()).toEqual([]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
