import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listAgentPageThroughHost } from "../../src/host/agent-list-client.ts";
import { createAgentThroughHost } from "../../src/host/agent-start-client.ts";
import type { AttachedAgentClient } from "../../src/host/attached-client.ts";
import {
    InteractiveAttachmentCoordinator,
    type AttachmentCoordinator,
} from "../../src/host/attachment-coordinator.ts";
import { thisProcessBuildId } from "../../src/release/stamp.ts";
import { HOST_CAPABILITY_WORK_INDEX } from "../../src/host/capabilities.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { attachReconnectingAgent } from "../../src/host/reconnecting-agent-client.ts";
import { startHostServer } from "../../src/host/server.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import { socketTest } from "../support/socket-probe.ts";

function agent(
    id: string,
    live: boolean,
): RegisteredAgentSummary {
    return {
        id,
        workspace: "/work/one",
        session_path: `/sessions/${id}.jsonl`,
        kind: "interactive",
        status: live ? "idle" : "closed",
        live,
    };
}

async function listWith(
    coordinator: AttachmentCoordinator,
): Promise<Awaited<ReturnType<typeof listAgentPageThroughHost>>> {
    const root = await mkdtemp(join(tmpdir(), "vera-attachment-counts-"));
    const host = await startHostServer({
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        listAgents: () => [agent("one", true), agent("two", true), agent("old", false)],
        attachmentCoordinator: coordinator,
    });
    try {
        return await listAgentPageThroughHost(host.socketPath);
    } finally {
        await host.close();
        await rm(root, { recursive: true, force: true });
    }
}

const noClose: ConstructorParameters<typeof InteractiveAttachmentCoordinator>[1] =
    () => Promise.resolve({ status: "not_found" });

socketTest("@core agent listing counts attached clients per conversation and across the page", async () => {
    const coordinator = new InteractiveAttachmentCoordinator(
        async () => (id) => [id],
        noClose,
    );
    // Two leases from one client still count as one client on that conversation.
    await coordinator.open("one", "client-a");
    await coordinator.open("one", "client-a");
    await coordinator.open("one", "client-b");
    await coordinator.open("two", "client-a");

    const page = await listWith(coordinator);

    expect(page.connectedClients).toBe(2);
    expect(page.agents.find((row) => row.id === "one")?.attached_clients).toBe(2);
    expect(page.agents.find((row) => row.id === "two")?.attached_clients).toBe(1);
    expect("attached_clients" in page.agents.find((row) => row.id === "old")!).toBe(false);
});

socketTest("@core agent listing leaves the client counts out when the host has none", async () => {
    const coordinator: AttachmentCoordinator = {
        open: () => Promise.resolve("lease"),
        detach: () => Promise.resolve([]),
        abandon: () => Promise.resolve(),
        ready: () => Promise.resolve([]),
        release: () => Promise.resolve({ remaining: 0, rootsToStop: [] }),
        closeIfReady: () => Promise.resolve({ status: "not_found" }),
    };

    const page = await listWith(coordinator);

    expect(page.connectedClients).toBeUndefined();
    expect(page.agents.some((row) => "attached_clients" in row)).toBe(false);
});

/** Attaches as a terminal client does. */
function attachAs(socketPath: string, agentId: string, clientId: string): Promise<AttachedAgentClient> {
    return attachReconnectingAgent({
        socketPath: () => socketPath,
        buildId: thisProcessBuildId(),
        agentId,
        clientId,
        interactive: true,
        requestedCapabilities: [HOST_CAPABILITY_WORK_INDEX],
    });
}

/** Counts the work indexes a client is sent, which is what makes it re-read the list. */
function watchWorkIndexes(client: AttachedAgentClient): () => number {
    let received = 0;
    client.onWorkIndex(() => { received += 1; });
    return () => received;
}

async function until(condition: () => boolean): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (!condition()) {
        if (Date.now() > deadline) throw new Error("Timed out waiting for a work index");
        await Bun.sleep(10);
    }
}

socketTest("@core a client is sent a work index when another attaches and when it drops", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-attachment-push-"));
    const resident = new ResidentAgent("one", "/work/one");
    const host = await startHostServer({
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        capabilities: [HOST_CAPABILITY_WORK_INDEX],
        findAgent: () => resident,
        listAgents: () => [agent("one", true)],
    });
    const first = await attachAs(host.socketPath, "one", "client-a");
    try {
        const received = watchWorkIndexes(first);
        await until(() => first.workIndex !== undefined);
        const before = received();

        const second = await attachAs(host.socketPath, "one", "client-b");
        await until(() => received() > before);
        const attached = received();
        expect((await listAgentPageThroughHost(host.socketPath)).connectedClients).toBe(2);

        second.close();
        await until(() => received() > attached);
        expect((await listAgentPageThroughHost(host.socketPath)).connectedClients).toBe(1);
    } finally {
        first.close();
        resident.close();
        await host.close();
        await rm(root, { recursive: true, force: true });
    }
});

socketTest("an attach in one session process reaches a client of another", async () => {
    const home = await mkdtemp(join(tmpdir(), "va-counts-"));
    const host = await startResidentHost({
        home, processWorker: true, processWorkerCount: 2, skipStartupDiscovery: true,
        config: {
            schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "",
            providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } },
        },
    });
    const socketPath = host.server.socketPath;
    const clients: AttachedAgentClient[] = [];
    try {
        const one = await createAgentThroughHost(socketPath, home, "ask", "durable");
        const two = await createAgentThroughHost(socketPath, home, "ask", "durable");
        const first = await attachAs(socketPath, one.id, "client-a");
        clients.push(first);
        const received = watchWorkIndexes(first);
        await until(() => first.workIndex !== undefined);
        await Bun.sleep(1_500);
        const before = received();

        const second = await attachAs(socketPath, two.id, "client-b");
        clients.push(second);
        await until(() => received() > before);
        await Bun.sleep(1_500);
        const attached = received();

        second.close();
        await until(() => received() > attached);
        expect((await listAgentPageThroughHost(socketPath)).connectedClients).toBe(1);
    } finally {
        for (const client of clients) client.close();
        await host.close();
        await rm(home, { recursive: true, force: true });
    }
}, 60_000);
