import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startHostServer } from "../../src/host/server.ts";
import { compactThroughHost } from "../../src/host/session-compact-client.ts";
import { socketTest } from "../support/socket-probe.ts";

async function withHost(agent: ResidentAgent, run: (socketPath: string) => Promise<void>): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-session-compact-"));
    const socketPath = join(root, "host.sock");
    const server = await startHostServer({
        socketPath,
        lockPath: join(root, "host.json"),
        findAgent: (id) => (id === agent.id ? agent : undefined),
    });
    try {
        await run(socketPath);
    } finally {
        agent.close();
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
}

socketTest("@core compact sends the command and returns the finished outcome with before and after", async () => {
    const agent = new ResidentAgent("ferry", "/work/ferry");
    await withHost(agent, async (socketPath) => {
        const outcome = compactThroughHost(socketPath, agent.id);
        const command = await agent.engine.receive();
        expect(command).toMatchObject({ type: "compact" });
        agent.engine.send({ type: "compaction", phase: "started", strategy: "summary", trigger: "manual", tokens: 900, capacity: 1000, seq: 1 });
        agent.engine.send({ type: "compaction", phase: "finished", strategy: "summary", outcome: "compacted", before: 900, after: 120, seq: 2 });
        expect(await outcome).toEqual({ outcome: "compacted", before: 900, after: 120 });
    });
});

socketTest("compact throws when no compaction starts within the start wait", async () => {
    const agent = new ResidentAgent("quay", "/work/quay");
    await withHost(agent, async (socketPath) => {
        const outcome = compactThroughHost(socketPath, agent.id, { startWaitMs: 50 });
        expect(await agent.engine.receive()).toMatchObject({ type: "compact" });
        await expect(outcome).rejects.toThrow("the session did not start compacting");
    });
});

socketTest("compact returns a busy outcome as a result rather than an error", async () => {
    const agent = new ResidentAgent("harbor", "/work/harbor");
    await withHost(agent, async (socketPath) => {
        const outcome = compactThroughHost(socketPath, agent.id);
        expect(await agent.engine.receive()).toMatchObject({ type: "compact" });
        agent.engine.send({ type: "compaction", phase: "finished", strategy: "summary", outcome: "busy", reason: "turn running", seq: 1 });
        expect(await outcome).toEqual({ outcome: "busy", reason: "turn running" });
    });
});
