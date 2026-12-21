import { expect } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resumeAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { defaultSessionDirectory, SessionStore } from "../../src/store/session-store.ts";
import { readPoolWorkerPids } from "../support/pool-worker-pids.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("@core external worker parent lists and reads indexed async children", async () => {
    await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "child-external-read-"));
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    let workerPids: number[] = [];
    try {
        const directory = defaultSessionDirectory(home);
        await mkdir(directory, { recursive: true });
        const parentId = "parent";
        const parentPath = join(directory, `${parentId}.jsonl`);
        await SessionStore.create(parentPath, { sessionId: parentId, cwd: home });
        const childIds = Array.from({ length: 43 }, (_, i) => `child-${String(i).padStart(2, "0")}`);
        for (const id of childIds) {
            const store = await SessionStore.create(join(directory, `${id}.jsonl`), {
                sessionId: id, cwd: home,
                delegation: { kind: "subagent", parentId, models: [{ provider: "stub", model: "stub-model" }] },
            });
            if (id === childIds[0]) {
                await store.appendModelSettings({ model: "stub-model", reasoningEffort: "high" });
                for (let i = 0; i < 45; i += 1) {
                    await store.appendMessage({ role: "user", content: [{ type: "text", text: `crow ${i}` }] });
                }
            }
        }
        await SessionStore.create(join(directory, "stranger.jsonl"), {
            sessionId: "stranger", cwd: home,
            delegation: { kind: "subagent", parentId: "other", models: [{ provider: "stub", model: "stub-model" }] },
        });
        await SessionStore.create(join(directory, "grandchild.jsonl"), {
            sessionId: "grandchild", cwd: home,
            delegation: { kind: "subagent", parentId: childIds[0]!, models: [{ provider: "stub", model: "stub-model" }] },
        });
        host = await startResidentHost({
            home, processWorker: true, processWorkerCount: 1, skipStartupDiscovery: true,
            config: { schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "ask", curated_models_url: "",
                providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } } },
        });
        workerPids = await readPoolWorkerPids(home);
        expect(workerPids).toHaveLength(1);
        expect(workerPids[0]).not.toBe(process.pid);
        const parent = await resumeAgentThroughHost(host.server.socketPath, parentPath);
        expect(parent.id).toBe(parentId);
        expect(parent.location?.worker_id).toBe("w0");
        const services = host.registry.subagentSessions!;
        const first = await services.listSubagents(parentId, { type: "list_subagents", limit: 500 });
        expect(first.total).toBe(43);
        expect(first.children.map((row) => row.id)).toEqual(childIds.slice(0, 40));
        expect(first.nextCursor).toBe(childIds[39]!);
        const second = await services.listSubagents(parentId, { type: "list_subagents", cursor: first.nextCursor! });
        expect(second.total).toBe(43);
        expect(second.children.map((row) => row.id)).toEqual(childIds.slice(40));
        expect(second.nextCursor).toBeNull();
        expect(new Set([...first.children, ...second.children].map((row) => row.id)).size).toBe(43);
        const effect = { type: "read_subagent" as const, subagentId: childIds[0]!, limit: 10 };
        const read = await services.readSubagent(parentId, effect);
        expect(read.isError).toBe(false);
        const page = JSON.parse(read.output);
        expect(page.history.records).toHaveLength(10);
        expect(page.history.next).not.toBeNull();
        const next = JSON.parse((await services.readSubagent(parentId, { ...effect, cursor: page.history.next })).output);
        expect(next.history.records).toHaveLength(10);
        expect(new Set([...page.history.records, ...next.history.records].map((row: { offset: number }) => row.offset)).size).toBe(20);
        expect((await services.readSubagent(parentId, { ...effect, subagentId: "stranger" })).isError).toBe(true);
        expect((await services.readSubagent(parentId, { ...effect, subagentId: "grandchild" })).isError).toBe(true);
    } finally {
        const pageServerPid = host?.pageServerPid;
        try {
            await host?.close();
            for (const pid of workerPids) expect(() => process.kill(pid, 0)).toThrow();
            if (pageServerPid !== undefined) expect(() => process.kill(pageServerPid, 0)).toThrow();
        } finally {
            await rm(home, { recursive: true, force: true });
        }
    }
}, 30_000);
