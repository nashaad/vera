import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DeliveryText } from "../../clients/ui/src/session/NoticeRows.tsx";
import { messageAllTitle } from "../../clients/ui/src/session/deliverySource.ts";
import { initialWatch, reduceWatch } from "../../clients/ui/src/session/transcript.ts";
import { parseSessionLine } from "../../clients/ui/src/session/wire.ts";

function parse(value: unknown) {
    const result = parseSessionLine(JSON.stringify(value));
    if (result === undefined) throw new Error("Unable to parse message");
    return result;
}

test("delivery text collapses after three lines without changing whitespace", () => {
    const short = renderToStaticMarkup(createElement(DeliveryText, { text: "  crow\n\nmap" }));
    expect(short).toContain('<div class="inbox-text">  crow\n\nmap</div>');
    expect(short).not.toContain("Show all");

    const long = renderToStaticMarkup(createElement(DeliveryText, { text: "  crow\n\nmap\n  fourth" }));
    expect(long).toContain('<div class="inbox-text">  crow\n\nmap</div>');
    expect(long).not.toContain("fourth");
    expect(long).toContain('aria-expanded="false"');
    expect(long).toContain("Show all");
});

test("message all titles identify sender, recipient, Work and New Chat", () => {
    const session = { origin: "session", from: "Crow's map", sessionId: "s1" } as const;
    expect(messageAllTitle(session, "s1")).toBe("Sent to all");
    expect(messageAllTitle(session, "s2")).toBe("From Crow's map, sent to all");
    expect(messageAllTitle({ origin: "work", from: "Work" }, "s1")).toBe("From Work, sent to all");
    expect(messageAllTitle({ origin: "new_chat", from: "New Chat" }, "s1")).toBe("From New Chat, sent to all");
});

test("message all metadata and exact text survive live and reopened history", () => {
    for (const [facts, messageAll] of [
        [{ type: "message_all", origin: "session", from: "Crow's map", session_id: "s1" }, { origin: "session", from: "Crow's map", sessionId: "s1" }],
        [{ type: "message_all", origin: "work", from: "Work" }, { origin: "work", from: "Work" }],
        [{ type: "message_all", origin: "new_chat", from: "New Chat" }, { origin: "new_chat", from: "New Chat" }],
    ]) {
        const common = { deliveryId: "d1", sourceAgentId: "s1", content: "  crow\nmap\n\n  ", facts };
        const live = reduceWatch(initialWatch("s2"), parse({ type: "task_notification", kind: "peer", ...common }));
        const reopened = reduceWatch(initialWatch("s2"), parse({ type: "history", entries: [{ kind: "delivery", deliveryKind: "peer", ...common }] }));
        expect(live.live[0]).toMatchObject({ text: common.content, messageAll });
        expect(reopened.history[0]).toMatchObject({ text: common.content, messageAll });
    }
});

test("invalid metadata is discarded without dropping the delivery", () => {
    for (const facts of [null, {}, { type: "other", origin: "work", from: "Work" }, { type: "message_all", origin: "session", from: "Crow" }, { type: "message_all", origin: "session", from: "Crow", session_id: "" }, { type: "message_all", origin: "work", from: "Work", session_id: "s1" }, { type: "message_all", origin: "new_chat", from: "" }, { type: "message_all", origin: "other", from: "Crow" }]) {
        const common = { deliveryId: "d1", sourceAgentId: "s1", content: "map", facts };
        const live = reduceWatch(initialWatch("s2"), parse({ type: "task_notification", kind: "peer", ...common }));
        const replay = reduceWatch(initialWatch("s2"), parse({ type: "history", entries: [{ kind: "delivery", deliveryKind: "peer", ...common }] }));
        for (const delivery of [live.live[0], replay.history[0]]) {
            expect(delivery).toMatchObject({ kind: "delivery", text: "map" });
            expect(delivery).not.toHaveProperty("messageAll");
        }
    }
});
