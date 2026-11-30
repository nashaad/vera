import { expect, test } from "bun:test";
import {
    appendFile,
    mkdir,
    mkdtemp,
    rm,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { modelRequestSnapshotPath } from "../src/engine/events.ts";
import { inspectLatestModelRequest } from "../src/model-request-inspector.ts";
import { SessionStore } from "../src/store/session-store.ts";
import { workspaceKey } from "../src/workspace-key.ts";

test("model request inspection returns the latest matching completed event", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-request-inspection-"));
    const sessionPath = join(root, "session.jsonl");
    const logPath = join(root, "events.jsonl");
    try {
        await SessionStore.create(sessionPath, {
            sessionId: "session-1",
            cwd: "/work/vera",
        });
        await writeFile(logPath, [
            JSON.stringify(requestEvent("session-1", "first-model", "first")),
            JSON.stringify({ type: "turn_finished", sessionId: "session-1" }),
            JSON.stringify(requestEvent("other-session", "other-model", "other")),
            JSON.stringify(requestEvent("session-1", "latest-model", "latest")),
            "",
        ].join("\n"));
        await appendFile(logPath, "{\"type\":\"model_request\"");

        expect(JSON.parse(
            await inspectLatestModelRequest(sessionPath, logPath),
        )).toEqual({
            format_version: 1,
            session_id: "session-1",
            timestamp: "2026-07-21T12:00:00.000Z",
            request: {
                model: "latest-model",
                max_tokens: 4096,
                reasoning_effort: "medium",
                system_prompt: "latest prompt",
                messages: [{
                    role: "user",
                    content: [{ type: "text", text: "latest" }],
                }],
                tools: [{
                    name: "read",
                    description: "Read a file",
                    inputSchema: { type: "object" },
                }],
                prompt_contributions: [promptContribution()],
            },
        });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("model request inspection reports when only a summary is available", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-request-inspection-"));
    const sessionPath = join(root, "session.jsonl");
    const logPath = join(root, "events.jsonl");
    try {
        await SessionStore.create(sessionPath, { sessionId: "session-1", cwd: "/work/vera" });
        await writeFile(logPath, `${JSON.stringify(requestSummary())}\n`);
        await expect(inspectLatestModelRequest(sessionPath, logPath))
            .rejects.toThrow("No saved model request for session session-1. One is saved when a turn ends.");

        await writeFile(modelRequestSnapshotPath(logPath), JSON.stringify(requestEvent("session-1", "prior-model", "prior")));
        const inspected = JSON.parse(await inspectLatestModelRequest(sessionPath, logPath));
        expect(inspected.request.model).toBe("prior-model");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("model request inspection reports summaries and rejects malformed diagnostic JSON", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-request-inspection-"));
    const sessionPath = join(root, "session.jsonl");
    const logPath = join(root, "events.jsonl");
    try {
        await SessionStore.create(sessionPath, { sessionId: "session-1", cwd: "/work/vera" });
        await writeFile(logPath, `${JSON.stringify({ ...requestSummary(), messageCount: -1 })}\n`);
        await expect(inspectLatestModelRequest(sessionPath, logPath))
            .rejects.toThrow("No saved model request for session session-1. One is saved when a turn ends.");
        await writeFile(logPath, "{broken}\n");
        await expect(inspectLatestModelRequest(sessionPath, logPath))
            .rejects.toThrow("contains malformed diagnostic JSON");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

function requestSummary() {
    return {
        type: "model_request",
        timestamp: "2026-07-21T12:00:00.000Z",
        sessionId: "session-1",
        model: "crow-model",
        maxTokens: 4096,
        systemPromptBytes: 12,
        messageCount: 1,
        toolNames: ["read"],
    };
}

test("model request inspection rejects a corrupt latest request", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-request-inspection-"));
    const sessionPath = join(root, "session.jsonl");
    const logPath = join(root, "events.jsonl");
    try {
        await SessionStore.create(sessionPath, {
            sessionId: "session-1",
            cwd: "/work/vera",
        });
        await writeFile(logPath, [
            JSON.stringify(requestEvent("session-1", "valid-model", "valid")),
            JSON.stringify({
                ...requestEvent("session-1", "broken-model", "broken"),
                maxTokens: -1,
                reasoningEffort: "enormous",
                messages: [{ role: "user", content: "not-an-array" }],
            }),
            "",
        ].join("\n"));

        await expect(
            inspectLatestModelRequest(sessionPath, logPath),
        ).rejects.toThrow("contains an invalid model request");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("model request inspection accepts logs written before contribution metadata", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-request-inspection-"));
    const sessionPath = join(root, "session.jsonl");
    const logPath = join(root, "events.jsonl");
    try {
        await SessionStore.create(sessionPath, {
            sessionId: "session-1",
            cwd: "/work/vera",
        });
        const event = requestEvent("session-1", "old-model", "old");
        const { promptContributions: _, ...oldEvent } = event;
        await writeFile(logPath, `${JSON.stringify(oldEvent)}\n`);

        const inspected = JSON.parse(
            await inspectLatestModelRequest(sessionPath, logPath),
        ) as { readonly request: Record<string, unknown> };
        expect(inspected.request.prompt_contributions).toBeUndefined();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("model request inspection accepts contributions owned outside core", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-request-inspection-"));
    const sessionPath = join(root, "session.jsonl");
    const logPath = join(root, "events.jsonl");
    try {
        await SessionStore.create(sessionPath, {
            sessionId: "session-1",
            cwd: "/work/vera",
        });
        const skills = {
            ...promptContribution(),
            id: "host.skills",
            owner: "host",
            target: "contextual",
            order: 1,
        };
        await writeFile(logPath, `${JSON.stringify({
            ...requestEvent("session-1", "crow-model", "buttons"),
            promptContributions: [promptContribution(), skills],
        })}\n`);

        const inspected = JSON.parse(
            await inspectLatestModelRequest(sessionPath, logPath),
        ) as { readonly request: Record<string, unknown> };
        expect(inspected.request.prompt_contributions).toEqual([
            promptContribution(),
            skills,
        ]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

function requestEvent(sessionId: string, model: string, text: string) {
    return {
        type: "model_request",
        timestamp: "2026-07-21T12:00:00.000Z",
        sessionId,
        model,
        maxTokens: 4096,
        reasoningEffort: "medium",
        systemPrompt: `${text} prompt`,
        messages: [{
            role: "user",
            content: [{ type: "text", text }],
        }],
        tools: [{
            name: "read",
            description: "Read a file",
            inputSchema: { type: "object" },
        }],
        promptContributions: [promptContribution()],
    };
}

function promptContribution() {
    return {
        id: "core.identity",
        owner: "core",
        target: "stable",
        order: 0,
        bytes: 12,
        sha256: "a".repeat(64),
    };
}

test("a session logged before sharding is still inspectable", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-request-inspection-"));
    const sessionPath = join(root, "session.jsonl");
    const logRoot = join(root, "logs");
    try {
        await SessionStore.create(sessionPath, {
            sessionId: "session-1",
            cwd: "/work/vera",
        });
        await mkdir(logRoot, { recursive: true });
        // The flat location, which is where every log written before the
        // layout changed still sits.
        await writeFile(
            join(logRoot, "session-1.jsonl"),
            `${JSON.stringify(requestEvent("session-1", "old-model", "old"))}\n`,
        );

        const inspected = JSON.parse(
            await inspectLatestModelRequest(sessionPath, undefined, logRoot),
        );
        expect(inspected.request.model).toBe("old-model");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("the sharded location wins when both exist", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-request-inspection-"));
    const sessionPath = join(root, "session.jsonl");
    const logRoot = join(root, "logs");
    try {
        await SessionStore.create(sessionPath, {
            sessionId: "session-1",
            cwd: "/work/vera",
        });
        await mkdir(join(logRoot, workspaceKey("/work/vera")), {
            recursive: true,
        });
        await writeFile(
            join(logRoot, "session-1.jsonl"),
            `${JSON.stringify(requestEvent("session-1", "old-model", "old"))}\n`,
        );
        await writeFile(
            join(logRoot, workspaceKey("/work/vera"), "session-1.jsonl"),
            `${JSON.stringify(requestEvent("session-1", "new-model", "new"))}\n`,
        );

        const inspected = JSON.parse(
            await inspectLatestModelRequest(sessionPath, undefined, logRoot),
        );
        expect(inspected.request.model).toBe("new-model");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
