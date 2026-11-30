import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startSeededWorker } from "../../src/host/worker/handle.ts";
import { askSession } from "../../src/host/agent-registry/ask.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { EngineEventBus, modelRequestSnapshotPath } from "../../src/engine/events.ts";
import { emptyUsage, type ModelRequest } from "../../src/model/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import type { AgentUpdate } from "../../src/engine/protocol.ts";

const adapter = fileURLToPath(new URL("./fixtures/worker-scripted-adapter.ts", import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test("ask uses a real worker's active request on its first and second turns", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-worker-request-"));
    const store = await SessionStore.create(join(dir, "session.jsonl"), { sessionId: "crow", cwd: dir });
    const updates: AgentUpdate[] = [];
    const reply = { role: "assistant" as const, content: [{ type: "text" as const, text: "A map to the treasure" }],
        source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "stop" as const };
    const logPath = join(dir, "events.jsonl");
    const snapshotPath = modelRequestSnapshotPath(logPath);
    const entrypoint = new URL("../../src/host/worker/entry.ts", import.meta.url).href;
    const worker = await startSeededWorker({
        store, model: "test", home: join(dir, "home"),
        command: [process.execPath, "-e", `setTimeout(() => process.exit(0), 8000); const { runWorkerEntrypoint } = await import(${JSON.stringify(entrypoint)}); await runWorkerEntrypoint();`],
        adapter: { module: adapter, options: { script: [reply, reply], delayMs: 30, chunkSize: 1 } },
        data: { approvalMode: "auto", eventLogPath: logPath },
        onUpdate: (update) => updates.push(update),
    });
    const requests: ModelRequest[] = [];
    const events = new EngineEventBus();
    const reg = {
        agents: new Map([["crow", { agent: { closed: false, failed: false }, worker, events,
            eventLogPath: logPath, modelSettings: {}, store }]]),
        blockRefusalFor: () => undefined,
        defaultProvider: "faux",
        options: {
            createFailedRequestCapture: () => () => {},
            createAdapter: () => ({ stream(request: ModelRequest) {
                requests.push(request);
                return new FauxAdapter([reply]).stream(request);
            } }),
        },
    } as unknown as AgentRegistry;
    try {
        expect(await worker.currentModelRequest(AbortSignal.timeout(1000))).toBeUndefined();
        await expect(askSession(reg, "crow", { question: "Where?" }, new AbortController().signal))
            .rejects.toThrow("Session crow has not sent a model request yet");
        for (const [index, text] of ["first map", "second map"].entries()) {
            worker.send({ type: "prompt", content: text });
            const deadline = Date.now() + 10_000;
            let current;
            do {
                current = await worker.currentModelRequest(AbortSignal.timeout(1000));
                if (current !== undefined && JSON.stringify(current.messages).includes(text)) break;
                await Bun.sleep(20);
            } while (Date.now() < deadline);
            expect(JSON.stringify(current?.messages)).toContain(text);
            const beforeAsk = existsSync(snapshotPath) ? await readFile(snapshotPath, "utf8") : undefined;
            if (index === 0) expect(beforeAsk).toBeUndefined();
            else expect(beforeAsk).toContain("first map");
            await askSession(reg, "crow", { question: "Where?" }, new AbortController().signal);
            expect(JSON.stringify(requests[index]?.messages)).toContain(text);
            expect(existsSync(snapshotPath) ? await readFile(snapshotPath, "utf8") : undefined).toBe(beforeAsk);
            while (updates.filter((update) => update.type === "turn_finished").length <= index) {
                if (Date.now() > deadline) throw new Error("Worker turn did not finish");
                await Bun.sleep(20);
            }
            while (await worker.currentModelRequest(AbortSignal.timeout(1000)) !== undefined) {
                if (Date.now() > deadline) throw new Error("Worker retained the finished request");
                await Bun.sleep(20);
            }
        }
        const saved = await readFile(snapshotPath, "utf8");
        await askSession(reg, "crow", { question: "Where?" }, new AbortController().signal);
        expect(JSON.stringify(requests[2]?.messages)).toContain("second map");
        expect(await readFile(snapshotPath, "utf8")).toBe(saved);
    } finally {
        await worker.outcome;
        expect(await worker.currentModelRequest(AbortSignal.timeout(1000))).toBeUndefined();
        await rm(dir, { recursive: true, force: true });
    }
}, 30_000);

test("ask falls back to disk when a worker is busy for over one second", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-worker-busy-ask-"));
    const store = await SessionStore.create(join(dir, "session.jsonl"), { sessionId: "crow", cwd: dir });
    const logPath = join(dir, "events.jsonl");
    const snapshotPath = modelRequestSnapshotPath(logPath);
    const readyPath = join(dir, "ready");
    const reply = { role: "assistant" as const, content: [{ type: "text" as const, text: "map" }],
        source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "stop" as const };
    const updates: AgentUpdate[] = [];
    const entrypoint = new URL("../../src/host/worker/entry.ts", import.meta.url).href;
    const worker = await startSeededWorker({
        store, model: "test", home: join(dir, "home"),
        command: [process.execPath, "-e", `setTimeout(() => process.exit(0), 8000); const { runWorkerEntrypoint } = await import(${JSON.stringify(entrypoint)}); await runWorkerEntrypoint();`],
        adapter: { module: new URL("./fixtures/worker-blocking-adapter.ts", import.meta.url).pathname,
            options: { readyPath, response: reply } },
        data: { approvalMode: "auto", eventLogPath: logPath },
        onUpdate: (update) => updates.push(update),
    });
    const requests: ModelRequest[] = [];
    const reg = {
        agents: new Map([["crow", { agent: { closed: false, failed: false }, worker,
            events: new EngineEventBus(), eventLogPath: logPath, modelSettings: {}, store }]]),
        blockRefusalFor: () => undefined, defaultProvider: "faux",
        options: { createFailedRequestCapture: () => () => {}, createAdapter: () => ({ stream(request: ModelRequest) {
            requests.push(request);
            return new FauxAdapter([reply]).stream(request);
        } }) },
    } as unknown as AgentRegistry;
    try {
        worker.send({ type: "prompt", content: "first map" });
        const firstDeadline = Date.now() + 5000;
        while (!updates.some((update) => update.type === "turn_finished")) {
            if (Date.now() > firstDeadline) throw new Error("first turn did not finish");
            await sleep(10);
        }
        const saved = await readFile(snapshotPath, "utf8");
        worker.send({ type: "prompt", content: "second map" });
        const readyDeadline = Date.now() + 5000;
        while (!existsSync(readyPath)) {
            if (Date.now() > readyDeadline) throw new Error("worker did not enter the blocking adapter");
            await sleep(10);
        }
        const started = Date.now();
        await askSession(reg, "crow", { question: "Where?" }, new AbortController().signal);
        expect(Date.now() - started).toBeGreaterThanOrEqual(950);
        expect(JSON.stringify(requests[0]?.messages)).toContain("first map");
        expect(JSON.stringify(requests[0]?.messages)).not.toContain("second map");
        expect(await readFile(snapshotPath, "utf8")).toBe(saved);
    } finally {
        await worker.outcome;
        await rm(dir, { recursive: true, force: true });
    }
}, 30_000);
