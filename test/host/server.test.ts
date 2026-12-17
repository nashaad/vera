import { afterEach, expect, spyOn } from "bun:test";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    rmSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import * as fsPromises from "node:fs/promises";
import { createConnection, createServer, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHostLockfile } from "../../src/host/lockfile.ts";
import { connectHost } from "../../src/host/connection.ts";
import { listExtensionCommandsThroughHost } from "../../src/host/extension-command-list-client.ts";
import { attachAgent } from "../../src/host/attached-client.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_AGENT_OVERVIEW, HOST_CAPABILITY_AGENT_SESSION_PATH } from "../../src/host/capabilities.ts";
import { historyPageFromEntries } from "../../src/host/history-page.ts";
import { startHostServer } from "../../src/host/server.ts";
import { UNIX_SOCKET_PATH_LIMIT } from "../../src/host/startup-failure.ts";
import { sessionScratchDir } from "../../src/engine/run-turn.ts";
import { runScheduleOperationThroughHost } from "../../src/host/schedule-client.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import {
    HOST_MIN_COMPATIBLE_PROTOCOL_VERSION,
    HOST_PROTOCOL_VERSION,
    requestHostShutdownForReplacement,
    requestHostShutdownIfIdle,
    requestHostStop,
} from "../../src/host/protocol.ts";
import {
    HOST_CAPABILITIES,
    HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT,
    HOST_CAPABILITY_STOP_WAIT,
} from "../../src/host/capabilities.ts";
import { cutStopWaitThroughHost } from "../../src/host/stop-wait-cut-client.ts";
import { StopWhenIdle, type StopWaitTarget } from "../../src/host/stop-when-idle.ts";
import { UserFacingError } from "../../src/user-facing-error.ts";
import { socketTest } from "../support/socket-probe.ts";

const temporaryDirectories: string[] = [];

socketTest(
    "a history waiting behind a socket write is skipped when superseded",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("main", "/work/one");
        const listeners = new Set<() => void>();
        let agents = [summary({ id: "main", kind: "interactive", status: "idle" })];
        const blocked = Promise.withResolvers<Socket>();
        const captured = Promise.withResolvers<void>();
        let armCapture = false;
        const originalAttach = agent.attach.bind(agent);
        agent.attach = (...args) => {
            const attachment = originalAttach(...args);
            const receivePending = attachment.receivePending;
            return {
                ...attachment,
                receivePending: async (signal) => {
                    const pending = await receivePending(signal);
                    if (armCapture && pending.type === "history") captured.resolve();
                    return pending;
                },
            };
        };
        const originalWrite = Socket.prototype.write;
        let blockedSocket: Socket | undefined;
        const writeSpy = spyOn(Socket.prototype, "write").mockImplementation(function (this: Socket, ...args) {
            const result = Reflect.apply(originalWrite, this, args) as boolean;
            const chunk = args[0];
            if (blockedSocket === undefined && typeof chunk === "string"
                && chunk.includes('"type":"background_agents"')) {
                blockedSocket = this;
                blocked.resolve(this);
                return false;
            }
            return result;
        });
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            readExtensionState: () => ({ "test.extension": { value: 1 } }),
            listAgents: () => agents,
            onRosterChanged: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            expect(await connection.receive()).toMatchObject({ type: "attached" });
            expect(await connection.receive()).toMatchObject({
                type: "history", extensionState: { "test.extension": { value: 1 } },
            });
            armCapture = true;
            agents = [agents[0]!, summary({ id: "child", parent_id: "main", status: "working" })];
            for (const listener of listeners) listener();
            const socket = await blocked.promise;
            agent.engine.send({ type: "history", entries: [{ kind: "assistant", text: "old" }], seq: 0 });
            await captured.promise;
            agent.engine.send({ type: "status", state: "working", seq: 1 });
            agent.engine.send({ type: "history", entries: [{ kind: "assistant", text: "new" }], seq: 1 });
            socket.emit("drain");
            expect(await connection.receive()).toMatchObject({ type: "background_agents" });
            expect(await connection.receive()).toMatchObject({ type: "status", state: "working", seq: 1 });
            expect(await connection.receive()).toMatchObject({ type: "history", entries: [{ text: "new" }], seq: 1 });
        } finally {
            blockedSocket?.emit("drain");
            writeSpy.mockRestore();
            connection.close();
            agent.close();
            await server.close();
        }
    },
    10_000,
);

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

socketTest(
    "shutdown-if-idle is identity-bound, fences work, and refuses busy hosts",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        let idle = false;
        let shutdownAccepted = false;
        const shutdownNotified = Promise.withResolvers<void>();
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            pid: 101,
            startedAt: "2026-07-17T12:00:00.123Z",
            canShutdown: () => idle,
            onShutdownAccepted: () => {
                shutdownAccepted = true;
                shutdownNotified.resolve();
            },
        });
        try {
            expect(await requestHostShutdownIfIdle(socketPath, {
                pid: 999,
                started_at: server.identity.started_at,
            })).toEqual({
                type: "shutdown_if_idle_refused",
                reason: "identity_mismatch",
            });
            expect(await requestHostShutdownIfIdle(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION - 1,
            )).toEqual({
                type: "shutdown_if_idle_refused",
                reason: "requester_not_newer",
            });
            expect(await requestHostShutdownIfIdle(
                socketPath,
                server.identity,
            )).toEqual({
                type: "shutdown_if_idle_refused",
                reason: "busy",
            });
            expect(await requestHostShutdownIfIdle(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION + 1,
            )).toEqual({
                type: "shutdown_if_idle_refused",
                reason: "busy",
            });

            idle = true;
            expect(await requestHostShutdownIfIdle(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION + 1,
            )).toEqual({
                type: "shutdown_if_idle_accepted",
                pid: 101,
                started_at: server.identity.started_at,
            });
            await shutdownNotified.promise;
            expect(shutdownAccepted).toBeTrue();

            const blocked = await connectHost({ socketPath });
            try {
                await blocked.send({
                    type: "create_agent",
                    workspace: "/work/blocked",
                });
                await expect(blocked.receive()).rejects.toThrow();
            } finally {
                blocked.close();
            }
        } finally {
            await server.close();
        }
    },
);

socketTest(
    "shutdown-if-idle refuses while a client is attached",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            canShutdown: () => true,
        });
        const attached = await connectHost({ socketPath });
        try {
            await attached.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            await attached.receive();
            await attached.receive();
            expect(await requestHostShutdownIfIdle(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION + 1,
            )).toEqual({
                type: "shutdown_if_idle_refused",
                reason: "busy",
            });

            await attached.send({ type: "detach" });
            await attached.receive();
            attached.close();
            await Bun.sleep(0);
            expect(await requestHostShutdownIfIdle(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION + 1,
            )).toMatchObject({ type: "shutdown_if_idle_accepted" });
        } finally {
            attached.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "replacement evicts attached clients only when resident work is idle",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        let replaceable = false;
        let accepted = false;
        const shutdownNotified = Promise.withResolvers<void>();
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            canReplace: () => replaceable,
            onShutdownAccepted: () => {
                accepted = true;
                shutdownNotified.resolve();
            },
        });
        const attached = await connectHost({ socketPath });
        try {
            await attached.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            await attached.receive();
            await attached.receive();
            expect(await requestHostShutdownForReplacement(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION + 1,
            )).toEqual({
                type: "shutdown_for_replacement_refused",
                reason: "busy",
            });

            replaceable = true;
            expect(await requestHostShutdownForReplacement(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION + 1,
            )).toMatchObject({
                type: "shutdown_for_replacement_accepted",
                pid: server.identity.pid,
            });
            await shutdownNotified.promise;
            expect(accepted).toBeTrue();
            await attached.send({ type: "prompt", content: "too late" });
            await expect(attached.receive()).rejects.toThrow();
        } finally {
            attached.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "same-protocol replacement is accepted when resident work is idle",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            canReplace: () => true,
        });
        try {
            expect(await requestHostShutdownForReplacement(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION - 1,
            )).toEqual({
                type: "shutdown_for_replacement_refused",
                reason: "requester_not_newer",
            });
            expect(await requestHostShutdownForReplacement(
                socketPath,
                server.identity,
            )).toMatchObject({
                type: "shutdown_for_replacement_accepted",
                pid: server.identity.pid,
            });
        } finally {
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "replacement preserves schedule and extension terminal outcomes",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        let finishSchedule: (() => void) | undefined;
        let finishExtension: (() => void) | undefined;
        const scheduleStarted = Promise.withResolvers<void>();
        const extensionStarted = Promise.withResolvers<void>();
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            canReplace: () => true,
            runScheduleOperation: async () => {
                scheduleStarted.resolve();
                await new Promise<void>((resolve) => {
                    finishSchedule = resolve;
                });
                return { schedule_id: "daily" };
            },
            listExtensionCommands: () => [{
                name: "wait",
                description: "Wait",
                usage: "/wait",
                source: "test.extension",
            }],
            runExtensionCommand: async () => {
                extensionStarted.resolve();
                await new Promise<void>((resolve) => {
                    finishExtension = resolve;
                });
                return {
                    version: 1,
                    source: "test.extension/wait",
                    body: { kind: "text", text: "done" },
                };
            },
        });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            await client.receive();
            const scheduled = runScheduleOperationThroughHost(socketPath, {
                action: "show",
                id: "daily",
            });
            const extension = client.runExtensionCommand("wait", "");
            await Promise.all([
                scheduleStarted.promise,
                extensionStarted.promise,
            ]);
            expect(await requestHostShutdownForReplacement(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION + 1,
            )).toEqual({
                type: "shutdown_for_replacement_refused",
                reason: "busy",
            });
            finishSchedule?.();
            expect(await scheduled).toEqual({ schedule_id: "daily" });
            expect(await requestHostShutdownForReplacement(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION + 1,
            )).toEqual({
                type: "shutdown_for_replacement_refused",
                reason: "busy",
            });
            finishExtension?.();
            expect(await extension).toMatchObject({
                body: { kind: "text", text: "done" },
            });
            expect(await requestHostShutdownForReplacement(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION + 1,
            )).toMatchObject({
                type: "shutdown_for_replacement_accepted",
                pid: server.identity.pid,
            });
        } finally {
            finishSchedule?.();
            finishExtension?.();
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "replacement proceeds after an extension discovery failure is delivered",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const discoveryStarted = Promise.withResolvers<void>();
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            canReplace: () => true,
            listExtensionCommands: () => {
                discoveryStarted.resolve();
                throw new Error("broken registry");
            },
        });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            await client.receive();
            const failed = client.runExtensionCommand("wait", "").then(
                () => undefined,
                (error: unknown) => error,
            );
            await discoveryStarted.promise;
            expect(await failed).toMatchObject({
                message: "Extension commands are unavailable",
                reason: "unavailable",
            });
            expect(await requestHostShutdownForReplacement(
                socketPath,
                server.identity,
                HOST_PROTOCOL_VERSION + 1,
            )).toMatchObject({
                type: "shutdown_for_replacement_accepted",
                pid: server.identity.pid,
            });
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "host listens privately, publishes its identity, and becomes stale on close",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const lockPath = join(directory, "host.json");
        const lockfile = createHostLockfile({ socketPath, path: lockPath });
        const server = await startHostServer({
            socketPath,
            lockPath,
            pid: 101,
            startedAt: "2026-07-17T12:00:00.123Z",
        });

        try {
            expect(statSync(directory).mode & 0o777).toBe(0o700);
            expect(statSync(socketPath).mode & 0o777).toBe(0o600);
            expect(await lockfile.read()).toEqual(server.lock);
        } finally {
            await server.close();
        }

        expect(await lockfile.read()).toBeUndefined();
    },
);

socketTest(
    "host replaces a stale socket left by an unclean exit",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        writeFileSync(socketPath, "stale socket placeholder");

        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
        });
        try {
            const connection = await connectHost({ socketPath });
            await connection.send({ type: "host_identity" });
            expect(await connection.receive()).toEqual({
                type: "host_identity",
                pid: server.identity.pid,
                started_at: server.identity.started_at,
                protocol_version: HOST_PROTOCOL_VERSION,
                minimum_compatible_protocol_version:
                    HOST_MIN_COMPATIBLE_PROTOCOL_VERSION,
                build_id: server.identity.build_id,
                role: "host",
            });
            connection.close();
        } finally {
            await server.close();
        }
    },
);

socketTest(
    "host reports an invalid attached command before closing",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            await connection.receive();
            await connection.receive();
            await connection.send({ type: "future_command" });
            expect(await connection.receive()).toEqual({
                type: "protocol_error",
                reason: "unsupported_or_invalid_command",
            });
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "an attached client reads the live background command count of its own agent",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const asked: string[] = [];
        const answers: Array<number | undefined> = [4, 0, undefined];
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
            findAgent: () => agent,
            readBackgroundCommandCount: (agentId) => {
                asked.push(agentId);
                return answers.shift();
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({
                type: "attach",
                agent_id: agent.id,
                requested_capabilities: [
                    HOST_CAPABILITY_AGENT_HISTORY_PAGING,
                    HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT,
                ],
            });
            expect(await connection.receive()).toMatchObject({
                type: "attached",
                capabilities: [
                    HOST_CAPABILITY_AGENT_HISTORY_PAGING,
                    HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT,
                ],
            });
            await connection.receive();
            for (const [requestId, expected] of [["count-1", 4], ["count-2", 0], ["count-3", undefined]] as const) {
                await connection.send({ type: "read_background_command_count", request_id: requestId });
                expect(await connection.receive()).toEqual({
                    type: "background_command_count",
                    request_id: requestId,
                    ...(expected === undefined ? {} : { count: expected }),
                });
            }
            expect(asked).toEqual(["agent-1", "agent-1", "agent-1"]);
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "a background command count request without the negotiated capability is refused",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        let asked = 0;
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
            findAgent: () => agent,
            readBackgroundCommandCount: () => {
                asked += 1;
                return 1;
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({
                type: "attach",
                agent_id: agent.id,
                requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
            });
            await connection.receive();
            await connection.receive();
            await connection.send({ type: "read_background_command_count", request_id: "count-1" });
            expect(await connection.receive()).toEqual({
                type: "protocol_error",
                reason: "unsupported_or_invalid_command",
            });
            expect(asked).toBe(0);
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "two concurrent starters produce one live host",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const attempts = await Promise.allSettled([
            startHostServer({
                socketPath,
                lockPath: join(directory, "first.json"),
            }),
            startHostServer({
                socketPath,
                lockPath: join(directory, "second.json"),
            }),
        ]);
        const started = attempts.filter(
            (result) => result.status === "fulfilled",
        );
        expect(attempts.map((result) => result.status).sort()).toEqual([
            "fulfilled",
            "rejected",
        ]);
        if (started[0]?.status !== "fulfilled") {
            throw new Error("Expected one host to start");
        }

        try {
            const connection = await connectHost({ socketPath });
            await connection.send({ type: "host_identity" });
            expect(await connection.receive()).toMatchObject({
                type: "host_identity",
                pid: process.pid,
            });
            connection.close();
        } finally {
            await started[0].value.close();
        }
    },
);

socketTest(
    "host lists resident agents without attaching",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            listAgents: () => [{
                id: "agent-1",
                workspace: "/work/one",
                session_path: "/sessions/agent-1.jsonl",
                kind: "background",
                status: "waiting",
                live: true,
            }],
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "list_agents" });
            expect(await connection.receive()).toEqual({
                type: "agent_list",
                agents: [{
                    id: "agent-1",
                    workspace: "/work/one",
                    session_path: "/sessions/agent-1.jsonl",
                    kind: "background",
                    status: "waiting",
                    live: true,
                }],
                total: 1,
            });
        } finally {
            connection.close();
            await server.close();
        }
    },
);

socketTest(
    "host refreshes every catalog without attaching",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        let asked = 0;
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            refreshCatalogs: async () => {
                asked += 1;
                return [{ provider: "outrider_t1", models: 1 }];
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "refresh_catalogs" });
            expect(await connection.receive()).toEqual({
                type: "refresh_catalogs_result",
                outcomes: [{ provider: "outrider_t1", models: 1 }],
            });
            expect(asked).toBe(1);
        } finally {
            connection.close();
            await server.close();
        }
    },
);

socketTest(
    "host answers an override update with the settings, or says why it cannot",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const seen: unknown[] = [];
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            updateOverrides: async (patch, workspace) => {
                seen.push([patch, workspace]);
                return patch !== null && patch.contextLimit === 7 ? undefined : { model: "m" };
            },
        });
        try {
            const first = await connectHost({ socketPath });
            await first.send({ type: "override_settings_update", patch: { contextLimit: 65_536 }, workspace: "/w" });
            expect(await first.receive()).toEqual({ type: "override_settings_update", settings: { model: "m" } });
            first.close();
            const second = await connectHost({ socketPath });
            await second.send({ type: "override_settings_update", patch: { contextLimit: 7 } });
            expect(await second.receive()).toEqual({ type: "override_settings_update_failed", reason: "unavailable" });
            second.close();
            expect(seen).toEqual([[{ contextLimit: 65_536 }, "/w"], [{ contextLimit: 7 }, undefined]]);
        } finally {
            await server.close();
        }
    },
);

socketTest(
    "host says unavailable for an override update when it has no writer",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({ socketPath, lockPath: join(directory, "host.json") });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "override_settings_update", patch: null });
            expect(await connection.receive()).toEqual({ type: "override_settings_update_failed", reason: "unavailable" });
        } finally {
            connection.close();
            await server.close();
        }
    },
);

socketTest(
    "host creates and resumes agents through one ready response shape",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const created = new ResidentAgent("created", "/work/created");
        const resumed = new ResidentAgent("resumed", "/work/resumed");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            createAgent: async (options) => {
                expect(options).toEqual({
                    workspace: "/work/created",
                    approvalMode: "readonly",
                    writeRoots: ["/work/shared"],
                    readRoots: ["/work/reference"],
                });
                return created;
            },
            resumeAgent: async (sessionPath) => {
                expect(sessionPath).toBe("/sessions/resumed.jsonl");
                return resumed;
            },
        });
        try {
            const createConnection = await connectHost({ socketPath });
            try {
                await createConnection.send({
                    type: "create_agent",
                    workspace: "/work/created",
                    approval_mode: "readonly",
                    write_roots: ["/work/shared"],
                    read_roots: ["/work/reference"],
                });
                expect(await createConnection.receive()).toEqual({
                    type: "agent_ready",
                    agent_id: "created",
                    workspace: "/work/created",
                });
            } finally {
                createConnection.close();
            }

            const resumeConnection = await connectHost({ socketPath });
            try {
                await resumeConnection.send({
                    type: "resume_agent",
                    session_path: "/sessions/resumed.jsonl",
                });
                expect(await resumeConnection.receive()).toEqual({
                    type: "agent_ready",
                    agent_id: "resumed",
                    workspace: "/work/resumed",
                });
            } finally {
                resumeConnection.close();
            }
        } finally {
            created.close();
            resumed.close();
            await server.close();
        }
    },
);

socketTest(
    "host reports an agent startup failure without exposing internals",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const failures: Array<{
            readonly operation: "create" | "resume";
            readonly error: unknown;
        }> = [];
        const failure = new Error("private failure");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            createAgent: () => Promise.reject(failure),
            onAgentStartFailure: (operation, error) => {
                failures.push({ operation, error });
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({
                type: "create_agent",
                workspace: "/missing",
            });
            expect(await connection.receive()).toEqual({
                type: "agent_start_failed",
                operation: "create",
            });
            expect(failures).toEqual([{
                operation: "create",
                error: failure,
            }]);
        } finally {
            connection.close();
            await server.close();
        }
    },
);

socketTest(
    "@core a client create_agent naming an agent the new-session list leaves out is refused",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const created = new ResidentAgent("created", "/work/created");
        let creates = 0;
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            readNewSessionAgents: async () => ({
                startsOn: "default",
                agents: [{ name: "crow", scope: "system", writable: false }],
                notices: [],
            }),
            createAgent: async () => {
                creates += 1;
                return created;
            },
        });
        try {
            const hidden = await connectHost({ socketPath });
            try {
                await hidden.send({ type: "create_agent", workspace: "/work/created", agent: "coordinator" });
                expect(await hidden.receive()).toMatchObject({ type: "agent_start_failed", operation: "create" });
                expect(creates).toBe(0);
            } finally {
                hidden.close();
            }
            const listed = await connectHost({ socketPath });
            try {
                await listed.send({ type: "create_agent", workspace: "/work/created", agent: "crow" });
                expect(await listed.receive()).toMatchObject({ type: "agent_ready", agent_id: "created" });
                expect(creates).toBe(1);
            } finally {
                listed.close();
            }
        } finally {
            created.close();
            await server.close();
        }
    },
);

socketTest(
    "attached sends session id and path only to a client that negotiated session-path, and omits the path for ephemeral sessions",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const durable = new ResidentAgent("agent-durable", "/work/one", { sessionPath: "/vera/sessions/agent-durable.jsonl" });
        const ephemeral = new ResidentAgent("agent-ephemeral", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: (agentId) => [durable, ephemeral].find((agent) => agent.id === agentId),
            capabilities: [HOST_CAPABILITY_AGENT_SESSION_PATH],
        });
        try {
            const attachOnce = async (agentId: string, requested: readonly string[]) => {
                const connection = await connectHost({ socketPath });
                try {
                    await connection.send({ type: "attach", agent_id: agentId, requested_capabilities: requested });
                    return await connection.receive() as Record<string, unknown>;
                } finally {
                    connection.close();
                }
            };
            const durableNegotiated = await attachOnce(durable.id, [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_AGENT_SESSION_PATH]);
            expect(durableNegotiated).toMatchObject({
                type: "attached",
                session_id: "agent-durable",
                session_path: "/vera/sessions/agent-durable.jsonl",
            });
            const durableNotRequested = await attachOnce(durable.id, [HOST_CAPABILITY_AGENT_HISTORY_PAGING]);
            expect(durableNotRequested).not.toHaveProperty("session_id");
            expect(durableNotRequested).not.toHaveProperty("session_path");
            const ephemeralNegotiated = await attachOnce(ephemeral.id, [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_AGENT_SESSION_PATH]);
            expect(ephemeralNegotiated.session_id).toBe("agent-ephemeral");
            expect(ephemeralNegotiated).not.toHaveProperty("session_path");
        } finally {
            durable.close();
            ephemeral.close();
            await server.close();
        }
    },
);

socketTest(
    "host attaches a socket to one resident agent until detach",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: (agentId) => agentId === agent.id ? agent : undefined,
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            expect(await connection.receive()).toEqual({
                type: "attached",
                agent_id: agent.id,
                workspace: "/work/one",
                scratch_directory: sessionScratchDir(agent.id),
                background_agents: {
                    running: 0,
                    children: [],
                    has_parent: false,
                },
                capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
            });
            expect(await connection.receive()).toEqual({
                type: "history",
                entries: [],
                seq: 0,
                page: { pageVersion: 1, hasMore: false },
            });

            await connection.send({ type: "prompt", content: "hello" });
            expect(await agent.engine.receive()).toEqual({
                type: "prompt",
                content: "hello",
            });
            agent.engine.send({
                type: "assistant_delta",
                text: "hi",
                seq: 1,
            });
            expect(await connection.receive()).toEqual({
                type: "assistant_delta",
                text: "hi",
                seq: 1,
            });

            await connection.send({ type: "detach" });
            expect(await connection.receive()).toEqual({ type: "detached" });
            connection.close();

            const reattached = await connectHost({ socketPath });
            try {
                await reattached.send({
                    type: "attach",
                    agent_id: agent.id,
                    requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
                });
                expect(await reattached.receive()).toMatchObject({
                    type: "attached",
                    agent_id: agent.id,
                });
                expect(await reattached.receive()).toEqual({
                    type: "history",
                    entries: [],
                    seq: 0,
                    page: { pageVersion: 1, hasMore: false },
                    status: "working",
                });
                expect(await reattached.receive()).toEqual({
                    type: "assistant_delta",
                    text: "hi",
                    seq: 1,
                });
            } finally {
                reattached.close();
            }
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "host routes extension commands privately without forwarding to the engine",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const calls: unknown[] = [];
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: (agentId) => agentId === agent.id ? agent : undefined,
            readExtensionState: (id) => ({ "test.extension": { session: id, amount: 3 } }),
            listExtensionCommands: () => [{
                name: "hello",
                description: "Say hello",
                usage: "/hello [name]",
                source: "test.extension",
            }],
            runExtensionCommand: async (
                name,
                argumentsText,
                workspace,
                signal,
            ) => {
                calls.push({ name, argumentsText, workspace, signal });
                return {
                    version: 1,
                    source: "test.extension/hello",
                    body: { kind: "text", text: `Hello ${argumentsText}` },
                };
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            await connection.receive();
            await connection.receive();

            await connection.send({
                type: "list_extension_commands",
                request_id: "list-1",
            });
            expect(await connection.receive()).toEqual({
                type: "extension_command_list",
                request_id: "list-1",
                commands: [{
                    name: "hello",
                    description: "Say hello",
                    usage: "/hello [name]",
                    source: "test.extension",
                }],
            });

            await connection.send({
                type: "run_extension_command",
                request_id: "run-1",
                command: "hello",
                arguments_text: "Nash",
            });
            expect(await connection.receive()).toEqual({
                type: "extension_command_result",
                request_id: "run-1",
                result: {
                    version: 1,
                    source: "test.extension/hello",
                    body: { kind: "text", text: "Hello Nash" },
                    extensionState: { "test.extension": { session: "agent-1", amount: 3 } },
                },
            });
            expect(calls).toHaveLength(1);
            expect(calls[0]).toMatchObject({
                name: "hello",
                argumentsText: "Nash",
                workspace: "/work/one",
            });
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "a failed resident keeps its host control channel until detach",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        agent.fail("worker-killed", "Resident agent stopped unexpectedly");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            readExtensionState: (id) => ({ "test.extension": { session: id, amount: 3 } }),
            listExtensionCommands: () => [{
                name: "hello",
                description: "Say hello",
                usage: "/hello",
                source: "test.extension",
            }],
        });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            expect(client.failed).toBeTrue();
            expect(await client.receive()).toMatchObject({
                type: "history",
                entries: [],
            });
            expect(await client.receive()).toMatchObject({
                type: "agent_failed",
                failureId: "worker-killed",
            });
            expect(await client.listExtensionCommands()).toEqual([{
                name: "hello",
                description: "Say hello",
                usage: "/hello",
                source: "test.extension",
            }]);
            await client.detach();
            expect(client.closed).toBeTrue();
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "a pooled worker forwards unattached extension discovery to the host",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const forwarded: unknown[] = [];
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            listExtensionCommands: () => {
                throw new Error("worker must not list commands");
            },
            forwardHostRequest: async (request, send) => {
                forwarded.push(request);
                await send({
                    type: "extension_command_list",
                    request_id: "list-1",
                    commands: [{ name: "budget", description: "Budget", usage: "/budget", source: "vera.budget" }],
                });
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "list_extension_commands", request_id: "list-1" });
            expect(await connection.receive()).toMatchObject({
                type: "extension_command_list",
                request_id: "list-1",
                commands: [{ name: "budget", source: "vera.budget" }],
            });
            expect(forwarded).toEqual([{ type: "list_extension_commands", request_id: "list-1" }]);
            await expect(connection.receive()).rejects.toThrow();
        } finally {
            connection.close();
            await server.close();
        }
    },
);

socketTest(
    "unattached extension discovery rejects a response for another request",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            forwardHostRequest: async (_request, send) => {
                await send({
                    type: "extension_command_list",
                    request_id: "another-request",
                    commands: [],
                });
            },
        });
        try {
            await expect(listExtensionCommandsThroughHost(socketPath))
                .rejects.toThrow("Host sent an invalid extension response");
        } finally {
            await server.close();
        }
    },
);

socketTest(
    "host reports extension discovery failure without an attachment",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            listExtensionCommands: () => {
                throw new Error("broken registry");
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await expect(listExtensionCommandsThroughHost(socketPath)).rejects.toMatchObject({
                name: "ExtensionCommandError",
                source: "vera.extensions",
                reason: "unavailable",
                message: "Extension commands are unavailable",
            });
            await connection.send({ type: "list_extension_commands", request_id: "list-1" });
            expect(await connection.receive()).toEqual({
                type: "extension_command_failed",
                request_id: "list-1",
                failure: {
                    source: "vera.extensions",
                    reason: "unavailable",
                    message: "Extension commands are unavailable",
                },
            });
            await expect(connection.receive()).rejects.toThrow();
        } finally {
            connection.close();
            await server.close();
        }
    },
);

socketTest(
    "host keeps an attachment usable when extension discovery fails",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            listExtensionCommands: () => {
                throw new Error("broken registry");
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            await connection.receive();
            await connection.receive();

            await connection.send({
                type: "list_extension_commands",
                request_id: "list-1",
            });
            expect(await connection.receive()).toEqual({
                type: "extension_command_failed",
                request_id: "list-1",
                failure: {
                    source: "vera.extensions",
                    reason: "unavailable",
                    message: "Extension commands are unavailable",
                },
            });

            await connection.send({ type: "prompt", content: "still here" });
            expect(await agent.engine.receive()).toEqual({
                type: "prompt",
                content: "still here",
            });
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "host disconnects a client that floods extension requests",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const signals: AbortSignal[] = [];
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            listExtensionCommands: () => [],
            runExtensionCommand: (_name, _arguments, _workspace, signal) => {
                signals.push(signal);
                return new Promise(() => undefined);
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            await connection.receive();
            await connection.receive();

            for (let index = 0; index < 17; index += 1) {
                await connection.send({
                    type: "run_extension_command",
                    request_id: `run-${index}`,
                    command: "wait",
                    arguments_text: "",
                });
            }
            await expect(connection.receive()).rejects.toThrow();
            await Bun.sleep(0);
            expect(signals).toHaveLength(16);
            expect(signals.every((signal) => signal.aborted)).toBeTrue();
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "host rejects an unknown agent without affecting known agents",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: (agentId) => agentId === agent.id ? agent : undefined,
        });
        const missing = await connectHost({ socketPath });
        try {
            await missing.send({ type: "attach", agent_id: "missing", requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            expect(await missing.receive()).toEqual({
                type: "attach_failed",
                agent_id: "missing",
                reason: "not_found",
            });
            missing.close();

            const known = await connectHost({ socketPath });
            try {
                await known.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
                expect(await known.receive()).toMatchObject({
                    type: "attached",
                    workspace: "/work/one",
                });
                await known.receive();
                await known.send({ type: "detach" });
                expect(await known.receive()).toEqual({ type: "detached" });
            } finally {
                known.close();
            }
        } finally {
            missing.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "host reports a lazy attach load failure as unavailable",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => Promise.reject(new Error("corrupt session")),
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: "broken", requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            expect(await connection.receive()).toEqual({
                type: "attach_failed",
                agent_id: "broken",
                reason: "unavailable",
            });
        } finally {
            connection.close();
            await server.close();
        }
    },
);

socketTest(
    "socket loss detaches the timeline owner",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one", {
            createAttachmentId: () => "owner-a",
        });
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            await connection.receive();
            await connection.receive();
            connection.close();

            expect(await Promise.race([
                agent.engine.receive(),
                Bun.sleep(500).then(() => ({ type: "timed_out" as const })),
            ])).toEqual({
                type: "timeline_owner_detached",
                ownerId: "owner-a",
            });
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "host reports a closed resident agent as unavailable",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        agent.close();
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            expect(await connection.receive()).toEqual({
                type: "attach_failed",
                agent_id: agent.id,
                reason: "unavailable",
            });
            connection.close();
        } finally {
            connection.close();
            await server.close();
        }
    },
);

socketTest(
    "host disconnects a client that fills an agent command queue",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one", {
            maxPendingCommands: 1,
        });
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: agent.id, requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            await connection.receive();
            await connection.receive();
            await connection.send({ type: "prompt", content: "first" });
            await connection.send({ type: "prompt", content: "overflow" });
            await expect(connection.receive()).rejects.toThrow();

            expect(await agent.engine.receive()).toEqual({
                type: "prompt",
                content: "first",
            });
            const survivingClient = agent.attach();
            await survivingClient.receive();
            survivingClient.send({ type: "prompt", content: "still alive" });
            expect(await agent.engine.receive()).toEqual({
                type: "timeline_owner_detached",
                ownerId: expect.any(String),
            });
            expect(await agent.engine.receive()).toEqual({
                type: "prompt",
                content: "still alive",
            });
            survivingClient.detach();
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "closing an old host does not unlink a replacement socket",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const oldHost = await startHostServer({
            socketPath,
            lockPath: join(directory, "old.json"),
        });
        unlinkSync(socketPath);
        const replacement = createServer();
        await new Promise<void>((resolve, reject) => {
            replacement.once("error", reject);
            replacement.listen(socketPath, resolve);
        });
        try {
            await oldHost.close();
            expect(statSync(socketPath).isSocket()).toBeTrue();
        } finally {
            await new Promise<void>((resolve, reject) => {
                replacement.close((error) => error === undefined
                    ? resolve()
                    : reject(error));
            });
        }
    },
);

socketTest(
    "@core host removes its own socket and private bind path on close",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({ socketPath, lockPath: join(directory, "host.json") });
        try {
            expect(readdirSync(directory).sort()).toEqual(["host.json", "host.sock"]);
            expect(statSync(socketPath).mode & 0o777).toBe(0o600);
        } finally {
            await server.close();
        }
        expect(existsSync(socketPath)).toBeFalse();
        expect(readdirSync(directory)).toEqual(["host.json"]);
    },
);

socketTest(
    "host removes its socket and private bind path when startup fails",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        await expect(startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            onListening: async () => { throw new Error("startup failed"); },
        })).rejects.toThrow("startup failed");
        expect(readdirSync(directory)).toEqual([]);
    },
);

socketTest(
    "host cleans up when socket publication fails",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const originalLink = fsPromises.link;
        const linkSpy = spyOn(fsPromises, "link").mockImplementation(async (existingPath, newPath) => {
            if (newPath === socketPath) throw new Error("publication failed");
            await originalLink(existingPath, newPath);
        });
        try {
            await expect(startHostServer({ socketPath, lockPath: join(directory, "host.json") }))
                .rejects.toThrow("publication failed");
            expect(readdirSync(directory)).toEqual([]);
        } finally {
            linkSpy.mockRestore();
        }
    },
);

socketTest(
    "host accepts a socket path at the platform limit",
    async () => {
        const directory = temporaryHostDirectory();
        const padding = UNIX_SOCKET_PATH_LIMIT - 1 - Buffer.byteLength(join(directory, "host.sock")) - 1;
        const socketDirectory = join(directory, "x".repeat(padding));
        mkdirSync(socketDirectory);
        const socketPath = join(socketDirectory, "host.sock");
        expect(Buffer.byteLength(socketPath)).toBe(UNIX_SOCKET_PATH_LIMIT - 1);
        const server = await startHostServer({ socketPath, lockPath: join(directory, "host.json") });
        try {
            const connection = await connectHost({ socketPath });
            try {
                await connection.send({ type: "host_identity" });
                expect(await connection.receive()).toMatchObject({ type: "host_identity", pid: process.pid });
            } finally {
                connection.close();
            }
            expect(readdirSync(socketDirectory)).toEqual(["host.sock"]);
        } finally {
            await server.close();
        }
        expect(readdirSync(socketDirectory)).toEqual([]);
    },
);

socketTest(
    "host accepts a short socket name at the platform limit",
    async () => {
        const directory = temporaryHostDirectory();
        const padding = UNIX_SOCKET_PATH_LIMIT - 1 - Buffer.byteLength(join(directory, "s")) - 1;
        const socketDirectory = join(directory, "x".repeat(padding));
        mkdirSync(socketDirectory);
        const socketPath = join(socketDirectory, "s");
        expect(Buffer.byteLength(socketPath)).toBe(UNIX_SOCKET_PATH_LIMIT - 1);
        const server = await startHostServer({ socketPath, lockPath: join(directory, "host.json") });
        try {
            const connection = await connectHost({ socketPath });
            try {
                await connection.send({ type: "host_identity" });
                expect(await connection.receive()).toMatchObject({ type: "host_identity", pid: process.pid });
            } finally {
                connection.close();
            }
        } finally {
            await server.close();
        }
        expect(readdirSync(socketDirectory)).toEqual([]);
    },
);

socketTest(
    "host recovers a crashed listener without private bind leftovers",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const lockPath = join(directory, "host.json");
        const moduleUrl = new URL("../../src/host/server.ts", import.meta.url).href;
        const script = `import { startHostServer } from ${JSON.stringify(moduleUrl)};
            await startHostServer({ socketPath: ${JSON.stringify(socketPath)}, lockPath: ${JSON.stringify(lockPath)}, buildId: "test" });
            process.kill(process.pid, "SIGKILL");`;
        const home = temporaryHostDirectory();
        const child = Bun.spawn([process.execPath, "-e", script], {
            env: { ...process.env, HOME: home, VERA_HOME: home },
            stdout: "ignore",
            stderr: "pipe",
        });
        try {
            await child.exited;
            const stderr = await new Response(child.stderr).text();
            expect({ signal: child.signalCode, stderr }).toEqual({ signal: "SIGKILL", stderr: "" });
            expect(readdirSync(directory).sort()).toEqual(["host.json", "host.sock"]);
            const server = await startHostServer({ socketPath, lockPath });
            try {
                const connection = await connectHost({ socketPath });
                try {
                    await connection.send({ type: "host_identity" });
                    expect(await connection.receive()).toMatchObject({ type: "host_identity", pid: process.pid });
                } finally {
                    connection.close();
                }
            } finally {
                await server.close();
            }
            expect(readdirSync(directory)).toEqual(["host.json"]);
        } finally {
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
            await child.exited;
        }
    },
);

function temporaryHostDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-host-server-"));
    temporaryDirectories.push(directory);
    return directory;
}

socketTest(
    "a startup failure written for a user keeps its words",
    async () => {
        // The generic line is right for internal failures and wrong for this
        // one: a missing credential is something only the user can fix, and the
        // message already says how.
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            createAgent: () =>
                Promise.reject(
                    new UserFacingError(
                        "No credentials for provider openrouter. Connect it from the model pane (ctrl+e).",
                    ),
                ),
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({
                type: "create_agent",
                workspace: "/missing",
            });
            expect(await connection.receive()).toEqual({
                type: "agent_start_failed",
                operation: "create",
                reason:
                    "No credentials for provider openrouter. Connect it from the model pane (ctrl+e).",
            });
        } finally {
            connection.close();
            await server.close();
        }
    },
);

socketTest(
    "an interactive attach includes roster changes made while its lease opens",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("main", "/work/one");
        const opened = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const listeners = new Set<() => void>();
        let agents: RegisteredAgentSummary[] = [
            summary({ id: "main", kind: "interactive", status: "idle" }),
        ];
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: (agentId) => agentId === agent.id ? agent : undefined,
            listAgents: () => agents,
            onRosterChanged: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
            attachmentCoordinator: {
                open: async () => {
                    opened.resolve();
                    await release.promise;
                    return "lease";
                },
                detach: async () => [],
                abandon: async () => {},
                ready: async () => [],
                release: async () => ({ remaining: 0, rootsToStop: [] }),
                closeIfReady: async () => ({ status: "not_found" }),
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({
                type: "attach", agent_id: "main", attachment_kind: "interactive", client_id: "client-1",
                requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
            });
            await opened.promise;
            agents = [
                agents[0]!,
                summary({ id: "child", parent_id: "main", title: "research", status: "working" }),
            ];
            for (const listener of listeners) listener();
            release.resolve();
            expect(await connection.receive()).toMatchObject({
                type: "attached",
                background_agents: { running: 1, children: ["research"], has_parent: false },
            });
            expect(await connection.receive()).toMatchObject({ type: "history" });
            agents = [
                agents[0]!,
                summary({ id: "child", parent_id: "main", title: "research", status: "idle" }),
            ];
            for (const listener of listeners) listener();
            expect(await connection.receive()).toEqual({
                type: "background_agents", running: 0, children: [], has_parent: false,
            });
        } finally {
            release.resolve();
            connection.close();
            agent.close();
            await server.close();
        }
    },
    10_000,
);

socketTest(
    "the host pushes background work on attach and on every change",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("main", "/work/one");
        let agents: RegisteredAgentSummary[] = [
            summary({ id: "main", kind: "interactive", status: "idle" }),
        ];
        const listeners = new Set<() => void>();
        const changeRoster = (next: RegisteredAgentSummary[]): void => {
            agents = next;
            for (const listener of listeners) {
                listener();
            }
        };
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: (agentId) => agentId === agent.id ? agent : undefined,
            listAgents: () => agents,
            onRosterChanged: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: "main", requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            expect(await connection.receive()).toMatchObject({
                type: "attached",
                background_agents: {
                    running: 0,
                    children: [],
                    has_parent: false,
                },
            });
            expect(await connection.receive()).toMatchObject({
                type: "history",
            });

            // Spawned.
            changeRoster([
                agents[0]!,
                summary({
                    id: "child",
                    parent_id: "main",
                    title: "research",
                    status: "working",
                }),
            ]);
            expect(await connection.receive()).toEqual({
                type: "background_agents",
                running: 1,
                children: ["research"],
                has_parent: false,
            });

            // A change that says nothing about background work sends nothing,
            // which the next assertion proves by reading the change after it.
            changeRoster([...agents]);

            // Finished its turn.
            changeRoster([
                agents[0]!,
                summary({
                    id: "child",
                    parent_id: "main",
                    title: "research",
                    status: "idle",
                }),
            ]);
            expect(await connection.receive()).toEqual({
                type: "background_agents",
                running: 0,
                children: [],
                has_parent: false,
            });

            // Adopted: the attached session is now somebody's child.
            changeRoster([
                summary({
                    id: "main",
                    kind: "interactive",
                    status: "idle",
                    parent_id: "other",
                }),
            ]);
            expect(await connection.receive()).toEqual({
                type: "background_agents",
                running: 0,
                children: [],
                has_parent: true,
            });

            // Trashed: the parent row went with it.
            changeRoster([
                summary({ id: "main", kind: "interactive", status: "idle" }),
            ]);
            expect(await connection.receive()).toEqual({
                type: "background_agents",
                running: 0,
                children: [],
                has_parent: false,
            });
        } finally {
            connection.close();
            await server.close();
        }
    },
);

socketTest(
    "the host stops pushing background work once the client detaches",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("main", "/work/one");
        const listeners = new Set<() => void>();
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: (agentId) => agentId === agent.id ? agent : undefined,
            listAgents: () => [
                summary({ id: "main", kind: "interactive", status: "idle" }),
            ],
            onRosterChanged: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: "main", requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING] });
            await connection.receive();
            await connection.receive();
            expect(listeners.size).toBe(1);
            await connection.send({ type: "detach" });
            expect(await connection.receive()).toEqual({ type: "detached" });
            expect(listeners.size).toBe(0);
        } finally {
            connection.close();
            await server.close();
        }
    },
);

function summary(
    fields: {
        readonly id: string;
        readonly status: RegisteredAgentSummary["status"];
        readonly kind?: RegisteredAgentSummary["kind"];
        readonly parent_id?: string;
        readonly title?: string;
    },
): RegisteredAgentSummary {
    return {
        id: fields.id,
        workspace: "/work/one",
        session_path: `/sessions/${fields.id}.jsonl`,
        kind: fields.kind ?? "background",
        status: fields.status,
        live: fields.status === "working" || fields.status === "waiting",
        ...(fields.parent_id === undefined
            ? {}
            : { parent_id: fields.parent_id }),
        ...(fields.title === undefined ? {} : { title: fields.title }),
    };
}

socketTest(
    "host refuses an oversized frame and keeps serving the connection",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            limits: { maxRequestBytes: 1_024 },
        });
        // The client's own guard sits at the default ceiling, so the server's
        // handling of an oversized frame is only reachable past it.
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({
                type: "host_identity",
                pad: "a".repeat(4_096),
            });
            expect(await connection.receive()).toMatchObject({
                type: "protocol_error",
                reason: "frame_too_large",
            });
            expect(connection.closed).toBe(false);
        } finally {
            connection.close();
            await server.close();
        }
    },
);

socketTest(
    "host accepts a frame that takes longer than the idle timeout to arrive",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            limits: { requestIdleMs: 100, requestCeilingMs: 10_000 },
        });
        const socket = createConnection(socketPath);
        try {
            const frame = JSON.stringify({ type: "host_identity" });
            const received = new Promise<string>((resolve, reject) => {
                let text = "";
                socket.on("data", (chunk: Buffer) => {
                    text += chunk.toString("utf8");
                    if (text.includes("\n")) resolve(text);
                });
                socket.once("error", reject);
            });
            await new Promise<void>((resolve) =>
                socket.once("connect", resolve)
            );
            // One byte every 50ms: the whole frame takes far longer than the
            // 100ms idle timer, and none of the gaps between bytes does.
            for (const character of `${frame}\n`.split("")) {
                socket.write(character);
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
            expect(await received).toContain("host_identity");
        } finally {
            socket.destroy();
            await server.close();
        }
    },
);

socketTest(
    "host reads a request that waited out a stall longer than the idle timeout",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            limits: { requestIdleMs: 100, requestCeilingMs: 10_000 },
        });
        const waiting = createConnection(socketPath);
        let stalling: ReturnType<typeof createConnection> | undefined;
        try {
            const reply = new Promise<string>((resolve, reject) => {
                let text = "";
                waiting.on("data", (chunk: Buffer) => {
                    text += chunk.toString("utf8");
                    if (text.includes("\n")) resolve(text);
                });
                waiting.once("close", () => {
                    reject(new Error("host closed the connection before replying"));
                });
                waiting.once("error", reject);
            });
            await new Promise<void>((resolve) =>
                waiting.once("connect", resolve)
            );
            // Lets the host accept the waiting connection and arm its idle timer.
            await new Promise((resolve) => setTimeout(resolve, 10));
            stalling = createConnection(socketPath);
            stalling.on("error", () => {});
            // Writes from an I/O callback, then blocks past the idle timeout.
            // The loop runs the expired idle timer before it reads the request.
            stalling.once("connect", () => {
                waiting.write(`${JSON.stringify({ type: "host_identity" })}\n`);
                Bun.sleepSync(400);
            });
            expect(await reply).toContain("host_identity");
        } finally {
            waiting.destroy();
            stalling?.destroy();
            await server.close();
        }
    },
);

socketTest(
    "host drops a client that dribbles bytes under the idle timeout",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            limits: { requestIdleMs: 200, requestCeilingMs: 400 },
        });
        const socket = createConnection(socketPath);
        let drip: ReturnType<typeof setInterval> | undefined;
        try {
            await new Promise<void>((resolve, reject) => {
                socket.once("connect", () => {
                    socket.write("{\"type\":");
                    drip = setInterval(() => socket.write(" "), 50);
                });
                socket.once("close", resolve);
                socket.once("error", reject);
            });
        } finally {
            clearInterval(drip);
            socket.destroy();
            await server.close();
        }
    },
    3_000,
);

socketTest(
    "host sends a tail page and serves an older page to a paging client",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const entries = transcriptEntries(500);
        const agent = new ResidentAgent("agent-1", "/work/one", {
            historyPageSource: (before) => historyPageFromEntries(entries, before),
        });
        agent.engine.send({
            type: "history",
            entries,
            seq: 0,
        });
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
            findAgent: () => agent,
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({
                type: "attach",
                agent_id: agent.id,
                requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
            });
            expect(await connection.receive()).toMatchObject({
                type: "attached",
                agent_id: agent.id,
                capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
            });
            const tail = await connection.receive() as {
                readonly type: string;
                readonly entries: readonly { readonly id?: string }[];
                readonly page?: {
                    readonly hasMore: boolean;
                    readonly olderBefore?: string;
                };
                readonly seq?: number;
            };
            expect(tail.type).toBe("history");
            expect(tail.entries).toHaveLength(240);
            expect(tail.entries[0]?.id).toBe("message-260#0");
            expect(tail.page).toMatchObject({
                hasMore: true,
                olderBefore: "message-260#0",
            });
            expect(tail.seq).toBe(0);

            await connection.send({
                type: "history_page",
                request_id: "page-1",
                before: tail.page!.olderBefore!,
            });
            const page = await connection.receive() as {
                readonly type: string;
                readonly request_id: string;
                readonly before: string;
                readonly entries: readonly { readonly id?: string }[];
                readonly page: {
                    readonly hasMore: boolean;
                    readonly tailId?: string;
                };
                readonly seq?: number;
            };
            expect(page.type).toBe("history_page");
            expect(page.request_id).toBe("page-1");
            expect(page.before).toBe("message-260#0");
            expect(page.entries).toHaveLength(240);
            expect(page.entries[0]?.id).toBe("message-20#0");
            expect(page.page.tailId).toBe("message-259#0");
            expect(page.seq).toBeUndefined();
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "host serves an on-demand session overview with the request's page bounds",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const requests: { readonly sourceOffset: number; readonly sourceLimit: number; readonly editLimit: number }[] = [];
        const agent = new ResidentAgent("agent-1", "/work/one", {
            overviewSource: (request) => {
                requests.push(request);
                return {
                    sources: [{ id: "image-1", name: "crow.png" }],
                    sourceTotal: 9,
                    editedPaths: ["src/a.ts"],
                    editedPathTotal: 2,
                };
            },
        });
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_AGENT_OVERVIEW],
            findAgent: () => agent,
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({
                type: "attach",
                agent_id: agent.id,
                requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_AGENT_OVERVIEW],
            });
            expect(await connection.receive()).toMatchObject({
                type: "attached",
                capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_AGENT_OVERVIEW],
            });
            await connection.receive();
            await connection.send({
                type: "session_overview",
                request_id: "overview-1",
                source_offset: 8,
                source_limit: 8,
                edit_limit: 1_000,
            });
            expect(await connection.receive()).toEqual({
                type: "session_overview",
                request_id: "overview-1",
                sources: [{ id: "image-1", name: "crow.png" }],
                source_total: 9,
                edited_paths: ["src/a.ts"],
                edited_path_total: 2,
            });
            expect(requests).toEqual([{ sourceOffset: 8, sourceLimit: 8, editLimit: 1_000 }]);
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "@core host refuses an attach that does not request history paging",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "attach", agent_id: agent.id });
            expect(await connection.receive()).toEqual({
                type: "attach_failed",
                agent_id: agent.id,
                reason: "history_paging_required",
            });
            expect(agent.attached).toBe(false);
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "@core host refuses a second page while one is pending",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        let calls = 0;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const fallback = {
            kind: "page" as const,
            entries: [{ kind: "assistant" as const, id: "older#0", text: "older" }],
            page: {
                pageVersion: 1,
                hasMore: false,
                headId: "message-0",
                tailId: "older#0",
            },
        };
        const agent = new ResidentAgent("agent-1", "/work/one", {
            historyPageSource: async () => {
                calls += 1;
                await gate;
                return fallback;
            },
        });
        agent.engine.send({
            type: "history",
            entries: transcriptEntries(1),
            seq: 0,
        });
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
            findAgent: () => agent,
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({
                type: "attach",
                agent_id: agent.id,
                requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
            });
            await connection.receive();
            await connection.receive();
            await connection.send({
                type: "history_page",
                request_id: "page-1",
                before: "outside#0",
            });
            const deadline = Date.now() + 2_000;
            while (calls < 1 && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            expect(calls).toBe(1);

            await connection.send({
                type: "history_page",
                request_id: "page-2",
                before: "outside#0",
            });
            expect(await connection.receive()).toEqual({
                type: "history_page_failed",
                request_id: "page-2",
                reason: "busy",
            });

            release();
            expect(await connection.receive()).toMatchObject({
                type: "history_page",
                request_id: "page-1",
            });
            expect(calls).toBe(1);
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

function transcriptEntries(count: number): readonly {
    readonly kind: "assistant";
    readonly id: string;
    readonly text: string;
}[] {
    return Array.from({ length: count }, (_, index) => ({
        kind: "assistant" as const,
        id: `message-${index}#0`,
        text: `message ${index}`,
    }));
}

socketTest(
    "stop_host streams waiting targets and stops once they end, with identity and availability refusals",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const unavailable = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            pid: 102,
            startedAt: "2026-07-17T12:00:00.123Z",
        });
        try {
            expect(await requestHostStop(socketPath, unavailable.identity, () => undefined))
                .toMatchObject({ type: "refused", reason: "unavailable" });
        } finally {
            await unavailable.close();
        }

        let waiting: StopWaitTarget[] = [{ session_id: "s1", name: "build", status: "working" }];
        let stopped = 0;
        const control = new StopWhenIdle({
            waitingOn: () => waiting,
            onStopped: () => {
                stopped += 1;
            },
            pollIntervalMs: 5,
        });
        const socketPathWithControl = join(directory, "host-stop.sock");
        const server = await startHostServer({
            socketPath: socketPathWithControl,
            lockPath: join(directory, "host-stop.json"),
            pid: 103,
            startedAt: "2026-07-17T12:00:00.123Z",
            stopWhenIdle: control,
        });
        try {
            expect(await requestHostStop(socketPathWithControl, { pid: 999, started_at: server.identity.started_at }, () => undefined))
                .toMatchObject({ type: "refused", reason: "identity_mismatch" });

            const seen: StopWaitTarget[][] = [];
            const pending = requestHostStop(socketPathWithControl, server.identity, (targets) => {
                seen.push([...targets]);
                if (seen.length === 1) {
                    waiting = [{ session_id: "s1", name: "build", status: "working" }, { session_id: "s2", name: null, status: "queued" }];
                }
            });
            await new Promise((resolve) => setTimeout(resolve, 60));
            waiting = [];
            expect(await pending).toEqual({ type: "stopped" });
            expect(seen[0]).toEqual([{ session_id: "s1", name: "build", status: "working" }]);
            expect(seen.at(-1)).toEqual([
                { session_id: "s1", name: "build", status: "working" },
                { session_id: "s2", name: null, status: "queued" },
            ]);
            expect(stopped).toBe(1);
        } finally {
            await server.close().catch(() => undefined);
        }
    },
);

type HostConnection = Awaited<ReturnType<typeof connectHost>>;

socketTest(
    "attached clients that ask for stop-wait get the open wait, its change, and its clearing",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("main", "/work/one");
        const agents = [summary({ id: "main", kind: "interactive", status: "idle" })];
        let waiting: StopWaitTarget[] = [{ session_id: "s1", name: "build", status: "working" }];
        const control = new StopWhenIdle({
            waitingOn: () => waiting,
            onStopped: () => undefined,
            pollIntervalMs: 5,
        });
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: (agentId) => agentId === agent.id ? agent : undefined,
            listAgents: () => agents,
            onRosterChanged: () => () => undefined,
            capabilities: HOST_CAPABILITIES,
            stopWhenIdle: control,
        });
        const attachWithStopWait = async (): Promise<HostConnection> => {
            const connection = await connectHost({ socketPath });
            await connection.send({
                type: "attach",
                agent_id: "main",
                requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_STOP_WAIT],
            });
            return connection;
        };
        const receiveType = async (
            connection: HostConnection,
            type: string,
        ): Promise<Record<string, unknown>> => {
            for (;;) {
                const message = await connection.receive() as Record<string, unknown>;
                if (message.type === type) return message;
            }
        };
        const first = await attachWithStopWait();
        try {
            await receiveType(first, "attached");
            await receiveType(first, "history");

            const pending = requestHostStop(socketPath, server.identity, () => undefined);
            expect(await receiveType(first, "host_stop_wait")).toEqual({
                type: "host_stop_wait",
                kind: "stop",
                waiting_on: waiting,
            });

            const late = await attachWithStopWait();
            try {
                await receiveType(late, "attached");
                expect(await receiveType(late, "host_stop_wait")).toMatchObject({
                    type: "host_stop_wait",
                    kind: "stop",
                });
            } finally {
                late.close();
            }

            waiting = [];
            expect(await receiveType(first, "host_stop_wait_cleared")).toEqual({
                type: "host_stop_wait_cleared",
                reason: "stopped",
            });
            expect(await pending).toEqual({ type: "stopped" });
        } finally {
            first.close();
            await server.close().catch(() => undefined);
        }
    },
);

socketTest(
    "cut_stop_wait refuses with no wait, and cuts each waited session on request",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host-cut.sock");
        const cuts: string[] = [];
        let waiting: StopWaitTarget[] = [{ session_id: "s1", name: "build", status: "working" }];
        const control = new StopWhenIdle({
            waitingOn: () => waiting,
            cutSession: async (id) => {
                cuts.push(id);
                return true;
            },
            onStopped: () => undefined,
            pollIntervalMs: 5,
        });
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host-cut.json"),
            pid: 104,
            startedAt: "2026-07-17T12:00:00.123Z",
            stopWhenIdle: control,
        });
        try {
            expect(await cutStopWaitThroughHost(socketPath)).toMatchObject({
                type: "cut_stop_wait_refused",
                reason: "no_wait",
            });

            const pending = requestHostStop(socketPath, server.identity, () => undefined);
            await new Promise((resolve) => setTimeout(resolve, 30));
            expect(await cutStopWaitThroughHost(socketPath)).toEqual({
                type: "cut_stop_wait_done",
                cut: ["s1"],
                failed: [],
            });
            expect(cuts).toEqual(["s1"]);
            waiting = [];
            expect(await pending).toEqual({ type: "stopped" });
        } finally {
            await server.close().catch(() => undefined);
        }
    },
);
