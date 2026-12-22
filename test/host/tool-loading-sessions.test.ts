import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentRegistry } from "../../src/host/agent-registry.ts";
import type { ModelAdapter, ModelRequest, AssistantMessage } from "../../src/model/types.ts";
import { emptyUsage } from "../../src/model/types.ts";
import type { ConfiguredTurnPolicy } from "../../src/turn-policy.ts";
import { PROBE_TOOLS } from "../support/tool-offer-session.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { policyFromHome } from "../support/tool-loading-policy.ts";

const CHILD_AGENT = {
    name: "reader",
    description: "Reads",
    instructions: "Read.",
    tools: ["read", "bash", "process", "web_fetch", "web_download", "arc_probe", "off_probe", "restricted_probe"],
};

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

/**
 * Adapters are created in order: the parent first, then each child. Each
 * adapter's requests are recorded in the log at its index.
 */
function scriptedRegistry(
    scripts: readonly (readonly AssistantMessage[])[],
    readPolicy: () => ConfiguredTurnPolicy,
    sessionDirectory: string,
): { registry: AgentRegistry; logs: ModelRequest[][] } {
    const logs: ModelRequest[][] = [];
    const registry = new AgentRegistry({
        model: "faux/test",
        provider: "faux",
        approvalMode: "auto",
        extensionTools: [...PROBE_TOOLS],
        registeredAgents: [CHILD_AGENT],
        readConfiguredTurnPolicy: readPolicy,
        sessionPathForId: (id) => join(sessionDirectory, `${id}.jsonl`),
        createAdapter(): ModelAdapter {
            const log: ModelRequest[] = [];
            logs.push(log);
            const adapter = new FauxAdapter(scripts[logs.length - 1] ?? [response("done")]);
            return {
                stream(request) {
                    log.push(request);
                    return adapter.stream(request);
                },
            };
        },
    });
    return { registry, logs };
}

async function runTurn(registry: AgentRegistry, id: string, prompt: string): Promise<void> {
    const attachment = registry.agents.get(id)!.agent.attach();
    await attachment.receive();
    attachment.send({ type: "prompt", content: prompt });
    for (;;) {
        const update = await attachment.receive(AbortSignal.timeout(10_000));
        if (update.type === "agent_failed") throw new Error(update.detail);
        if (update.type === "turn_finished") return;
    }
}

/**
 * The child's request offers `read` and no parent tool. Adapter numbering is
 * not stable across a parent's turns, so the request is found by its tools.
 */
function childRequestOf(logs: readonly (readonly ModelRequest[])[]): ModelRequest | undefined {
    for (const log of logs) {
        for (const request of log) {
            const names = (request.tools ?? []).map((tool) => tool.name);
            if (names.includes("read") && !names.includes("subagent")) return request;
        }
    }
    return undefined;
}

async function waitForChildRequest(logs: readonly (readonly ModelRequest[])[]): Promise<ModelRequest> {
    const deadline = Date.now() + 10_000;
    for (let found = childRequestOf(logs); found === undefined; found = childRequestOf(logs)) {
        if (Date.now() > deadline) throw new Error("The child session sent no request that offers read.");
        await Bun.sleep(10);
    }
    return childRequestOf(logs)!;
}

function namesOf(request: ModelRequest): string[] {
    return (request.tools ?? []).map((tool) => tool.name).sort();
}

const OFF_WEB_AND_ARC = { groups: { web: "off", "vera.arc": "off" } };

test("@core a blocking subagent under off groups is offered no turned-off tool", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-tool-loading-sub-"));
    const policy = await policyFromHome(OFF_WEB_AND_ARC);
    const { registry, logs } = scriptedRegistry([
        [toolCall("spawn", "subagent", { description: "work", agent: "reader" }), response("parent done")],
        [response("child done")],
    ], () => policy, home);
    try {
        const parent = await registry.create({ id: "parent", workspace: home, sessionPath: join(home, "parent.jsonl") });
        await runTurn(registry, parent.id, "delegate");
        expect(namesOf(await waitForChildRequest(logs))).toEqual(["bash", "process", "read"]);
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
}, 10_000);

test("@core a model call to a turned-off built-in is refused in a real turn", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-tool-loading-refuse-"));
    const policy = await policyFromHome({ tools: { bash: "off" } });
    const { registry, logs } = scriptedRegistry([
        [toolCall("call", "bash", { command: "echo ran > should-not-exist.txt" }), response("done")],
    ], () => policy, home);
    try {
        const parent = await registry.create({ id: "parent", workspace: home, sessionPath: join(home, "parent.jsonl") });
        await runTurn(registry, parent.id, "run it");
        const result = logs[0]![1]!.messages.find((message) => message.role === "tool_result");
        expect(result?.role === "tool_result" && result.isError).toBe(true);
        expect(await Bun.file(join(home, "should-not-exist.txt")).exists()).toBe(false);
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
}, 10_000);

/**
 * The parent opens with one setting, the setting changes, then the parent
 * spawns a child. `spawn` is the tool call the parent makes on its second turn.
 */
async function childToolsAfterChange(options: {
    readonly startSetting: unknown;
    readonly changedSetting: unknown;
    readonly spawn: AssistantMessage;
}): Promise<string[]> {
    const home = await mkdtemp(join(tmpdir(), "vera-tool-loading-open-"));
    let policy = await policyFromHome(options.startSetting);
    const { registry, logs } = scriptedRegistry([
        [response("first turn"), options.spawn, response("parent done")],
        [response("child done")],
    ], () => policy, home);
    try {
        const parent = await registry.create({ id: "parent", workspace: home, sessionPath: join(home, "parent.jsonl") });
        await runTurn(registry, parent.id, "open");
        policy = await policyFromHome(options.changedSetting);
        await runTurn(registry, parent.id, "delegate");
        return namesOf(await waitForChildRequest(logs));
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
}

const BLOCKING_SPAWN = toolCall("spawn", "subagent", { description: "work", agent: "reader" });
const BACKGROUND_SPAWN = toolCall("spawn", "async_subagent", { description: "work", agent: "reader" });

test("@core a blocking child of an open session keeps a tool the parent had off at start", async () => {
    const names = await childToolsAfterChange({
        startSetting: { groups: { web: "off" } },
        changedSetting: { groups: { web: "always" } },
        spawn: BLOCKING_SPAWN,
    });
    expect(names).not.toContain("web_fetch");
});

test("@core a blocking child of an open session is off for a tool turned off after start", async () => {
    const names = await childToolsAfterChange({
        startSetting: undefined,
        changedSetting: { groups: { web: "off" } },
        spawn: BLOCKING_SPAWN,
    });
    expect(names).not.toContain("web_fetch");
});

test("@core a background child of an open session keeps a tool the parent had off at start", async () => {
    const names = await childToolsAfterChange({
        startSetting: { groups: { web: "off" } },
        changedSetting: { groups: { web: "always" } },
        spawn: BACKGROUND_SPAWN,
    });
    expect(names).not.toContain("web_fetch");
});

test("@core a background child of an open session is off for a tool turned off after start", async () => {
    const names = await childToolsAfterChange({
        startSetting: undefined,
        changedSetting: { groups: { web: "off" } },
        spawn: BACKGROUND_SPAWN,
    });
    expect(names).not.toContain("web_fetch");
});

test("@core a blocking child of an open session with no off setting is offered web_fetch", async () => {
    const names = await childToolsAfterChange({
        startSetting: undefined,
        changedSetting: undefined,
        spawn: BLOCKING_SPAWN,
    });
    expect(names).toContain("read");
    expect(names).toContain("web_fetch");
});

test("@core a resumed session gets the setting that is in force when it reopens", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-tool-loading-resume-"));
    const sessionPath = join(home, "resumed.jsonl");
    try {
        const offPolicy = await policyFromHome({ groups: { web: "off" } });
        const first = scriptedRegistry([[response("first")]], () => offPolicy, home);
        await first.registry.create({ id: "resumed", workspace: home, sessionPath });
        await runTurn(first.registry, "resumed", "open");
        expect(namesOf(first.logs[0]![0]!)).not.toContain("web_fetch");
        await first.registry.close();

        let current = await policyFromHome({ groups: { web: "always" } });
        const second = scriptedRegistry([[response("second")]], () => current, home);
        await second.registry.resume({ sessionPath });
        await runTurn(second.registry, "resumed", "again");
        const names = namesOf(second.logs[0]![0]!);
        await second.registry.close();
        expect(names).toContain("web_fetch");
    } finally {
        await rm(home, { recursive: true, force: true });
    }
}, 10_000);

test("@core an unattended session is not offered a turned-off group", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-tool-loading-unattended-"));
    const policy = await policyFromHome(OFF_WEB_AND_ARC);
    const { registry, logs } = scriptedRegistry([[response("done")]], () => policy, home);
    try {
        await registry.create({
            id: "unattended",
            workspace: home,
            sessionPath: join(home, "unattended.jsonl"),
            unattended: { answerTimeoutMs: 1_000 },
        });
        await runTurn(registry, "unattended", "work");
        const names = namesOf(logs[0]![0]!);
        expect(names).toContain("read");
        expect(names).not.toContain("web_fetch");
        expect(names).not.toContain("arc_probe");
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
}, 10_000);
