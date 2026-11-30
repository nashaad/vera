import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { MessageAllControl } from "../../clients/ui/src/pages/MessageAllControl.tsx";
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
import type { SessionRow, SessionStatus } from "../../clients/ui/src/protocol/sessions.ts";

function row(id: string, status: SessionStatus, parentId?: string): SessionRow {
    return { id, name: id, workspace: "", status, live: true, chat: true, ...(parentId === undefined ? {} : { parentId }) };
}

test("@core message all selects only active top-level rows including the current chat", () => {
    const rows = [row("current", "working"), row("waiting", "waiting"), row("child", "working", "current"), row("idle", "idle"), row("done", "completed"), row("other", "other")];
    expect(messageAllRecipients(rows).map((item) => item.id)).toEqual(["current", "waiting"]);
    expect(messageAllRecipients([{ ...rows[0]!, status: "idle" }])).toEqual([]);
    expect(messageAllRecipients([{ ...rows[0]!, status: "waiting" }]).map((item) => item.id)).toEqual(["current"]);
    expect(messageAllRecipients([rows[0]!, rows[0]!]).map((item) => item.id)).toEqual(["current"]);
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

test("@core message all control explains when there are no recipients", () => {
    const html = renderToStaticMarkup(<MessageAllControl rows={[]} bridge={undefined} />);
    expect(html).toContain("disabled");
    expect(html).toContain(MESSAGE_ALL_NO_RECIPIENTS);
    expect(html).toContain("aria-describedby");
});

const unstaged = { files: 0, images: 0, pageCaptures: 0, reviewComments: 0, preparingFiles: false };

test("@core broadcast refuses each staged item and leaves normal messages alone", () => {
    for (const staged of [
        { ...unstaged, files: 1 },
        { ...unstaged, images: 1 },
        { ...unstaged, pageCaptures: 1 },
        { ...unstaged, reviewComments: 1 },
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
        { session_id: "two", outcome: "idle" },
        { session_id: "three", outcome: "not_found" },
        { session_id: "four", outcome: "failed", reason: "queue_full", detail: "Queue is full." },
    ] });
    expect(report).toEqual({ sent: 1, failures: [
        { sessionId: "two", name: "two", reason: "No longer running or waiting." },
        { sessionId: "three", name: "three", reason: "Session not found." },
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
    expect(await sendMessageAll(bridge, rows, "hello")).toEqual({ kind: "refused", reason: MESSAGE_ALL_UNCONFIRMED });
    expect(calls).toBe(1);
    expect(await sendMessageAll(bridge, [], "hello")).toEqual({ kind: "refused", reason: MESSAGE_ALL_NO_RECIPIENTS });
    expect(calls).toBe(1);
    expect(messageAllReport(rows, { ok: false, kind: "restart_required", reason: "old host" }))
        .toEqual({ kind: "refused", reason: MESSAGE_ALL_RESTART });
    expect(messageAllReport(rows, { ok: false, kind: "unconfirmed", reason: "lost" }))
        .toEqual({ kind: "refused", reason: MESSAGE_ALL_UNCONFIRMED });
});

test("@core message all refuses an oversized message before contacting the host", async () => {
    let calls = 0;
    const bridge = { messageSessions: async () => { calls += 1; throw new Error("not reached"); } };
    expect(await sendMessageAll(bridge, [row("one", "working")], "é".repeat(131_073)))
        .toEqual({ kind: "refused", reason: "Message all accepts up to 256 KiB of text." });
    expect(calls).toBe(0);
});

test("@core message all sends the selected ids and text without a prefix", async () => {
    const recipients = messageAllRecipients([row("current", "working"), row("wait", "waiting"), row("child", "waiting", "current"), row("idle", "idle")]);
    const calls: unknown[] = [];
    const bridge = { messageSessions: async (ids: readonly string[], text: string) => {
        calls.push({ ids, text });
        return { ok: true as const, results: ids.map((session_id) => ({ session_id, outcome: "queued" as const })) };
    } };
    const submission = messageAllSubmission("@all  check the map", unstaged);
    if (submission.kind !== "send") throw new Error("Expected a broadcast");
    expect(await sendMessageAll(bridge, recipients, submission.text)).toEqual({ sent: 2, failures: [] });
    expect(calls).toEqual([{ ids: ["current", "wait"], text: " check the map" }]);
});
