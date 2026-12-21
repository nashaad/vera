import { tmpdir } from "node:os";
import { afterEach, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";

import type {
    AgentUpdate,
    ClientCommand,
} from "../../src/engine/protocol.ts";
import {
    AgentAttachError,
    attachAgent,
    ExtensionCommandError,
    HistoryPageRequestError,
    PromptRejectedError,
    type AttachedAgentClient,
} from "../../src/host/attached-client.ts";
import { NO_BACKGROUND_AGENTS } from "../../src/host/background-agents.ts";
import {
    HOST_CAPABILITY_AGENT_ATTACH_RESUME,
    HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE,
    HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT,
    HOST_CAPABILITY_AGENT_HISTORY_PAGING,
    HOST_CAPABILITY_AGENT_REASONING_PROGRESS,
} from "../../src/host/capabilities.ts";
import { HOST_CAPABILITY_SKILL_COMMANDS } from "../../src/host/capabilities.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { historyPageFromEntries } from "../../src/host/history-page.ts";
import { startHostServer } from "../../src/host/server.ts";
import { MAX_FRAME_BYTES } from "../../src/host/connection.ts";
import { EngineEventBus } from "../../src/engine/events.ts";
import { createProtocolEncoder } from "../../src/engine/protocol.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { socketTest } from "../support/socket-probe.ts";

const temporaryDirectories: string[] = [];
const malformedNotice = {
    type: "notice" as const,
    key: "extensions_config",
    count: 1,
    facts: { enabled: true },
};

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

socketTest(
    "attached clients negotiate capabilities on each connection",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: ["agent.branch-options.v1"],
            findAgent: () => agent,
        });
        const client = await attachAgent({
            socketPath,
            agentId: agent.id,
            requestedCapabilities: [
                "agent.future.v1",
                "agent.branch-options.v1",
            ],
        });
        try {
            expect(client.capabilities).toEqual([
                "agent.branch-options.v1",
                HOST_CAPABILITY_AGENT_HISTORY_PAGING,
            ]);
            expect(client.supportsHostCapability("agent.branch-options.v1"))
                .toBe(true);
            expect(client.supportsHostCapability("agent.future.v1"))
                .toBe(false);
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "a client that requests no capability still attaches with history paging",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [HOST_CAPABILITY_AGENT_ATTACH_RESUME],
            findAgent: () => agent,
        });
        const oldClient = await attachAgent({
            socketPath,
            agentId: agent.id,
        });
        try {
            expect(oldClient.capabilities).toEqual([HOST_CAPABILITY_AGENT_HISTORY_PAGING]);
            expect((await oldClient.receive()).type).toBe("history");
        } finally {
            oldClient.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "skill authority crosses only the typed attached-client command",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const events = new EngineEventBus();
        events.subscribe(createProtocolEncoder(agent.engine));
        const router = new InboundCommandRouter(agent.engine, events, {
            listSkills: async () => ({
                skills: [{
                    name: "deploy",
                    description: "Deploy the service.",
                    disableModelInvocation: true,
                }],
                warnings: [],
            }),
            invokeSkill: async () => ({ allowed: true }),
        });
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [HOST_CAPABILITY_SKILL_COMMANDS],
            findAgent: () => agent,
        });
        const client = await attachAgent({
            socketPath,
            agentId: agent.id,
            requestedCapabilities: [HOST_CAPABILITY_SKILL_COMMANDS],
        });
        try {
            expect((await client.receive()).type).toBe("history");
            await client.send({ type: "list_skills", requestId: "skills-1" });
            expect(await client.receive()).toMatchObject({
                type: "skill_catalog",
                requestId: "skills-1",
                skills: [{ name: "deploy" }],
            });

            await client.send({
                type: "invoke_skill",
                requestId: "invoke-1",
                name: "deploy",
                argumentsText: "staging",
            });
            const invokedTurn = router.startTurn();
            expect(await client.receive()).toMatchObject({
                type: "skill_invocation_accepted",
                requestId: "invoke-1",
            });
            const invoked = await invokedTurn;
            expect(invoked.userInvokedSkill).toBe("deploy");
            router.finishTurn();

            await client.send({
                type: "prompt",
                content: "/deploy production",
                userInvokedSkill: "deploy",
            } as unknown as ClientCommand);
            const forged = await router.startTurn();
            expect(forged.userInvokedSkill).toBeUndefined();
            router.finishTurn();
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "attached clients resume after their last accepted sequence",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [HOST_CAPABILITY_AGENT_ATTACH_RESUME],
            findAgent: () => agent,
        });
        const first = await attachAgent({
            socketPath,
            agentId: agent.id,
            requestedCapabilities: [HOST_CAPABILITY_AGENT_ATTACH_RESUME],
        });
        try {
            expect((await first.receive()).type).toBe("history");
            agent.engine.send({
                type: "assistant_delta",
                text: "first",
                seq: 1,
            });
            agent.engine.send({
                type: "assistant_delta",
                text: "second",
                seq: 2,
            });
            expect(await first.receive()).toMatchObject({ seq: 1 });
            expect(first.lastSequence).toBe(1);
            first.close();

            const resumed = await attachAgent({
                socketPath,
                agentId: agent.id,
                requestedCapabilities: [HOST_CAPABILITY_AGENT_ATTACH_RESUME],
                afterSequence: 1,
            });
            try {
                expect(await resumed.receive()).toEqual({
                    type: "assistant_delta",
                    text: "second",
                    seq: 2,
                });
                expect(resumed.lastSequence).toBe(2);
            } finally {
                resumed.close();
            }

            agent.engine.send({
                type: "history",
                entries: [{ kind: "assistant", text: "firstsecond" }],
                seq: 2,
            });
            const rebuilt = await attachAgent({
                socketPath,
                agentId: agent.id,
                requestedCapabilities: [HOST_CAPABILITY_AGENT_ATTACH_RESUME],
                afterSequence: 1,
            });
            try {
                expect(await rebuilt.receive()).toMatchObject({
                    type: "history",
                    seq: 2,
                });
            } finally {
                rebuilt.close();
            }

            await expect(attachAgent({
                socketPath,
                agentId: agent.id,
                requestedCapabilities: [],
                afterSequence: 2,
            })).rejects.toMatchObject({ reason: "unavailable" });
            await expect(attachAgent({
                socketPath,
                agentId: agent.id,
                requestedCapabilities: [HOST_CAPABILITY_AGENT_ATTACH_RESUME],
                afterSequence: 3,
            })).rejects.toMatchObject({ reason: "unavailable" });
        } finally {
            first.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "attached clients require negotiated support for a replay cursor",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, []);
        try {
            await expect(attachAgent({
                socketPath,
                agentId: "agent-1",
                requestedCapabilities: [HOST_CAPABILITY_AGENT_ATTACH_RESUME],
                afterSequence: 4,
            })).rejects.toThrow("invalid attach response");
        } finally {
            await closeServer(server);
        }
    },
);

socketTest(
    "a rejected prompt admission reaches its sender and the attachment stays usable",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({ socketPath, lockPath: join(directory, "host.json"), findAgent: () => agent });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            await client.receive();
            const sending = client.send({ type: "prompt", content: "check the sails" });
            const command = await agent.engine.receive();
            if (command.type !== "prompt" || command.requestId === undefined) throw new Error("missing prompt request ID");
            agent.engine.send({
                type: "prompt_admission", requestId: command.requestId, content: command.content,
                status: "rejected", reason: "Could not save the queued prompt.", seq: 1,
            });
            const rejection = await sending.catch((error: unknown) => error);
            expect(rejection).toBeInstanceOf(PromptRejectedError);
            expect((rejection as PromptRejectedError).reason).toBe("Could not save the queued prompt.");
            agent.engine.send({ type: "assistant_delta", text: "still connected", seq: 2 });
            expect(await client.receive()).toMatchObject({ type: "assistant_delta", text: "still connected" });
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "a host prompt refusal rejects its sender once with a typed reason",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one", {
            turnStartRefusal: () => "This session is blocked.",
        });
        const server = await startHostServer({ socketPath, lockPath: join(directory, "host.json"), findAgent: () => agent });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            await client.receive();
            const rejection = await client.send({ type: "prompt", content: "check the sails" }).catch((error: unknown) => error);
            expect(rejection).toBeInstanceOf(PromptRejectedError);
            expect((rejection as PromptRejectedError).reason).toBe("This session is blocked.");
            agent.engine.send({ type: "assistant_delta", text: "still connected", seq: 1 });
            expect(await client.receive()).toMatchObject({ type: "assistant_delta", text: "still connected" });
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "attached client exchanges typed commands and updates until detach",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
        });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            expect(client.agentId).toBe("agent-1");
            expect(client.workspace).toBe("/work/one");
            expect(await client.receive()).toEqual({
                type: "history",
                entries: [],
                seq: 0,
                page: { pageVersion: 1, hasMore: false },
            });

            const sending = client.send({ type: "prompt", content: "hello" });
            let acknowledged = false;
            void sending.then(() => { acknowledged = true; });
            const command = await agent.engine.receive();
            await Bun.sleep(10);
            expect(acknowledged).toBe(false);
            if (command.type !== "prompt" || command.requestId === undefined) throw new Error("missing prompt request ID");
            expect(command.content).toBe("hello");
            agent.engine.send({ type: "prompt_admission", requestId: command.requestId, content: command.content, status: "accepted", seq: 1 });
            await sending;
            agent.engine.send({
                type: "assistant_delta",
                text: "hi",
                seq: 2,
            });
            expect(await client.receive()).toEqual({
                type: "assistant_delta",
                text: "hi",
                seq: 2,
            });
            agent.engine.send({
                type: "task_notification",
                deliveryId: "completion:child-1",
                sourceAgentId: "child-1",
                content: "The tests pass.",
                seq: 3,
            });
            expect(await client.receive()).toEqual({
                type: "task_notification",
                deliveryId: "completion:child-1",
                sourceAgentId: "child-1",
                content: "The tests pass.",
                seq: 3,
            });

            await client.detach();
            expect(client.closed).toBe(true);
            expect(agent.closed).toBe(false);
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "attached client correlates extension replies beside agent updates",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const completions = new Map<
            string,
            (value: {
                version: 1;
                source: string;
                body: { kind: "text"; text: string };
            }) => void
        >();
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            listExtensionCommands: () => [{
                name: "hello",
                description: "Say hello",
                usage: "/hello [name]",
                source: "test.extension",
            }],
            runExtensionCommand: (_name, argumentsText) =>
                new Promise((resolve) => {
                    completions.set(argumentsText, resolve);
                }),
        });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            expect(await client.receive()).toMatchObject({ type: "history" });
            expect(await client.listExtensionCommands()).toEqual([{
                name: "hello",
                description: "Say hello",
                usage: "/hello [name]",
                source: "test.extension",
            }]);

            const first = client.runExtensionCommand("hello", "first");
            const second = client.runExtensionCommand("hello", "second");
            while (completions.size < 2) {
                await Bun.sleep(1);
            }
            agent.engine.send({
                type: "assistant_delta",
                text: "still streaming",
                seq: 1,
            });
            completions.get("second")?.({
                version: 1,
                source: "test.extension/hello",
                body: { kind: "text", text: "second result" },
            });
            completions.get("first")?.({
                version: 1,
                source: "test.extension/hello",
                body: { kind: "text", text: "first result" },
            });

            expect(await first).toMatchObject({
                body: { text: "first result" },
            });
            expect(await second).toMatchObject({
                body: { text: "second result" },
            });
            expect(await client.receive()).toEqual({
                type: "assistant_delta",
                text: "still streaming",
                seq: 1,
            });
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "attached client returns typed extension failures and remains usable",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            listExtensionCommands: () => [{
                name: "fail",
                description: "Fail once",
                usage: "/fail",
                source: "test.extension",
            }],
            runExtensionCommand: async (_name, argumentsText) => {
                if (argumentsText === "bad") {
                    throw new Error("broken handler");
                }
                if (argumentsText === "blank") {
                    throw new Error(" ");
                }
                return {
                    version: 1,
                    source: "test.extension/fail",
                    body: { kind: "text", text: "recovered" },
                };
            },
        });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            await client.receive();
            await expect(
                client.runExtensionCommand("fail", "bad"),
            ).rejects.toMatchObject({
                name: ExtensionCommandError.name,
                source: "test.extension/fail",
                reason: "handler_failed",
            });
            await expect(
                client.runExtensionCommand("fail", "blank"),
            ).rejects.toThrow("Extension command failed: handler_failed");
            expect(
                await client.runExtensionCommand("fail", "retry"),
            ).toMatchObject({
                body: { text: "recovered" },
            });
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "skipped attached-client updates are recorded in the home runtime log",
    async () => {
        const home = temporaryDirectory();
        const runtime = join(home, "runtime");
        const socketPath = join(runtime, "host.sock");
        mkdirSync(runtime, { recursive: true });
        const server = createServer((socket) => {
            socket.once("data", () => {
                socket.write(`${JSON.stringify({
                    type: "attached",
                    agent_id: "agent-1",
                    workspace: "/work/one",
                    background_agents: NO_BACKGROUND_AGENTS,
                })}\n${JSON.stringify({ type: "history", entries: [], seq: 0 })}\n`);
                for (let index = 1; index <= 103; index += 1) {
                    const seq = index > 3 ? index - 1 : index;
                    const update = index === 1
                        ? { type: `odd type!*${"x".repeat(100)}`, seq, payload: "private-payload-marker" }
                        : index === 2
                        ? { ...malformedNotice, seq }
                        : index === 3
                        ? { type: "unknown_update", payload: "private-payload-marker" }
                        : { type: "unknown_update", seq, payload: "private-payload-marker" };
                    socket.write(`${JSON.stringify(update)}\n`);
                }
                setTimeout(() => {
                    for (let seq = 103; seq <= 107; seq += 1) {
                        socket.write(`${JSON.stringify({ type: "unknown_update", seq, payload: "private-payload-marker" })}\n`);
                    }
                }, 450);
            });
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, resolve);
        });
        const modulePath = new URL("../../src/host/attached-client.ts", import.meta.url).pathname;
        const child = Bun.spawn(["bun", "-e", `
            import { readdir, readFile } from "node:fs/promises";
            import { dirname, join } from "node:path";
            import { attachAgent } from ${JSON.stringify(modulePath)};
            const client = await attachAgent({
                socketPath: process.argv[1], agentId: "agent-1", maxPendingUpdates: 1,
            });
            await client.receive();
            const directory = join(dirname(process.argv[1]), "logs", "clients");
            const deadline = Date.now() + 8_000;
            let complete = false;
            while (Date.now() < deadline && !complete) {
                try {
                    const name = (await readdir(directory)).find((entry) => entry.startsWith("skipped-updates-"));
                    const contents = await readFile(join(directory, name), "utf8");
                    const last = contents.trimEnd().split("\\n").at(-1);
                    complete = JSON.parse(last).count === 8;
                } catch {}
                if (!complete) await new Promise((resolve) => setTimeout(resolve, 25));
            }
            if (!complete || client.lastSequence !== 107 || client.closed) throw new Error("Skipped updates did not complete");
            client.close();
        `, socketPath], {
            env: { ...Bun.env, HOME: home, VERA_HOME: home },
            stdout: "pipe",
            stderr: "pipe",
        });
        try {
            const exitCode = await child.exited;
            const stderr = await new Response(child.stderr).text();
            expect(exitCode, stderr).toBe(0);
            const logDirectory = join(runtime, "logs", "clients");
            const logName = readdirSync(logDirectory).find((name) =>
                /^skipped-updates-.*\.jsonl$/.test(name)
            );
            expect(logName).toBeDefined();
            const contents = readFileSync(join(logDirectory, logName!), "utf8");
            expect(contents).not.toContain("private-payload-marker");
            expect(Buffer.byteLength(contents)).toBeLessThanOrEqual(32 * 1_024);
            const lines = contents.split("\n");
            if (lines.at(-1) === "") lines.pop();
            expect(lines.length).toBeLessThanOrEqual(101);
            const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
            const details = events.filter((event) => event.event === "skipped_agent_update");
            expect(details).toHaveLength(100);
            expect(details[0]).toMatchObject({
                kind: "unknown",
                seq: 1,
                updateType: `odd_type__${"x".repeat(54)}`,
            });
            expect(details[1]).toMatchObject({ kind: "invalid_notice", seq: 2, updateType: "notice" });
            expect(details[2]).toMatchObject({ kind: "unknown", seq: null, updateType: "unknown_update" });
            expect(details.every((event) =>
                typeof event.updateType === "string"
                && event.updateType.length <= 64
                && /^[A-Za-z0-9_.-]+$/.test(event.updateType)
            )).toBe(true);
            expect(events.at(-1)).toMatchObject({
                event: "skipped_agent_updates_suppressed",
                count: 8,
            });
            expect(lines.at(-1)!.length).toBe(127);
            expect(lines.at(-1)!.length).toBeGreaterThan(JSON.stringify(events.at(-1)).length);
        } finally {
            if (child.exitCode === null) child.kill();
            await child.exited;
            await closeServer(server);
        }
    },
);

socketTest(
    "skipped update logging failure does not fail the attached client",
    async () => {
        const home = temporaryDirectory();
        const runtime = join(home, "runtime");
        mkdirSync(join(runtime, "logs"), { recursive: true });
        writeFileSync(join(runtime, "logs", "clients"), "not a directory");
        const socketPath = join(runtime, "host.sock");
        const server = createServer((socket) => {
            socket.once("data", () => {
                socket.write(`${JSON.stringify({
                    type: "attached", agent_id: "agent-1", workspace: "/work/one",
                    background_agents: NO_BACKGROUND_AGENTS,
                })}\n${JSON.stringify({ type: "history", entries: [], seq: 0 })}\n`);
                socket.write(`${JSON.stringify({ type: "unknown_update", seq: 1 })}\n`);
                setTimeout(() => socket.write(`${JSON.stringify({ type: "status", state: "idle", seq: 2 })}\n`), 500);
            });
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, resolve);
        });
        const modulePath = new URL("../../src/host/attached-client.ts", import.meta.url).pathname;
        const child = Bun.spawn(["bun", "-e", `
            import { attachAgent } from ${JSON.stringify(modulePath)};
            const client = await attachAgent({ socketPath: process.argv[1], agentId: "agent-1" });
            await client.receive();
            const update = await client.receive();
            if (update.type !== "status" || update.seq !== 2 || client.lastSequence !== 2 || client.closed) {
                throw new Error("The attachment did not continue after the failed log write");
            }
            client.close();
        `, socketPath], {
            env: { ...Bun.env, HOME: home, VERA_HOME: home },
            stdout: "pipe",
            stderr: "pipe",
        });
        try {
            expect(await child.exited).toBe(0);
            expect(readFileSync(join(runtime, "logs", "clients"), "utf8"))
                .toBe("not a directory");
        } finally {
            if (child.exitCode === null) child.kill();
            await child.exited;
            await closeServer(server);
        }
    },
);

socketTest(
    "an attachment outside the selected home does not write its diagnostic log",
    async () => {
        const home = temporaryDirectory();
        const other = temporaryDirectory();
        const socketPath = join(other, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "history", entries: [], seq: 0 },
            { type: "future_update", seq: 1 },
            { type: "status", state: "idle", seq: 2 },
        ]);
        const modulePath = new URL("../../src/host/attached-client.ts", import.meta.url).pathname;
        const child = Bun.spawn(["bun", "-e", `
            import { attachAgent } from ${JSON.stringify(modulePath)};
            const client = await attachAgent({ socketPath: process.argv[1], agentId: "agent-1" });
            await client.receive();
            const update = await client.receive();
            if (update.type !== "status" || client.lastSequence !== 2) throw new Error("Attachment failed");
            await new Promise((resolve) => setTimeout(resolve, 350));
            client.close();
        `, socketPath], {
            env: { ...Bun.env, HOME: home, VERA_HOME: home },
            stdout: "pipe",
            stderr: "pipe",
        });
        try {
            const exitCode = await child.exited;
            const stderr = await new Response(child.stderr).text();
            expect(exitCode, stderr).toBe(0);
            expect(existsSync(join(home, "runtime", "logs", "clients"))).toBe(false);
        } finally {
            if (child.exitCode === null) child.kill();
            await child.exited;
            await closeServer(server);
        }
    },
);

socketTest(
    "extension replies pass a full agent update queue",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            listExtensionCommands: () => [{
                name: "hello",
                description: "Say hello",
                usage: "/hello",
                source: "test.extension",
            }],
        });
        const client = await attachAgent({
            socketPath,
            agentId: agent.id,
            maxPendingUpdates: 1,
        });
        try {
            expect(await client.listExtensionCommands()).toHaveLength(1);
            expect(await client.receive()).toMatchObject({ type: "history" });
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "agent updates cannot grow the buffer while a control reply is pending",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            listExtensionCommands: () => [],
            runExtensionCommand: (_name, _arguments, _workspace, signal) =>
                new Promise((_resolve, reject) => {
                    signal.addEventListener(
                        "abort",
                        () => reject(new Error("aborted")),
                        { once: true },
                    );
                }),
        });
        const client = await attachAgent({
            socketPath,
            agentId: agent.id,
            maxPendingUpdates: 1,
        });
        try {
            const pending = client.runExtensionCommand("wait", "");
            await Bun.sleep(0);
            agent.engine.send({
                type: "assistant_delta",
                text: "overflow",
                seq: 1,
            });
            await expect(pending).rejects.toThrow(
                "Agent updates exceeded the client buffer",
            );
            expect(client.closed).toBeTrue();
            expect(await client.receive()).toMatchObject({ type: "history" });
            await expect(client.receive()).rejects.toThrow(
                "Agent updates exceeded the client buffer",
            );
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "malformed correlated extension replies reject instead of hanging",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = createServer((socket) => {
            let buffered = "";
            socket.on("data", (chunk: Buffer) => {
                buffered += chunk.toString("utf8");
                while (buffered.includes("\n")) {
                    const newlineAt = buffered.indexOf("\n");
                    const value = JSON.parse(buffered.slice(0, newlineAt)) as {
                        type: string;
                        request_id?: string;
                    };
                    buffered = buffered.slice(newlineAt + 1);
                    if (value.type === "attach") {
                        socket.write(`${JSON.stringify({
                            type: "attached",
                            agent_id: "agent-1",
                            workspace: "/work/one",
                            background_agents: NO_BACKGROUND_AGENTS,
                        })}\n`);
                        socket.write(
                            '{"type":"history","entries":[],"seq":0}\n',
                        );
                    } else if (value.type === "list_extension_commands") {
                        socket.write(`${JSON.stringify({
                            type: "extension_command_list",
                            request_id: value.request_id,
                            commands: [{ name: "INVALID" }],
                        })}\n`);
                    }
                }
            });
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, resolve);
        });
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            await client.receive();
            await expect(client.listExtensionCommands()).rejects.toThrow(
                "Host sent an invalid extension response",
            );
            expect(client.closed).toBeTrue();
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "attached client notices disconnect while update delivery is paused",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = createServer((socket) => {
            socket.once("data", () => {
                socket.end(`${JSON.stringify({
                    type: "attached",
                    agent_id: "agent-1",
                    workspace: "/work/one",
                    background_agents: NO_BACKGROUND_AGENTS,
                })}\n{"type":"history","entries":[],"seq":0}\n${
                    JSON.stringify({
                        type: "assistant_delta",
                        text: "final buffered update",
                        seq: 1,
                    })
                }\n`);
            });
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, resolve);
        });
        const client = await attachAgent({
            socketPath,
            agentId: "agent-1",
            maxPendingUpdates: 1,
        });
        try {
            while (!client.closed) {
                await Bun.sleep(1);
            }
            expect(await client.receive()).toMatchObject({ type: "history" });
            expect(await client.receive()).toEqual({
                type: "assistant_delta",
                text: "final buffered update",
                seq: 1,
            });
            await expect(client.receive()).rejects.toThrow(
                "host connection closed",
            );
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "detaching rejects a pending extension request",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            listExtensionCommands: () => [],
            runExtensionCommand: (_name, _arguments, _workspace, signal) =>
                new Promise((_resolve, reject) => {
                    signal.addEventListener(
                        "abort",
                        () => reject(new Error("aborted")),
                        { once: true },
                    );
                }),
        });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            await client.receive();
            const pending = client.runExtensionCommand("wait", "");
            await Bun.sleep(0);
            await client.detach();
            await expect(pending).rejects.toThrow(
                "Agent attachment is detached",
            );
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "two socket clients receive the same resident update stream",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
        });
        const first = await attachAgent({ socketPath, agentId: agent.id });
        const second = await attachAgent({ socketPath, agentId: agent.id });
        try {
            expect(await first.receive()).toEqual(await second.receive());
            const sending = first.send({ type: "prompt", content: "hello" });
            const command = await agent.engine.receive();
            if (command.type !== "prompt" || command.requestId === undefined) throw new Error("missing prompt request ID");
            expect(command.content).toBe("hello");
            agent.engine.send({ type: "prompt_admission", requestId: command.requestId, content: command.content, status: "accepted", seq: 1 });
            await sending;
            const updates = [
                { type: "user_prompt" as const, content: "hello", seq: 2 },
                { type: "assistant_delta" as const, text: "hi", seq: 3 },
                { type: "turn_finished" as const, seq: 4 },
            ];
            for (const update of updates) {
                agent.engine.send(update);
            }

            const firstUpdates = await receiveUpdates(first, updates.length);
            const secondUpdates = await receiveUpdates(second, updates.length);
            expect(firstUpdates).toEqual(updates);
            expect(secondUpdates).toEqual(firstUpdates);
        } finally {
            first.close();
            second.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "attached client receives a resident failure before disconnect",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
        });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            await client.receive();
            agent.engine.send({
                type: "assistant_delta",
                text: "partial",
                seq: 1,
            });
            agent.fail("failure-1", "Resident agent stopped unexpectedly");

            expect(await client.receive()).toEqual({
                type: "assistant_delta",
                text: "partial",
                seq: 1,
            });
            expect(await client.receive()).toEqual({
                type: "agent_failed",
                failureId: "failure-1",
                detail: "Resident agent stopped unexpectedly",
                seq: 2,
            });
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "attached client reports a typed missing-agent failure",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
        });
        try {
            await expect(attachAgent({
                socketPath,
                agentId: "missing",
            })).rejects.toMatchObject({
                name: AgentAttachError.name,
                reason: "not_found",
            });
        } finally {
            await server.close();
        }
    },
);

socketTest(
    "attached client rejects malformed host updates",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = createServer((socket) => {
            socket.once("data", () => {
                socket.write(`${JSON.stringify({
                    type: "attached",
                    agent_id: "agent-1",
                    workspace: "/work/one",
                    background_agents: NO_BACKGROUND_AGENTS,
                })}\n`);
                socket.write('{"type":"history","entries":[],"seq":0}\n');
                socket.write(
                    '{"type":"assistant_delta","text":"one","seq":1}\n',
                );
                socket.write('{"type":"assistant_delta","seq":2}\n');
            });
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, resolve);
        });
        const client = await attachAgent({
            socketPath,
            agentId: "agent-1",
            maxPendingUpdates: 1,
        });
        try {
            await Bun.sleep(10);
            expect(client.closed).toBe(false);
            expect(await client.receive()).toEqual({
                type: "history",
                entries: [],
                seq: 0,
            });
            expect(await client.receive()).toEqual({
                type: "assistant_delta",
                text: "one",
                seq: 1,
            });
            await expect(client.receive()).rejects.toThrow(
                "Host sent an invalid agent update",
            );
        } finally {
            client.close();
            await new Promise<void>((resolve, reject) => {
                server.close((error) => error === undefined
                    ? resolve()
                    : reject(error));
            });
        }
    },
);

socketTest(
    "attached history skips unknown entries and rejects malformed known entries",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const reasoning = { kind: "reasoning", text: "follow the stars" } as const;
        const server = await scriptedHost(socketPath, [
            { type: "history", entries: [{ kind: "future", text: "ignored" }, reasoning], seq: 0 },
            { type: "history", entries: [{ kind: "reasoning", text: 12 }], seq: 0 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            expect(await client.receive()).toEqual({ type: "history", entries: [reasoning], seq: 0 });
            await expect(client.receive()).rejects.toThrow("Host sent an invalid agent update");
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "attached client rejects a gap after its replay checkpoint",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "history", entries: [], seq: 4 },
            { type: "timeline", requestId: "timeline-1", boundaries: [] },
            { type: "history", entries: [], seq: 4 },
            { type: "assistant_delta", text: "lost an update", seq: 6 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            expect(await client.receive()).toMatchObject({
                type: "history",
                seq: 4,
            });
            expect(await client.receive()).toMatchObject({ type: "timeline" });
            expect(await client.receive()).toMatchObject({
                type: "history",
                seq: 4,
            });
            await expect(client.receive()).rejects.toThrow(
                "Host sent a non-contiguous agent update sequence",
            );
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "attached client rejects a checkpoint jump after replay begins",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "history", entries: [], seq: 4 },
            { type: "assistant_delta", text: "continued", seq: 5 },
            { type: "history", entries: [], seq: 100 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            expect(await client.receive()).toMatchObject({ seq: 4 });
            expect(await client.receive()).toMatchObject({ seq: 5 });
            await expect(client.receive()).rejects.toThrow(
                "Host sent a non-contiguous agent update sequence",
            );
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "attached client requires history before sequenced updates",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "assistant_delta", text: "orphaned", seq: 1 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            await expect(client.receive()).rejects.toThrow(
                "Host sent an agent update before its history checkpoint",
            );
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "attached client rejects duplicate and regressing update sequences",
    async () => {
        for (const invalidSequence of [4, 3]) {
            const directory = temporaryDirectory();
            const socketPath = join(directory, `host-${invalidSequence}.sock`);
            const server = await scriptedHost(socketPath, [
                { type: "history", entries: [], seq: 4 },
                {
                    type: "assistant_delta",
                    text: "out of order",
                    seq: invalidSequence,
                },
            ]);
            const client = await attachAgent({
                socketPath,
                agentId: "agent-1",
            });
            try {
                expect(await client.receive()).toMatchObject({
                    type: "history",
                    seq: 4,
                });
                await expect(client.receive()).rejects.toThrow(
                    "Host sent a non-contiguous agent update sequence",
                );
            } finally {
                client.close();
                await closeServer(server);
            }
        }
    },
);

socketTest(
    "@core a malformed notice is skipped between live updates",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
        });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            expect(await client.receive()).toMatchObject({ type: "history", seq: 0 });
            agent.engine.send({ type: "status", state: "working", seq: 1 });
            expect(await client.receive()).toEqual({ type: "status", state: "working", seq: 1 });
            agent.engine.send({ ...malformedNotice, seq: 2 });
            const deadline = Date.now() + 1_000;
            while (!client.closed && client.lastSequence !== 2 && Date.now() < deadline) {
                await Bun.sleep(1);
            }
            expect(client.closed).toBe(false);
            expect(client.lastSequence).toBe(2);
            agent.engine.send({ type: "assistant_delta", text: "after", seq: 3 });
            expect(await client.receive()).toEqual({ type: "assistant_delta", text: "after", seq: 3 });
            expect(client.lastSequence).toBe(3);
            expect(client.closed).toBe(false);
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "@core a malformed notice replayed after a history checkpoint does not disconnect",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
        });
        const first = await attachAgent({ socketPath, agentId: agent.id });
        try {
            expect(await first.receive()).toMatchObject({ type: "history", seq: 0 });
            agent.engine.send({ ...malformedNotice, seq: 1 });
            agent.engine.send({ type: "assistant_delta", text: "kept", seq: 2 });
            expect(await first.receive()).toEqual({ type: "assistant_delta", text: "kept", seq: 2 });
            first.close();

            const replay = await attachAgent({ socketPath, agentId: agent.id });
            try {
                expect(await replay.receive()).toMatchObject({ type: "history", seq: 0 });
                expect(await replay.receive()).toEqual({ type: "assistant_delta", text: "kept", seq: 2 });
                expect(replay.lastSequence).toBe(2);
                expect(replay.closed).toBe(false);
                agent.engine.send({ type: "status", state: "idle", seq: 3 });
                expect(await replay.receive()).toEqual({ type: "status", state: "idle", seq: 3 });
            } finally {
                replay.close();
            }
        } finally {
            first.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "@core malformed notices without a valid sequence still fail the client",
    async () => {
        for (const seq of [undefined, null, "2", -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
            const directory = temporaryDirectory();
            const socketPath = join(directory, "host.sock");
            const server = await scriptedHost(socketPath, [
                { type: "history", entries: [], seq: 1 },
                { ...malformedNotice, seq },
            ]);
            const client = await attachAgent({ socketPath, agentId: "agent-1" });
            try {
                expect(await client.receive()).toMatchObject({ type: "history", seq: 1 });
                await expect(client.receive()).rejects.toThrow(
                    "Host sent an invalid agent update: type=notice",
                );
                expect(client.closed).toBe(true);
            } finally {
                client.close();
                await closeServer(server);
            }
        }
    },
);

socketTest(
    "@core a malformed state update still fails the client",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "history", entries: [], seq: 1 },
            { type: "status", state: "unknown", seq: 2 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            expect(await client.receive()).toMatchObject({ type: "history", seq: 1 });
            await expect(client.receive()).rejects.toThrow(
                "Host sent an invalid agent update: type=status",
            );
            expect(client.closed).toBe(true);
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "@core a malformed notice cannot hide a sequence gap or arrive before history",
    async () => {
        const cases = [
            { updates: [{ ...malformedNotice, seq: 1 }], error: "Host sent an agent update before its history checkpoint" },
            ...[3, 4, 6].map((seq) => ({
                updates: [{ type: "history", entries: [], seq: 4 }, { ...malformedNotice, seq }],
                error: "Host sent a non-contiguous agent update sequence",
            })),
        ];
        for (const { updates, error } of cases) {
            const directory = temporaryDirectory();
            const socketPath = join(directory, "host.sock");
            const server = await scriptedHost(socketPath, updates);
            const client = await attachAgent({ socketPath, agentId: "agent-1" });
            try {
                if (updates[0]?.type === "history") {
                    expect(await client.receive()).toMatchObject({ type: "history", seq: 4 });
                }
                await expect(client.receive()).rejects.toThrow(error);
                expect(client.closed).toBe(true);
            } finally {
                client.close();
                await closeServer(server);
            }
        }
    },
);

socketTest(
    "a skipped malformed notice does not move lastSequence past buffered updates",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = createServer((socket) => {
            let buffered = "";
            socket.on("data", (chunk: Buffer) => {
                buffered += chunk.toString("utf8");
                while (buffered.includes("\n")) {
                    const newline = buffered.indexOf("\n");
                    const command = JSON.parse(buffered.slice(0, newline)) as { type: string; request_id?: string };
                    buffered = buffered.slice(newline + 1);
                    if (command.type === "attach") {
                        for (const value of [
                            { type: "attached", agent_id: "agent-1", workspace: "/work/one", background_agents: NO_BACKGROUND_AGENTS },
                            { type: "history", entries: [], seq: 4 },
                            { type: "assistant_delta", text: "buffered", seq: 5 },
                            { ...malformedNotice, seq: 6 },
                        ]) socket.write(`${JSON.stringify(value)}\n`);
                    } else if (command.type === "list_extension_commands") {
                        socket.write(`${JSON.stringify({ type: "extension_command_list", request_id: command.request_id, commands: [] })}\n`);
                    }
                }
            });
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, resolve);
        });
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            expect(await client.listExtensionCommands()).toEqual([]);
            expect(client.lastSequence).toBeUndefined();
            expect(await client.receive()).toMatchObject({ type: "history", seq: 4 });
            expect(client.lastSequence).toBe(4);
            expect(await client.receive()).toMatchObject({ type: "assistant_delta", seq: 5 });
            expect(client.lastSequence).toBe(5);
            expect(client.closed).toBe(false);
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "attached client skips an unknown update type and keeps its sequence",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "history", entries: [], seq: 4 },
            { type: "assistant_delta", text: "before", seq: 5 },
            { type: "future_update", payload: { value: 1 }, seq: 6 },
            { type: "assistant_delta", text: "after", seq: 7 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            expect(await client.receive()).toMatchObject({ type: "history", seq: 4 });
            expect(await client.receive()).toMatchObject({ type: "assistant_delta", seq: 5 });
            expect(await client.receive()).toMatchObject({ type: "assistant_delta", seq: 7 });
            expect(client.closed).toBe(false);
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "attached client skips an unknown update type without a sequence",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "history", entries: [], seq: 4 },
            { type: "future_update", seq: "not a sequence" },
            { type: "assistant_delta", text: "next", seq: 5 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            expect(await client.receive()).toMatchObject({ type: "history", seq: 4 });
            expect(await client.receive()).toMatchObject({ type: "assistant_delta", seq: 5 });
            expect(client.closed).toBe(false);
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "attached client rejects a gap after a skipped unknown update",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "history", entries: [], seq: 4 },
            { type: "future_update", seq: 5 },
            { type: "assistant_delta", text: "gap", seq: 7 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            expect(await client.receive()).toMatchObject({ type: "history", seq: 4 });
            await expect(client.receive()).rejects.toThrow(
                "Host sent a non-contiguous agent update sequence",
            );
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "attached client requires history before a sequenced unknown update",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "future_update", seq: 1 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            await expect(client.receive()).rejects.toThrow(
                "Host sent an agent update before its history checkpoint",
            );
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "attached client still rejects a known update with an invalid shape",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "history", entries: [], seq: 4 },
            { type: "future_update", seq: 5 },
            { type: "assistant_delta", seq: 6 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            expect(await client.receive()).toMatchObject({ type: "history", seq: 4 });
            await expect(client.receive()).rejects.toThrow(
                "Host sent an invalid agent update",
            );
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "a deliberate release rejects a waiting history page with AbortError",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await releasingHost(socketPath);
        const client = await attachAgent({
            socketPath,
            agentId: "agent-1",
            requestedCapabilities: [
                HOST_CAPABILITY_AGENT_HISTORY_PAGING,
                HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE,
            ],
        });
        try {
            const page = client.requestHistoryPage("older-1").then(
                () => undefined,
                (error: unknown) => error,
            );
            expect(await client.release?.("stop_if_last")).toEqual({
                outcome: "stopped",
                remainingInteractiveClients: 0,
                sessionRetained: true,
            });
            const failure = await page;
            expect(failure).toBeInstanceOf(Error);
            expect((failure as Error).name).toBe("AbortError");
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "detaching rejects a waiting history page with AbortError",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await releasingHost(socketPath);
        const client = await attachAgent({
            socketPath,
            agentId: "agent-1",
            requestedCapabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
        });
        try {
            const page = client.requestHistoryPage("older-1").then(
                () => undefined,
                (error: unknown) => error,
            );
            await client.detach();
            expect((await page as Error).name).toBe("AbortError");
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

for (const action of ["detach", "release"] as const) {
    socketTest(`${action} rejects a waiting page before the host replies`, async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const acknowledgement = Promise.withResolvers<void>();
        const server = await releasingHost(socketPath, acknowledgement.promise);
        const client = await attachAgent({
            socketPath,
            agentId: "agent-1",
            requestedCapabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE],
        });
        let leaving: Promise<unknown> | undefined;
        try {
            const page = client.requestHistoryPage("older-1").then(
                () => undefined,
                (error: unknown) => error,
            );
            leaving = action === "detach" ? client.detach() : client.release!("stop_if_last");
            const failure = await Promise.race([page, Bun.sleep(1_000).then(() => undefined)]);
            expect((failure as Error | undefined)?.name).toBe("AbortError");
        } finally {
            acknowledgement.resolve();
            await leaving?.catch(() => undefined);
            client.close();
            await closeServer(server);
        }
    });
}

socketTest("a background command count is read from the host that serves the attachment", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const host = await countingHost(socketPath);
    const client = await attachAgent({
        socketPath,
        agentId: "agent-1",
        requestedCapabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
    });
    try {
        const first = client.readBackgroundCommandCount();
        await host.requestsReceived(1);
        host.reply({ type: "background_command_count", request_id: host.requests[0], count: 3 });
        await expect(first).resolves.toBe(3);

        const second = client.readBackgroundCommandCount();
        await host.requestsReceived(2);
        expect(host.requests[1]).not.toBe(host.requests[0]);
        host.reply({ type: "background_command_count", request_id: host.requests[1], count: 0 });
        await expect(second).resolves.toBe(0);
    } finally {
        client.close();
        await closeServer(host.server);
    }
});

socketTest("a count reply without a count rejects the read and keeps the attachment open", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const host = await countingHost(socketPath);
    const client = await attachAgent({
        socketPath,
        agentId: "agent-1",
        requestedCapabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
    });
    try {
        const missing = client.readBackgroundCommandCount().then(() => undefined, (error: unknown) => error);
        await host.requestsReceived(1);
        host.reply({ type: "background_command_count", request_id: host.requests[0] });
        expect(await missing).toBeInstanceOf(Error);
        expect(client.closed).toBe(false);
    } finally {
        client.close();
        await closeServer(host.server);
    }
});

socketTest("an invalid count reply closes the attachment and fails the read", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const host = await countingHost(socketPath);
    const client = await attachAgent({
        socketPath,
        agentId: "agent-1",
        requestedCapabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
    });
    try {
        const pending = client.readBackgroundCommandCount().then(() => undefined, (error: unknown) => error);
        await host.requestsReceived(1);
        host.reply({ type: "background_command_count", request_id: host.requests[0], count: -1 });
        expect(await pending).toBeInstanceOf(Error);
    } finally {
        client.close();
        await closeServer(host.server);
    }
});

socketTest("an aborted count read rejects and ignores the late reply", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const host = await countingHost(socketPath);
    const client = await attachAgent({
        socketPath,
        agentId: "agent-1",
        requestedCapabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
    });
    try {
        const controller = new AbortController();
        const aborted = client.readBackgroundCommandCount(controller.signal);
        await host.requestsReceived(1);
        controller.abort();
        await expect(aborted).rejects.toThrow("aborted");
        await expect(client.readBackgroundCommandCount(controller.signal)).rejects.toThrow("aborted");

        host.reply({ type: "background_command_count", request_id: host.requests[0], count: 9 });
        const retried = client.readBackgroundCommandCount();
        await host.requestsReceived(2);
        host.reply({ type: "background_command_count", request_id: host.requests[1], count: 1 });
        await expect(retried).resolves.toBe(1);
        expect(client.closed).toBe(false);

        await expect(client.readBackgroundCommandCount(AbortSignal.timeout(20))).rejects.toThrow("aborted");
    } finally {
        client.close();
        await closeServer(host.server);
    }
});

socketTest("a pending count read rejects when the host connection closes", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const host = await countingHost(socketPath);
    const client = await attachAgent({
        socketPath,
        agentId: "agent-1",
        requestedCapabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
    });
    try {
        const pending = client.readBackgroundCommandCount().then(() => undefined, (error: unknown) => error);
        await host.requestsReceived(1);
        host.destroyConnection();
        expect(await pending).toBeInstanceOf(Error);
        await expect(client.readBackgroundCommandCount()).rejects.toThrow();
    } finally {
        client.close();
        await closeServer(host.server);
    }
});

socketTest("detaching rejects a pending count read with AbortError", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const host = await countingHost(socketPath);
    const client = await attachAgent({
        socketPath,
        agentId: "agent-1",
        requestedCapabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
    });
    try {
        const pending = client.readBackgroundCommandCount().then(() => undefined, (error: unknown) => error);
        await host.requestsReceived(1);
        await client.detach();
        expect((await pending as Error).name).toBe("AbortError");
    } finally {
        client.close();
        await closeServer(host.server);
    }
});

socketTest("a host that does not grant the count capability is never asked", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const host = await countingHost(socketPath, false);
    const client = await attachAgent({
        socketPath,
        agentId: "agent-1",
        requestedCapabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
    });
    try {
        expect(client.supportsHostCapability(HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT)).toBe(false);
        await expect(client.readBackgroundCommandCount()).rejects.toThrow("does not support");
        await Bun.sleep(20);
        expect(host.requests).toEqual([]);
    } finally {
        client.close();
        await closeServer(host.server);
    }
});

socketTest("count reads past the pending bound are refused", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const host = await countingHost(socketPath);
    const client = await attachAgent({
        socketPath,
        agentId: "agent-1",
        requestedCapabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
    });
    try {
        const open = Array.from({ length: 4 }, () =>
            client.readBackgroundCommandCount().then((count) => count, (error: unknown) => error));
        await host.requestsReceived(4);
        await expect(client.readBackgroundCommandCount()).rejects.toThrow("Too many");
        host.reply({ type: "background_command_count", request_id: host.requests[0], count: 5 });
        expect((await open[0])).toBe(5);
        client.close();
        for (const rest of open.slice(1)) expect(await rest).toBeInstanceOf(Error);
    } finally {
        client.close();
        await closeServer(host.server);
    }
});

socketTest(
    "a skipped unknown update does not move lastSequence past buffered known updates",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "history", entries: [], seq: 4 },
            { type: "assistant_delta", text: "buffered", seq: 5 },
            { type: "future_update", seq: 6 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            await Bun.sleep(10);
            expect(client.lastSequence).toBeUndefined();
            expect(await client.receive()).toMatchObject({ type: "history", seq: 4 });
            expect(client.lastSequence).toBe(4);
            expect(await client.receive()).toMatchObject({ type: "assistant_delta", seq: 5 });
            expect(client.lastSequence).toBe(5);
            expect(client.closed).toBe(false);
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "a skipped unknown update advances lastSequence when nothing is buffered",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = createServer((socket) => {
            socket.on("error", () => undefined);
            let late: ReturnType<typeof setTimeout> | undefined;
            socket.once("data", () => {
                socket.write(`${JSON.stringify({
                    type: "attached",
                    agent_id: "agent-1",
                    workspace: "/work/one",
                    background_agents: NO_BACKGROUND_AGENTS,
                })}\n`);
                socket.write(`${JSON.stringify({ type: "history", entries: [], seq: 4 })}\n`);
                socket.write(`${JSON.stringify({ type: "assistant_delta", text: "drained", seq: 5 })}\n`);
                late = setTimeout(() => {
                    socket.write(`${JSON.stringify({ type: "future_update", seq: 6 })}\n`);
                }, 50);
            });
            socket.on("close", () => clearTimeout(late));
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, resolve);
        });
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            expect(await client.receive()).toMatchObject({ type: "history", seq: 4 });
            expect(await client.receive()).toMatchObject({ type: "assistant_delta", seq: 5 });
            await Bun.sleep(100);
            expect(client.lastSequence).toBe(6);
            expect(client.closed).toBe(false);
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest("a host loss stays on the attachment until a restore arrives", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const server = await scriptedHost(socketPath, [{ type: "host_lost" }, { type: "history", entries: [], seq: 0 }]);
    const client = await attachAgent({ socketPath, agentId: "agent-1" });
    try {
        expect((await client.receive()).type).toBe("history");
        expect(client.hostLost).toBe(true);
        expect(client.closed).toBe(false);
    } finally {
        client.close();
        await closeServer(server);
    }
});

socketTest("a host restore clears the attachment's host loss", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const server = await scriptedHost(socketPath, [
        { type: "host_lost" }, { type: "host_restored" }, { type: "history", entries: [], seq: 0 },
    ]);
    const client = await attachAgent({ socketPath, agentId: "agent-1" });
    try {
        expect((await client.receive()).type).toBe("history");
        expect(client.hostLost).toBe(false);
    } finally {
        client.close();
        await closeServer(server);
    }
});

async function releasingHost(
    socketPath: string,
    acknowledgement: Promise<void> = Promise.resolve(),
): Promise<ReturnType<typeof createServer>> {
    const server = createServer((socket) => {
        let buffered = "";
        socket.on("data", (chunk: Buffer) => {
            buffered += chunk.toString("utf8");
            let newline = buffered.indexOf("\n");
            while (newline !== -1) {
                const command = JSON.parse(buffered.slice(0, newline)) as {
                    type?: unknown;
                    requested_capabilities?: readonly string[];
                };
                buffered = buffered.slice(newline + 1);
                if (command.type === "attach") {
                    socket.write(`${JSON.stringify({
                        type: "attached",
                        agent_id: "agent-1",
                        workspace: "/work/one",
                        background_agents: NO_BACKGROUND_AGENTS,
                        capabilities: [
                            HOST_CAPABILITY_AGENT_HISTORY_PAGING,
                            HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE,
                        ].filter((capability) => command.requested_capabilities?.includes(capability) === true),
                    })}\n`);
                } else if (command.type === "release_attachment") {
                    const reply = `${JSON.stringify({
                        type: "attachment_released",
                        agent_id: "agent-1",
                        outcome: "stopped",
                        remaining_interactive_clients: 0,
                        session_retained: true,
                    })}\n`;
                    void acknowledgement.then(() => socket.write(reply));
                } else if (command.type === "detach") {
                    void acknowledgement.then(() => socket.write(`${JSON.stringify({ type: "detached" })}\n`));
                }
                newline = buffered.indexOf("\n");
            }
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
    });
    return server;
}

interface CountingHost {
    readonly server: ReturnType<typeof createServer>;
    /** Request ids of the count requests received, in order. */
    readonly requests: string[];
    reply(message: unknown): void;
    destroyConnection(): void;
    requestsReceived(count: number): Promise<void>;
}

// Grants the count capability when asked and `grant` is true; never answers a count on its own.
async function countingHost(socketPath: string, grant = true): Promise<CountingHost> {
    const requests: string[] = [];
    let connection: Socket | undefined;
    const server = createServer((socket) => {
        connection = socket;
        let buffered = "";
        socket.on("error", () => undefined);
        socket.on("data", (chunk: Buffer) => {
            buffered += chunk.toString("utf8");
            let newline = buffered.indexOf("\n");
            while (newline !== -1) {
                const command = JSON.parse(buffered.slice(0, newline)) as {
                    type?: unknown;
                    request_id?: string;
                    requested_capabilities?: readonly string[];
                };
                buffered = buffered.slice(newline + 1);
                if (command.type === "attach") {
                    socket.write(`${JSON.stringify({
                        type: "attached",
                        agent_id: "agent-1",
                        workspace: "/work/one",
                        background_agents: NO_BACKGROUND_AGENTS,
                        capabilities: grant
                            ? (command.requested_capabilities ?? []).filter((capability) =>
                                capability === HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT)
                            : [],
                    })}\n`);
                } else if (command.type === "read_background_command_count") {
                    requests.push(command.request_id ?? "");
                } else if (command.type === "detach") {
                    socket.write(`${JSON.stringify({ type: "detached" })}\n`);
                }
                newline = buffered.indexOf("\n");
            }
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
    });
    return {
        server,
        requests,
        reply: (message) => connection?.write(`${JSON.stringify(message)}\n`),
        destroyConnection: () => connection?.destroy(),
        requestsReceived: async (count) => {
            const deadline = Date.now() + 2_000;
            while (requests.length < count && Date.now() < deadline) await Bun.sleep(5);
            expect(requests.length).toBeGreaterThanOrEqual(count);
        },
    };
}

function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-attached-client-"));
    temporaryDirectories.push(directory);
    return directory;
}

async function receiveUpdates(
    client: AttachedAgentClient,
    count: number,
): Promise<AgentUpdate[]> {
    const updates: AgentUpdate[] = [];
    while (updates.length < count) {
        updates.push(await client.receive());
    }
    return updates;
}

async function scriptedHost(
    socketPath: string,
    updates: readonly unknown[],
): Promise<ReturnType<typeof createServer>> {
    const server = createServer((socket) => {
        socket.once("data", () => {
            socket.write(`${JSON.stringify({
                type: "attached",
                agent_id: "agent-1",
                workspace: "/work/one",
                background_agents: NO_BACKGROUND_AGENTS,
            })}\n`);
            for (const update of updates) {
                socket.write(`${JSON.stringify(update)}\n`);
            }
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
    });
    return server;
}

function closeServer(server: ReturnType<typeof createServer>): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close((error) => error === undefined ? resolve() : reject(error));
    });
}

socketTest(
    "attached client reads background work from the attach and the pushes after it",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("main", "/work/one");
        const listeners = new Set<() => void>();
        let running = 1;
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            findAgent: () => agent,
            listAgents: () => [
                {
                    id: "main",
                    workspace: "/work/one",
                    session_path: "/sessions/main.jsonl",
                    kind: "interactive",
                    status: "idle",
                    live: true,
                },
                ...(running === 0 ? [] : [{
                    id: "child",
                    workspace: "/work/one",
                    session_path: "/sessions/child.jsonl",
                    kind: "background" as const,
                    status: "working" as const,
                    live: true,
                    parent_id: "main",
                    title: "research",
                }]),
            ],
            onRosterChanged: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        });
        const client = await attachAgent({ socketPath, agentId: agent.id });
        try {
            // Correct before anything changes, not after the first change.
            expect(client.backgroundAgents).toEqual({
                running: 1,
                children: ["research"],
                has_parent: false,
            });

            const seen: unknown[] = [];
            let pushed: () => void = () => undefined;
            const nextPush = new Promise<void>((resolve) => pushed = resolve);
            const stop = client.onBackgroundAgents((agents) => {
                seen.push(agents);
                pushed();
            });
            running = 0;
            for (const listener of listeners) {
                listener();
            }
            await nextPush;
            expect(seen).toEqual([{
                running: 0,
                children: [],
                has_parent: false,
            }]);
            // The update stream still starts at the history checkpoint, so the
            // push travelled beside the agent updates rather than among them.
            expect(await client.receive()).toEqual({
                type: "history",
                entries: [],
                seq: 0,
                page: { pageVersion: 1, hasMore: false },
            });
            expect(client.backgroundAgents).toEqual({
                running: 0,
                children: [],
                has_parent: false,
            });

            stop();
            running = 1;
            for (const listener of listeners) {
                listener();
            }
            agent.engine.send({ type: "status", state: "idle", seq: 1 });
            expect(await client.receive()).toMatchObject({ type: "status" });
            expect(seen).toHaveLength(1);
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "attached client exposes the session scratch directory when the host sends one",
    async () => {
        for (const scratch of ["/tmp/vera/agent-1", undefined]) {
            const directory = temporaryDirectory();
            const socketPath = join(directory, "host.sock");
            const server = createServer((socket) => {
                socket.once("data", () => {
                    socket.write(`${JSON.stringify({
                        type: "attached",
                        agent_id: "agent-1",
                        workspace: "/work/one",
                        ...(scratch === undefined ? {} : { scratch_directory: scratch }),
                        background_agents: NO_BACKGROUND_AGENTS,
                    })}\n{"type":"history","entries":[],"seq":0}\n`);
                });
            });
            await new Promise<void>((resolve, reject) => {
                server.once("error", reject);
                server.listen(socketPath, resolve);
            });
            const client = await attachAgent({ socketPath, agentId: "agent-1" });
            try {
                expect(client.scratchDirectory).toBe(scratch);
            } finally {
                client.close();
                await closeServer(server);
            }
        }
    },
);

socketTest(
    "attached client exposes the session id and path the host sends, and rejects malformed ones",
    async () => {
        const cases: readonly { readonly fields: Record<string, unknown>; readonly accepted: boolean }[] = [
            { fields: { session_id: "agent-1", session_path: "/vera/sessions/agent-1.jsonl" }, accepted: true },
            { fields: {}, accepted: true },
            { fields: { session_id: "agent-1" }, accepted: true },
            { fields: { session_id: "" }, accepted: false },
            { fields: { session_id: 7 }, accepted: false },
            { fields: { session_path: "sessions/agent-1.jsonl" }, accepted: false },
            { fields: { session_path: 3 }, accepted: false },
        ];
        for (const { fields, accepted } of cases) {
            const directory = temporaryDirectory();
            const socketPath = join(directory, "host.sock");
            const server = createServer((socket) => {
                socket.once("data", () => {
                    socket.write(`${JSON.stringify({
                        type: "attached",
                        agent_id: "agent-1",
                        workspace: "/work/one",
                        background_agents: NO_BACKGROUND_AGENTS,
                        ...fields,
                    })}\n{"type":"history","entries":[],"seq":0}\n`);
                });
            });
            await new Promise<void>((resolve, reject) => {
                server.once("error", reject);
                server.listen(socketPath, resolve);
            });
            try {
                const attach = attachAgent({ socketPath, agentId: "agent-1" });
                if (!accepted) {
                    await expect(attach).rejects.toThrow("invalid attach response");
                    continue;
                }
                const client = await attach;
                try {
                    expect(client.sessionId).toBe(fields.session_id as string | undefined);
                    expect(client.sessionPath).toBe(fields.session_path as string | undefined);
                } finally {
                    client.close();
                }
            } finally {
                await closeServer(server);
            }
        }
    },
);

socketTest(
    "an attach without an explicit limit keeps the 64 MiB frame ceiling",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = createServer((socket) => {
            socket.once("data", () => {
                socket.write(`${JSON.stringify({
                    type: "attached",
                    agent_id: "agent-1",
                    workspace: "/work/one",
                    background_agents: NO_BACKGROUND_AGENTS,
                })}\n`);
                socket.write(`${JSON.stringify({
                    type: "history",
                    entries: [],
                    pad: "a".repeat(MAX_FRAME_BYTES),
                    seq: 0,
                })}\n`);
            });
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, resolve);
        });
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            await expect(client.receive()).rejects.toThrow(
                `limit ${MAX_FRAME_BYTES})`,
            );
        } finally {
            client.close();
            await closeServer(server);
        }
    },
    60_000,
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
    "a paging client reads older pages without advancing its sequence",
    async () => {
        const directory = temporaryDirectory();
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
        const client = await attachAgent({
            socketPath,
            agentId: agent.id,
            requestedCapabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
        });
        try {
            expect(client.supportsHostCapability(
                HOST_CAPABILITY_AGENT_HISTORY_PAGING,
            )).toBe(true);
            const tail = await client.receive();
            if (tail.type !== "history") throw new Error("expected history");
            expect(tail.entries).toHaveLength(240);
            expect(client.lastSequence).toBe(0);

            const page = await client.requestHistoryPage(
                tail.page!.olderBefore!,
            );
            expect(page.type).toBe("history_page");
            expect(page.before).toBe("message-260#0");
            expect(page.entries).toHaveLength(240);
            expect(page.entries[0]!.id).toBe("message-20#0");
            expect(client.lastSequence).toBe(0);

            agent.engine.send({
                type: "assistant_delta",
                text: "next",
                seq: 1,
            });
            expect(await client.receive()).toMatchObject({
                type: "assistant_delta",
                seq: 1,
            });
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "a host that refuses an attach without paging raises a typed error",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = createServer((socket) => {
            socket.once("data", () => {
                socket.end(`${JSON.stringify({
                    type: "attach_failed",
                    agent_id: "agent-1",
                    reason: "history_paging_required",
                })}\n`);
            });
        });
        await new Promise<void>((resolve) => server.listen(socketPath, resolve));
        try {
            await expect(attachAgent({ socketPath, agentId: "agent-1" })).rejects
                .toMatchObject({ name: "AgentAttachError", reason: "history_paging_required" });
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    },
);

socketTest(
    "only one page request may be in flight",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        let calls = 0;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const fallback = {
            kind: "page" as const,
            entries: [{
                kind: "reasoning" as const,
                id: "older#r0",
                text: "follow the stars",
            }, {
                kind: "assistant" as const,
                id: "older#0",
                text: "older",
            }],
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
        const client = await attachAgent({
            socketPath,
            agentId: agent.id,
            requestedCapabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
        });
        try {
            await client.receive();
            const first = client.requestHistoryPage("outside#0");
            await expect(client.requestHistoryPage("outside#0")).rejects
                .toMatchObject({ name: "HistoryPageRequestError", reason: "busy" });
            const deadline = Date.now() + 2_000;
            while (calls < 1 && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            expect(calls).toBe(1);
            release();
            await expect(first).resolves.toMatchObject({
                type: "history_page",
                before: "outside#0",
                entries: [{ kind: "reasoning", id: "older#r0", text: "follow the stars" }, { id: "older#0" }],
            });
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "an aborted page request ignores its late reply and can be retried",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        let calls = 0;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const fallback = {
            kind: "page" as const,
            entries: [{
                kind: "assistant" as const,
                id: "older#0",
                text: "older",
            }],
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
        const client = await attachAgent({
            socketPath,
            agentId: agent.id,
            requestedCapabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
        });
        try {
            await client.receive();
            const controller = new AbortController();
            const aborted = client.requestHistoryPage(
                "outside#0",
                controller.signal,
            );
            controller.abort();
            await expect(aborted).rejects.toThrow("aborted");
            const deadline = Date.now() + 2_000;
            while (calls < 1 && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            release();
            agent.engine.send({
                type: "assistant_delta",
                text: "next",
                seq: 1,
            });
            expect(await client.receive()).toMatchObject({ seq: 1 });
            expect(client.closed).toBe(false);

            const retried = await client.requestHistoryPage("outside#0");
            expect(retried.entries[0]!.id).toBe("older#0");
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "a pending page request rejects on close and a new attachment retries",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const fallback = {
            kind: "page" as const,
            entries: [{
                kind: "assistant" as const,
                id: "older#0",
                text: "older",
            }],
            page: {
                pageVersion: 1,
                hasMore: false,
                headId: "message-0",
                tailId: "older#0",
            },
        };
        const agent = new ResidentAgent("agent-1", "/work/one", {
            historyPageSource: async () => {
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
        const first = await attachAgent({
            socketPath,
            agentId: agent.id,
            requestedCapabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
        });
        try {
            await first.receive();
            const pending = first.requestHistoryPage("outside#0");
            first.close();
            await expect(pending).rejects.toThrow("closed");
            release();

            const second = await attachAgent({
                socketPath,
                agentId: agent.id,
                requestedCapabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
            });
            try {
                await second.receive();
                const page = await second.requestHistoryPage("outside#0");
                expect(page.entries[0]!.id).toBe("older#0");
            } finally {
                second.close();
            }
        } finally {
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "a refused page rejects with the host's reason",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one", {
            historyPageSource: (before) => before === "huge#0"
                ? { kind: "page_too_large" }
                : { kind: "cursor_not_found" },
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
        const client = await attachAgent({
            socketPath,
            agentId: agent.id,
            requestedCapabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
        });
        try {
            await client.receive();
            const tooLarge = await client.requestHistoryPage("huge#0").then(
                () => undefined,
                (error: unknown) => error,
            );
            expect(tooLarge).toBeInstanceOf(HistoryPageRequestError);
            expect(tooLarge).toMatchObject({ reason: "page_too_large" });

            const missing = await client.requestHistoryPage("missing#0").then(
                () => undefined,
                (error: unknown) => error,
            );
            expect(missing).toMatchObject({ reason: "cursor_not_found" });
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "a page response does not count toward the pending update limit",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one", {
            historyPageSource: async () => ({
                kind: "page",
                entries: [{
                    kind: "assistant",
                    id: "older#0",
                    text: "older",
                }],
                page: {
                    pageVersion: 1,
                    hasMore: false,
                    headId: "message-0",
                    tailId: "older#0",
                },
            }),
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
        const client = await attachAgent({
            socketPath,
            agentId: agent.id,
            maxPendingUpdates: 2,
            requestedCapabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
        });
        try {
            await client.receive();
            agent.engine.send({
                type: "assistant_delta",
                text: "one",
                seq: 1,
            });
            await new Promise((resolve) => setTimeout(resolve, 25));
            await expect(client.requestHistoryPage("outside#0"))
                .resolves.toMatchObject({ before: "outside#0" });

            agent.engine.send({
                type: "assistant_delta",
                text: "two",
                seq: 2,
            });
            await new Promise((resolve) => setTimeout(resolve, 25));
            expect(await client.receive()).toMatchObject({ seq: 1 });
            expect(await client.receive()).toMatchObject({ seq: 2 });
            expect(client.closed).toBe(false);
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "@core a client that negotiates reasoning progress gets counts while another gets the text",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [
                HOST_CAPABILITY_AGENT_ATTACH_RESUME,
                HOST_CAPABILITY_AGENT_REASONING_PROGRESS,
            ],
            findAgent: () => agent,
        });
        const plain = await attachAgent({ socketPath, agentId: agent.id });
        const hiding = await attachAgent({
            socketPath,
            agentId: agent.id,
            requestedCapabilities: [HOST_CAPABILITY_AGENT_REASONING_PROGRESS],
        });
        try {
            expect(plain.supportsHostCapability(HOST_CAPABILITY_AGENT_REASONING_PROGRESS)).toBe(false);
            expect(hiding.supportsHostCapability(HOST_CAPABILITY_AGENT_REASONING_PROGRESS)).toBe(true);
            await plain.receive();
            await hiding.receive();
            agent.engine.send({ type: "assistant_thinking", text: "weigh ", seq: 1 });
            agent.engine.send({ type: "assistant_thinking", text: "options", seq: 2 });
            agent.engine.send({ type: "assistant_delta", text: "answer", seq: 3 });
            expect(await receiveUpdates(plain, 3)).toEqual([
                { type: "assistant_thinking", text: "weigh ", seq: 1 },
                { type: "assistant_thinking", text: "options", seq: 2 },
                { type: "assistant_delta", text: "answer", seq: 3 },
            ]);
            expect(await receiveUpdates(hiding, 2)).toEqual([
                { type: "assistant_thinking_progress", characters: 13, seq: 2 },
                { type: "assistant_delta", text: "answer", seq: 3 },
            ]);
            expect(hiding.lastSequence).toBe(3);
        } finally {
            plain.close();
            hiding.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "reasoning progress alone reaches the client within the coalescing interval",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [
                HOST_CAPABILITY_AGENT_ATTACH_RESUME,
                HOST_CAPABILITY_AGENT_REASONING_PROGRESS,
            ],
            findAgent: () => agent,
        });
        const hiding = await attachAgent({
            socketPath,
            agentId: agent.id,
            requestedCapabilities: [HOST_CAPABILITY_AGENT_REASONING_PROGRESS],
        });
        try {
            await hiding.receive();
            for (let seq = 1; seq <= 5; seq += 1) {
                agent.engine.send({ type: "assistant_thinking", text: "ab", seq });
            }
            expect(await hiding.receive()).toEqual({
                type: "assistant_thinking_progress",
                characters: 10,
                seq: 5,
            });
        } finally {
            hiding.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "@core a host that does not offer reasoning progress sends the text to a client that asked for counts",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [HOST_CAPABILITY_AGENT_ATTACH_RESUME],
            findAgent: () => agent,
        });
        const client = await attachAgent({
            socketPath,
            agentId: agent.id,
            requestedCapabilities: [HOST_CAPABILITY_AGENT_REASONING_PROGRESS],
        });
        try {
            expect(client.supportsHostCapability(HOST_CAPABILITY_AGENT_REASONING_PROGRESS)).toBe(false);
            await client.receive();
            agent.engine.send({ type: "assistant_thinking", text: "plain", seq: 1 });
            expect(await client.receive()).toEqual({ type: "assistant_thinking", text: "plain", seq: 1 });
        } finally {
            client.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "@core a resume across a filtered span replays counts and the client accepts the sequence gap",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const agent = new ResidentAgent("agent-1", "/work/one");
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [
                HOST_CAPABILITY_AGENT_ATTACH_RESUME,
                HOST_CAPABILITY_AGENT_REASONING_PROGRESS,
            ],
            findAgent: () => agent,
        });
        const requestedCapabilities = [
            HOST_CAPABILITY_AGENT_ATTACH_RESUME,
            HOST_CAPABILITY_AGENT_REASONING_PROGRESS,
        ];
        const first = await attachAgent({ socketPath, agentId: agent.id, requestedCapabilities });
        try {
            await first.receive();
            agent.engine.send({ type: "status", state: "working", seq: 1 });
            expect(await first.receive()).toMatchObject({ seq: 1 });
            first.close();

            agent.engine.send({ type: "assistant_thinking", text: "aaa", seq: 2 });
            agent.engine.send({ type: "assistant_thinking", text: "bb", seq: 3 });
            agent.engine.send({ type: "assistant_delta", text: "x", seq: 4 });

            const resumed = await attachAgent({
                socketPath,
                agentId: agent.id,
                requestedCapabilities,
                afterSequence: 1,
            });
            try {
                expect(await receiveUpdates(resumed, 2)).toEqual([
                    { type: "assistant_thinking_progress", characters: 5, seq: 3 },
                    { type: "assistant_delta", text: "x", seq: 4 },
                ]);
                expect(resumed.lastSequence).toBe(4);
                agent.engine.send({ type: "assistant_thinking", text: "c", seq: 5 });
                agent.engine.send({ type: "tool_started", tool: "read", args: {}, seq: 6 });
                expect(await receiveUpdates(resumed, 2)).toEqual([
                    { type: "assistant_thinking_progress", characters: 1, seq: 5 },
                    { type: "tool_started", tool: "read", args: {}, seq: 6 },
                ]);
            } finally {
                resumed.close();
            }

            const atCursor = await attachAgent({
                socketPath,
                agentId: agent.id,
                requestedCapabilities,
                afterSequence: 5,
            });
            try {
                expect(await atCursor.receive()).toMatchObject({ type: "tool_started", seq: 6 });
            } finally {
                atCursor.close();
            }
        } finally {
            first.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "attached client accepts a progress update that skips the reasoning it covers",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "host.sock");
        const server = await scriptedHost(socketPath, [
            { type: "history", entries: [], seq: 4 },
            { type: "assistant_thinking_progress", characters: 40, seq: 9 },
            { type: "assistant_thinking_progress", characters: 3, seq: 12 },
            { type: "assistant_delta", text: "x", seq: 13 },
            { type: "history", entries: [], seq: 13 },
        ]);
        const client = await attachAgent({ socketPath, agentId: "agent-1" });
        try {
            expect(await receiveUpdates(client, 5)).toMatchObject([
                { type: "history", seq: 4 },
                { type: "assistant_thinking_progress", characters: 40, seq: 9 },
                { type: "assistant_thinking_progress", characters: 3, seq: 12 },
                { type: "assistant_delta", seq: 13 },
                { type: "history", seq: 13 },
            ]);
            expect(client.lastSequence).toBe(13);
        } finally {
            client.close();
            await closeServer(server);
        }
    },
);

socketTest(
    "attached client rejects progress that does not advance, comes first, or hides a gap after it",
    async () => {
        const rejected: Array<readonly unknown[]> = [
            [
                { type: "assistant_thinking_progress", characters: 1, seq: 1 },
            ],
            [
                { type: "history", entries: [], seq: 4 },
                { type: "assistant_thinking_progress", characters: 1, seq: 4 },
            ],
            [
                { type: "history", entries: [], seq: 4 },
                { type: "assistant_thinking_progress", characters: 1, seq: 7 },
                { type: "assistant_thinking_progress", characters: 1, seq: 6 },
            ],
            [
                { type: "history", entries: [], seq: 4 },
                { type: "assistant_thinking_progress", characters: 1, seq: 7 },
                { type: "assistant_delta", text: "lost an update", seq: 9 },
            ],
            [
                { type: "history", entries: [], seq: 4 },
                { type: "assistant_thinking_progress", characters: 1, seq: 7 },
                { type: "history", entries: [], seq: 9 },
            ],
        ];
        for (const updates of rejected) {
            const directory = temporaryDirectory();
            const socketPath = join(directory, "host.sock");
            const server = await scriptedHost(socketPath, updates);
            const client = await attachAgent({ socketPath, agentId: "agent-1" });
            try {
                let failure: unknown;
                try {
                    while (true) await client.receive();
                } catch (error) {
                    failure = error;
                }
                expect(failure).toBeInstanceOf(Error);
                expect((failure as Error).message).toMatch(
                    /non-contiguous agent update sequence|before its history checkpoint/,
                );
            } finally {
                client.close();
                await closeServer(server);
            }
        }
    },
);
