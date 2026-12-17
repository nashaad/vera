import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { waitForAttentionThroughHost } from "../../src/host/session-wait-client.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startHostServer } from "../../src/host/server.ts";
import { HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT } from "../../src/host/capabilities.ts";
import { socketTest } from "../support/socket-probe.ts";

type EngineInput = Parameters<ResidentAgent["engine"]["send"]>[0];

interface Fixture {
    readonly agent: ResidentAgent;
    readonly socketPath: string;
    hide(): void;
}

async function withAgent(run: (fixture: Fixture) => Promise<void>): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-session-wait-"));
    const agent = new ResidentAgent("agent-wait", "/work/wait");
    let visible: ResidentAgent | undefined = agent;
    const server = await startHostServer({
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        capabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
        findAgent: () => visible,
        readBackgroundCommandCount: () => 0,
    });
    try {
        await run({
            agent,
            socketPath: server.socketPath,
            hide: () => { visible = undefined; },
        });
    } finally {
        agent.close();
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
}

function emit(agent: ResidentAgent, update: unknown): void {
    agent.engine.send(update as EngineInput);
}

function emitWorking(agent: ResidentAgent): void {
    emit(agent, { type: "status", state: "working", seq: agent.sequence + 1 });
}

function emitIdle(agent: ResidentAgent): void {
    emit(agent, { type: "status", state: "idle", seq: agent.sequence + 1 });
    emit(agent, { type: "turn_finished", seq: agent.sequence + 1 });
}

function settled<T>(promise: Promise<T>): { done: () => boolean; promise: Promise<T> } {
    let done = false;
    const tracked = promise.finally(() => { done = true; });
    return { done: () => done, promise: tracked };
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

socketTest("@core wait returns idle at once when the session is already idle", async () => {
    await withAgent(async ({ socketPath }) => {
        const result = await waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 2_000 });
        expect(result).toMatchObject({ outcome: "idle", status: { state: "idle", queuedPrompts: 0 } });
    });
});

socketTest("wait returns waiting at once when an approval is already open", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emit(agent, {
            type: "ui_request",
            requestId: "req-approve",
            seq: agent.sequence + 1,
            request: {
                type: "tool_approval",
                toolCall: { id: "call-1", name: "bash", input: { command: "ls" } },
                reason: "Runs a shell command.",
                warning: "",
            },
        });
        const result = await waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 2_000 });
        expect(result.outcome).toBe("waiting");
        expect(result.status?.pending).toMatchObject({ requestId: "req-approve", kind: "approval" });
    });
});

socketTest("@core wait returns idle when a working turn finishes", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emitWorking(agent);
        const wait = settled(waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 3_000 }));
        await sleep(200);
        expect(wait.done()).toBe(false);
        emitIdle(agent);
        expect(await wait.promise).toMatchObject({ outcome: "idle", status: { state: "idle" } });
    });
});

socketTest("wait does not return idle while a queued prompt drains", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emitWorking(agent);
        emit(agent, {
            type: "prompt_queue",
            queue: { prompts: [{ content: "next", state: "released" }], draining: false },
            seq: agent.sequence + 1,
        });
        const wait = settled(waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 3_000 }));
        await sleep(200);
        // First turn ends and the queued prompt starts in the same breath.
        emit(agent, { type: "prompt_queue", queue: { prompts: [], draining: false }, seq: agent.sequence + 1 });
        emitWorking(agent);
        await sleep(400);
        expect(wait.done()).toBe(false);
        emitIdle(agent);
        expect(await wait.promise).toMatchObject({ outcome: "idle", status: { queuedPrompts: 0 } });
    });
});

socketTest("@core wait returns idle when only held prompts remain", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emit(agent, {
            type: "prompt_queue",
            queue: { prompts: [{ content: "after the interrupt", state: "held" }], draining: false },
            seq: agent.sequence + 1,
        });
        const result = await waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 2_000 });
        expect(result).toMatchObject({ outcome: "idle", status: { queuedPrompts: 1, heldPrompts: 1 } });
    });
});

socketTest("wait does not return idle while a released prompt is about to run", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emit(agent, {
            type: "prompt_queue",
            queue: { prompts: [{ content: "next", state: "released" }], draining: false },
            seq: agent.sequence + 1,
        });
        const wait = settled(waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 3_000 }));
        await sleep(300);
        expect(wait.done()).toBe(false);
        emit(agent, { type: "prompt_queue", queue: { prompts: [], draining: false }, seq: agent.sequence + 1 });
        expect(await wait.promise).toMatchObject({ outcome: "idle", status: { queuedPrompts: 0 } });
    });
});

socketTest("@core wait returns failed when the last turn ended in an error", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emit(agent, {
            type: "history",
            entries: [
                { kind: "user", text: "chart a course" },
                { kind: "error", outcome: "error", detail: "provider refused the request" },
                { kind: "harness", text: "Turn ended.", tone: "soft" },
            ],
            seq: agent.sequence,
        });
        const result = await waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 2_000 });
        expect(result).toMatchObject({ outcome: "failed", status: { state: "idle", failure: "provider refused the request" } });
    });
});

socketTest("wait returns idle after an interrupted turn", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emit(agent, {
            type: "history",
            entries: [{ kind: "user", text: "chart a course" }, { kind: "error", outcome: "aborted" }],
            seq: agent.sequence,
        });
        const result = await waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 2_000 });
        expect(result.outcome).toBe("idle");
        expect(result.status?.failure).toBeUndefined();
    });
});

socketTest("wait returns waiting with a configuration request", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emit(agent, {
            type: "ui_request",
            requestId: "req-config",
            seq: agent.sequence + 1,
            request: {
                type: "configuration_required",
                destination: { kind: "model_assignment", assignment: "subagents" },
                reason: "Choose a subagent model to launch the crew.",
                pendingAction: { id: "launch-1", kind: "subagent_launch", count: 2 },
            },
        });
        const result = await waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 2_000 });
        expect(result.outcome).toBe("waiting");
        expect(result.status?.pending).toEqual({
            requestId: "req-config",
            kind: "configuration",
            summary: "Choose a subagent model to launch the crew.",
        });
    });
});

socketTest("@core wait returns gone when the session is not on the host", async () => {
    await withAgent(async ({ socketPath, hide }) => {
        hide();
        const result = await waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 2_000 });
        expect(result).toEqual({ outcome: "gone" });
    });
});

socketTest("wait returns gone when the session closes while it is watched", async () => {
    await withAgent(async ({ agent, socketPath, hide }) => {
        emitWorking(agent);
        const wait = waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 3_000 });
        await sleep(200);
        hide();
        agent.close();
        expect(await wait).toEqual({ outcome: "gone" });
    });
});

socketTest("wait times out on a working session that never finishes", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emitWorking(agent);
        const result = await waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 300 });
        expect(result).toMatchObject({ outcome: "timeout", status: { state: "working" } });
    });
});

socketTest("wait reconnects to a host republished within the reattach window", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-session-wait-restart-"));
    const agent = new ResidentAgent("agent-wait", "/work/wait");
    const first = await startHostServer({
        socketPath: join(root, "first.sock"),
        lockPath: join(root, "first.json"),
        capabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
        findAgent: () => agent,
        readBackgroundCommandCount: () => 0,
    });
    let current = first.socketPath;
    let second: Awaited<ReturnType<typeof startHostServer>> | undefined;
    try {
        emitWorking(agent);
        const wait = waitForAttentionThroughHost(async () => current, "agent-wait", {
            timeoutMs: 10_000,
            reattachWindowMs: 5_000,
        });
        await sleep(300);
        current = join(root, "missing.sock");
        await first.close();
        await sleep(700);
        emitIdle(agent);
        second = await startHostServer({
            socketPath: join(root, "second.sock"),
            lockPath: join(root, "second.json"),
            capabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
            findAgent: () => agent,
            readBackgroundCommandCount: () => 0,
        });
        current = second.socketPath;
        expect((await wait).outcome).toBe("idle");
    } finally {
        agent.close();
        await second?.close();
        await rm(root, { recursive: true, force: true });
    }
});

socketTest("wait reads a busy stream within a second", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emitWorking(agent);
        const started = Date.now();
        const wait = waitForAttentionThroughHost(async () => socketPath, "agent-wait", { timeoutMs: 6_000 });
        await sleep(300);
        emit(agent, {
            type: "ui_request",
            requestId: "req-approve",
            request: {
                type: "tool_approval",
                toolCall: { id: "call-1", name: "bash", input: { command: "ls" } },
                reason: "Runs a shell command.",
                warning: "",
            },
            seq: agent.sequence + 1,
        });
        const chatter = setInterval(() => emit(agent, { type: "assistant_delta", text: "x", seq: agent.sequence + 1 }), 100);
        try {
            expect((await wait).outcome).toBe("waiting");
        } finally {
            clearInterval(chatter);
        }
        expect(Date.now() - started).toBeLessThan(2_500);
    });
});

socketTest("wait fails once the host stays away past the reattach window", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-session-wait-away-"));
    const agent = new ResidentAgent("agent-wait", "/work/wait");
    const server = await startHostServer({
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        capabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
        findAgent: () => agent,
        readBackgroundCommandCount: () => 0,
    });
    try {
        emitWorking(agent);
        const wait = waitForAttentionThroughHost(async () => server.socketPath, "agent-wait", {
            timeoutMs: 10_000,
            reattachWindowMs: 1_000,
        });
        await sleep(300);
        const closedAt = Date.now();
        await server.close();
        let thrown: unknown;
        try {
            await wait;
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBeInstanceOf(Error);
        expect(Date.now() - closedAt).toBeLessThan(3_000);
    } finally {
        agent.close();
        await rm(root, { recursive: true, force: true });
    }
});

socketTest("@core wait fails at once when no host answers at the start", async () => {
    const deadPath = join(tmpdir(), `vera-session-wait-none-${process.pid}-${Date.now()}.sock`);
    const started = Date.now();
    let thrown: unknown;
    try {
        await waitForAttentionThroughHost(async () => deadPath, "agent-wait", { timeoutMs: 5_000 });
    } catch (error) {
        thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(Date.now() - started).toBeLessThan(2_000);
});

socketTest("wait fails at once when the host lookup fails at the start", async () => {
    let thrown: unknown;
    try {
        await waitForAttentionThroughHost(async () => { throw new Error("No live Vera host"); }, "agent-wait", {
            timeoutMs: 5_000,
        });
    } catch (error) {
        thrown = error;
    }
    expect((thrown as Error).message).toBe("No live Vera host");
});

socketTest("wait rejects when its signal aborts", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emitWorking(agent);
        const controller = new AbortController();
        const wait = waitForAttentionThroughHost(async () => socketPath, "agent-wait", {
            timeoutMs: 5_000,
            signal: controller.signal,
        });
        setTimeout(() => controller.abort(new Error("stop waiting")), 150);
        let rejected = false;
        try {
            await wait;
        } catch {
            rejected = true;
        }
        expect(rejected).toBe(true);
    });
});

socketTest("wait rejects at once when its signal aborts while it attaches", async () => {
    await withAgent(async ({ agent, socketPath }) => {
        emitWorking(agent);
        const controller = new AbortController();
        const started = Date.now();
        let thrown: unknown;
        try {
            await waitForAttentionThroughHost(async () => {
                controller.abort(new Error("stop waiting"));
                return socketPath;
            }, "agent-wait", { timeoutMs: 5_000, signal: controller.signal });
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBeInstanceOf(Error);
        expect(Date.now() - started).toBeLessThan(2_000);
    });
});
