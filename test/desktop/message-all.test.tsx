import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { MESSAGE_ALL_LIST_FAILED, MessageAllCountLoader, listMessageAllRecipients, sendMessageAllToOpen } from "../../clients/ui/src/session/messageAllList.ts";
import type { AgentListFacts } from "../../clients/ui/src/protocol/client.ts";
import { MessageAllSummary } from "../../clients/ui/src/session/MessageAllSummary.tsx";
import {
    MESSAGE_ALL_NO_RECIPIENTS,
    MESSAGE_ALL_RESTART,
    MESSAGE_ALL_TEXT_ONLY,
    MESSAGE_ALL_UNCONFIRMED,
    messageAllHint,
    messageAllRecipients,
    messageAllReport,
    messageAllSubmission,
    parseMessageAllPrefix,
    sendMessageAll,
} from "../../clients/ui/src/session/messageAll.ts";
import type { MessageSessionsOrigin } from "../../clients/ui/src/protocol/message-sessions.ts";
import { sessionRows, type SessionRow, type SessionStatus } from "../../clients/ui/src/protocol/sessions.ts";
import { parseSessionCache } from "../../clients/ui/src/protocol/sessionCache.ts";

function row(id: string, status: SessionStatus, parentId?: string): SessionRow {
    return { id, name: id, workspace: "", status, live: true, kind: "interactive", chat: true, ...(parentId === undefined ? {} : { parentId }) };
}

test("@core message all selects live non-archived top-level rows including idle and the current chat", () => {
    const rows = [
        row("current", "working"), row("waiting", "waiting"), row("idle", "idle"),
        row("child", "working", "current"), { ...row("parked", "idle"), live: false },
        { ...row("failed", "other"), live: false }, { ...row("closed", "completed"), live: false },
        { ...row("archived", "working"), archived: true }, row("current", "working"),
    ];
    expect(messageAllRecipients(rows).map((item) => item.id)).toEqual(["current", "waiting", "idle"]);
    expect(messageAllHint(messageAllRecipients(rows).length)).toBe("Message all: 3 sessions.");
});

test("@core message all count matches the host eligible mixed list", () => {
    const agents = [
        { id: "sender", kind: "interactive", live: true, status: "working" },
        { id: "idle", kind: "interactive", live: true, status: "idle" },
        { id: "waiting", kind: "interactive", live: true, status: "waiting" },
        { id: "background", kind: "background", live: true, status: "working" },
        { id: "missing-kind", live: true, status: "idle" },
        { id: "child", kind: "interactive", live: true, parent_id: "sender" },
        { id: "parked", kind: "interactive", live: false },
        { id: "archived", kind: "interactive", live: true, archived: true },
    ];
    const rows = sessionRows({ agents });
    expect(rows.find((item) => item.id === "background")?.kind).toBe("background");
    expect(messageAllRecipients(rows).map((item) => item.id)).toEqual(["sender", "idle", "waiting"]);
    expect(messageAllHint(messageAllRecipients(rows).length)).toBe("Message all: 3 sessions.");
    const cached = parseSessionCache(rows);
    expect(cached).toBeDefined();
    expect(messageAllRecipients(cached!).map((item) => item.id)).toEqual(["sender", "idle", "waiting"]);
    expect(messageAllRecipients([{ ...row("future", "idle"), kind: "unknown" }])).toEqual([]);
    const legacyCache = parseSessionCache([{ ...row("legacy", "idle"), kind: undefined }]);
    expect(legacyCache).toBeDefined();
    expect(messageAllRecipients(legacyCache!)).toEqual([]);
});

test("@core message all carries user content facts through session rows and cache", () => {
    const agents = [
        { id: "empty", kind: "interactive", live: true, has_user_content: false },
        { id: "typed", kind: "interactive", live: true, has_user_content: true },
        { id: "missing", kind: "interactive", live: true },
        { id: "child", kind: "interactive", live: true, has_user_content: true, parent_id: "typed" },
        { id: "nested", kind: "interactive", live: true, has_user_content: true, parent_id: "child" },
        { id: "clone", kind: "interactive", live: true, has_user_content: true, forked_from: "child" },
    ];
    const rows = sessionRows({ agents });
    expect(rows.map((item) => [item.id, item.hasUserContent])).toEqual([
        ["empty", false], ["typed", true], ["missing", undefined], ["child", true], ["nested", true], ["clone", true],
    ]);
    const cached = parseSessionCache(rows);
    expect(cached).toEqual(rows);
    expect(messageAllRecipients(cached!).map((item) => item.id)).toEqual(["typed", "missing", "clone"]);
    expect(parseSessionCache([{ ...row("invalid", "idle"), hasUserContent: "false" }])).toBeUndefined();
});

test("@core message all prefix is literal and preserves the remaining text", () => {
    expect(parseMessageAllPrefix("@all  crow\n ")).toBe(" crow\n ");
    expect(parseMessageAllPrefix("@all ")).toBe("");
    for (const text of ["@all", "@all\tcrow", " @all crow", "@All crow", "crow @all crow"]) {
        expect(parseMessageAllPrefix(text)).toBeUndefined();
    }
});

test("@core message all hint counts the eligible recipients", () => {
    expect(messageAllHint(0)).toBe("Message all: 0 sessions.");
    expect(messageAllHint(1)).toBe("Message all: 1 session.");
    expect(messageAllHint(2)).toBe("Message all: 2 sessions.");
});

test("@core message all refreshes the count only when session rows change", async () => {
    const answers: ((value: AgentListFacts) => void)[] = [];
    const counts: (number | undefined)[] = [];
    const loader = new MessageAllCountLoader(
        () => new Promise((resolve) => { answers.push(resolve); }),
        (count) => { counts.push(count); },
    );
    const first = row("one", "idle");
    loader.update(true, [first]);
    loader.update(true, [{ ...first }]);
    expect(answers).toHaveLength(1);
    expect(counts).toEqual([]);
    answers[0]!({ agents: [{ id: "one", status: "idle", kind: "interactive", live: true }] });
    await Bun.sleep(0);
    expect(counts).toEqual([1]);
    loader.update(true, [{ ...first, status: "working" }]);
    loader.update(true, [{ ...first, status: "waiting" }]);
    expect(answers).toHaveLength(3);
    answers[1]!({ agents: [] });
    answers[2]!({ agents: [
        { id: "one", status: "idle", kind: "interactive", live: true },
        { id: "two", status: "idle", kind: "interactive", live: true },
    ] });
    await Bun.sleep(0);
    expect(counts).toEqual([1, 2]);
    loader.update(false, [first]);
    expect(counts).toEqual([1, 2, undefined]);
    loader.update(true, [first]);
    expect(answers).toHaveLength(4);
    loader.dispose();
    answers[3]!({ agents: [] });
    await Bun.sleep(0);
    expect(counts).toEqual([1, 2, undefined]);
});

test("@core message all retries a failed count on the next equal-row update", async () => {
    const counts: (number | undefined)[] = [];
    let listings = 0;
    const loader = new MessageAllCountLoader(async () => {
        listings += 1;
        if (listings === 1) throw new Error("listing failed");
        return { agents: [{ id: "crow", kind: "interactive", live: true, status: "idle" }] };
    }, (count) => { counts.push(count); });
    const first = row("crow", "idle");
    loader.update(true, [first]);
    await Bun.sleep(0);
    expect(listings).toBe(1);
    expect(counts).toEqual([undefined]);
    await Bun.sleep(0);
    expect(listings).toBe(1);

    loader.update(true, [{ ...first }]);
    await Bun.sleep(0);
    expect(listings).toBe(2);
    expect(counts).toEqual([undefined, 1]);
    loader.update(true, [{ ...first }]);
    expect(listings).toBe(2);
    loader.dispose();
});

test("@core a replaced count failure does not clear the newer request", async () => {
    const requests: { resolve: (value: AgentListFacts) => void; reject: (error: Error) => void }[] = [];
    const counts: (number | undefined)[] = [];
    const loader = new MessageAllCountLoader(
        () => new Promise((resolve, reject) => { requests.push({ resolve, reject }); }),
        (count) => { counts.push(count); },
    );
    const first = row("crow", "idle");
    const replacement = { ...first, status: "working" as const };
    loader.update(true, [first]);
    loader.update(true, [replacement]);
    expect(requests).toHaveLength(2);
    requests[0]!.reject(new Error("old listing failed"));
    await Bun.sleep(0);
    expect(counts).toEqual([]);
    loader.update(true, [{ ...replacement }]);
    expect(requests).toHaveLength(2);

    requests[1]!.resolve({ agents: [{ id: "crow", kind: "interactive", live: true, status: "working" }] });
    await Bun.sleep(0);
    expect(counts).toEqual([1]);
    loader.update(true, [{ ...replacement }]);
    expect(requests).toHaveLength(2);
    loader.dispose();
});

test("@core message all refreshes its count when user content changes", async () => {
    const counts: (number | undefined)[] = [];
    let hasUserContent = false;
    let listings = 0;
    const loader = new MessageAllCountLoader(async () => {
        listings += 1;
        return { agents: [{ id: "crow", kind: "interactive", live: true, has_user_content: hasUserContent }] };
    }, (count) => { counts.push(count); });
    const first = { ...row("crow", "idle"), hasUserContent: false };
    loader.update(true, [first]);
    await Bun.sleep(0);
    expect(counts).toEqual([0]);
    hasUserContent = true;
    loader.update(true, [{ ...first, hasUserContent: true }]);
    await Bun.sleep(0);
    expect(listings).toBe(2);
    expect(counts).toEqual([0, 1]);
    loader.dispose();
});

test("@core a send-time listing failure sends nothing and reports the failure", async () => {
    const draft = "Keep this draft";
    let pages = 0;
    let sends = 0;
    const listAgents = async () => {
        pages += 1;
        if (pages === 1) return { agents: [row("open", "idle")], next_cursor: "open" };
        throw new Error("disconnected");
    };
    const bridge = { messageSessions: async () => { sends += 1; throw new Error("unexpected send"); } };
    expect(await sendMessageAllToOpen(listAgents, bridge, draft, { type: "work" }))
        .toEqual({ kind: "refused", reason: MESSAGE_ALL_LIST_FAILED });
    expect(MESSAGE_ALL_LIST_FAILED).toBe("Couldn't list open sessions. Nothing was sent.");
    expect(pages).toBe(2);
    expect(sends).toBe(0);
    expect(draft).toBe("Keep this draft");
});

test("message all rejects a repeated cursor and stops a cancelled listing", async () => {
    let pages = 0;
    const repeated = async () => {
        pages += 1;
        return { agents: [], next_cursor: "same" };
    };
    await expect(listMessageAllRecipients(repeated)).rejects.toThrow("Invalid session list cursor.");
    expect(pages).toBe(2);
    const controller = new AbortController();
    let cancelledPages = 0;
    const cancelled = async () => {
        cancelledPages += 1;
        controller.abort();
        return { agents: [], next_cursor: "next" };
    };
    await expect(listMessageAllRecipients(cancelled, controller.signal)).rejects.toThrow("Session listing cancelled.");
    expect(cancelledPages).toBe(1);
});

const unstaged = { files: 0, images: 0, pageCaptures: 0, reviewComments: 0, paneContexts: 0, preparingFiles: false };

test("@core broadcast refuses each staged item and leaves normal messages alone", () => {
    for (const staged of [
        { ...unstaged, files: 1 },
        { ...unstaged, images: 1 },
        { ...unstaged, pageCaptures: 1 },
        { ...unstaged, reviewComments: 1 },
        { ...unstaged, paneContexts: 1 },
        { ...unstaged, preparingFiles: true },
    ]) {
        expect(messageAllSubmission("@all Check this", staged)).toEqual({ kind: "refused", reason: MESSAGE_ALL_TEXT_ONLY });
        expect(messageAllSubmission("Check this", staged)).toEqual({ kind: "normal" });
    }
    expect(messageAllSubmission("@all  Check this\n", unstaged)).toEqual({ kind: "send", text: " Check this\n" });
    expect(messageAllSubmission(" @all Check this", unstaged)).toEqual({ kind: "normal" });
    expect(messageAllSubmission("@all ", unstaged)).toEqual({ kind: "refused", reason: "Enter a message after @all." });
});

test("@core message all reports confirmed recipients and explains the rest", () => {
    const rows = [row("one", "working"), row("two", "waiting"), row("three", "working"), row("four", "waiting")];
    const report = messageAllReport(rows, { ok: true, results: [
        { session_id: "one", outcome: "queued" },
        { session_id: "two", outcome: "not_open" },
        { session_id: "three", outcome: "not_found" },
        { session_id: "four", outcome: "failed", reason: "queue_full", detail: "Queue is full." },
    ] });
    expect(report).toEqual({ sent: 1, failures: [
        { sessionId: "two", name: "two", reason: "No longer open." },
        { sessionId: "three", name: "three", reason: "No longer open." },
        { sessionId: "four", name: "four", reason: "Queue is full." },
    ] });
    if ("kind" in report) throw new Error("Expected a delivery report");
    const html = renderToStaticMarkup(<MessageAllSummary report={report} />);
    expect(html).toContain("Sent to 1 session</div>");
    expect(renderToStaticMarkup(<MessageAllSummary report={{ sent: 2, failures: [] }} />)).toContain("Sent to 2 sessions</div>");
    expect(html).toContain("3 could not take it");
    expect(html).toContain("four: Queue is full.");
    expect(html).toContain("<details>");
});

test("@core message all never claims success when a request is unconfirmed", async () => {
    const rows = [row("one", "working")];
    let calls = 0;
    const bridge = { messageSessions: async () => { calls += 1; throw new Error("dropped"); } };
    expect(await sendMessageAll(bridge, rows, "hello", { type: "new_chat" })).toEqual({ kind: "refused", reason: MESSAGE_ALL_UNCONFIRMED });
    expect(calls).toBe(1);
    expect(await sendMessageAll(bridge, [], "hello", { type: "new_chat" })).toEqual({ kind: "refused", reason: MESSAGE_ALL_NO_RECIPIENTS });
    expect(calls).toBe(1);
    expect(messageAllReport(rows, { ok: false, kind: "restart_required", reason: "old host" }))
        .toEqual({ kind: "refused", reason: MESSAGE_ALL_RESTART });
    expect(messageAllReport(rows, { ok: false, kind: "unconfirmed", reason: "lost" }))
        .toEqual({ kind: "refused", reason: MESSAGE_ALL_UNCONFIRMED });
});

test("@core message all refuses an oversized message before contacting the host", async () => {
    let calls = 0;
    const bridge = { messageSessions: async () => { calls += 1; throw new Error("not reached"); } };
    expect(await sendMessageAll(bridge, [row("one", "working")], "é".repeat(131_073), { type: "new_chat" }))
        .toEqual({ kind: "refused", reason: "Message all accepts up to 256 KiB of text." });
    expect(calls).toBe(0);
});

test("@core message all sends the selected ids and text without a prefix", async () => {
    const recipients = messageAllRecipients([row("current", "working"), row("wait", "waiting"), row("child", "waiting", "current"), row("idle", "idle")]);
    const calls: unknown[] = [];
    const bridge = { messageSessions: async (ids: readonly string[], text: string, origin: MessageSessionsOrigin) => {
        calls.push({ ids, text, origin });
        return { ok: true as const, results: ids.map((session_id) => ({ session_id, outcome: "queued" as const })) };
    } };
    const submission = messageAllSubmission("@all  check the map", unstaged);
    if (submission.kind !== "send") throw new Error("Expected a broadcast");
    expect(await sendMessageAll(bridge, recipients, submission.text, { type: "new_chat" })).toEqual({ sent: 3, failures: [] });
    await sendMessageAll(bridge, recipients, submission.text, { type: "work" });
    await sendMessageAll(bridge, recipients, submission.text, { type: "session", session_id: "current" });
    expect(calls).toEqual([
        { ids: ["current", "wait", "idle"], text: " check the map", origin: { type: "new_chat" } },
        { ids: ["current", "wait", "idle"], text: " check the map", origin: { type: "work" } },
        { ids: ["current", "wait", "idle"], text: " check the map", origin: { type: "session", session_id: "current" } },
    ]);
});

test("@core an empty sending chat is excluded from a paged message all", async () => {
    const pages = [
        { agents: [
            { id: "sender", kind: "interactive", live: true, has_user_content: false },
            { id: "typed", kind: "interactive", live: true, has_user_content: true },
            { id: "child", kind: "interactive", live: true, has_user_content: true, parent_id: "typed" },
        ], next_cursor: "next" },
        { agents: [
            { id: "nested", kind: "interactive", live: true, has_user_content: true, parent_id: "child" },
            { id: "clone", kind: "interactive", live: true, has_user_content: true, forked_from: "child" },
            { id: "missing", kind: "interactive", live: true },
        ] },
    ];
    const listAgents = async (options?: { cursor?: string }) => pages[options?.cursor === undefined ? 0 : 1]!;
    const count = await listMessageAllRecipients(listAgents);
    expect(messageAllHint(count.length)).toBe("Message all: 3 sessions.");
    const calls: unknown[] = [];
    const bridge = { messageSessions: async (ids: readonly string[], text: string, origin: MessageSessionsOrigin) => {
        calls.push({ ids, text, origin });
        return { ok: true as const, results: ids.map((session_id) => ({ session_id, outcome: "queued" as const })) };
    } };
    const report = await sendMessageAllToOpen(listAgents, bridge, "Crow's map", { type: "session", session_id: "sender" });
    expect(report).toEqual({ sent: 3, failures: [] });
    expect(calls).toEqual([{
        ids: ["typed", "clone", "missing"], text: "Crow's map", origin: { type: "session", session_id: "sender" },
    }]);
    if ("kind" in report) throw new Error("Expected a delivery report");
    expect(renderToStaticMarkup(<MessageAllSummary report={report} />)).toContain("Sent to 3 sessions");
});

test("@core New Chat message all lists every page and passes its origin", async () => {
    const calls: unknown[] = [];
    const listAgents = async (options?: { cursor?: string }) => options?.cursor === undefined
        ? { agents: [{ id: "crow", kind: "interactive", live: true, status: "idle" }], next_cursor: "next" }
        : { agents: [{ id: "parrot", kind: "interactive", live: true, status: "working" }] };
    const bridge = { messageSessions: async (ids: readonly string[], text: string, origin: MessageSessionsOrigin) => {
        calls.push({ ids, text, origin });
        return { ok: true as const, results: ids.map((session_id) => ({ session_id, outcome: "queued" as const })) };
    } };
    const submission = messageAllSubmission("@all  crow's map\n", unstaged);
    if (submission.kind !== "send") throw new Error("Expected a broadcast");
    expect(await sendMessageAllToOpen(listAgents, bridge, submission.text, { type: "new_chat" })).toEqual({ sent: 2, failures: [] });
    expect(calls).toEqual([{ ids: ["crow", "parrot"], text: " crow's map\n", origin: { type: "new_chat" } }]);
});
