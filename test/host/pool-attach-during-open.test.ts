import { expect, spyOn } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { attachAgent } from "../../src/host/attached-client.ts";
import { HostRouter } from "../../src/host/pool/router.ts";
import { startResidentHost, type ResidentHost } from "../../src/host/runtime.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("a new client attaches to an open session while the ownership queue is held", async () => {
    const home = await mkdtemp(join(tmpdir(), "pd-attach-"));
    const held = Promise.withResolvers<void>();
    const routers = new Set<HostRouter>();
    const observe = HostRouter.prototype.observe;
    const probe = spyOn(HostRouter.prototype, "observe").mockImplementation(function(this: HostRouter, ...args) {
        routers.add(this);
        observe.apply(this, args);
    });
    let host: ResidentHost | undefined;
    try {
        host = await startResidentHost({
            home, processWorker: true, processWorkerCount: 1, skipStartupDiscovery: true,
            config: {
                schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "",
                providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } },
            },
        });
        const session = await createAgentThroughHost(host.server.socketPath, home, "ask", "durable");
        const attach = async () => {
            const client = await attachAgent({ socketPath: host!.server.socketPath, agentId: session.id });
            try { return (await client.receive(AbortSignal.timeout(5_000))).type; } finally { client.close(); }
        };
        expect(await attach()).toBe("history");
        expect(routers.size).toBe(1);
        const [router] = routers;
        const holding = router!["serial"](() => held.promise);
        expect(await Promise.race([attach(), Bun.sleep(5_000).then(() => "waited")])).toBe("history");
        held.resolve();
        await holding;
    } finally {
        held.resolve();
        probe.mockRestore();
        await host?.close();
        await rm(home, { recursive: true, force: true });
    }
}, 60_000);
