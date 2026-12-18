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

test("@core a host-minted id is the file name, the header id and the listed name", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-stored-minted-"));
    try {
        const id = "sable-delta-5e6dd43d8a1f4c2e";
        const path = join(root, `${id}.jsonl`);
        const store = await SessionStore.create(path, { sessionId: id, cwd: root });
        await store.appendIdentity({ name: id, key: id });

        const reopened = await SessionStore.open(path);
        expect(reopened.header.id).toBe(id);
        const rows = new Map<string, RegisteredAgentSummary>();
        await indexStoredSession(path, rows);
        expect(rows.get(id)).toMatchObject({ id, name: id, live: false });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core the short form of a host-minted id resolves, and an old handle still does", async () => {
    const minted = summary("sable-delta-5e6dd43d8a1f4c2e", "sable-delta-5e6dd43d8a1f4c2e");
    const old = summary("9a1c0000-0000-4000-8000-000000000000", "quiet-brook:9a1c");
    const agents = [minted, old];
    const resolvedMinted = { status: "resolved" as const, id: minted.id, label: minted.id };

    expect(resolveAgentIdentifier("sable-delta-5e6dd43d8a1f4c2e", agents)).toEqual(resolvedMinted);
    expect(resolveAgentIdentifier("sable-delta-5e6d", agents)).toEqual(resolvedMinted);
    expect(resolveAgentIdentifier("sable-delta", agents)).toEqual(resolvedMinted);
    expect(resolveAgentIdentifier("quiet-brook:9a1c", agents))
        .toEqual({ status: "resolved", id: old.id, label: "quiet-brook:9a1c" });
    expect(resolveAgentIdentifier("9a1c", agents))
        .toEqual({ status: "resolved", id: old.id, label: "quiet-brook:9a1c" });
});

function summary(id: string, name: string): RegisteredAgentSummary {
    return { id, name, live: false } as RegisteredAgentSummary;
}
