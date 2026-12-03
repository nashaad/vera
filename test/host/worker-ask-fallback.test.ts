import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonlEventLogger, EngineEventBus, type ModelRequestEvent } from "../../src/engine/events.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { askSession } from "../../src/host/agent-registry/ask.ts";
import { emptyUsage, type ModelRequest } from "../../src/model/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

test("ask falls back to the persisted request when a worker has none", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-ask-fallback-"));
    const path = join(dir, "events.jsonl");
    const events = new EngineEventBus();
    const logger = createJsonlEventLogger({ path, sessionId: "crow", level: "info" });
    events.subscribe(logger);
    const request: ModelRequestEvent = { type: "model_request", provider: "faux", model: "test", maxTokens: 64,
        systemPrompt: "saved map", messages: [], tools: [], promptContributions: [], toolResultBytes: 0 };
    const requests: ModelRequest[] = [];
    const entry = { agent: { closed: false, failed: false }, events, eventLogPath: path,
        worker: { currentModelRequest: async (_signal: AbortSignal): Promise<ModelRequestEvent | undefined> => undefined }, modelSettings: {},
        store: { header: { id: "crow", cwd: dir }, path: join(dir, "session.jsonl") } };
    const reg = { agents: new Map([["crow", entry]]), blockRefusalFor: () => undefined, defaultProvider: "faux",
        options: { createFailedRequestCapture: () => () => {}, createAdapter: () => ({ stream(value: ModelRequest) {
            requests.push(value);
            return new FauxAdapter([{ role: "assistant", content: [{ type: "text", text: "map" }],
                source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "stop" }]).stream(value);
        } }) } } as unknown as AgentRegistry;
    try {
        events.emit(request);
        events.turnEnded();
        events.emit({ ...request, systemPrompt: "wrong host request" });
        await askSession(reg, "crow", { question: "Where?" }, new AbortController().signal);
        expect(requests[0]?.systemPrompt).toBe("saved map");
        entry.worker.currentModelRequest = async () => ({ ...request, systemPrompt: "worker map" });
        await askSession(reg, "crow", { question: "Where?" }, new AbortController().signal);
        expect(requests[1]?.systemPrompt).toBe("worker map");
        entry.worker.currentModelRequest = async () => undefined;
        const abort = new AbortController();
        abort.abort();
        await expect(askSession(reg, "crow", { question: "Where?" }, abort.signal)).rejects.toThrow();
        expect(requests).toHaveLength(2);
    } finally {
        logger.close();
        await rm(dir, { recursive: true, force: true });
    }
});
