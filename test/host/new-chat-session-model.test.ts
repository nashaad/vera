import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { updateVeraConfigDefaults } from "../../src/config.ts";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { emptyUsage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const testDirectories: string[] = [];
afterEach(async () => {
    for (const directory of testDirectories.splice(0)) await rm(directory, { recursive: true, force: true });
});

test("@core New Chat session model updates leave defaults and other sessions alone", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-new-chat-session-model-"));
    testDirectories.push(root);
    const configPath = join(root, "config.json");
    const firstPath = join(root, "first", "session.jsonl");
    await writeFile(configPath, JSON.stringify({ provider: "openrouter", model: "first-model", reasoning_effort: "low" }));
    const originalConfig = await readFile(configPath, "utf8");
    const cacheDir = join(root, "cache");
    const levels = [{ id: "low", label: "Low" }, { id: "high", label: "High" }];
    writeProviderCatalogSnapshot({
        schema_version: 2,
        provider: "openrouter",
        fetched_at: new Date().toISOString(),
        models: ["first-model", "second-model"].map((id) => ({ id, label: id, levels })),
    }, { cacheDir });
    const makeRegistry = () => new AgentRegistry({
        home: root,
        cacheDir,
        createAdapter: () => new FauxAdapter([{
            role: "assistant",
            content: [{ type: "text", text: "done" }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "stop",
        }]),
        provider: "openrouter",
        model: "first-model",
        reasoningEffort: "low",
        approvalMode: "auto",
        updateModelDefaults: (settings) => updateVeraConfigDefaults({
            provider: settings.provider,
            model: settings.model,
            reasoning_effort: settings.reasoningEffort ?? null,
        }, { path: configPath }),
    });
    const registry = makeRegistry();
    try {
        const first = await registry.create({ id: "first", workspace: root, sessionPath: firstPath });
        const other = await registry.create({ id: "other", workspace: root, sessionPath: join(root, "other", "session.jsonl") });
        const attachment = first.attach();
        expect((await attachment.receive()).type).toBe("history");
        attachment.send({ type: "update_session_model_settings", requestId: "refused", patch: {
            provider: "not-a-provider", model: "unknown",
        } });
        expect(await attachment.receive(AbortSignal.timeout(3000))).toMatchObject({
            type: "model_settings_rejected", requestId: "refused",
        });
        attachment.send({ type: "update_session_model_settings", requestId: "same", patch: { model: "first-model" } });
        expect(await attachment.receive(AbortSignal.timeout(3000))).toMatchObject({
            type: "model_settings", requestId: "same", settings: { model: "first-model", reasoningEffort: "low" },
        });
        attachment.send({ type: "update_session_model_settings", requestId: "effort", patch: { reasoningEffort: "high" } });
        expect(await attachment.receive(AbortSignal.timeout(3000))).toMatchObject({
            type: "model_settings", requestId: "effort", settings: { model: "first-model", reasoningEffort: "high" },
        });
        attachment.send({ type: "update_session_model_settings", requestId: "new-chat", patch: {
            provider: "openrouter", model: "second-model", reasoningEffort: "high",
        } });
        expect(await attachment.receive(AbortSignal.timeout(3000))).toMatchObject({
            type: "model_settings", requestId: "new-chat", settings: {
                provider: "openrouter", model: "second-model", reasoningEffort: "high",
            },
        });
        attachment.send({ type: "prompt", content: "hello" });
        while ((await attachment.receive(AbortSignal.timeout(3000))).type !== "turn_finished") {}
        expect((await SessionStore.open(firstPath)).modelSettings()).toMatchObject({
            provider: "openrouter", model: "second-model", reasoningEffort: "high",
        });
        expect(await readFile(configPath, "utf8")).toBe(originalConfig);
        const otherAttachment = other.attach();
        expect((await otherAttachment.receive()).type).toBe("history");
        otherAttachment.send({ type: "get_model_settings", requestId: "other" });
        expect(await otherAttachment.receive(AbortSignal.timeout(3000))).toMatchObject({
            type: "model_settings", requestId: "other", settings: { model: "first-model", reasoningEffort: "low" },
        });
        const future = await registry.create({ id: "future", workspace: root, sessionPath: join(root, "future", "session.jsonl") });
        const futureAttachment = future.attach();
        expect((await futureAttachment.receive()).type).toBe("history");
        futureAttachment.send({ type: "get_model_settings", requestId: "future" });
        expect(await futureAttachment.receive(AbortSignal.timeout(3000))).toMatchObject({
            type: "model_settings", requestId: "future", settings: { model: "first-model", reasoningEffort: "low" },
        });
    } finally {
        await registry.close();
    }
    const resumedRegistry = makeRegistry();
    try {
        const resumed = await resumedRegistry.resume({ sessionPath: firstPath });
        const attachment = resumed.attach();
        expect((await attachment.receive()).type).toBe("history");
        attachment.send({ type: "get_model_settings", requestId: "resumed" });
        expect(await attachment.receive(AbortSignal.timeout(3000))).toMatchObject({
            type: "model_settings", requestId: "resumed", settings: { model: "second-model", reasoningEffort: "high" },
        });
        expect(await readFile(configPath, "utf8")).toBe(originalConfig);
    } finally {
        await resumedRegistry.close();
    }
});
