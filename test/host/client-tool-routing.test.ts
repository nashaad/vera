import { SessionPipe } from "../../clients/desktop/src/session-pipe.ts";
import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { attachAgent, type AttachedAgentClient } from "../../src/host/attached-client.ts";
import { HOST_CAPABILITY_CLIENT_TOOLS, HOST_CAPABILITY_SESSION_SHOW_WINDOW } from "../../src/host/capabilities.ts";
import { startHostServer } from "../../src/host/server.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("@core client tools follow the submitting attachment through discovery and execution", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-client-tools-"));
    const seen: string[][] = [];
    const opened: string[] = [];
    let release!: () => void;
    let started!: () => void;
    const pending = new Promise<void>((resolve) => { started = resolve; });
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const clients: AttachedAgentClient[] = [];
    const reply = (id?: string): AssistantMessage => ({
        role: "assistant", source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(),
        content: id ? [{ type: "tool_call", id, name: "display_tab", input: {} }] : [{ type: "text", text: "Done" }],
        stopReason: id ? "tool_use" : "stop",
    });
    const scripted = new FauxAdapter([reply("a"), reply(), reply("b"), reply(), reply("c"), reply(), reply(), reply("d"), reply()]);
    const registry = new AgentRegistry({
        provider: "faux", model: "test", approvalMode: "auto",
        permissionRules: [{ name: "allow-display", when: { tool: "display_tab" }, then: "allow" }],
        createAdapter: () => ({ stream(request) {
            seen.push((request.tools ?? []).map((tool) => tool.name));
            return scripted.stream(request);
        } }),
    });
    const agent = await registry.create({ title: "Crow", workspace: root, sessionPath: join(root, "agent.jsonl") });
    const socketPath = join(root, "host.sock");
    const server = await startHostServer({ socketPath, lockPath: join(root, "host.json"), findAgent: () => agent, capabilities: [HOST_CAPABILITY_CLIENT_TOOLS, HOST_CAPABILITY_SESSION_SHOW_WINDOW] });
    const ready = Promise.withResolvers<void>();
    const desktop = new SessionPipe((event) => {
        if (event.type === "session_frame" && JSON.parse(event.text).type === "attached") ready.resolve();
        if (event.type === "session_closed") ready.reject(new Error(event.reason));
    }, "main", () => true);
    try {
        desktop.connect(socketPath);
        desktop.watch(agent.id);
        await ready.promise;
        for (const label of ["A", "B"]) {
            clients.push(await attachAgent({
                socketPath, agentId: agent.id,
                requestedCapabilities: [HOST_CAPABILITY_CLIENT_TOOLS],
                clientTools: [{
                    definition: { name: "display_tab", description: "Display a tab", inputSchema: { type: "object", properties: {} } },
                    async run() {
                        opened.push(label);
                        if (opened.length === 3) { started(); await hold; }
                        return { output: label, isError: false };
                    },
                }],
            }));
        }
        const observer = agent.attach();
        const results: { output?: string; isError: boolean }[] = [];
        const finish = async () => {
            for (;;) {
                const event = await observer.receive(AbortSignal.timeout(5000));
                if (event.type === "tool_finished") results.push({ output: event.output, isError: event.isError === true });
                if (event.type === "turn_finished") return;
            }
        };
        for (const client of clients) {
            await client.send({ type: "prompt", content: "Display the tab" });
            await finish();
        }
        desktop.send(JSON.stringify({ type: "prompt", content: "Display the tab" }) + "\n");
        await finish();
        agent.sendPrompt("Continue");
        await finish();
        expect(seen.map((tools) => tools.includes("display_tab"))).toEqual([true, true, true, true, false, false, false]);
        expect(seen.every((tools) => tools.includes("read"))).toBe(true);
        expect(opened).toEqual(["A", "B"]);
        await clients[0]!.send({ type: "prompt", content: "Display the tab again" });
        await pending;
        clients[0]!.close();
        await finish();
        expect(opened).toEqual(["A", "B", "A"]);
        expect(results.map((result) => result.isError)).toEqual([false, false, true, true]);
        expect(results.at(-1)?.output).toContain("unavailable");
        observer.detach();
    } finally {
        release();
        desktop.close();
        for (const client of clients) client.close();
        await server.close();
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});
