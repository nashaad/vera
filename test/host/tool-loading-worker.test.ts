import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { emptyUsage } from "../../src/model/types.ts";
import type { ConfiguredTurnPolicy } from "../../src/turn-policy.ts";
import { PROBE_TOOLS } from "../support/tool-offer-session.ts";
import { policyFromHome } from "../support/tool-loading-policy.ts";

const adapterModule = join(import.meta.dir, "fixtures/worker-scripted-adapter.ts");

function answer() {
    return {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    };
}

/** The tool names offered on each request the worker made, in order. */
async function offersLogged(path: string): Promise<string[][]> {
    const text = await readFile(path, "utf8").catch(() => "");
    return text.split("\n").filter((line) => line.length > 0).map((line) => JSON.parse(line) as string[]);
}

async function runTurn(registry: AgentRegistry, id: string, prompt: string): Promise<void> {
    const attachment = registry.agents.get(id)!.agent.attach();
    await attachment.receive();
    attachment.send({ type: "prompt", content: prompt });
    for (;;) {
        const update = await attachment.receive(AbortSignal.timeout(15_000));
        if (update.type === "agent_failed") throw new Error(update.detail);
        if (update.type === "turn_finished") return;
    }
}

function workerRegistry(root: string, toolLogPath: string, readPolicy: () => ConfiguredTurnPolicy): AgentRegistry {
    return new AgentRegistry({
        createAdapter: () => {
            throw new Error("This test runs the session in a worker process.");
        },
        workerAdapterSpec: () => ({
            module: adapterModule,
            options: { script: [answer(), answer(), answer(), answer()], toolLogPath },
        }),
        readConfiguredTurnPolicy: readPolicy,
        extensionTools: [...PROBE_TOOLS],
        sessionPathForId: (id) => join(root, `${id}.jsonl`),
        model: "faux/test",
        approvalMode: "auto",
    });
}

test("@core a session in a worker is not offered a turned-off built-in", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-tool-loading-worker-"));
    const toolLogPath = join(root, "offers.log");
    const policy = await policyFromHome({ groups: { web: "off" }, tools: { bash: "off" } });
    const registry = workerRegistry(root, toolLogPath, () => policy);
    try {
        await registry.create({ id: "worker", workspace: root, sessionPath: join(root, "worker.jsonl") });
        await runTurn(registry, "worker", "open");
        const [first] = await offersLogged(toolLogPath);
        expect(first).toContain("read");
        expect(first).not.toContain("web_fetch");
        expect(first).not.toContain("bash");
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
}, 20_000);

test("@core a worker session that is open keeps the offer it started with when the setting changes", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-tool-loading-worker-open-"));
    const toolLogPath = join(root, "offers.log");
    let policy = await policyFromHome({ groups: { web: "off" } });
    const registry = workerRegistry(root, toolLogPath, () => policy);
    try {
        await registry.create({ id: "worker", workspace: root, sessionPath: join(root, "worker.jsonl") });
        await runTurn(registry, "worker", "open");
        policy = await policyFromHome({ groups: { web: "always" } });
        await runTurn(registry, "worker", "again");
        const [first, second] = await offersLogged(toolLogPath);
        expect(second).toEqual(first);
        expect(second).not.toContain("web_fetch");
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
}, 20_000);

test("@core a worker session reopened after a close is offered the setting in force then", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-tool-loading-worker-restart-"));
    const toolLogPath = join(root, "offers.log");
    let policy = await policyFromHome({ groups: { web: "off" } });
    const registry = workerRegistry(root, toolLogPath, () => policy);
    try {
        await registry.create({ id: "worker", workspace: root, sessionPath: join(root, "worker.jsonl") });
        await runTurn(registry, "worker", "open");
        await registry.closeAgent("worker");
        policy = await policyFromHome({ groups: { web: "always" } });
        await registry.resume({ sessionPath: join(root, "worker.jsonl") });
        await runTurn(registry, "worker", "reopened");
        const offers = await offersLogged(toolLogPath);
        expect(offers[0]).not.toContain("web_fetch");
        expect(offers.at(-1)).toContain("web_fetch");
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
}, 20_000);

test("@core a worker session is not offered a turned-off extension group", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-tool-loading-worker-ext-"));
    const toolLogPath = join(root, "offers.log");
    const policy = await policyFromHome({ groups: { "vera.arc": "off" } });
    const registry = workerRegistry(root, toolLogPath, () => policy);
    try {
        await registry.create({ id: "worker", workspace: root, sessionPath: join(root, "worker.jsonl") });
        await runTurn(registry, "worker", "open");
        const [first] = await offersLogged(toolLogPath);
        expect(first).toContain("read");
        expect(first).not.toContain("arc_probe");
        expect(first).not.toContain("off_probe");
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
}, 20_000);
