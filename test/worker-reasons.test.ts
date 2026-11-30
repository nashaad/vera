import { expect, test } from "bun:test";
import { runCli } from "../clients/cli/main.ts";
import { HostProtocolClient } from "../clients/ui/src/protocol/client.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHostServer } from "../src/host/server.ts";
import { windowsPipeName } from "../src/host/windows-pipe.ts";
import { listAgentPageThroughHost } from "../src/host/agent-list-client.ts";

test("@core host sends additive reasons through the host listing client", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-list-reasons-"));
    const socketPath = process.platform === "win32" ? windowsPipeName(directory, "host") : join(directory, "host.sock");
    const server = await startHostServer({
        socketPath, lockPath: join(directory, "host.json"),
        listAgentsWithAvailability: async () => ({ agents: [], unavailableWorkers: ["w0", "w1"] }),
        readWorkerHealth: () => [
            { id: "w0", reason: "recovery_cleanup_pending" },
            { id: "w2", reason: "recovery_observations_pending" },
        ],
    });
    try {
        const page = await listAgentPageThroughHost(socketPath);
        expect(page.unavailableWorkers).toEqual(["w0", "w1"]);
        expect(page.unavailableWorkerReasons).toEqual([{ id: "w0", reason: "recovery_cleanup_pending" }]);
    } finally {
        await server.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core ls shows additive worker reasons and keeps ids without reasons", async () => {
    let output = "";
    const code = await runCli(["ls"], {
        dispatchToHostRelease: async () => undefined,
        stdout: { write: (text: string) => { output += text; } },
        listAgentPage: async () => ({ agents: [], unavailableWorkers: ["w0", "w1"], unavailableWorkerReasons: [{ id: "w0", reason: "recovery_cleanup_pending" }] }),
    });
    expect(code).toBe(0);
    expect(output).toContain("w0 (recovery_cleanup_pending), w1");
});

test("@core UI accepts optional worker reasons and older listings", async () => {
    const client = new HostProtocolClient(() => {});
    const first = client.listAgents();
    client.feed(JSON.stringify({ type: "agent_list", agents: [], unavailable_workers: ["w0"], unavailable_worker_reasons: [{ id: "w0", reason: "recovery_observations_pending" }] }) + "\n");
    expect((await first).unavailable_worker_reasons?.[0]?.reason).toBe("recovery_observations_pending");
    await Promise.resolve();
    const second = client.listAgents();
    client.feed(JSON.stringify({ type: "agent_list", agents: [] }) + "\n");
    expect((await second).agents).toEqual([]);
});
