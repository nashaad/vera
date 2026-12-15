import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { attachAgent } from "../../src/host/attached-client.ts";
import { socketTest } from "../support/socket-probe.ts";

// A host that accepts connections and reads requests but never answers.
async function silentHost(): Promise<{ readonly socketPath: string; stop(): Promise<void> }> {
    const directory = await mkdtemp(join(tmpdir(), "vera-silent-"));
    const socketPath = join(directory, "host.sock");
    const server: Server = createServer((socket) => socket.on("data", () => undefined));
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    return {
        socketPath,
        async stop() {
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await rm(directory, { recursive: true, force: true });
        },
    };
}

socketTest("an attach the host never answers ends when its signal aborts", async () => {
    const host = await silentHost();
    try {
        const started = Date.now();
        await expect(attachAgent({
            socketPath: host.socketPath,
            agentId: "agent-quay",
            signal: AbortSignal.timeout(100),
        })).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
        await host.stop();
    }
});

socketTest("a session start the host never answers ends when its signal aborts", async () => {
    const host = await silentHost();
    try {
        const started = Date.now();
        await expect(createAgentThroughHost(host.socketPath, "/work/harbor", undefined, "durable", "default", undefined, {
            signal: AbortSignal.timeout(100),
        })).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
        await host.stop();
    }
});
