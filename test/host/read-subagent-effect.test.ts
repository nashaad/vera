import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { localReadSubagent } from "../../src/host/agent-registry/read-subagent.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { decodeSubagentCursor } from "../../src/tools/subagent-cursor.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

test("@core read subagent effect authorizes direct children and pages without waking", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-read-child-"));
    const registry = new AgentRegistry({ model: "faux/test", provider: "faux", approvalMode: "ask", createAdapter: () => new FauxAdapter([]) });
    try {
        const parent = await registry.create({ workspace: home, sessionPath: join(home, "parent.jsonl") });
        const stranger = await registry.create({ workspace: home, sessionPath: join(home, "stranger.jsonl") });
        const child = await registry.createWithKind({ workspace: home, sessionPath: join(home, "child.jsonl") }, "background", { parentId: parent.id, approvalMode: "ask" });
        const entry = registry.agents.get(child.id)!;
        for (let i = 0; i < 45; i++) await entry.store.appendMessage({ role: "user", content: [{ type: "text", text: `crow ${i}` }] });
        const effect = { type: "read_subagent" as const, subagentId: child.id, limit: 10 };
        const apply = registry.agents.get(parent.id)!.loopServices!.applyToolEffect!;
        const context = { approvalMode: "ask" as const, model: "faux/test" };
        const first = await apply(effect, new AbortController().signal, context);
        expect(first.isError).toBe(false);
        const page = JSON.parse(first.output);
        expect(page.history.records).toHaveLength(10);
        const second = JSON.parse((await apply({ ...effect, cursor: page.history.next }, new AbortController().signal, context)).output);
        expect(second.history.records).toHaveLength(10);
        expect(new Set([...page.history.records, ...second.history.records].map((item: { offset: number }) => item.offset)).size).toBe(20);
        const childApply = entry.loopServices!.applyToolEffect!;
        const waiting = childApply({ type: "ask_parent", question: "Where is the map?" }, new AbortController().signal, context);
        const question = JSON.parse((await apply(effect, new AbortController().signal, context)).output).question;
        expect(question.question).toBe("Where is the map?");
        const denied = await registry.agents.get(stranger.id)!.loopServices!.applyToolEffect!(effect, new AbortController().signal, context);
        expect(denied.isError).toBe(true);
        const answered = await apply({ type: "answer_subagent", subagentId: child.id, requestId: question.request_id, answer: "Aft" }, new AbortController().signal, context);
        expect(answered.isError).toBe(false);
        expect(JSON.parse((await waiting).output)).toEqual({ answer: "Aft" });
        expect(JSON.parse((await apply(effect, new AbortController().signal, context)).output).question).toBeNull();
    } finally {
        await registry.close();
        await rm(home, { recursive: true, force: true });
    }
});

test("@core pending approval input is paged by request id without retaining serialized input", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-read-request-"));
    try {
        const store = await SessionStore.create(join(home, "child.jsonl"), { sessionId: "child", cwd: home });
        const agent = new ResidentAgent("child", home);
        const input = { command: "🦜".repeat(20_000), nested: { diff: "crow\n".repeat(5_000) } };
        for (let i = 0; i < 45; i += 1) {
            agent.engine.send({
                type: "ui_request", seq: i + 1, requestId: `request-${i}`,
                request: {
                    type: "tool_approval", toolCall: { id: `call-${i}`, name: "bash", input },
                    reason: "approval", warning: "", ...(i === 0 ? { restrictedChoices: true } : {}),
                },
            });
        }
        const child = { parentId: "parent", kind: "background", agent, store, modelSettings: {} };
        const registry = { agents: new Map([["child", child]]) } as unknown as AgentRegistry;
        const base = { type: "read_subagent" as const, subagentId: "child" };
        const first = JSON.parse((await localReadSubagent(registry, "parent", base)).output);
        expect(first.pending_requests.requests).toHaveLength(40);
        expect(first.pending_requests.requests[0]).toEqual({ request_id: "request-0", type: "tool_approval" });
        expect(first.pending_requests.next).toBe("q1.40");
        const second = JSON.parse((await localReadSubagent(registry, "parent", { ...base, requestsOffset: 40 })).output);
        expect(second.pending_requests.requests).toHaveLength(5);
        expect(second.pending_requests.next).toBeNull();
        let offset: number | null = 0;
        let assembled = "";
        let count = 0;
        while (offset !== null) {
            const result = await localReadSubagent(registry, "parent", { ...base, requestId: "request-0", requestOffset: offset });
            expect(result.isError).toBe(false);
            const page = JSON.parse(result.output);
            expect(page.text.length).toBeLessThanOrEqual(16 * 1024);
            expect(page.total_length).toBe(JSON.stringify(input).length);
            expect(page.restricted_choices).toBe(true);
            assembled += page.text;
            const cursor = page.next === null ? undefined : decodeSubagentCursor(page.next);
            offset = cursor?.kind === "request" ? cursor.offset : null;
            if (++count > 20) throw new Error("Request page did not advance");
        }
        expect(assembled).toBe(JSON.stringify(input));
        agent.engine.send({ type: "ui_request_closed", seq: 46, requestId: "request-0" });
        const gone = await localReadSubagent(registry, "parent", { ...base, requestId: "request-0", requestOffset: 1 });
        expect(gone.isError).toBe(true);
        expect(JSON.parse(gone.output)).toEqual({ error: "gone" });
        expect((await localReadSubagent(registry, "stranger", { ...base, requestId: "request-1" })).isError).toBe(true);
        agent.close();
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

test("raw child history excludes parent approval answers", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-read-attribution-"));
    try {
        const path = join(home, "child.jsonl");
        const store = await SessionStore.create(path, { sessionId: "child", cwd: home });
        await store.appendMessage({ role: "tool_result", toolCallId: "call", toolName: "read",
            content: [{ type: "text", text: "visible" }], isError: false }, {
            parentApprovalAnswers: [{ sessionId: "parent", requestId: "private-request", decision: "deny" }],
        });
        const registry = { agents: new Map(), storedPeers: {
            withTarget: async (_id: string, fn: (target: unknown) => Promise<unknown>) =>
                fn({ parent_id: "parent", kind: "background", session_path: path }),
        } } as unknown as AgentRegistry;
        const output = await localReadSubagent(registry, "parent", { type: "read_subagent", subagentId: "child" });
        expect(output.output).toContain("visible");
        expect(output.output).not.toContain("parentApprovalAnswers");
        expect(output.output).not.toContain("private-request");
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

test("@core a stored child can be read without loading its session", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-read-stored-child-"));
    try {
        const path = join(home, "child.jsonl");
        const store = await SessionStore.create(path, { sessionId: "child", cwd: home });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "stored" }] });
        let reads = 0;
        const registry = {
            agents: new Map(),
            getPeer: () => undefined,
            storedPeers: {
                withTarget: async (_id: string, fn: (target: unknown) => Promise<unknown>) => {
                    reads += 1;
                    return fn({ id: "child", parent_id: "parent", kind: "background", session_path: path });
                },
            },
        } as unknown as AgentRegistry;
        const output = await localReadSubagent(registry, "parent", { type: "read_subagent", subagentId: "child" });
        expect(output.isError).toBe(false);
        expect(JSON.parse(output.output).history.records.some((entry: { record: { type: string } }) => entry.record.type === "message")).toBe(true);
        expect(reads).toBe(1);
        expect(registry.agents.size).toBe(0);
        const denied = await localReadSubagent(registry, "stranger", { type: "read_subagent", subagentId: "child" });
        expect(denied.isError).toBe(true);
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});
