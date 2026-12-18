import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { branchAgentThroughHost, createAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { listAgentsThroughHost } from "../../src/host/agent-list-client.ts";
import { attachAgent } from "../../src/host/attached-client.ts";
import type { HostRouter } from "../../src/host/pool/router.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { trashSessionArtifacts, type SessionArtifacts } from "../../src/host/session-trash.ts";
import { isSidekickTranscript, sidekickHostBranchOptions } from "../../src/sidekick/branch.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { socketTest } from "../support/socket-probe.ts";

const config = { schema_version: 1, provider: "openrouter", model: "faux/test", approval_mode: "ask" } as const;
const PARKED_AFTER_MS = 11 * 60_000;

socketTest("@core a side chat survives while attached and across a restart, and is deleted once nothing holds it", async () => {
    await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "side-chat-"));
    const trashed: SessionArtifacts[] = [];
    const start = () => startResidentHost({
        home, config, inProcessWorker: true, createAdapter: () => new FauxAdapter([]),
        trashSessionArtifacts: async (artifacts) => {
            trashed.push(artifacts);
            await trashSessionArtifacts(artifacts, { moveToTrash: async () => {} });
        },
    });
    let host = await start();
    try {
        const primary = await createAgentThroughHost(host.server.socketPath, home);
        const side = await branchAgentThroughHost(host.server.socketPath, primary.id, "at", undefined, sidekickHostBranchOptions());
        const sidePath = (await listAgentsThroughHost(host.server.socketPath)).find((row) => row.id === side.id)!.session_path;
        expect(isSidekickTranscript((await SessionStore.open(sidePath)).messages())).toBe(true);

        await host.close();
        host = await start();
        const client = await attachAgent({ socketPath: host.server.socketPath, agentId: side.id });
        expect((await client.receive()).type).toBe("history");
        const router = host.registry.subagentSessions as HostRouter;
        await router.parkIdle(Date.now() + PARKED_AFTER_MS);
        expect(existsSync(sidePath)).toBe(true);

        client.close();
        await Bun.sleep(50);
        await router.parkIdle(Date.now() + PARKED_AFTER_MS);
        expect(existsSync(sidePath)).toBe(false);
        expect(trashed.map((artifacts) => artifacts.sessionPath)).toEqual([sidePath]);
        expect((await listAgentsThroughHost(host.server.socketPath)).map((row) => row.id)).not.toContain(side.id);
    } finally {
        await host.close();
        await rm(home, { recursive: true, force: true });
    }
}, 30_000);
