import { expect } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resumeAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { attachAgent, type AttachedAgentClient } from "../../src/host/attached-client.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { defaultSessionDirectory, SessionStore } from "../../src/store/session-store.ts";
import { readPoolWorkerPids } from "../support/pool-worker-pids.ts";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";

interface StubMessage {
    readonly role?: string;
    readonly content?: unknown;
    readonly tool_calls?: Array<{ readonly id?: string; readonly function?: { readonly name?: string } }>;
}

const PARENT_TOOLS = ["list_subagents", "read_subagent", "interrupt_subagent", "answer_subagent"];
const ALL_NEW_TOOLS = [...PARENT_TOOLS, "ask_parent"];

function toolNames(body: Record<string, unknown>): string[] {
    return ((body.tools ?? []) as Array<{ function?: { name?: string }; name?: string }>)
        .map((tool) => tool.function?.name ?? tool.name ?? "");
}

function messagesOf(body: Record<string, unknown>): StubMessage[] {
    return (body.messages ?? []) as StubMessage[];
}

function called(body: Record<string, unknown>, name: string): boolean {
    return messagesOf(body).some((message) =>
        message.role === "assistant" && (message.tool_calls ?? []).some((call) => call.function?.name === name));
}

function textOf(body: Record<string, unknown>): string {
    return JSON.stringify(body.messages ?? []);
}

function toolCall(name: string, id: string, input: Record<string, unknown>): Record<string, unknown> {
    return {
        role: "assistant",
        tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(input) } }],
    };
}

function reply(delta: Record<string, unknown>, finishReason: "tool_calls" | "stop"): Response {
    const chunk = {
        id: "stub",
        object: "chat.completion.chunk",
        model: "stub-model",
        choices: [{ index: 0, delta, finish_reason: finishReason }],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
    });
}

socketAndLoopbackTest("@core the new subagent tools run through a host worker and a local provider", async () => {
    await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "subagent-tools-"));
    const requests: Record<string, unknown>[] = [];
    const stub = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            const body = await request.json() as Record<string, unknown>;
            requests.push(body);
            const tools = toolNames(body);
            if (tools.includes("ask_parent")) {
                return called(body, "ask_parent")
                    ? reply({ role: "assistant", content: "The map is aft." }, "stop")
                    : reply(toolCall("ask_parent", "call-ask", { question: "Where is the map?" }), "tool_calls");
            }
            if (tools.includes("list_subagents")) {
                const question = textOf(body).match(/Subagent (\S+) asks \(request ([^)]+)\): ([\s\S]*?) Use answer_subagent to answer\./);
                if (question !== null && !called(body, "answer_subagent")) {
                    return reply(toolCall("answer_subagent", "call-answer", {
                        subagent_id: question[1]!,
                        request_id: question[2]!,
                        answer: "Aft of the crow's nest.",
                    }), "tool_calls");
                }
                if (!called(body, "list_subagents")) {
                    return reply(toolCall("list_subagents", "call-list", { limit: 10 }), "tool_calls");
                }
                if (!called(body, "read_subagent")) {
                    return reply(toolCall("read_subagent", "call-read", { subagent_id: "child", limit: 2 }), "tool_calls");
                }
                if (!called(body, "async_subagent")) {
                    return reply(toolCall("async_subagent", "call-spawn", { description: "Ask the parent where the map is." }), "tool_calls");
                }
                return reply({ role: "assistant", content: "Finished." }, "stop");
            }
            return reply({ role: "assistant", content: "Unknown session." }, "stop");
        },
    });
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    let client: AttachedAgentClient | undefined;
    let workerPids: number[] = [];
    try {
        const directory = defaultSessionDirectory(home);
        await mkdir(directory, { recursive: true });
        const parentPath = join(directory, "parent.jsonl");
        const childPath = join(directory, "child.jsonl");
        await SessionStore.create(parentPath, { sessionId: "parent", cwd: home });
        const child = await SessionStore.create(childPath, {
            sessionId: "child",
            cwd: home,
            delegation: { kind: "subagent", parentId: "parent", models: [{ provider: "stub", model: "stub-model" }] },
        });
        await child.appendMessage({ role: "user", content: [{ type: "text", text: "Find the crow's map." }] });
        host = await startResidentHost({
            home,
            processWorker: true,
            processWorkerCount: 1,
            skipStartupDiscovery: true,
            config: {
                schema_version: 1,
                provider: "stub",
                model: "stub-model",
                approval_mode: "ask",
                curated_models_url: "",
                providers: {
                    stub: {
                        protocol: "openai-chat",
                        base_url: `http://127.0.0.1:${stub.port}/v1`,
                        credential: "none",
                    },
                },
            },
        });
        workerPids = await readPoolWorkerPids(home);
        expect(workerPids).toHaveLength(1);
        expect(workerPids[0]).not.toBe(process.pid);
        const parent = await resumeAgentThroughHost(host.server.socketPath, parentPath);
        expect(parent.location?.worker_id).toBe("w0");
        client = await attachAgent({ socketPath: host.server.socketPath, agentId: parent.id });
        expect((await client.receive()).type).toBe("history");
        await client.send({ type: "prompt", content: "List and read the child, then start a background child." });
        const deadline = Date.now() + 20_000;
        let done = false;
        while (Date.now() < deadline) {
            const parentMessages = (await SessionStore.open(parentPath)).messages();
            const answered = parentMessages.some((message) =>
                message.role === "assistant" && JSON.stringify(message.content).includes("answer_subagent"));
            const childDone = JSON.stringify(parentMessages).includes("<summary>The map is aft.</summary>");
            if (answered && childDone) {
                done = true;
                break;
            }
            let update;
            try {
                update = await client.receive(AbortSignal.timeout(200));
            } catch (error) {
                if (error instanceof DOMException && error.name === "TimeoutError") continue;
                throw error;
            }
            if (update.type === "agent_failed") throw new Error(`agent failed: ${update.detail}`);
            if (update.type === "ui_request" && update.request.type === "tool_approval") {
                await client.send({
                    type: "ui_response",
                    requestId: update.requestId,
                    response: { type: "tool_approval", decision: "allow_once" },
                });
            }
        }
        expect(done).toBe(true);

        const parentMessages = (await SessionStore.open(parentPath)).messages();
        const spawnId = /Async subagent (\S+) started/.exec(JSON.stringify(parentMessages))?.[1];
        expect(spawnId).toBeDefined();
        const spawnedMessages = (await SessionStore.open(join(directory, `${spawnId}.jsonl`))).messages();
        const list = parentMessages.find((message) => message.role === "tool_result" && message.toolCallId === "call-list");
        const read = parentMessages.find((message) => message.role === "tool_result" && message.toolCallId === "call-read");
        const answer = parentMessages.find((message) => message.role === "tool_result" && message.toolCallId === "call-answer");
        const ask = spawnedMessages.find((message) => message.role === "tool_result" && message.toolCallId === "call-ask");
        expect(list).toMatchObject({ isError: false });
        expect(read).toMatchObject({ isError: false });
        expect(answer).toMatchObject({ isError: false });
        expect(ask).toMatchObject({ isError: false });
        expect(JSON.stringify(list)).toContain("child");
        expect(JSON.stringify(read)).toContain("Find the crow's map.");
        expect(JSON.stringify(answer)).toContain("answered");
        expect(JSON.stringify(ask)).toContain("Aft of the crow's nest.");
        expect(JSON.stringify(parentMessages)).toContain("Use answer_subagent to answer.");
        expect(JSON.stringify(spawnedMessages)).toContain("The map is aft.");

        const parentRequest = requests.find((body) => toolNames(body).includes("list_subagents"));
        const childRequest = requests.find((body) => toolNames(body).includes("ask_parent"));
        expect(parentRequest).toBeDefined();
        expect(childRequest).toBeDefined();
        const parentSent = toolNames(parentRequest!);
        for (const name of PARENT_TOOLS) expect(parentSent).toContain(name);
        expect(parentSent).not.toContain("ask_parent");
        expect(parentSent).not.toContain("answer_subagent_approval");
        const childSent = toolNames(childRequest!);
        for (const name of ALL_NEW_TOOLS) {
            if (name === "ask_parent") expect(childSent).toContain(name);
            else expect(childSent).not.toContain(name);
        }
        expect(childSent).not.toContain("answer_subagent_approval");
    } finally {
        client?.close();
        const pageServerPid = host?.pageServerPid;
        try {
            await host?.close();
            stub.stop(true);
            for (const pid of workerPids) expect(() => process.kill(pid, 0)).toThrow();
            if (pageServerPid !== undefined) expect(() => process.kill(pageServerPid, 0)).toThrow();
        } finally {
            await rm(home, { recursive: true, force: true });
        }
    }
}, 30_000);
