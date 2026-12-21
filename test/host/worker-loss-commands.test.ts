import { Database } from "bun:sqlite";
import { afterEach, expect, mock, spyOn } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { attachAgent, type AttachedAgentClient } from "../../src/host/attached-client.ts";
import type { WorkerHealth } from "../../src/host/pool/in-process.ts";
import * as supervisor from "../../src/host/pool/supervisor.ts";
import { RunningCommandTracker } from "../../src/host/running-commands.ts";
import { ProcessObservationCoordinator } from "../../src/host/process-observations.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { readProcessGroupSnapshot, type ProcessGroupMember } from "../../src/process-group.ts";
import { defaultInboxPath } from "../../src/store/inbox.ts";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";

type Host = Awaited<ReturnType<typeof startResidentHost>>;

interface BashCall {
    readonly command: string;
    readonly yield_after: number;
}

interface CommandRow {
    readonly process_id: string;
    readonly executor_id: string;
    readonly pid: number;
}

interface PooledHost {
    readonly home: string;
    readonly host: Host;
    readonly ownerId: string;
    readonly ownerSocket: string;
    readonly workers: supervisor.SessionWorkerSupervisor[];
}

const BACKGROUND_SLEEP: BashCall = { command: "sleep 60", yield_after: 0 };
const FINISHES_AT_ONCE: BashCall = { command: "printf done", yield_after: 2 };
const POOLED_TEST_TIMEOUT_MS = 30_000;

afterEach(() => {
    mock.restore();
});

pooledTest("@core a pooled worker loss stops its background command and replaces the worker", async () => {
    await withPooledHost(BACKGROUND_SLEEP, async (pool) => {
        await runTurn(pool, "Start the background command.");
        const [command] = commandRows(pool.home);
        expect(commandRows(pool.home)).toHaveLength(1);
        expect(liveGroupMembers(command!.pid).some((member) => member.pid === command!.pid)).toBe(true);

        const replacement = await killWorkerAndAwaitReplacement(pool);

        await waitFor(() => commandRows(pool.home).length === 0);
        expect(liveGroupMembers(command!.pid)).toEqual([]);
        expect(replacement.state).toBe("replaced");
        expect(replacement.pid).not.toBe(replacement.oldPid);
        expect(scalar(pool.home, "SELECT COUNT(*) AS count FROM producer_entries WHERE producer_source = 'vera.process-observation'"))
            .toBe(0);
    });
});

pooledTest("@core a background command that exits by itself leaves no running command row", async () => {
    const started = spyOn(RunningCommandTracker.prototype, "started");
    await withPooledHost(FINISHES_AT_ONCE, async (pool) => {
        await runTurn(pool, "Print a word.");
        await waitFor(() => started.mock.calls.length > 0);
        await waitFor(() => commandRows(pool.home).length === 0);
        expect(commandRows(pool.home)).toEqual([]);
    });
});

pooledTest("@core a failed observation interruption still ends in a replaced worker", async () => {
    spyOn(ProcessObservationCoordinator.prototype, "interruptExecutor").mockImplementation(async () => {
        throw new Error("crow interrupt refused");
    });
    await withPooledHost(BACKGROUND_SLEEP, async (pool) => {
        await runTurn(pool, "Start the background command.");
        const replacement = await killWorkerAndAwaitReplacement(pool);
        expect(replacement.state).toBe("replaced");
        expect(replacement.pid).not.toBe(replacement.oldPid);
        expect(replacement.reason).not.toBe("recovery_observations_pending");
    });
});

pooledTest("@core a command that cannot be stopped still ends in a replaced worker", async () => {
    spyOn(RunningCommandTracker.prototype, "stopLost").mockImplementation(async () => 1);
    await withPooledHost(BACKGROUND_SLEEP, async (pool) => {
        await runTurn(pool, "Start the background command.");
        const replacement = await killWorkerAndAwaitReplacement(pool);
        expect(replacement.state).toBe("replaced");
        expect(replacement.pid).not.toBe(replacement.oldPid);
        expect(replacement.reason).not.toBe("recovery_commands_pending");
    });
});

interface Replacement {
    readonly state: WorkerHealth["state"];
    readonly pid: number | undefined;
    readonly oldPid: number;
    readonly reason: string | undefined;
}

async function killWorkerAndAwaitReplacement(pool: PooledHost): Promise<Replacement> {
    const oldPid = slotZero(pool).pid!;
    const lost = pool.workers.find((worker) => worker.pid === oldPid)!;
    expect(lost).toBeDefined();
    lost.kill();
    await lost.exited;
    await waitFor(() => {
        const slot = slotZero(pool);
        return slot.pid !== undefined && slot.pid !== oldPid && slot.state !== "starting" && slot.state !== "unavailable";
    });
    const slot = slotZero(pool);
    return { state: slot.state, pid: slot.pid, oldPid, reason: slot.reason };
}

function slotZero(pool: PooledHost): WorkerHealth {
    return pool.host.health.workers![0]!;
}

async function withPooledHost(call: BashCall, body: (pool: PooledHost) => Promise<void>): Promise<void> {
    await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "worker-loss-commands-"));
    const stub = bashCallModel(call);
    const workers: supervisor.SessionWorkerSupervisor[] = [];
    const startSupervisor = supervisor.startSessionWorkerSupervisor;
    spyOn(supervisor, "startSessionWorkerSupervisor").mockImplementation(async (options) => {
        const worker = await startSupervisor(options);
        workers.push(worker);
        return worker;
    });
    let host: Host | undefined;
    try {
        host = await startResidentHost({
            home, processWorker: true, skipStartupDiscovery: true,
            config: {
                schema_version: 1 as const, provider: "stub", model: "stub-model",
                approval_mode: "full_access" as const, curated_models_url: "",
                providers: { stub: { protocol: "openai-chat" as const, base_url: `http://127.0.0.1:${stub.port}/v1`, credential: "none" as const } },
            },
        });
        const owner = await createAgentThroughHost(host.server.socketPath, home);
        await body({ home, host, ownerId: owner.id, ownerSocket: owner.location!.socket_path, workers });
    } finally {
        for (const row of commandRows(home)) killGroup(row.pid);
        const workerPids = workers.map((worker) => worker.pid);
        await host?.close();
        stub.stop(true);
        try {
            for (const pid of workerPids) expect(() => process.kill(pid, 0)).toThrow();
        } finally {
            await rm(home, { recursive: true, force: true });
        }
    }
}

async function runTurn(pool: PooledHost, content: string): Promise<void> {
    const client = await attachAgent({ socketPath: pool.ownerSocket, agentId: pool.ownerId });
    try {
        expect((await client.receive()).type).toBe("history");
        await client.send({ type: "prompt", content });
        await readToFinished(client);
    } finally {
        client.close();
    }
}

function bashCallModel(call: BashCall): ReturnType<typeof Bun.serve> {
    let requests = 0;
    return Bun.serve({
        hostname: "127.0.0.1", port: 0,
        async fetch(request) {
            if (!new URL(request.url).pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
            const titling = (await request.clone().text()).includes("Write a title for this conversation");
            if (!titling) requests += 1;
            const isToolTurn = !titling && requests === 1;
            const delta = isToolTurn ? { role: "assistant", tool_calls: [{
                index: 0, id: "bash-call", type: "function", function: {
                    name: "bash", arguments: JSON.stringify(call),
                },
            }] } : { role: "assistant", content: "Command handled." };
            const chunk = {
                id: "stub", object: "chat.completion.chunk", model: "stub-model",
                choices: [{ index: 0, delta, finish_reason: isToolTurn ? "tool_calls" : "stop" }],
            };
            return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
                headers: { "content-type": "text/event-stream" },
            });
        },
    });
}

async function readToFinished(client: AttachedAgentClient): Promise<unknown[]> {
    const updates: unknown[] = [];
    while (true) {
        const update = await client.receive(AbortSignal.timeout(10_000));
        updates.push(update);
        if (update.type === "turn_finished") return updates;
    }
}

function commandRows(home: string): CommandRow[] {
    return withInbox(home, (database) => database.query<CommandRow, []>(
        "SELECT process_id, executor_id, pid FROM running_commands ORDER BY process_id",
    ).all());
}

function scalar(home: string, sql: string): number {
    return withInbox(home, (database) => database.query<{ count: number }, []>(sql).get()!.count);
}

function withInbox<T>(home: string, read: (database: Database) => T): T {
    const database = new Database(defaultInboxPath(home), { readonly: true });
    try {
        return read(database);
    } finally {
        database.close();
    }
}

function liveGroupMembers(pid: number): ProcessGroupMember[] {
    const snapshot = readProcessGroupSnapshot();
    if (snapshot === undefined) throw new Error("Could not read the process list");
    return snapshot.filter((member) => member.group === pid && !/^[ZX]/.test(member.state));
}

function killGroup(pid: number): void {
    try {
        process.kill(-pid, "SIGKILL");
    } catch {
        // Already gone.
    }
}

async function waitFor(predicate: () => boolean | Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!await predicate()) {
        if (Date.now() >= deadline) throw new Error("Worker loss did not settle in time");
        await Bun.sleep(10);
    }
}

function pooledTest(name: string, body: () => Promise<void>): void {
    socketAndLoopbackTest(name, body, POOLED_TEST_TIMEOUT_MS);
}
