import { describe, expect, test } from "bun:test";
import { messageAllDelivery, messageSessions, MESSAGE_ALL_SOURCE } from "../../src/host/message-sessions.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry/support.ts";
import type { MessageSessionsRequest } from "../../src/host/protocol.ts";
import { Inbox } from "../../src/store/inbox.ts";
import { sessionRows } from "../../clients/ui/src/protocol/sessions.ts";
import { messageAllRecipients } from "../../clients/ui/src/session/messageAll.ts";

const agent = (id: string, status: RegisteredAgentSummary["status"], extra: Partial<RegisteredAgentSummary> = {}): RegisteredAgentSummary => ({
    id, status, workspace: "/unused", session_path: "/unused", kind: "interactive", live: true, ...extra,
});
const request: MessageSessionsRequest = {
    type: "message_sessions", request_id: "crow", session_ids: ["sender", "waiting", "idle", "parked", "child", "archived", "failed", "closed", "missing"],
    text: "Ahoy", origin: { type: "session", session_id: "sender" },
};

describe("message sessions", () => {
    test("@core admits distinct entries only for eligible top-level recipients", async () => {
        const inbox = Inbox.open(":memory:");
        try {
            const agents = [agent("sender", "working", { title: "Host title" }), agent("waiting", "waiting"),
                agent("idle", "idle"), agent("parked", "idle", { live: false }),
                agent("child", "working", { parent_id: "sender" }), agent("archived", "idle", { archived: true }),
                agent("failed", "failed", { live: false }), agent("closed", "closed", { live: false })];
            const append = async (key: string, entry: Parameters<Inbox["appendOnceAdmitted"]>[2]) => inbox.appendOnceAdmitted(MESSAGE_ALL_SOURCE, key, entry);
            expect(await messageSessions(request, agents, append)).toEqual([
                { session_id: "sender", outcome: "queued" }, { session_id: "waiting", outcome: "queued" },
                { session_id: "idle", outcome: "queued" }, { session_id: "parked", outcome: "not_open" },
                { session_id: "child", outcome: "not_open" }, { session_id: "archived", outcome: "not_open" },
                { session_id: "failed", outcome: "not_open" }, { session_id: "closed", outcome: "not_open" },
                { session_id: "missing", outcome: "not_found" },
            ]);
            const first = inbox.producerEntry(MESSAGE_ALL_SOURCE, JSON.stringify(["crow", "sender"]))!;
            const second = inbox.producerEntry(MESSAGE_ALL_SOURCE, JSON.stringify(["crow", "waiting"]))!;
            expect(first.seq).not.toBe(second.seq);
            expect([first.address, second.address]).toEqual(["sender", "waiting"]);
            expect(inbox.isDurablyAdmitted(first.seq)).toBe(true);
            expect(inbox.isDurablyAdmitted(second.seq)).toBe(true);
            expect(messageAllDelivery(second)?.facts).toEqual({ type: "message_all", origin: "session", from: "Host title", session_id: "sender" });
            const idleSender = agents.map((a) => a.id === "sender" ? { ...a, status: "idle" as const } : a);
            expect((await messageSessions({ ...request, request_id: "again" }, idleSender, append))[0]).toEqual({ session_id: "sender", outcome: "queued" });
        } finally { inbox.close(); }
    });

    test("@core explicit empty content is excluded while typed and missing facts remain eligible", async () => {
        const agents = [
            agent("empty", "idle", { has_user_content: false }),
            agent("typed", "idle", { has_user_content: true }),
            agent("unknown", "idle"),
            agent("child", "working", { parent_id: "typed", has_user_content: true }),
            agent("nested", "working", { parent_id: "child", has_user_content: true }),
            agent("clone", "idle", { has_user_content: true }),
        ];
        const queued: string[] = [];
        const results = await messageSessions({ ...request, session_ids: agents.map((row) => row.id), origin: { type: "work" } },
            agents, async (_key, entry) => { queued.push(entry.address!); });
        expect(results).toEqual([
            { session_id: "empty", outcome: "not_open" },
            { session_id: "typed", outcome: "queued" },
            { session_id: "unknown", outcome: "queued" },
            { session_id: "child", outcome: "not_open" },
            { session_id: "nested", outcome: "not_open" },
            { session_id: "clone", outcome: "queued" },
        ]);
        expect(queued).toEqual(["typed", "unknown", "clone"]);
    });

    test("@core an empty sender is skipped but its title identifies deliveries", async () => {
        const inbox = Inbox.open(":memory:");
        try {
            const agents = [agent("sender", "idle", { title: "Crow captain", has_user_content: false }),
                agent("typed", "idle", { has_user_content: true }), agent("unknown", "idle")];
            const results = await messageSessions({ ...request, session_ids: agents.map((row) => row.id) }, agents,
                async (key, entry) => inbox.appendOnceAdmitted(MESSAGE_ALL_SOURCE, key, entry));
            expect(results).toEqual([
                { session_id: "sender", outcome: "not_open" },
                { session_id: "typed", outcome: "queued" },
                { session_id: "unknown", outcome: "queued" },
            ]);
            expect(inbox.producerEntry(MESSAGE_ALL_SOURCE, JSON.stringify(["crow", "sender"]))).toBeUndefined();
            for (const id of ["typed", "unknown"]) {
                const entry = inbox.producerEntry(MESSAGE_ALL_SOURCE, JSON.stringify(["crow", id]))!;
                expect(messageAllDelivery(entry)?.facts).toEqual({ type: "message_all", origin: "session", from: "Crow captain", session_id: "sender" });
            }
        } finally { inbox.close(); }
    });

    test("@core unavailable workers and top-level background agents are not queued", async () => {
        const agents = [agent("ready", "working"), agent("lost", "waiting"), agent("blocked", "idle"), agent("background", "working", { kind: "background" })];
        const queued: string[] = [];
        const result = await messageSessions({ ...request, session_ids: ["ready", "lost", "blocked", "background"], origin: { type: "work" } },
            agents, async (_key, entry) => { queued.push(entry.address!); }, (id) => id !== "lost",
            (id) => id === "blocked" ? "The session is blocked." : undefined);
        expect(result).toEqual([
            { session_id: "ready", outcome: "queued" },
            { session_id: "lost", outcome: "failed", reason: "unavailable", detail: "The session is unavailable." },
            { session_id: "blocked", outcome: "failed", reason: "blocked", detail: "The session is blocked." },
            { session_id: "background", outcome: "not_open" },
        ]);
        expect(queued).toEqual(["ready"]);
    });

    test("@core client count and host eligibility agree on the same session list", async () => {
        const agents = [
            agent("sender", "working"), agent("waiting", "waiting"), agent("idle", "idle"),
            agent("parked", "idle", { live: false }), agent("child", "working", { parent_id: "sender" }),
            agent("background", "working", { kind: "background" }), agent("archived", "idle", { archived: true }),
            agent("empty", "idle", { has_user_content: false }), agent("typed", "idle", { has_user_content: true }),
            agent("nested", "working", { parent_id: "child", has_user_content: true }),
            { ...agent("missing-kind", "idle"), kind: undefined } as unknown as RegisteredAgentSummary,
            agent("failed", "failed", { live: false }), agent("closed", "closed", { live: false }),
        ];
        const selected = messageAllRecipients(sessionRows({ agents })).map((row) => row.id);
        const results = await messageSessions({ ...request, session_ids: agents.map((row) => row.id), origin: { type: "work" } },
            agents, async () => {});
        expect(selected).toEqual(["sender", "waiting", "idle", "typed"]);
        expect(results.filter((row) => row.outcome === "queued").map((row) => row.session_id)).toEqual(selected);
    });

    test("@core host resolves Work and New Chat origins", async () => {
        for (const [type, from] of [["work", "Work"], ["new_chat", "New Chat"]] as const) {
            const inbox = Inbox.open(":memory:");
            try {
                await messageSessions({ ...request, session_ids: ["waiting"], origin: { type } }, [agent("waiting", "waiting")],
                    async (key, entry) => inbox.appendOnceAdmitted(MESSAGE_ALL_SOURCE, key, entry));
                const entry = inbox.producerEntry(MESSAGE_ALL_SOURCE, JSON.stringify(["crow", "waiting"]))!;
                const delivery = messageAllDelivery(entry)!;
                expect(delivery.facts).toEqual({ type: "message_all", origin: type, from });
                expect(delivery.modelEnvelope).toEqual({
                    prefix: `<message_to_all>\n  <from>${from}</from>\n  <note>The user sent this from the ${from} page to all open conversations.</note>\n  <message>`,
                    suffix: "</message>\n</message_to_all>",
                });
            } finally { inbox.close(); }
        }
    });

    test("@core envelope escapes host identity and rejects untrusted inbox families", () => {
        const inbox = Inbox.open(":memory:");
        try {
            const payload = JSON.stringify({ version: 1, text: "<&>\"'", origin: { origin: "session", from: "<&>\"'", sessionId: "<&>\"'" } });
            const entry = inbox.append({ source: MESSAGE_ALL_SOURCE, kind: "message_all", address: "one", payload });
            const delivery = messageAllDelivery(entry)!;
            expect(delivery.modelEnvelope).toEqual({
                prefix: "<message_to_all>\n  <from>&lt;&amp;&gt;&quot;&apos;</from>\n  <agent_id>&lt;&amp;&gt;&quot;&apos;</agent_id>\n  <note>The user sent this from the conversation \"&lt;&amp;&gt;&quot;&apos;\" to all open conversations. Answer here as usual. Message that conversation with agent_send, using this agent_id, only if the user asks you to.</note>\n  <message>",
                suffix: "</message>\n</message_to_all>",
            });
            expect(delivery.content).toBe("<&>\"'");
            expect(delivery.reviewAsUser).toBe(true);
            for (const spoof of [
                { source: "extension/crow", kind: "message_all" },
                { source: MESSAGE_ALL_SOURCE, kind: "extension_message" },
                { source: "agent_send", kind: "peer_message" },
            ]) expect(messageAllDelivery({ ...entry, ...spoof })).toBeUndefined();
            expect(messageAllDelivery({ ...entry, payload: JSON.stringify({ version: 0, text: "Ahoy" }) })).toBeUndefined();
        } finally { inbox.close(); }
    });

    test("@core rejects oversized batches before append", async () => {
        let calls = 0;
        await expect(messageSessions({ ...request, session_ids: Array.from({ length: 101 }, (_, i) => String(i)) }, [], async () => { calls++; })).rejects.toThrow();
        expect(calls).toBe(0);
    });
});
