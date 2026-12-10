import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createJsonlEventLogger, EngineEventBus, type ModelRequestEvent } from "../../src/engine/events.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { askSession } from "../../src/host/agent-registry/ask.ts";
import { emptyUsage, type ModelRequest } from "../../src/model/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const scratch = tmpdir();

function request(text: string): ModelRequestEvent {
    return {
        type: "model_request",
        provider: "rookery",
        model: "crow",
        maxTokens: 128,
        systemPrompt: `Instructions: ${text}`,
        messages: [{ role: "user", content: [{ type: "text", text }] }],
        tools: [],
        promptContributions: [],
        toolResultBytes: 0,
    };
}

test("sessions.ask uses the live request before the previous snapshot", async () => {
    const dir = await mkdtemp(join(scratch, "session-ask-"));
    const path = join(dir, "events.jsonl");
    const events = new EngineEventBus();
    const logger = createJsonlEventLogger({ path, sessionId: "crow", level: "info" });
    events.subscribe(logger);
    const requests: ModelRequest[] = [];
    const store = { header: { id: "crow", cwd: dir }, path: join(dir, "session.jsonl") };
    const registry = {
        agents: new Map([["crow", { agent: { closed: false, failed: false }, events, eventLogPath: path, modelSettings: {}, store }]]),
        blockRefusalFor: () => undefined,
        defaultProvider: "rookery",
        options: {
            createFailedRequestCapture: () => () => {},
            createAdapter: () => ({
                stream(modelRequest: ModelRequest) {
                    requests.push(modelRequest);
                    return new FauxAdapter([{
                        role: "assistant", content: [{ type: "text", text: "A map" }],
                        source: { provider: "rookery", api: "scripted", model: "crow" },
                        usage: emptyUsage(), stopReason: "stop",
                    }]).stream(modelRequest);
                },
            }),
        },
    } as unknown as AgentRegistry;
    try {
        events.emit(request("old map"));
        events.turnEnded();
        events.emit(request("live map"));
        const result = await askSession(registry, "crow", { question: "Where?" }, new AbortController().signal);
        expect(result).toEqual({ text: "A map", model: "crow", provider: "rookery" });
        expect(requests[0]?.systemPrompt).toBe("Instructions: live map");
        expect(requests[0]?.messages).toEqual([
            { role: "user", content: [{ type: "text", text: "live map" }] },
            { role: "user", content: [{ type: "text", text: "Where?" }] },
        ]);
        events.turnEnded();
        await askSession(registry, "crow", { question: "Again?" }, new AbortController().signal);
        expect(requests[1]?.systemPrompt).toBe("Instructions: live map");
        expect(requests[1]?.messages[0]).toEqual(requests[0]?.messages[0]);
    } finally {
        logger.close();
        await rm(dir, { recursive: true, force: true });
    }
});

test("sessions.ask sends no empty text block from a saved request", async () => {
    const dir = await mkdtemp(join(scratch, "session-ask-poisoned-"));
    const path = join(dir, "events.jsonl");
    const sessionPath = join(dir, "session.jsonl");
    const bytes = Uint8Array.from([1, 2, 3]);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const attachmentId = `${digest}.png`;
    const attachmentDir = `${sessionPath}.attachments`;
    await mkdir(attachmentDir, { recursive: true, mode: 0o700 });
    await writeFile(join(attachmentDir, attachmentId), bytes, { mode: 0o600 });
    const events = new EngineEventBus();
    const logger = createJsonlEventLogger({ path, sessionId: "crow", level: "info" });
    events.subscribe(logger);
    const requests: ModelRequest[] = [];
    const store = {
        header: { id: "crow", cwd: dir },
        path: sessionPath,
        attachmentRecords: () => [{
            id: attachmentId,
            name: "crow.png",
            mediaType: "image/png",
            bytes: bytes.byteLength,
            width: 1,
            height: 1,
            sha256: digest,
        }],
    };
    const registry = {
        agents: new Map([["crow", {
            agent: { closed: false, failed: false },
            events,
            eventLogPath: path,
            modelSettings: {},
            store,
        }]]),
        blockRefusalFor: () => undefined,
        defaultProvider: "rookery",
        options: {
            createFailedRequestCapture: () => () => {},
            createAdapter: () => ({
                stream(modelRequest: ModelRequest) {
                    requests.push(modelRequest);
                    return new FauxAdapter([{
                        role: "assistant",
                        content: [{ type: "text", text: "It is on the desk" }],
                        source: { provider: "rookery", api: "scripted", model: "crow" },
                        usage: emptyUsage(),
                        stopReason: "stop",
                    }]).stream(modelRequest);
                },
            }),
        },
    } as unknown as AgentRegistry;
    try {
        events.emit({
            ...request("map"),
            messages: [{
                role: "user",
                content: [
                    { type: "text", text: "" },
                    { type: "image_attachment", attachmentId },
                ],
            }],
        });
        events.turnEnded();
        await askSession(registry, "crow", { question: "Where?" }, new AbortController().signal);

        expect(requests[0]?.messages[0]).toEqual({
            role: "user",
            content: [{ type: "image", mediaType: "image/png", data: bytes }],
        });
        expect(requests[0]?.messages).toHaveLength(2);
        expect(requests[0]?.messages[1]).toEqual({
            role: "user",
            content: [{ type: "text", text: "Where?" }],
        });
        expect(JSON.stringify(requests[0]?.messages)).not.toContain('{"type":"text","text":""}');
    } finally {
        logger.close();
        await rm(dir, { recursive: true, force: true });
    }
});

test("sessions.ask rejects when no request exists", async () => {
    const dir = await mkdtemp(join(scratch, "session-ask-empty-"));
    const events = new EngineEventBus();
    const registry = {
        agents: new Map([["crow", { agent: { closed: false, failed: false }, events, eventLogPath: join(dir, "events.jsonl") }]]),
        blockRefusalFor: () => undefined,
        options: {},
    } as unknown as AgentRegistry;
    try {
        await expect(askSession(registry, "crow", { question: "Where?" }, new AbortController().signal))
            .rejects.toThrow("Session crow has not sent a model request yet");
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
