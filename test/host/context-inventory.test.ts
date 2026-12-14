import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentAttachment } from "../../src/host/resident-agent.ts";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";
import {
    emptyUsage,
    type AssistantMessage,
} from "../../src/model/types.ts";

test("context inventory follows the selected agent's tool and delegation scope", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-context-inventory-"));
    const extensionTool: RegisteredTool = {
        definition: {
            name: "extension_probe",
            description: "Extension-only probe.",
            inputSchema: { type: "object" },
        },
        async execute() {
            return { kind: "output", output: "done", isError: false };
        },
    };
    const restrictedTool: RegisteredTool = {
        definition: {
            name: "restricted_probe",
            description: "Probe offered only to one agent.",
            inputSchema: { type: "object" },
        },
        agents: ["probe"],
        async execute() {
            return { kind: "output", output: "done", isError: false };
        },
    };
    const offTool: RegisteredTool = {
        definition: {
            name: "off_probe",
            description: "Probe that ships off.",
            inputSchema: { type: "object" },
        },
        enabledByDefault: false,
        async execute() {
            return { kind: "output", output: "done", isError: false };
        },
    };
    const registry = new AgentRegistry({
        createAdapter: () => new FauxAdapter([textResponse("done")]),
        model: "faux/test",
        approvalMode: "auto",
        extensionTools: [extensionTool, restrictedTool, offTool],
        registeredAgents: [{
            name: "restricted",
            description: "Read only",
            instructions: "Read only.",
            tools: ["read"],
        }, {
            name: "probe",
            description: "Runs the restricted probe",
            instructions: "Probe.",
            tools: ["restricted_probe"],
        }],
    });

    try {
        const agent = await registry.create({
            id: "inventory-scoped",
            workspace: root,
            sessionPath: join(root, "inventory.jsonl"),
        });
        await runPrompt(agent.attach(), "first");
        const source = agent.contextReportSource;
        if (source?.inventory === undefined) throw new Error("missing inventory source");
        const before = await source.inventory();
        expect(before?.extensionTools?.map((tool) => tool.name)).toEqual(["extension_probe"]);
        expect(before?.customAgents).toBeDefined();
        await registry.selectAgentFor("inventory-scoped", "restricted");
        const after = await source.inventory();
        expect(after?.extensionTools).toEqual([]);
        expect(after?.customAgents).toBeUndefined();
        await registry.selectAgentFor("inventory-scoped", "probe");
        const probe = await source.inventory();
        expect(probe?.extensionTools?.map((tool) => tool.name)).toEqual(["restricted_probe"]);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

function textResponse(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

async function runPrompt(attachment: AgentAttachment, content: string): Promise<void> {
    expect((await attachment.receive()).type).toBe("history");
    attachment.send({ type: "prompt", content });
    while ((await attachment.receive()).type !== "turn_finished") {
        // Consume the ordered update stream until the turn boundary.
    }
}
