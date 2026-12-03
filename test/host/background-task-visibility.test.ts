import { expect, test } from "bun:test";

import { HostProtocolClient } from "../../clients/ui/src/protocol/client.ts";
import { backgroundCommands, type BackgroundCommandPage } from "../../src/host/background-commands.ts";
import { HostRouter, type SessionEndpoint } from "../../src/host/pool/router.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { parseHostRequest } from "../../src/host/protocol.ts";
import { ManagedProcessRegistry } from "../../src/tools/process-runtime.ts";

test("background visibility retains naturally exited commands for their owner", async () => {
    const changes: number[] = [];
    const registry = new ManagedProcessRegistry({
        id: () => "p-crow",
        processGroupAlive: () => false,
        signalProcessTree: () => { throw new Error("Unexpected signal"); },
        onLiveCountChanged: (_owner, count) => changes.push(count),
    });
    try {
        const result = await registry.scope("crow").run({
            command: "printf ready; sleep 0.15; printf done",
            cwd: process.cwd(), env: process.env, interactive: false, yieldAfterMs: 0,
        });
        expect(result.kind).toBe("running");
        expect(registry.listBackground("crow")).toMatchObject([{ processId: "p-crow" }]);
        expect(registry.listBackground("crow")[0]).not.toHaveProperty("output");
        expect(registry.listBackground("other")).toEqual([]);
        expect(registry.readBackground("other", "p-crow")).toBeUndefined();
        const deadline = Date.now() + 2_000;
        while (registry.hasLiveProcesses() && Date.now() < deadline) await Bun.sleep(20);
        expect(registry.hasLiveProcesses()).toBe(false);
        expect(registry.readBackground("crow", "p-crow")).toMatchObject({ status: "exited", output: "readydone", exitCode: 0 });
        expect(registry.scope("crow").read("p-crow")).toMatchObject({ status: "exited", output: "readydone" });
        expect(registry.listBackground("crow")[0]?.finishedAt).toBeNumber();
        expect(changes).toEqual([1, 0]);
    } finally {
        await Bun.sleep(250);
        if (!registry.hasLiveProcesses()) await registry.close();
    }
});

test("@core background rows mark stopped commands apart from failed ones", async () => {
    const counts: Array<readonly [number, number | undefined]> = [];
    let next = 0;
    const registry = new ManagedProcessRegistry({
        id: () => `p-crow-${next += 1}`,
        onLiveCountChanged: (_owner, count, oldestStartedAt) => counts.push([count, oldestStartedAt]),
    });
    try {
        const scope = registry.scope("crow");
        const run = (command: string) => scope.run({ command, cwd: process.cwd(), env: process.env, interactive: false, yieldAfterMs: 0 });
        await run("sleep 30");
        await Bun.sleep(5);
        await run("sleep 0.2; exit 3");
        const started = registry.listBackground("crow");
        const first = started.find((command) => command.processId === "p-crow-1")!;
        const second = started.find((command) => command.processId === "p-crow-2")!;
        expect(counts).toEqual([[1, first.startedAt], [2, first.startedAt]]);

        expect(await registry.stopBackground("crow", "p-crow-1")).toMatchObject({ status: "exited" });
        const deadline = Date.now() + 5_000;
        while (registry.hasLiveProcesses() && Date.now() < deadline) await Bun.sleep(20);
        const rows = registry.listBackground("crow");
        expect(rows.find((command) => command.processId === "p-crow-1")).toMatchObject({ stopped: true });
        const failed = rows.find((command) => command.processId === "p-crow-2")!;
        expect(failed).toMatchObject({ exitCode: 3 });
        expect(failed).not.toHaveProperty("stopped");
        expect(counts.slice(2)).toEqual([[1, second.startedAt], [0, undefined]]);
    } finally {
        await registry.close();
    }
}, 15_000);

test("background command pages report the oldest running start from counts alone", async () => {
    const entry = (backgroundCommandsOldestStartedAt: number) => ({ backgroundCommands: 1, backgroundCommandsOldestStartedAt });
    const agents = new Map<string, unknown>([["session-a", entry(900)], ["session-b", entry(400)]]);
    const registry = { agents } as unknown as AgentRegistry;
    const count = await backgroundCommands(registry, { action: "list", limit: 0 }) as BackgroundCommandPage;
    expect(count).toEqual({ commands: [], runningCount: 2, oldestRunningStartedAt: 400, hasMore: false, unavailable: 0 });

    const source = (oldestRunningStartedAt?: number) => ({ backgroundCommands: async () => ({
        commands: [], runningCount: 1, hasMore: false, unavailable: 0,
        ...(oldestRunningStartedAt === undefined ? {} : { oldestRunningStartedAt }),
    }) }) as unknown as SessionEndpoint;
    const router = new HostRouter({ host: source(), worker: source(700), hostSocket: "/host", workerSocket: "/worker", buildId: "test" });
    expect(await router.backgroundCommands({ action: "list", limit: 0 })).toMatchObject({ runningCount: 2, oldestRunningStartedAt: 700 });
});

test("background command pages remain bounded and report unavailable workers", async () => {
    const agents = new Map<string, unknown>();
    for (let index = 0; index < 120; index += 1) {
        const id = `session-${String(index).padStart(3, "0")}`;
        agents.set(id, {
            backgroundCommands: 1, backgroundCommandsChangedAt: Date.now(),
            store: { name: () => `Crow ${index}` }, agent: { workspace: "/deck" },
            ...(index === 119 ? { worker: { reportedFailure: true } } : {}),
        });
    }
    const registry = {
        agents,
        processRegistry: {
            listBackground: (id: string) => [{ processId: `p-${id}`, command: "sleep 1", pid: 10, startedAt: 1 }],
        },
    } as unknown as AgentRegistry;
    const first = await backgroundCommands(registry, { action: "list", limit: 50 }) as BackgroundCommandPage;
    expect(first.commands).toHaveLength(50);
    expect(first.runningCount).toBe(120);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual({ sessionId: "session-049", processId: "p-session-049" });
    expect(first.unavailable).toBe(1);
    expect(first.commands[0]?.sessionId).toBe("session-000");
    const last = first.commands.at(-1)!;
    const second = await backgroundCommands(registry, {
        action: "list", limit: 50, after: { sessionId: last.sessionId, processId: last.processId },
    }) as BackgroundCommandPage;
    expect(second.commands).toHaveLength(50);
    expect(second.commands[0]?.sessionId).toBe("session-050");
    expect(new Set([...first.commands, ...second.commands].map((item) => item.sessionId)).size).toBe(100);
    const count = await backgroundCommands(registry, { action: "list", limit: 0 }) as BackgroundCommandPage;
    expect(count).toEqual({ commands: [], runningCount: 120, hasMore: false, unavailable: 1 });
});

test("@core background candidate pages bound empty and unavailable owners", async () => {
    const agents = new Map<string, unknown>();
    for (let index = 130; index >= 0; index -= 1) {
        agents.set(`session-${String(index).padStart(3, "0")}`, {
            backgroundCommandsChangedAt: Date.now(),
            ...(index === 130 ? { backgroundCommands: 1 } : {}),
            store: { name: () => "Crow", path: "/deck/session" }, agent: { workspace: "/deck" },
        });
    }
    for (let index = 0; index < 1_000; index += 1) {
        agents.set(`failed-${String(index).padStart(4, "0")}`, {
            backgroundCommands: 1, worker: { reportedFailure: true },
        });
    }
    let reads = 0;
    const registry = {
        agents,
        processRegistry: {
            listBackground: (id: string) => {
                reads += 1;
                return id === "session-130" ? [{ processId: "p-crow", command: "echo crow", pid: 1, startedAt: 1 }] : [];
            },
        },
    } as unknown as AgentRegistry;
    const count = await backgroundCommands(registry, { action: "list", limit: 0 }) as BackgroundCommandPage;
    expect(count).toEqual({ commands: [], runningCount: 1_001, hasMore: false, unavailable: 1_000 });
    expect(reads).toBe(0);

    const first = await backgroundCommands(registry, { action: "list", limit: 50 }) as BackgroundCommandPage;
    expect(first.commands).toEqual([]);
    expect(first.nextCursor).toEqual({ sessionId: "session-063", processId: "\uffff" });
    expect(first.hasMore).toBe(true);
    expect(first.unavailable).toBe(1_001);
    expect(reads).toBe(64);
    reads = 0;
    const second = await backgroundCommands(registry, { action: "list", limit: 50, after: first.nextCursor }) as BackgroundCommandPage;
    expect(second.commands).toEqual([]);
    expect(second.nextCursor).toEqual({ sessionId: "session-127", processId: "\uffff" });
    expect(second.unavailable).toBe(1_001);
    expect(reads).toBe(64);
    reads = 0;
    const last = await backgroundCommands(registry, { action: "list", limit: 50, after: second.nextCursor }) as BackgroundCommandPage;
    expect(last.commands.map((command) => command.sessionId)).toEqual(["session-130"]);
    expect(last.hasMore).toBe(false);
    expect(last.unavailable).toBe(1_000);
    expect(reads).toBe(3);
});

test("@core background cursors continue within the same owner", async () => {
    const entry = { backgroundCommands: 1, store: { name: () => "Crow", path: "/deck/session" }, agent: { workspace: "/deck" } };
    const registry = {
        agents: new Map([["session-b", entry], ["session-a", entry]]),
        processRegistry: {
            listBackground: (id: string) => (id === "session-a" ? ["p-1", "p-2", "p-3"] : ["p-4"])
                .map((processId) => ({ processId, command: "echo crow", pid: 1, startedAt: 1 })),
        },
    } as unknown as AgentRegistry;
    const first = await backgroundCommands(registry, { action: "list", limit: 2 }) as BackgroundCommandPage;
    expect(first.commands.map((command) => command.processId)).toEqual(["p-1", "p-2"]);
    expect(first.nextCursor).toEqual({ sessionId: "session-a", processId: "p-2" });
    const second = await backgroundCommands(registry, { action: "list", limit: 2, after: first.nextCursor }) as BackgroundCommandPage;
    expect(second.commands.map((command) => command.processId)).toEqual(["p-3", "p-4"]);
    expect(second.hasMore).toBe(false);
});

test("background paging advances past slow empty worker batches", async () => {
    const agents = new Map<string, unknown>();
    for (let index = 0; index < 25; index += 1) {
        const id = `session-${String(index).padStart(2, "0")}`;
        agents.set(id, {
            backgroundCommands: 1, store: { name: () => "Crow", path: "/deck/session" }, agent: { workspace: "/deck" },
            ...(index < 24 ? { worker: { reportedFailure: false, backgroundCommands: async () => { await Bun.sleep(850); return []; } } } : {}),
        });
    }
    const registry = { agents, processRegistry: { listBackground: () => [{ processId: "p-final", command: "echo crow", pid: 1, startedAt: 1 }] } } as unknown as AgentRegistry;
    const first = await backgroundCommands(registry, { action: "list", limit: 50 }) as BackgroundCommandPage;
    expect(first.commands).toEqual([]);
    expect(first.hasMore).toBe(true);
    expect(first.unavailable).toBeGreaterThan(0);
    expect(first.nextCursor).toEqual({ sessionId: "session-23", processId: "\uffff" });
    const next = await backgroundCommands(registry, { action: "list", limit: 50, after: first.nextCursor }) as BackgroundCommandPage;
    expect(next.commands.map((command) => command.sessionId)).toEqual(["session-24"]);
    expect(next.hasMore).toBe(false);
}, 6_000);

test("@core pooled background pages respect the slowest source cursor", async () => {
    const row = (sessionId: string) => ({ sessionId, processId: "p-crow", command: "echo crow", pid: 1, startedAt: 1, workspace: "/deck" });
    const host = { backgroundCommands: async (request: { after?: { sessionId: string } }) => request.after === undefined
        ? { commands: [], runningCount: 1, unavailable: 1, hasMore: true, nextCursor: { sessionId: "session-23", processId: "\uffff" } }
        : { commands: [row("session-30")], runningCount: 1, unavailable: 0, hasMore: false },
    } as unknown as SessionEndpoint;
    const worker = { backgroundCommands: async (request: { after?: { sessionId: string } }) => ({
        commands: request.after === undefined ? [row("session-10"), row("session-50")] : [row("session-50")],
        runningCount: 2, unavailable: 0, hasMore: false,
    }) } as unknown as SessionEndpoint;
    const router = new HostRouter({ host, worker, hostSocket: "/host", workerSocket: "/worker", buildId: "test" });
    const first = await router.backgroundCommands({ action: "list", limit: 50 }) as BackgroundCommandPage;
    expect(first.commands.map((item) => item.sessionId)).toEqual(["session-10"]);
    expect(first.nextCursor).toEqual({ sessionId: "session-23", processId: "\uffff" });
    const second = await router.backgroundCommands({ action: "list", limit: 50, after: first.nextCursor }) as BackgroundCommandPage;
    expect(second.commands.map((item) => item.sessionId)).toEqual(["session-30", "session-50"]);
    expect(second.hasMore).toBe(false);
});

test("background rows identify chat sessions without the sidebar", async () => {
    const id = "session-crow";
    const registry = {
        agents: new Map([[id, { backgroundCommands: 1, store: { name: () => "Crow", path: "/deck/session" }, agent: { workspace: "/deck/session.files" } }]]),
        processRegistry: { listBackground: () => [{ processId: "p-crow", command: "echo crow", pid: 1, startedAt: 1 }] },
    } as unknown as AgentRegistry;
    const page = await backgroundCommands(registry, { action: "list", limit: 50 }) as BackgroundCommandPage;
    expect(page.commands[0]).toMatchObject({ sessionId: id, chat: true });
});

test("background protocol correlates overlapping requests and validates bounds", async () => {
    const sent: string[] = [];
    const client = new HostProtocolClient((frame) => sent.push(frame));
    const list = client.backgroundCommands({ action: "list", limit: 0 });
    const read = client.backgroundCommands({ action: "read", sessionId: "crow", processId: "p-crow" });
    const first = JSON.parse(sent[0]!);
    const second = JSON.parse(sent[1]!);
    expect(parseHostRequest(sent[0]!)).toEqual(first);
    expect(parseHostRequest(JSON.stringify({ ...first, request: { action: "list", limit: 51 } }))).toBeUndefined();
    expect(parseHostRequest(JSON.stringify({ ...second, request: { ...second.request, processId: "\u0000" } }))).toBeUndefined();
    client.feed(`${JSON.stringify({ type: "background_commands_result", request_id: second.request_id, result: {
        processId: "p-crow", command: "sleep 1", pid: 1, status: "running", elapsedMs: 10, output: "ready",
    } })}\n`);
    client.feed(`${JSON.stringify({ type: "background_commands_result", request_id: first.request_id, result: {
        commands: [], runningCount: 1, hasMore: false, unavailable: 0,
    } })}\n`);
    expect((await list).result).toMatchObject({ runningCount: 1 });
    expect((await read).result).toMatchObject({ processId: "p-crow", output: "ready" });
});
