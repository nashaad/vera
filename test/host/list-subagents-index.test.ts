import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRegistry, RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import { localListSubagents } from "../../src/host/agent-registry/list-subagents.ts";
import { createSessionHandlers } from "../../src/host/session-host/handlers.ts";
import { indexStoredSessions } from "../../src/host/session-host/storage.ts";
import { SessionStore } from "../../src/store/session-store.ts";

test("@core child listing waits for the real startup session index", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-child-index-"));
    try {
        await SessionStore.create(join(directory, "child.jsonl"), {
            sessionId: "child", cwd: directory,
            delegation: { kind: "subagent", parentId: "parent", models: [{ model: "test", provider: "test" }] },
        });
        await SessionStore.create(join(directory, "other.jsonl"), { sessionId: "other", cwd: directory });
        const index = new Map<string, RegisteredAgentSummary>();
        const gate = Promise.withResolvers<void>();
        const storedSessions = gate.promise.then(() => indexStoredSessions(directory, index));
        const registry = { agents: new Map(), options: {} } as unknown as AgentRegistry;
        createSessionHandlers({
            registry, storedSessionIndex: index, storedSessions,
            extensions: {}, extensionLoadFailures: [], sessionDirectory: directory,
            blockedDirectory: directory, modelFailureLedgerPath: "", showHub: { subscribe: () => () => {} },
            projectSessions: { subscribe: () => () => {} }, projectChanges: { subscribe: () => () => {} },
            forgetRestartRecords: () => {}, recentScheduleRuns: () => [], onWorkChanged: () => () => {}, hostLog: () => {},
        } as unknown as Parameters<typeof createSessionHandlers>[0]);
        let done = false;
        const result = localListSubagents(registry, "parent", { type: "list_subagents" }).then((page) => { done = true; return page; });
        await Promise.resolve();
        expect(done).toBe(false);
        gate.resolve();
        expect(await result).toEqual({ children: [{ id: "child", live: false, status: "unavailable" }], nextCursor: null, total: 1 });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
