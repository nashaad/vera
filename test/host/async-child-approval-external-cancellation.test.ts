import { expect } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { attachAgent, type AttachedAgentClient } from "../../src/host/attached-client.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { defaultSessionDirectory, SessionStore } from "../../src/store/session-store.ts";
import { readPoolWorkerPids } from "../support/pool-worker-pids.ts";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";

socketAndLoopbackTest("@core cancelling a child closes its approval at an external session worker", async () => {
    await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "child-external-cancel-"));
    const outside = `${home}-outside`;
    const stub = Bun.serve({
        hostname: "127.0.0.1", port: 0,
        fetch() {
            const delta = {
                role: "assistant",
                tool_calls: [{ index: 0, id: "write", type: "function", function: {
                    name: "bash", arguments: JSON.stringify({ command: `printf crow > '${outside}'` }),
                } }],
            };
            const chunk = { id: "stub", object: "chat.completion.chunk", model: "stub-model", choices: [{ index: 0, delta, finish_reason: "tool_calls" }] };
            return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
        },
    });
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    let parentClient: AttachedAgentClient | undefined;
    let childClient: AttachedAgentClient | undefined;
    let workerPids: number[] = [];
    try {
        host = await startResidentHost({
            home, processWorker: true, processWorkerCount: 1, skipStartupDiscovery: true,
            config: {
                schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "ask", curated_models_url: "",
                providers: { stub: { protocol: "openai-chat", base_url: `http://127.0.0.1:${stub.port}/v1`, credential: "none" } },
            },
        });
        workerPids = await readPoolWorkerPids(home);
        expect(workerPids).toHaveLength(1);
        expect(workerPids[0]).not.toBe(process.pid);
        const parent = await createAgentThroughHost(host.server.socketPath, home);
        const childId = "cancel-external";
        const childPath = join(defaultSessionDirectory(home), `${childId}.jsonl`);
        await SessionStore.create(childPath, { sessionId: childId, cwd: home, parentId: parent.id });
        await host.registry.resume({ sessionPath: childPath });
        parentClient = await attachAgent({ socketPath: host.server.socketPath, agentId: parent.id });
        childClient = await attachAgent({ socketPath: host.server.socketPath, agentId: childId });
        expect((await parentClient.receive()).type).toBe("history");
        expect((await childClient.receive()).type).toBe("history");
        const sent = await host.registry.subagentSessions!.messageSubagent(parent.id, {
            type: "message_subagent", subagentId: childId, message: "Find the map.",
        });
        expect(sent.isError).toBe(false);
        const deadline = AbortSignal.timeout(10_000);
        let request = await parentClient.receive(deadline);
        while (request.type !== "ui_request" || request.request.type !== "tool_approval") {
            request = await parentClient.receive(deadline);
        }
        expect(request.request.sourceAgentId).toBe(childId);
        const requestId = request.requestId;
        const cancelled = AbortSignal.timeout(5_000);
        const interrupted = await host.registry.subagentSessions!.interruptSubagent(parent.id, {
            type: "interrupt_subagent", subagentId: childId,
        });
        expect(interrupted.isError).toBe(false);
        expect(JSON.parse(interrupted.output)).toEqual({ status: "interrupted" });
        const parentEvents: string[] = [];
        const receiveParent = async () => {
            try {
                const event = await parentClient!.receive(cancelled);
                parentEvents.push(event.type);
                return event;
            } catch (error) {
                throw new Error(`Parent did not receive the expected event; observed ${parentEvents.join(", ")}`, { cause: error });
            }
        };
        let closed = await receiveParent();
        while (closed.type !== "ui_request_closed" || closed.requestId !== requestId) {
            closed = await receiveParent();
        }
        await parentClient.send({ type: "ui_response", requestId, response: { type: "tool_approval", decision: "allow_once" } });
        const childEvents: string[] = [];
        const receiveChild = async () => {
            try {
                const event = await childClient!.receive(cancelled);
                childEvents.push(event.type);
                return event;
            } catch (error) {
                throw new Error(`Child did not finish its turn; observed ${childEvents.join(", ")}`, { cause: error });
            }
        };
        let result = await receiveChild();
        while (result.type !== "turn_finished") {
            result = await receiveChild();
        }
        expect(result.outcome).toBe("aborted");
        let notification = await receiveParent();
        while (notification.type !== "task_notification" || notification.sourceAgentId !== childId) {
            notification = await receiveParent();
        }
        expect(await Bun.file(outside).exists()).toBe(false);
    } finally {
        parentClient?.close();
        childClient?.close();
        const pageServerPid = host?.pageServerPid;
        try {
            await host?.close();
            stub.stop(true);
            for (const pid of workerPids) expect(() => process.kill(pid, 0)).toThrow();
            if (pageServerPid !== undefined) expect(() => process.kill(pageServerPid, 0)).toThrow();
        } finally {
            await rm(home, { recursive: true, force: true });
            await rm(outside, { force: true });
        }
    }
}, 30_000);
