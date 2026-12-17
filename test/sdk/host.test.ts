import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultHostLockPath, defaultHostSocketPath } from "../../src/host/lockfile.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startHostServer } from "../../src/host/server.ts";
import { sendPromptThroughHost } from "../../src/host/session-control-client.ts";
import { readSessionStatusThroughHost } from "../../src/host/session-status-client.ts";
import { HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT } from "../../src/host/capabilities.ts";
import { connectHost } from "../../src/sdk/host.ts";
import { Vera } from "../../src/sdk/agent.ts";
import { socketTest } from "../support/socket-probe.ts";

type EngineInput = Parameters<ResidentAgent["engine"]["send"]>[0];

const AGENT_ID = "agent-sdk";

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
    const previous = process.env.VERA_HOME;
    const home = await mkdtemp(join(tmpdir(), "vera-sdk-host-"));
    process.env.VERA_HOME = home;
    try {
        await run(home);
    } finally {
        if (previous === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previous;
        await rm(home, { recursive: true, force: true });
    }
}

// The server publishes its own lock at the default path under the temporary home.
async function withHost(run: (agent: ResidentAgent) => Promise<void>): Promise<void> {
    await withHome(async (home) => {
        const agent = new ResidentAgent(AGENT_ID, "/work/sdk");
        const server = await startHostServer({
            socketPath: defaultHostSocketPath(home),
            lockPath: defaultHostLockPath(home),
            capabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
            findAgent: (id: string) => (id === AGENT_ID ? agent : undefined),
            readBackgroundCommandCount: () => 0,
        });
        try {
            await run(agent);
        } finally {
            agent.close();
            await server.close();
        }
    });
}

function emit(agent: ResidentAgent, update: unknown): void {
    agent.engine.send(update as EngineInput);
}

function emitIdle(agent: ResidentAgent): void {
    emit(agent, { type: "status", state: "idle", seq: agent.sequence + 1 });
    emit(agent, { type: "turn_finished", seq: agent.sequence + 1 });
}

socketTest("@core connectHost throws when no host is running", async () => {
    await withHome(async () => {
        await expect(connectHost()).rejects.toThrow("No live Vera host. Start one with `vera`.");
    });
});

socketTest("Vera.connect returns a handle that reads a session on the host", async () => {
    await withHost(async () => {
        const host = await Vera.connect();
        expect(await host.status(AGENT_ID)).toEqual({
            state: "idle",
            subagentsRunning: 0,
            backgroundCommands: 0,
            queuedPrompts: 0,
            heldPrompts: 0,
        });
    });
});

socketTest("status of an idle session reports no pending item", async () => {
    await withHost(async () => {
        const host = await connectHost();
        const status = await host.status(AGENT_ID);
        expect(status.state).toBe("idle");
        expect(status.pending).toBeUndefined();
    });
});

socketTest("@core send starts a turn and wait returns idle when it finishes", async () => {
    await withHost(async (agent) => {
        const host = await connectHost();
        // Stands in for the host's prompt admission, as the status client test does.
        const outcome = host.send(AGENT_ID, "hoist the sails");
        const command = await agent.engine.receive();
        if (command.type !== "prompt" || command.requestId === undefined) throw new Error("expected a prompt with a requestId");
        emit(agent, { type: "prompt_admission", requestId: command.requestId, content: command.content, status: "accepted", seq: 1 });
        expect(await outcome).toBe("started");
        expect((await host.status(AGENT_ID)).state).toBe("working");
        let done = false;
        const waiting = host.wait(AGENT_ID, { timeoutMs: 3_000 }).finally(() => { done = true; });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(done).toBe(false);
        emitIdle(agent);
        expect(await waiting).toMatchObject({ outcome: "idle", status: { state: "idle", queuedPrompts: 0 } });
    });
});

socketTest("wait on an unknown agent id returns gone", async () => {
    await withHost(async () => {
        const host = await connectHost();
        expect(await host.wait("no-such-agent", { timeoutMs: 2_000 })).toEqual({ outcome: "gone" });
    });
});

socketTest("wait rejects a timeout that is not above 0 and at most 24 hours", async () => {
    await withHost(async () => {
        const host = await connectHost();
        for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 86_400_001, 3e9]) {
            await expect(host.wait(AGENT_ID, { timeoutMs })).rejects.toBeInstanceOf(TypeError);
        }
    });
});

socketTest("empty ids and text are refused before the host is asked", async () => {
    await withHost(async () => {
        const host = await connectHost();
        await expect(host.status("")).rejects.toBeInstanceOf(TypeError);
        await expect(host.wait("  ", { timeoutMs: 1_000 })).rejects.toBeInstanceOf(TypeError);
        await expect(host.send(AGENT_ID, "")).rejects.toBeInstanceOf(TypeError);
        await expect(host.start({ workspace: "" })).rejects.toBeInstanceOf(TypeError);
    });
});

socketTest("wait fails at once when the host is gone before it starts", async () => {
    await withHome(async (home) => {
        const server = await startHostServer({
            socketPath: defaultHostSocketPath(home),
            lockPath: defaultHostLockPath(home),
            capabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
            findAgent: () => undefined,
            readBackgroundCommandCount: () => 0,
        });
        const host = await connectHost();
        await server.close();
        const started = Date.now();
        await expect(host.wait(AGENT_ID, { timeoutMs: 10_000 })).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(2_000);
    });
});

// start() is not exercised here: the fake engine host does not create agents.
