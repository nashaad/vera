import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isToolApprovalUiRequestUpdate } from "../../src/engine/protocol.ts";
import { createConsumerRegistry } from "../../src/host/consumers.ts";
import { InboxDeliveryCoordinator } from "../../src/host/inbox-delivery.ts";
import { messageSessions } from "../../src/host/message-sessions.ts";
import { startSessionHost } from "../../src/host/session-host.ts";
import { sessionEndpoint } from "../../src/host/session-host/endpoint.ts";
import { StartupFindings } from "../../src/host/startup-findings.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import { emptyUsage, type AssistantMessage, type ModelRequest } from "../../src/model/types.ts";
import { createAuthStorage } from "../../src/providers/auth-storage.ts";
import { Inbox } from "../../src/store/inbox.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const config = { schema_version: 1, provider: "openrouter", model: "faux/test", approval_mode: "ask" } as const;

function response(content: AssistantMessage["content"], stopReason: "tool_use" | "stop"): AssistantMessage {
    return { role: "assistant", content, source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason };
}

async function setup(tool: "read" | "bash", gated: boolean) {
    const home = await mkdtemp(join(tmpdir(), "vera-msgall-integration-"));
    await writeFile(join(home, "map.txt"), "treasure map");
    const inbox = Inbox.open(join(home, "inbox.db"));
    const delivery = new InboxDeliveryCoordinator(createConsumerRegistry(inbox));
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([
        response([{ type: "tool_call", id: "crow-call", name: tool, input: tool === "read" ? { path: join(home, "map.txt") } : { command: "env APPROVAL=ran" } }], "tool_use"),
        response([{ type: "text", text: "done" }], "stop"),
    ]);
    const host = await startSessionHost({
        sessions: "all", config, currentConfig: () => config, currentReachability: () => () => true,
        home, configPath: join(home, "config.json"), cacheDirectory: join(home, "catalog"),
        sessionDirectory: join(home, "sessions"), sessionIdentityReservationRoot: home,
        blockedDirectory: join(home, "blocked"), modelFailureLedgerPath: join(home, "failures.jsonl"),
        authStorage: createAuthStorage({ path: join(home, "auth.json") }),
        createAdapter: () => ({ stream(request) {
            requests.push({ ...request, messages: structuredClone(request.messages) });
            const source = faux.stream(request);
            if (requests.length !== 1 || !gated) return source;
            entered.resolve();
            const stream = new ModelEventStream();
            void (async () => { for await (const event of source) { await gate.promise; stream.push(event); } })();
            return stream;
        } }),
        hostLog: () => {}, startupLog: () => {}, startupFindings: new StartupFindings(),
        timed: async (_phase, run) => await run(), createServices: () => ({ models: {}, inboxDelivery: delivery }),
        turnsHeld: () => false, inboxActorForSession: () => null, annexUrl: () => undefined,
        forgetRestartRecords: () => {}, recentScheduleRuns: () => [], onWorkChanged: () => () => {},
    });
    host.startStorage();
    const path = join(home, "crow.jsonl");
    const agent = await host.registry.create({ id: "crow", workspace: home, sessionPath: path });
    const attachment = agent.attach();
    await attachment.receive(AbortSignal.timeout(5000));
    const endpoint = sessionEndpoint(host);
    return {
        home, host, path, attachment, requests, gate, entered,
        send: (ids: string[], text: string) => messageSessions(ids, text, (id, prompt) => endpoint.queueWhileActive!(id, prompt)),
        async close() {
            gate.resolve();
            attachment.detach();
            try { await host.close(); } finally { delivery.close(); inbox.close(); await rm(home, { recursive: true, force: true }); }
        },
    };
}

async function throughTurn(attachment: Awaited<ReturnType<typeof setup>>["attachment"]) {
    while ((await attachment.receive(AbortSignal.timeout(5000))).type !== "turn_finished") {}
}

test("@core message all queues a running session and joins after its tool step", async () => {
    const s = await setup("read", true);
    try {
        s.attachment.send({ type: "prompt", content: "read the map" });
        await Promise.race([s.entered.promise, Bun.sleep(5000).then(() => { throw new Error("model did not start"); })]);
        expect(await s.send(["crow"], "check the rigging")).toEqual([{ session_id: "crow", outcome: "queued" }]);
        expect((await SessionStore.open(s.path)).queuedPrompts()).toEqual([expect.objectContaining({ content: "check the rigging" })]);
        s.gate.resolve();
        await throughTurn(s.attachment);
        expect(s.requests).toHaveLength(2);
        expect(s.requests[1]!.messages.map((message) => message.role).slice(-3)).toEqual(["assistant", "tool_result", "user"]);
        expect(JSON.stringify(s.requests[1]!.messages.at(-1))).toContain("check the rigging");
        expect((await SessionStore.open(s.path)).queuedPrompts()).toEqual([]);
    } finally { await s.close(); }
}, 10000);

test("@core message all keeps an approval-waiting session queued until answered", async () => {
    const s = await setup("bash", false);
    try {
        s.attachment.send({ type: "prompt", content: "check the sails" });
        let approval;
        while (true) {
            const update = await s.attachment.receive(AbortSignal.timeout(5000));
            if (update.type === "ui_request" && isToolApprovalUiRequestUpdate(update)) { approval = update; break; }
        }
        expect(await s.send(["crow"], "check the rigging")).toEqual([{ session_id: "crow", outcome: "queued" }]);
        expect((await SessionStore.open(s.path)).queuedPrompts()).toEqual([expect.objectContaining({ content: "check the rigging" })]);
        expect(s.requests).toHaveLength(1);
        s.attachment.send({ type: "ui_response", requestId: approval.requestId, response: { type: "tool_approval", decision: "deny" } });
        await throughTurn(s.attachment);
        expect(s.requests).toHaveLength(2);
        expect(s.requests[1]!.messages.map((message) => message.role).slice(-3)).toEqual(["assistant", "tool_result", "user"]);
        expect(JSON.stringify(s.requests[1]!.messages.at(-1))).toContain("check the rigging");
        expect((await SessionStore.open(s.path)).queuedPrompts()).toEqual([]);
    } finally { await s.close(); }
}, 10000);

test("@core message all does not start an idle session", async () => {
    const s = await setup("read", false);
    try {
        expect(await s.send(["crow"], "check the rigging")).toEqual([{ session_id: "crow", outcome: "idle" }]);
        expect(s.requests).toHaveLength(0);
        expect(s.host.registry.agents.get("crow")!.store.queuedPrompts()).toEqual([]);
    } finally { await s.close(); }
}, 10000);
