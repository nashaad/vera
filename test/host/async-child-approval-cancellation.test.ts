import { expect } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachAgent, type AttachedAgentClient } from "../../src/host/attached-client.ts";
import { createAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { defaultSessionDirectory, SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { socketTest } from "../support/socket-probe.ts";

const config = { schema_version: 1, provider: "openrouter", model: "faux/test", approval_mode: "ask" } as const;

for (const parentOwner of ["host", "worker"] as const) {
    socketTest(`@core interrupting a child withdraws its approval from a ${parentOwner} parent`, async () => {
        await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
        const home = await mkdtemp(join(tmpdir(), "vera-dev", "child-cancel-"));
        const outside = `${home}-outside`;
        let adapters = 0;
        const host = await startResidentHost({
            home, config, inProcessWorker: true,
            createAdapter: () => new FauxAdapter(adapters++ === 0 ? [toolCall(outside), textResponse()] : [textResponse()]),
        });
        let parentClient: AttachedAgentClient | undefined;
        let childClient: AttachedAgentClient | undefined;
        try {
            const parent = parentOwner === "host"
                ? await host.registry.create({ workspace: home })
                : await createAgentThroughHost(host.server.socketPath, home);
            const childId = `cancel-${parentOwner}`;
            const childPath = join(defaultSessionDirectory(home), `${childId}.jsonl`);
            await SessionStore.create(childPath, { sessionId: childId, cwd: home, parentId: parent.id });
            if (parentOwner === "worker") await host.registry.resume({ sessionPath: childPath });
            parentClient = await attachAgent({ socketPath: host.server.socketPath, agentId: parent.id });
            childClient = await attachAgent({ socketPath: host.server.socketPath, agentId: childId });
            expect((await parentClient.receive()).type).toBe("history");
            expect((await childClient.receive()).type).toBe("history");
            const sent = await host.registry.subagentSessions!.messageSubagent(parent.id, {
                type: "message_subagent", subagentId: childId, message: "Find the map.",
            });
            expect(sent.isError).toBe(false);
            let request = await parentClient.receive(AbortSignal.timeout(5_000));
            while (request.type !== "ui_request" || request.request.type !== "tool_approval") {
                request = await parentClient.receive(AbortSignal.timeout(5_000));
            }
            const requestId = request.requestId;
            await childClient.send({ type: "abort" });
            let closed = await parentClient.receive(AbortSignal.timeout(5_000));
            while (closed.type !== "ui_request_closed" || closed.requestId !== requestId) {
                closed = await parentClient.receive(AbortSignal.timeout(5_000));
            }
            await parentClient.send({ type: "ui_response", requestId, response: { type: "tool_approval", decision: "allow_once" } });
            let notification = await parentClient.receive(AbortSignal.timeout(5_000));
            while (notification.type !== "task_notification" || notification.sourceAgentId !== childId) {
                notification = await parentClient.receive(AbortSignal.timeout(5_000));
            }
            expect(await Bun.file(outside).exists()).toBe(false);
        } finally {
            parentClient?.close();
            childClient?.close();
            const pageServerPid = host.pageServerPid;
            try {
                await host.close();
                if (pageServerPid !== undefined) expect(() => process.kill(pageServerPid, 0)).toThrow();
            } finally {
                await rm(home, { recursive: true, force: true });
                await rm(outside, { force: true });
            }
        }
    }, 20_000);
}

function toolCall(outside: string): AssistantMessage {
    return { role: "assistant", content: [{ type: "tool_call", id: "write", name: "bash", input: { command: `printf crow > ${outside}` } }], source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "tool_use" };
}

function textResponse(): AssistantMessage {
    return { role: "assistant", content: [{ type: "text", text: "Finished." }], source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "stop" };
}
