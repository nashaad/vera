import { expect } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { connectHost } from "../../src/host/connection.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { defaultSessionDirectory, SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { socketTest } from "../support/socket-probe.ts";

const config = {
    schema_version: 1, provider: "openrouter", model: "faux/test", approval_mode: "auto", curated_models_url: "", model_prices_url: "",
} as const;

for (const parentOwner of ["host", "worker"] as const) {
    socketTest(`a subagent across from a ${parentOwner} parent charges the parent's totals`, async () => {
        await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
        const home = await mkdtemp(join(tmpdir(), "vera-dev", "limits-cross-"));
        const host = await startResidentHost({ home, config, inProcessWorker: true, createAdapter: () => new FauxAdapter([]) });
        try {
            const parent = parentOwner === "host"
                ? await host.registry.create({ workspace: home, limits: { maxToolCalls: 3 } })
                : await createAgentThroughHost(
                    host.server.socketPath, home, undefined, undefined, undefined, undefined, { limits: { max_tool_calls: 3 } },
                );
            const childId = `limits-child-${parentOwner}`;
            const childPath = join(defaultSessionDirectory(home), `${childId}.jsonl`);
            await SessionStore.create(childPath, { sessionId: childId, cwd: home, parentId: parent.id, limits: { maxToolCalls: 3 } });
            if (parentOwner === "host") {
                const connection = await connectHost({ socketPath: host.server.socketPath });
                try {
                    await connection.send({ type: "locate_agent", agent_id: childId });
                    expect(await connection.receive()).toMatchObject({ type: "agent_location", worker_id: "w0" });
                } finally {
                    connection.close();
                }
            } else await host.registry.resume({ sessionPath: childPath });

            const sessions = host.registry.subagentSessions!;
            const use = { toolCalls: 2, spendUsd: 0.1, unpricedCalls: 0 };
            expect(await sessions.chargeParent(parent.id, childId, use)).toBeUndefined();
            expect(await sessions.chargeParent(parent.id, childId, use)).toBe("max_tool_calls");
        } finally {
            try {
                await host.close();
            } finally {
                await rm(home, { recursive: true, force: true });
            }
        }
    }, 20_000);
}
