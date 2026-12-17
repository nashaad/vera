import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentAttachError } from "../../src/host/attached-client.ts";
import { isSessionLiveThroughHost } from "../../src/host/session-live-client.ts";
import { readSessionStatusThroughHost } from "../../src/host/session-status-client.ts";
import { waitForAttentionThroughHost } from "../../src/host/session-wait-client.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startHostServer } from "../../src/host/server.ts";
import type { WorkRowFacts } from "../../src/host/protocol.ts";
import { HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT } from "../../src/host/capabilities.ts";
import { socketTest } from "../support/socket-probe.ts";

const AGENT_ID = "agent-live";

interface HostOptions {
    readonly readWorkRows?: (ids: readonly string[]) => Promise<Readonly<Record<string, WorkRowFacts>>>;
}

// The agent is always found, as a host restoring a closed durable session would find it.
async function withHost(options: HostOptions, run: (socketPath: string) => Promise<void>): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-session-live-"));
    const agent = new ResidentAgent(AGENT_ID, "/work/live");
    const server = await startHostServer({
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        capabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
        findAgent: (id) => (id === AGENT_ID ? agent : undefined),
        readBackgroundCommandCount: () => 0,
        ...(options.readWorkRows === undefined ? {} : { readWorkRows: options.readWorkRows }),
    });
    try {
        await run(server.socketPath);
    } finally {
        agent.close();
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
}

const closedRows = async (): Promise<Record<string, WorkRowFacts>> => ({ [AGENT_ID]: { live: false } });
const liveRows = async (): Promise<Record<string, WorkRowFacts>> => ({ [AGENT_ID]: { live: true } });

socketTest("status refuses a closed session instead of restoring it", async () => {
    await withHost({ readWorkRows: closedRows }, async (socketPath) => {
        const error = await readSessionStatusThroughHost(socketPath, AGENT_ID).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AgentAttachError);
        expect((error as AgentAttachError).reason).toBe("not_found");
    });
});

socketTest("wait reports gone for a closed session", async () => {
    await withHost({ readWorkRows: closedRows }, async (socketPath) => {
        const result = await waitForAttentionThroughHost(async () => socketPath, AGENT_ID, { timeoutMs: 2_000 });
        expect(result).toEqual({ outcome: "gone" });
    });
});

socketTest("status reads a live session", async () => {
    await withHost({ readWorkRows: liveRows }, async (socketPath) => {
        const status = await readSessionStatusThroughHost(socketPath, AGENT_ID);
        expect(status.state).toBe("idle");
    });
});

socketTest("status reads a session on a host without the work rows handler", async () => {
    await withHost({}, async (socketPath) => {
        const status = await readSessionStatusThroughHost(socketPath, AGENT_ID);
        expect(status.state).toBe("idle");
    });
});

socketTest("liveness check answers false, true and undefined from the reply", async () => {
    await withHost({ readWorkRows: closedRows }, async (socketPath) => {
        expect(await isSessionLiveThroughHost(socketPath, AGENT_ID)).toBe(false);
    });
    await withHost({ readWorkRows: liveRows }, async (socketPath) => {
        expect(await isSessionLiveThroughHost(socketPath, AGENT_ID)).toBe(true);
    });
    await withHost({}, async (socketPath) => {
        expect(await isSessionLiveThroughHost(socketPath, AGENT_ID)).toBeUndefined();
    });
});

socketTest("liveness check throws when the host fails the request", async () => {
    await withHost({
        readWorkRows: async () => { throw new Error("recovering"); },
    }, async (socketPath) => {
        const error = await isSessionLiveThroughHost(socketPath, AGENT_ID).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(Error);
    });
});
