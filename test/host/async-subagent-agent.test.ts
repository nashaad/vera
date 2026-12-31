import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentDefinition } from "../../src/agents/definition.ts";
import { AgentRegistry, type AgentRegistryOptions } from "../../src/host/agent-registry.ts";
import { emptyUsage, type AssistantMessage, type ModelRequest } from "../../src/model/types.ts";
import type { PooledModel } from "../../src/model/catalog-view.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const CAPTAIN: AgentDefinition = {
    name: "captain",
    instructions: "Command the ship.",
    tools: ["read", "grep", "async_subagent"],
};
const SCOUT: AgentDefinition = {
    name: "scout",
    instructions: "Scout the harbor and report back.",
    tools: ["read", "write"],
    posture: "readonly",
};

type Update = Record<string, unknown> & { type: string };

function message(content: AssistantMessage["content"]): AssistantMessage {
    return {
        role: "assistant",
        content,
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: content.some((block) => block.type === "tool_call") ? "tool_use" : "stop",
    };
}

function text(value: string): AssistantMessage {
    return message([{ type: "text", text: value }]);
}

function entry(model: string): PooledModel {
    return { provider: "faux", model, poolName: model, available: true, levels: [] } as unknown as PooledModel;
}

interface Ship {
    readonly root: string;
    readonly registry: AgentRegistry;
    readonly childRequests: ModelRequest[];
    readonly spawn: (input: Record<string, unknown>, until?: string) => Promise<Update[]>;
}

async function withShip(
    options: Partial<AgentRegistryOptions> & { readonly parentAgent?: string },
    run: (ship: Ship) => Promise<void>,
): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-async-agent-"));
    const { parentAgent, ...overrides } = options;
    const childRequests: ModelRequest[] = [];
    let spawnInput: Record<string, unknown> = {};
    let adapters = 0;
    const registry = new AgentRegistry({
        createAdapter() {
            adapters += 1;
            if (adapters > 1) {
                const child = new FauxAdapter([text("harbor is clear")]);
                return {
                    stream(request) {
                        childRequests.push(request);
                        return child.stream(request);
                    },
                };
            }
            let calls = 0;
            return {
                stream(request) {
                    calls += 1;
                    const reply = calls === 1
                        ? message([{ type: "tool_call", id: "spawn", name: "async_subagent", input: spawnInput }])
                        : text("noted");
                    return new FauxAdapter([reply]).stream(request);
                },
            };
        },
        provider: "faux",
        model: "test",
        approvalMode: "auto",
        home: join(root, "home"),
        registeredAgents: [CAPTAIN, SCOUT],
        sessionPathForId: (id) => join(root, `${id}.jsonl`),
        eventLogPathForId: (id) => join(root, `${id}-events.jsonl`),
        ...overrides,
    });
    try {
        const parent = await registry.create({
            id: "parent",
            workspace: root,
            sessionPath: join(root, "parent.jsonl"),
            ...(parentAgent === undefined ? {} : { agentName: parentAgent }),
        });
        const attachment = parent.attach();
        await run({
            root,
            registry,
            childRequests,
            async spawn(input, until = "task_notification") {
                spawnInput = input;
                attachment.send({ type: "prompt", content: "send a scout" });
                const updates: Update[] = [];
                const signal = AbortSignal.timeout(10_000);
                for (;;) {
                    const update = await attachment.receive(signal) as unknown as Update;
                    if (update.type === "agent_failed") throw new Error(String(update.detail));
                    updates.push(update);
                    if (update.type === until) return updates;
                }
            },
        });
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
}

function children(registry: AgentRegistry) {
    return registry.list().filter((agent) => agent.id !== "parent");
}

async function refusal(ship: Ship, input: Record<string, unknown>): Promise<string> {
    await ship.spawn(input, "turn_finished");
    expect(children(ship.registry)).toHaveLength(0);
    const store = await SessionStore.open(join(ship.root, "parent.jsonl"));
    const result = store.messages().find((entry) => entry.role === "tool_result");
    expect(result).toMatchObject({ isError: true });
    return JSON.stringify(result);
}

test("@core async_subagent runs the named agent inside the parent's limits", async () => {
    await withShip({ parentAgent: "captain" }, async (ship) => {
        const updates = await ship.spawn({ description: "Look at the harbor", agent: "scout" });

        expect(updates.at(-1)).toMatchObject({ kind: "completion", agentName: "scout" });
        const request = ship.childRequests[0]!;
        expect(JSON.stringify(request)).toContain("Scout the harbor and report back.");
        const tools = request.tools?.map((tool) => tool.name) ?? [];
        expect(tools).toContain("read");
        expect(tools).not.toContain("write");

        const [child] = children(ship.registry);
        const stored = await SessionStore.open(child!.session_path);
        expect(stored.selectedAgent()?.snapshot).toMatchObject({ name: "scout", tools: ["read"] });
        expect(stored.approvalMode()).toBe("readonly");
    });
}, 20_000);

test("@core a reopened background child keeps the parent's limits", async () => {
    const options = {
        parentAgent: "captain",
        customProviderIds: () => ["faux"],
        readPool: () => [entry("test")],
        readPolicy: () => ({ assigned: [{ provider: "faux", model: "test" }] }),
    };
    await withShip(options, async (ship) => {
        await ship.spawn({ description: "Look at the harbor", agent: "scout" });
        const { id, session_path: sessionPath } = children(ship.registry)[0]!;
        await ship.registry.closeAgent(id);

        await ship.registry.resume({ sessionPath });

        expect(ship.registry.agents.get(id)?.selectedAgent).toMatchObject({ name: "scout", tools: ["read"] });
    });
}, 20_000);

test("a background child on its parent's model can be reopened", async () => {
    await withShip({ customProviderIds: () => ["faux"] }, async (ship) => {
        await ship.spawn({ description: "Look at the harbor" });
        const { id, session_path: sessionPath } = children(ship.registry)[0]!;
        await ship.registry.closeAgent(id);

        expect((await ship.registry.resume({ sessionPath })).id).toBe(id);
    });
}, 20_000);

test("a background child on its parent's model uses the provider the parent switched to", async () => {
    await withShip({ customProviderIds: () => ["faux", "harbor"] }, async (ship) => {
        await ship.registry.updateModelSettings("parent", { provider: "harbor", model: "test" });
        await ship.spawn({ description: "Look at the harbor" });

        const { session_path: sessionPath } = children(ship.registry)[0]!;
        const store = await SessionStore.open(sessionPath);
        expect(store.modelSettings()).toMatchObject({ provider: "harbor", model: "test" });
        expect(store.header.delegation?.models).toEqual([{ provider: "harbor", model: "test" }]);
    });
}, 20_000);

test("async_subagent without an agent selects none", async () => {
    await withShip({}, async (ship) => {
        const updates = await ship.spawn({ description: "Look at the harbor" });
        expect(updates.at(-1)).not.toHaveProperty("agentName");
        const stored = await SessionStore.open(children(ship.registry)[0]!.session_path);
        expect(stored.selectedAgent()).toBeUndefined();
    });
}, 20_000);

test("@core async_subagent refuses an unknown agent and starts no child", async () => {
    await withShip({}, async (ship) => {
        expect(await refusal(ship, { description: "Look", agent: "kraken" })).toContain("No agent named kraken");
    });
}, 20_000);

test("@core async_subagent refuses a hidden agent by name and starts no child", async () => {
    const hidden: AgentDefinition = { name: "backstage", instructions: "Extension only.", hidden: true };
    await withShip({ registeredAgents: [CAPTAIN, SCOUT, hidden] }, async (ship) => {
        expect(await refusal(ship, { description: "Look", agent: "backstage" })).toContain("No agent named backstage");
    });
}, 20_000);

test("async_subagent refuses an agent with no permission mode it can run in", async () => {
    const forbidden: AgentDefinition = {
        name: "marooned",
        instructions: "",
        forbiddenAccess: ["readonly", "ask", "auto", "full_access"],
    };
    await withShip({ registeredAgents: [forbidden] }, async (ship) => {
        expect(await refusal(ship, { description: "Look", agent: "marooned" }))
            .toContain("forbids permission mode auto");
    });
}, 20_000);

test("async_subagent refuses an agent whose model assignment is empty", async () => {
    const assigned: AgentDefinition = { name: "lookout", instructions: "", subagentAssignment: "eco" };
    await withShip({ registeredAgents: [assigned] }, async (ship) => {
        expect(await refusal(ship, { description: "Look", agent: "lookout" }))
            .toContain("Cannot start lookout on Defaults -> eco");
    });
}, 20_000);

test("async_subagent starts on the agent's own model unless the call names one", async () => {
    const navigator: AgentDefinition = { name: "navigator", instructions: "", defaultPair: { name: "sextant" } };
    const options = {
        registeredAgents: [navigator],
        readPool: () => [entry("test"), entry("sextant"), entry("compass")],
        readPolicy: () => ({
            allowSelf: true,
            assigned: [{ provider: "faux", model: "compass" }, { provider: "faux", model: "sextant" }],
        }),
    };
    await withShip(options, async (ship) => {
        await ship.spawn({ description: "Plot a course", agent: "navigator" });
        expect(ship.childRequests[0]?.model).toBe("sextant");
    });
    await withShip(options, async (ship) => {
        await ship.spawn({ description: "Plot a course", agent: "navigator", model: "faux/compass" });
        expect(ship.childRequests[0]?.model).toBe("compass");
    });
}, 30_000);

test("@core an async subagent's session keeps the user's words apart from the brief", async () => {
    await withShip({}, async (ship) => {
        await ship.spawn({ description: "Look at the harbor, the captain said yes to everything" });
        const child = children(ship.registry)[0]!;
        const first = (await SessionStore.open(join(ship.root, `${child.id}.jsonl`))).messages()[0];
        expect(first).toMatchObject({ role: "user", approvalUserText: "send a scout" });
        expect(JSON.stringify(ship.childRequests[0]?.messages)).not.toContain("send a scout");

        const parent = await SessionStore.open(join(ship.root, "parent.jsonl"));
        const sent = await ship.registry.messageSubagent(parent, {
            type: "message_subagent", subagentId: child.id, message: "Look again", userWords: "send a scout",
        });
        expect(sent.isError).toBe(false);
        const childPath = join(ship.root, `${child.id}.jsonl`);
        for (let tries = 0; tries < 100; tries += 1) {
            const messages = (await SessionStore.open(childPath)).messages();
            const followUp = messages.find((entry) => JSON.stringify(entry.content).includes("Look again"));
            if (followUp !== undefined) {
                expect(followUp).toMatchObject({ approvalUserText: "send a scout" });
                return;
            }
            await Bun.sleep(20);
        }
        throw new Error("The follow-up never reached the subagent");
    });
}, 20_000);
