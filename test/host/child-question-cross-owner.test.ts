import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import type { AnswerSubagentEffect, ToolOutput } from "../../src/tools/types.ts";
import { localAskParent } from "../../src/host/agent-registry/child-question-effect.ts";
import { HostRouter, type SessionEndpoint } from "../../src/host/pool/router.ts";
import { serveSessionEndpoint } from "../../src/host/pool/remote-endpoint.ts";
import { serveRoutedMethod } from "../../src/host/pool/remote-routing.ts";
import { sessionEndpoint } from "../../src/host/session-host/endpoint.ts";
import type { SessionHost } from "../../src/host/session-host/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

test("@core live child question routes across owners and marks list and read waiting", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-question-route-"));
    const registry = new AgentRegistry({ model: "faux/test", provider: "faux", approvalMode: "ask", createAdapter: () => new FauxAdapter([]) });
    try {
        const child = await registry.createWithKind({ workspace: home, sessionPath: join(home, "child.jsonl") }, "background", { parentId: "parent", approvalMode: "ask" });
        const endpoint = sessionEndpoint({ registry } as SessionHost);
        const signal = new AbortController().signal;
        const worker = {
            residents: async () => [{ id: child.id, parentId: "parent", workspace: home, sessionPath: join(home, "child.jsonl") }],
            answerSubagent: (parentId: string, effect: AnswerSubagentEffect) => serveSessionEndpoint(endpoint, "answerSubagent", [parentId, effect], signal) as Promise<ToolOutput>,
            readSubagent: endpoint.readSubagent,
            listSubagents: endpoint.listSubagents,
        } as unknown as SessionEndpoint;
        const host = {
            residents: async () => [{ id: "parent", workspace: home, sessionPath: join(home, "parent.jsonl") }],
            list: async () => [],
            notifyParent: async () => true,
            listSubagents: async () => ({ children: [], total: 0, nextCursor: null }),
        } as unknown as SessionEndpoint;
        const router = new HostRouter({ host, worker, hostSocket: "host", workerSocket: "worker", buildId: "test" });
        (registry as unknown as { subagentSessions: HostRouter }).subagentSessions = router;
        const pending = localAskParent(registry, child.id, { type: "ask_parent", question: "Where is the map?" }, signal);
        const read = { type: "read_subagent" as const, subagentId: child.id };
        const page = JSON.parse((await router.readSubagent("parent", read)).output);
        expect(page.status).toBe("waiting");
        expect(page.question.question).toBe("Where is the map?");
        expect((await router.listSubagents("parent", { type: "list_subagents" })).children[0]?.status).toBe("waiting");
        const answer = { type: "answer_subagent" as const, subagentId: child.id, requestId: page.question.request_id, answer: "Aft" };
        expect((await router.answerSubagent("stranger", answer)).isError).toBe(true);
        expect((await router.answerSubagent("parent", { ...answer, requestId: "wrong" })).isError).toBe(true);
        expect((await serveRoutedMethod(router, "router", "answerSubagent", ["parent", answer], signal) as { isError: boolean }).isError).toBe(false);
        expect(JSON.parse((await pending).output)).toEqual({ answer: "Aft" });
        expect(JSON.parse((await router.answerSubagent("parent", answer)).output)).toMatchObject({ status: "already_answered" });
        const after = JSON.parse((await router.readSubagent("parent", read)).output);
        expect(after.question).toBeNull();
        expect(after.status).not.toBe("waiting");
        expect((await router.listSubagents("parent", { type: "list_subagents" })).children[0]?.status).not.toBe("waiting");
        await expect(serveRoutedMethod(router, "router", "answerSubagent", ["parent", { ...answer, answer: 7 }], signal)).rejects.toThrow();
        await expect(serveSessionEndpoint(endpoint, "answerSubagent", ["parent", { ...answer, requestId: 7 }], signal)).rejects.toThrow();
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
});
