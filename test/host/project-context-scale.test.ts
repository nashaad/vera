import { expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { applyBranchSync, branchSyncDelta } from "../../src/host/agent-registry/context-sync.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry/support.ts";
import { ProjectContextFeeder } from "../../src/host/pool/project-context.ts";
import type { ProjectMembershipReader } from "../../src/host/pool/project-membership.ts";
import { emptyUsage } from "../../src/model/types.ts";
import { ProjectContextCursorStore, type ProjectContextCursor } from "../../src/store/project-context-cursors.ts";

test("project context feeder holds up with 100 threads and 100,000 stored sessions", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-scale-"));
    const registry = new AgentRegistry({
        createAdapter: () => ({ stream: () => { throw new Error("no model turn expected"); } }),
        model: "faux/test",
        approvalMode: "auto",
    });
    const cursors = new ProjectContextCursorStore(join(root, "project-context"));
    const threadIds = Array.from({ length: 100 }, (_, index) => `thread-${index}`);
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
    const answer = (text: string) => ({
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    });

    try {
        for (const id of threadIds) {
            await registry.create({ id, workspace: root, sessionPath: join(root, `${id}.jsonl`) });
        }
        await registry.create({
            id: "coordinator",
            workspace: root,
            sessionPath: join(root, "coordinator.jsonl"),
        });
        const fillStarted = performance.now();
        for (const id of threadIds) {
            const store = registry.agents.get(id)!.store;
            for (let turn = 0; turn < 1_000; turn += 1) {
                await store.appendMessage(user(`question ${turn}`));
                await store.appendMessage(answer(`answer ${turn}`));
            }
        }
        const fill = performance.now() - fillStarted;

        const live = registry.list();
        const stored: RegisteredAgentSummary[] = Array.from({ length: 100_000 }, (_, index) => ({
            id: `stored-${index}`,
            workspace: root,
            session_path: join(root, `stored-${index}.jsonl`),
            kind: "interactive",
            status: "idle",
            live: false,
        }));
        const membership = {
            forSession: async (id: string) => threadIds.includes(id)
                ? { projectId: "project-1", title: "Project", role: "thread" as const }
                : id === "coordinator"
                    ? { projectId: "project-1", title: "Project", role: "coordinator" as const }
                    : undefined,
            project: async () => ({
                status: "found" as const,
                project: {
                    id: "project-1",
                    title: "Project",
                    coordinators: ["coordinator"],
                    threads: threadIds,
                },
            }),
        } as unknown as ProjectMembershipReader;
        let largestApply = 0;
        const transport = {
            projectContextPage: (id: string, cursor: string | null, request: Parameters<typeof branchSyncDelta>[3]) =>
                branchSyncDelta(registry, id, cursor, request),
            applyProjectContext: async (
                id: string,
                delta: Parameters<typeof applyBranchSync>[2],
                request: Parameters<typeof applyBranchSync>[3],
            ) => {
                const started = performance.now();
                const result = await applyBranchSync(registry, id, delta, request);
                largestApply = Math.max(largestApply, performance.now() - started);
                return result;
            },
        };
        const first = new ProjectContextFeeder({
            list: () => [...live, ...stored],
            onChanged: () => () => {},
            membership,
            transport,
            cursors,
        });
        const firstStarted = performance.now();
        await first.syncOnce();
        const firstSight = performance.now() - firstStarted;
        first.close();

        const syncTimestamps: string[] = [];
        for (const id of threadIds) {
            const store = registry.agents.get(id)!.store;
            await store.appendMessage(user("one more question"));
            syncTimestamps.push((await store.appendMessage(answer("one more answer"))).timestamp);
        }
        const second = new ProjectContextFeeder({
            list: () => [...live, ...stored],
            onChanged: () => () => {},
            membership,
            transport,
            cursors,
        });
        const secondStarted = performance.now();
        await second.syncOnce();
        const sync = performance.now() - secondStarted;
        second.close();

        const stale = await cursors.read("coordinator");
        const staleThreads: Record<string, ProjectContextCursor> = { ...stale.projects["project-1"] };
        for (let index = 0; index < threadIds.length; index += 1) {
            staleThreads[threadIds[index]!] = {
                messageId: `missing-${index}`,
                timestamp: syncTimestamps[index]!,
                updatedAt: Date.now(),
            };
        }
        await cursors.write("coordinator", {
            ...stale,
            projects: { ...stale.projects, "project-1": staleThreads },
        });
        for (const id of threadIds) {
            const store = registry.agents.get(id)!.store;
            await store.appendMessage(user("after rewind"));
            await store.appendMessage(answer("after rewind"));
        }
        const staleFeeder = new ProjectContextFeeder({
            list: () => [...live, ...stored],
            onChanged: () => () => {},
            membership,
            transport,
            cursors,
        });
        const staleStarted = performance.now();
        await staleFeeder.syncOnce();
        const staleSync = performance.now() - staleStarted;
        staleFeeder.close();

        const staleReadStarted = performance.now();
        const stalePage = await branchSyncDelta(registry, threadIds[0]!, `missing-0`, {
            project: { title: "thread-0", afterTimestamp: syncTimestamps[0]! },
        });
        const staleRead = performance.now() - staleReadStarted;
        expect(stalePage.status).toBe("ready");

        const cursorFile = await cursors.read("coordinator");
        expect(Object.keys(cursorFile.projects["project-1"] ?? {})).toHaveLength(100);
        expect((await stat(join(root, "project-context", "coordinator.json"))).size)
            .toBeLessThanOrEqual(32 * 1024);
        const hidden = registry.agents.get("coordinator")!.store.messages()
            .filter((message) => message.role === "user" && message.internal === true);
        expect(hidden).toHaveLength(200);

        console.log(JSON.stringify({
            storedSessions: 100_000,
            threads: 100,
            messagesPerThread: 2_000,
            fillMs: Math.round(fill),
            firstSightMs: Math.round(firstSight * 100) / 100,
            sync100ThreadsMs: Math.round(sync * 100) / 100,
            staleCursor100ThreadsMs: Math.round(staleSync * 100) / 100,
            staleReadOneThreadMs: Math.round(staleRead * 100) / 100,
            largestApplyMs: Math.round(largestApply * 100) / 100,
            cursorFileBytes: (await stat(join(root, "project-context", "coordinator.json"))).size,
        }));
        expect(largestApply).toBeLessThan(50);
        expect(staleSync).toBeLessThan(250);
        expect(staleRead).toBeLessThan(50);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
}, 180_000);
