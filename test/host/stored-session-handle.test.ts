import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveAgentIdentifier } from "../../clients/cli/agent-id.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import { indexStoredSession } from "../../src/host/session-host/storage.ts";
import { SessionStore } from "../../src/store/session-store.ts";

test("@core a closed session keeps its handle, so the handle still finds it", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-stored-handle-"));
    try {
        const named = join(root, "named.jsonl");
        const store = await SessionStore.create(named, { sessionId: "5e6dd43d-crow", cwd: root });
        await store.appendIdentity({ name: "sable-delta:5e6d", key: "key-5e6d" });
        const unnamed = join(root, "unnamed.jsonl");
        await SessionStore.create(unnamed, { sessionId: "unnamed", cwd: root });

        const rows = new Map<string, RegisteredAgentSummary>();
        await indexStoredSession(named, rows);
        await indexStoredSession(unnamed, rows);

        expect(rows.get("5e6dd43d-crow")).toMatchObject({ name: "sable-delta:5e6d", live: false });
        expect("name" in rows.get("unnamed")!).toBe(false);
        expect(resolveAgentIdentifier("sable-delta:5e6d", [...rows.values()]))
            .toEqual({ status: "resolved", id: "5e6dd43d-crow", label: "sable-delta:5e6d" });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
