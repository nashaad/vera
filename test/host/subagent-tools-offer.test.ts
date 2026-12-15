import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import type { AgentDefinition } from "../../src/agents/definition.ts";
import type { AgentRegistryOptions } from "../../src/host/agent-registry/support.ts";
import type { ModelAdapter, ModelRequest, AssistantMessage } from "../../src/model/types.ts";
import { emptyUsage } from "../../src/model/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const PARENT_TOOLS = ["list_subagents", "read_subagent", "interrupt_subagent", "answer_subagent"];
const ALL_NEW_TOOLS = [...PARENT_TOOLS, "ask_parent"];

function response(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "faux/test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

function toolCall(id: string, name: string, input: Record<string, unknown>): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "tool_call", id, name, input }],
        source: { provider: "faux", api: "scripted", model: "faux/test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}

interface CapturedAgent {
    readonly requests: ModelRequest[];
}

function registryWithScripts(
    home: string,
    scripts: readonly (readonly AssistantMessage[])[],
    registeredAgents?: readonly AgentDefinition[],
    options?: Pick<AgentRegistryOptions, "readPool" | "readPolicy">,
): {
    registry: AgentRegistry;
    captured: CapturedAgent[];
} {
    const captured: CapturedAgent[] = [];
    const registry = new AgentRegistry({
        model: "faux/test",
        provider: "faux",
        approvalMode: "auto",
        ...(registeredAgents === undefined ? {} : { registeredAgents }),
        ...(options ?? {}),
        sessionPathForId: (id) => join(home, `${id}.jsonl`),
        createAdapter(): ModelAdapter {
            const entry: CapturedAgent = { requests: [] };
            captured.push(entry);
            const adapter = new FauxAdapter(scripts[captured.length - 1] ?? [response("done")]);
            return {
                stream(request) {
                    entry.requests.push(request);
                    return adapter.stream(request);
                },
            };
        },
    });
    return { registry, captured };
}

async function runTurn(registry: AgentRegistry, parentId: string, prompt: string): Promise<void> {
    const entry = registry.agents.get(parentId)!;
    const attachment = entry.agent.attach();
    attachment.send({ type: "prompt", content: prompt });
    for (;;) {
        const update = await attachment.receive(AbortSignal.timeout(10_000));
        if (update.type === "agent_failed") throw new Error(update.detail);
        if (update.type === "turn_finished") return;
    }
}

async function waitForRequest(entry: CapturedAgent | undefined): Promise<void> {
    const deadline = Date.now() + 10_000;
    while ((entry?.requests.length ?? 0) === 0) {
        if (Date.now() > deadline) throw new Error("The subagent session sent no provider request.");
        await Bun.sleep(10);
    }
}

function names(request: ModelRequest): string[] {
    return (request.tools ?? []).map((tool) => tool.name);
}

test("@core an interactive session offers the four parent tools and no approval tool", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-tools-offer-"));
    const { registry, captured } = registryWithScripts(home, [[response("done")]]);
    try {
        const parent = await registry.create({ id: "parent", workspace: home, sessionPath: join(home, "parent.jsonl") });
        await runTurn(registry, parent.id, "hello");
        const sent = names(captured[0]!.requests[0]!);
        for (const name of PARENT_TOOLS) expect(sent).toContain(name);
        expect(sent).not.toContain("ask_parent");
        expect(sent).not.toContain("answer_subagent_approval");
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
});

test("@core a background subagent offers ask_parent and none of the parent tools", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-tools-offer-"));
    const { registry, captured } = registryWithScripts(home, [
        [toolCall("spawn", "async_subagent", { description: "background work" }), response("started")],
        [response("child done")],
    ]);
    try {
        const parent = await registry.create({ id: "parent", workspace: home, sessionPath: join(home, "parent.jsonl") });
        await runTurn(registry, parent.id, "delegate");
        await waitForRequest(captured[1]);
        const sent = names(captured[1]!.requests[0]!);
        expect(sent).toContain("ask_parent");
        for (const name of PARENT_TOOLS) expect(sent).not.toContain(name);
        expect(sent).not.toContain("answer_subagent_approval");
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
}, 10_000);

test("@core a blocking subagent is offered none of the five tools", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-tools-offer-"));
    const { registry, captured } = registryWithScripts(home, [
        [toolCall("spawn", "subagent", { description: "blocking work" }), response("child done"), response("parent done")],
    ]);
    try {
        const parent = await registry.create({ id: "parent", workspace: home, sessionPath: join(home, "parent.jsonl") });
        await runTurn(registry, parent.id, "delegate");
        const sent = names(captured[0]!.requests[1]!);
        for (const name of ALL_NEW_TOOLS) expect(sent).not.toContain(name);
        expect(sent).not.toContain("answer_subagent_approval");
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
});

test("@core an agent definition that cannot start subagents is offered none of the five", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-tools-offer-"));
    const { registry, captured } = registryWithScripts(home, [[response("done")]]);
    try {
        const parent = await registry.create({
            id: "restricted",
            agentName: "chat",
            workspace: home,
            sessionPath: join(home, "restricted.jsonl"),
        });
        await runTurn(registry, parent.id, "hello");
        const sent = names(captured[0]!.requests[0]!);
        for (const name of ALL_NEW_TOOLS) expect(sent).not.toContain(name);
        expect(sent).not.toContain("answer_subagent_approval");
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
});

test("@core an async_subagent started as explorer offers only the tools its definition names", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-tools-offer-"));
    const { registry, captured } = registryWithScripts(home, [
        [toolCall("spawn", "async_subagent", { description: "investigate the map", agent: "explorer" }), response("started")],
        [response("child done")],
    ], undefined, {
        readPool: () => [{ provider: "faux", model: "small", label: "small", available: true, verified: true, levels: [{ id: "low", label: "Low" }] }],
        readPolicy: () => ({ assigned: [{ provider: "faux", model: "small", reasoningEffort: "low" }] }),
    });
    try {
        const parent = await registry.create({ id: "parent", title: "Parent", workspace: home, sessionPath: join(home, "parent.jsonl") });
        await runTurn(registry, parent.id, "delegate");
        await waitForRequest(captured[1]);
        const sent = names(captured[1]!.requests[0]!);
        for (const name of ["read", "grep", "list"]) expect(sent).toContain(name);
        for (const name of [...ALL_NEW_TOOLS, "bash", "answer_subagent_approval", "subagent", "async_subagent"]) {
            expect(sent).not.toContain(name);
        }
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
}, 10_000);

test("@core a custom agent that lists async_subagent and list_subagents gets only those control tools", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-tools-offer-"));
    const delegator: AgentDefinition = {
        name: "delegator",
        description: "Delegates work and checks on it.",
        tools: ["async_subagent", "list_subagents"],
        instructions: "Delegate the work, then list the children you started.",
    };
    const { registry, captured } = registryWithScripts(home, [[response("done")]], [delegator]);
    try {
        const parent = await registry.create({
            id: "delegator-session",
            agentName: "delegator",
            workspace: home,
            sessionPath: join(home, "delegator.jsonl"),
        });
        await runTurn(registry, parent.id, "delegate");
        const sent = names(captured[0]!.requests[0]!);
        expect(sent).toContain("async_subagent");
        expect(sent).toContain("list_subagents");
        for (const name of ["subagent", "read_subagent", "interrupt_subagent", "answer_subagent", "ask_parent", "answer_subagent_approval", "bash"]) {
            expect(sent).not.toContain(name);
        }
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
});
