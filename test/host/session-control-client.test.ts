import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startHostServer, type StartHostServerOptions } from "../../src/host/server.ts";
import {
    interruptThroughHost,
    sendPromptThroughHost,
    setSessionModelThroughHost,
    startSessionThroughHost,
} from "../../src/host/session-control-client.ts";
import { socketTest } from "../support/socket-probe.ts";

async function withHost(
    agents: readonly ResidentAgent[],
    run: (socketPath: string, root: string) => Promise<void>,
    extra: Pick<StartHostServerOptions, "createAgent" | "listAgents"> = {},
): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-session-control-"));
    const socketPath = join(root, "host.sock");
    const server = await startHostServer({
        socketPath,
        lockPath: join(root, "host.json"),
        findAgent: (id) => agents.find((agent) => agent.id === id),
        ...extra,
    });
    try {
        await run(socketPath, root);
    } finally {
        for (const agent of agents) agent.close();
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
}

async function acceptNextPrompt(agent: ResidentAgent, seq: number): Promise<string> {
    const command = await agent.engine.receive();
    if (command.type !== "prompt" || command.requestId === undefined) throw new Error("expected a prompt with a requestId");
    agent.engine.send({
        type: "prompt_admission",
        requestId: command.requestId,
        content: command.content,
        status: "accepted",
        seq,
    });
    return command.content;
}

socketTest("@core send to an idle agent delivers the prompt and reports started", async () => {
    const agent = new ResidentAgent("idle", "/work/idle");
    await withHost([agent], async (socketPath) => {
        const outcome = sendPromptThroughHost(socketPath, agent.id, "deck the halls");
        expect(await acceptNextPrompt(agent, 1)).toBe("deck the halls");
        expect(await outcome).toBe("started");
    });
});

socketTest("send while the agent is working reports queued", async () => {
    const agent = new ResidentAgent("busy", "/work/busy");
    agent.engine.send({ type: "status", state: "working", seq: 1 });
    await withHost([agent], async (socketPath) => {
        const outcome = sendPromptThroughHost(socketPath, agent.id, "after this");
        await acceptNextPrompt(agent, 2);
        expect(await outcome).toBe("queued");
    });
});

socketTest("@core send fails with the host's reason when the host refuses the prompt", async () => {
    const agent = new ResidentAgent("refused", "/work/refused", { clientPromptRefusal: "No model selected" });
    await withHost([agent], async (socketPath) => {
        await expect(sendPromptThroughHost(socketPath, agent.id, "set sail")).rejects.toThrow("No model selected");
    });
});

socketTest("@core send fails with the engine's reason when the engine rejects the prompt", async () => {
    const agent = new ResidentAgent("halted", "/work/halted");
    await withHost([agent], async (socketPath) => {
        const outcome = sendPromptThroughHost(socketPath, agent.id, "set sail");
        const command = await agent.engine.receive();
        if (command.type !== "prompt" || command.requestId === undefined) throw new Error("expected a prompt with a requestId");
        agent.engine.send({
            type: "prompt_admission",
            requestId: command.requestId,
            content: command.content,
            status: "rejected",
            reason: "The session stopped",
            seq: 1,
        });
        await expect(outcome).rejects.toThrow("The session stopped");
    });
});

socketTest("send refuses empty text before attaching", async () => {
    const agent = new ResidentAgent("empty", "/work/empty");
    await withHost([agent], async (socketPath) => {
        await expect(sendPromptThroughHost(socketPath, agent.id, "   ")).rejects.toThrow("Prompt text is empty");
    });
});

socketTest("interrupt keep aborts and leaves the queue alone", async () => {
    const agent = new ResidentAgent("keep", "/work/keep");
    agent.engine.send({
        type: "prompt_queue",
        queue: { draining: false, prompts: [{ content: "held", state: "held" }] },
        seq: 1,
    });
    await withHost([agent], async (socketPath) => {
        await interruptThroughHost(socketPath, agent.id, "keep");
        expect((await agent.engine.receive()).type).toBe("abort");
        // Detaching is the only command after abort: no release or withdraw was sent.
        expect((await agent.engine.receive()).type).toBe("timeline_owner_detached");
    });
});

socketTest("interrupt send releases every queued prompt after aborting", async () => {
    const agent = new ResidentAgent("release", "/work/release");
    await withHost([agent], async (socketPath) => {
        await interruptThroughHost(socketPath, agent.id, "send");
        expect(await agent.engine.receive()).toEqual({ type: "abort" });
        expect(await agent.engine.receive()).toEqual({ type: "release_queued_prompts", mode: "all" });
    });
});

socketTest("interrupt send returns once the host shows the queue released", async () => {
    const agent = new ResidentAgent("release-held", "/work/release");
    agent.engine.send({
        type: "prompt_queue",
        queue: { draining: false, prompts: [{ content: "hoist the sails", state: "held" }] },
        seq: 1,
    });
    await withHost([agent], async (socketPath) => {
        let done = false;
        const interrupt = interruptThroughHost(socketPath, agent.id, "send").finally(() => { done = true; });
        expect(await agent.engine.receive()).toEqual({ type: "abort" });
        expect(await agent.engine.receive()).toEqual({ type: "release_queued_prompts", mode: "all" });
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(done).toBe(false);
        agent.engine.send({
            type: "prompt_queue",
            queue: { draining: true, prompts: [{ content: "hoist the sails", state: "released" }] },
            seq: 2,
        });
        await interrupt;
    });
});

socketTest("interrupt clear withdraws one held prompt per queued entry", async () => {
    const agent = new ResidentAgent("clear", "/work/clear");
    agent.engine.send({
        type: "prompt_queue",
        queue: {
            draining: false,
            prompts: [
                { content: "one", state: "held" },
                { content: "two", state: "held" },
            ],
        },
        seq: 1,
    });
    await withHost([agent], async (socketPath) => {
        await interruptThroughHost(socketPath, agent.id, "clear");
        expect((await agent.engine.receive()).type).toBe("abort");
        const first = await agent.engine.receive();
        const second = await agent.engine.receive();
        expect(first).toMatchObject({ type: "withdraw_queued_prompt" });
        expect(second).toMatchObject({ type: "withdraw_queued_prompt" });
    });
});

socketTest("@core model change sends a session patch with provider, model and effort", async () => {
    const agent = new ResidentAgent("model", "/work/model");
    await withHost([agent], async (socketPath) => {
        const change = setSessionModelThroughHost(socketPath, agent.id, { model: "faux/chosen", effort: "high" });
        const command = await agent.engine.receive();
        expect(command).toMatchObject({
            type: "update_session_model_settings",
            patch: { provider: "faux", model: "chosen", reasoningEffort: "high" },
        });
        agent.engine.send({
            type: "model_settings",
            requestId: (command as { requestId: string }).requestId,
            settings: { provider: "faux", model: "chosen", reasoningEffort: "high" },
            pending: false,
            updatedSession: true,
            seq: 1,
        });
        await change;
    });
});

socketTest("model change throws when the host rejects it", async () => {
    const agent = new ResidentAgent("reject", "/work/reject");
    await withHost([agent], async (socketPath) => {
        const change = setSessionModelThroughHost(socketPath, agent.id, { effort: "high" });
        const command = await agent.engine.receive();
        agent.engine.send({
            type: "model_settings_rejected",
            requestId: (command as { requestId: string }).requestId,
            reason: "unavailable",
            seq: 1,
        });
        await expect(change).rejects.toThrow("unavailable");
    });
});

socketTest("@core start refuses a name a live session already has, before starting anything", async () => {
    let created = false;
    const holder = { id: "agent-lookout", title: "lookout", live: true, workspace: "/work", session_path: "/s", kind: "interactive", status: "idle" } as RegisteredAgentSummary;
    await withHost([], async (socketPath) => {
        await expect(startSessionThroughHost(socketPath, { workspace: "/work", name: " lookout " }))
            .rejects.toThrow("The live session agent-lookout already has the name lookout. Pick another name.");
    }, {
        listAgents: () => [holder],
        createAgent: async () => {
            created = true;
            throw new Error("should not start");
        },
    });
    expect(created).toBe(false);
});

socketTest("@core start refuses a long name whose listed start a live session already has", async () => {
    const long = `${"tide ".repeat(16)}and the rest`;
    const holder = { id: "agent-tide", title: long.slice(0, 80), live: true, workspace: "/work", session_path: "/s", kind: "interactive", status: "idle" } as RegisteredAgentSummary;
    await withHost([], async (socketPath) => {
        await expect(startSessionThroughHost(socketPath, { workspace: "/work", name: long }))
            .rejects.toThrow("The live session agent-tide already has the name");
    }, { listAgents: () => [holder] });
});

socketTest("model change requires a model or an effort", async () => {
    await expect(setSessionModelThroughHost("/unused.sock", "x", {})).rejects.toThrow("needs a model or an effort");
});

socketTest("start with a name sends the name and returns the agent id", async () => {
    const agent = new ResidentAgent("named", "/work/named");
    let created: unknown;
    await withHost([agent], async (socketPath) => {
        const started = startSessionThroughHost(socketPath, {
            workspace: "/work/named",
            model: "faux/chosen",
            name: "release notes",
        });
        const command = await agent.engine.receive();
        expect(command).toMatchObject({
            type: "owned_session_name_command",
            command: { type: "update_session_name", name: "release notes" },
        });
        const { ownerId, command: nameCommand } = command as { ownerId: string; command: { requestId: string } };
        agent.sendSessionNameReply(ownerId, { type: "session_name", requestId: nameCommand.requestId, name: "release notes" });
        expect(await started).toBe("named");
    }, {
        createAgent: async (options) => {
            created = options;
            return agent;
        },
    });
    expect(created).toMatchObject({ workspace: "/work/named" });
});
