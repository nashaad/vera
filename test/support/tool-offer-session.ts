import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentRegistry } from "../../src/host/agent-registry.ts";
import type { ResidentAgent } from "../../src/host/resident-agent.ts";
import { emptyUsage, type ModelRequest, type ModelTool } from "../../src/model/types.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";
import { FauxAdapter } from "./faux-adapter.ts";

export function probeTool(name: string, extra: Partial<RegisteredTool> = {}): RegisteredTool {
    return {
        definition: { name, description: `Probe ${name}.`, inputSchema: { type: "object" } },
        async execute() {
            return { kind: "output", output: "done", isError: false };
        },
        ...extra,
    };
}

export const PROBE_TOOLS: readonly RegisteredTool[] = [
    probeTool("arc_probe", { extensionId: "vera.arc" }),
    probeTool("off_probe", { enabledByDefault: false, extensionId: "vera.arc" }),
    probeTool("restricted_probe", { agents: ["probe"], extensionId: "vera.arc" }),
    probeTool("mcp_linear_search", { permissionOperation: "mcp.linear", extensionId: "vera.mcp" }),
    probeTool("mcp_resource", { permissionOperation: "mcp.resource", extensionId: "vera.mcp" }),
];

export interface ToolOfferSession {
    readonly registry: AgentRegistry;
    readonly agent: ResidentAgent;
    /** The tools of the model request made under the named agent, or under none. */
    offered(agentName?: string): Promise<readonly ModelTool[]>;
    close(): Promise<void>;
}

export async function toolOfferSession(
    options: Partial<ConstructorParameters<typeof AgentRegistry>[0]> = {},
): Promise<ToolOfferSession> {
    const root = await mkdtemp(join(tmpdir(), "vera-tool-offer-"));
    const requests: ModelRequest[] = [];
    const registry = new AgentRegistry({
        createAdapter: () => {
            const faux = new FauxAdapter(Array.from({ length: 8 }, () => ({
                role: "assistant" as const,
                content: [{ type: "text" as const, text: "done" }],
                source: { provider: "faux", api: "scripted", model: "test" },
                usage: emptyUsage(),
                stopReason: "stop" as const,
            })));
            return {
                stream(request: ModelRequest) {
                    requests.push(request);
                    return faux.stream(request);
                },
            };
        },
        model: "faux/test",
        approvalMode: "auto",
        extensionTools: [...PROBE_TOOLS],
        permissionRules: [{ name: "no-grep", when: { tool: "grep" }, then: "deny" }],
        registeredAgents: [
            { name: "reader", description: "Reads", instructions: "Read.", tools: ["read", "bash"] },
            { name: "probe", description: "Probes", instructions: "Probe.", tools: ["restricted_probe"] },
        ],
        ...options,
    });
    const agent = await registry.create({
        id: "tool-offer",
        workspace: root,
        sessionPath: join(root, "session.jsonl"),
    });
    const attachment = agent.attach();
    await attachment.receive();

    return {
        registry,
        agent,
        async offered(agentName) {
            if (agentName !== undefined) await registry.selectAgentFor("tool-offer", agentName);
            const before = requests.length;
            attachment.send({ type: "prompt", content: "go" });
            for (let update = await attachment.receive(); update.type !== "turn_finished"; update = await attachment.receive()) {
                // Wait for the turn boundary.
            }
            return requests.slice(before).find((request) => request.tools !== undefined)!.tools!;
        },
        async close() {
            await registry.close();
            await rm(root, { recursive: true, force: true });
        },
    };
}
