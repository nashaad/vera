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

socketAndLoopbackTest("@core a parent denies a child approval at an external session worker", async () => {
    await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "child-external-answer-"));
    const outside = `${home}-outside`;
    let calls = 0;
    const stub = Bun.serve({
        hostname: "127.0.0.1", port: 0,
        fetch() {
            const first = calls++ === 0;
            const delta = first
                ? { role: "assistant", tool_calls: [{ index: 0, id: "write", type: "function", function: {
                    name: "bash", arguments: JSON.stringify({ command: `printf crow > '${outside}'` }),
                } }] }
                : { role: "assistant", content: "Finished." };
            const chunk = { id: "stub", object: "chat.completion.chunk", model: "stub-model", choices: [{ index: 0, delta, finish_reason: first ? "tool_calls" : "stop" }] };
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
        const childId = "answer-external";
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
        let childRequest = await childClient.receive(deadline);
        while (childRequest.type !== "ui_request" || childRequest.request.type !== "tool_approval") {
            childRequest = await childClient.receive(deadline);
        }
        let parentRequest = await parentClient.receive(deadline);
        while (parentRequest.type !== "ui_request" || parentRequest.request.type !== "tool_approval") {
            parentRequest = await parentClient.receive(deadline);
        }
        expect(parentRequest.request.sourceAgentId).toBe(childId);
        expect(childRequest.requestId).not.toBe(parentRequest.requestId);
        const reason = "Leave the map untouched";
        const answer = await host.registry.subagentSessions!.answerSubagentApproval(parent.id, {
            type: "answer_subagent_approval", subagentId: childId, requestId: childRequest.requestId, decision: "deny", reason,
        });
        expect(answer.isError).toBe(false);
        expect(JSON.parse(answer.output)).toEqual({ status: "answered" });
        let closed = await parentClient.receive(deadline);
        while (closed.type !== "ui_request_closed" || closed.requestId !== parentRequest.requestId) {
            closed = await parentClient.receive(deadline);
        }
        let finished = await childClient.receive(deadline);
        while (finished.type !== "turn_finished") {
            finished = await childClient.receive(deadline);
        }
        expect(finished.outcome).toBeUndefined();
        const entries = (await Bun.file(childPath).text()).trim().split("\n").map((line) => JSON.parse(line));
        const result = entries.find((entry) => entry.message?.role === "tool_result" && entry.message.toolCallId === "write");
        expect(result?.message.isError).toBe(true);
        expect(JSON.stringify(result?.message.content)).toContain(reason);
        expect(result?.parentApprovalAnswers).toEqual([{ sessionId: parent.id, requestId: childRequest.requestId, decision: "deny" }]);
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
