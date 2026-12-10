import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { entriesToBlocks, initialWatch, reduceWatch } from "../../clients/ui/src/session/transcript.ts";
import type { Block } from "../../clients/ui/src/session/model.ts";
import { Transcript } from "../../clients/ui/src/session/Transcript.tsx";
import { parseSessionLine, type SessionMessage } from "../../clients/ui/src/session/wire.ts";

function line(value: unknown): SessionMessage {
    const message = parseSessionLine(JSON.stringify(value));
    if (message === undefined) throw new Error("test line did not parse");
    return message;
}

function historyBlocks(entries: readonly unknown[]): readonly Block[] {
    const message = line({ type: "history", entries });
    if (message.type !== "history") throw new Error("expected a history message");
    return entriesToBlocks(message.entries);
}

test("@core a history entry forwarded from project chat keeps its source", () => {
    expect(historyBlocks([{ kind: "user", id: "u1", text: "Trim the sails.", forwarded_from: "project_chat" }]))
        .toMatchObject([{ kind: "user", text: "Trim the sails.", forwardedFrom: "project_chat" }]);
});

test("@core an entry with a malformed forward source has no source", () => {
    for (const forwarded_from of ["", 3, null]) {
        const [block] = historyBlocks([{ kind: "user", id: "u1", text: "Hello", forwarded_from }]);
        expect(block).toMatchObject({ kind: "user", text: "Hello" });
        expect(block).not.toHaveProperty("forwardedFrom");
    }
});

test("@core a live forwarded prompt folds into a user block with the source", () => {
    const attached = reduceWatch(initialWatch("a1"), line({ type: "attached" }));
    const watch = reduceWatch(attached, line({
        type: "user_prompt",
        content: "Trim the sails.",
        forwarded_from: "project_chat",
        seq: 2,
    }));
    expect(watch.live).toMatchObject([{ kind: "user", text: "Trim the sails.", forwardedFrom: "project_chat" }]);
});

test("@core a reloaded forwarded message renders the label", () => {
    const blocks = historyBlocks([{ kind: "user", id: "u1", text: "Trim the sails.", forwarded_from: "project_chat" }]);
    const html = renderToStaticMarkup(createElement(Transcript, { sessionId: "s1", blocks, running: false }));
    expect(html).toContain("Forwarded from project chat");
});

test("a reloaded message without a forward source renders no label", () => {
    const blocks = historyBlocks([{ kind: "user", id: "u1", text: "Trim the sails." }]);
    const html = renderToStaticMarkup(createElement(Transcript, { sessionId: "s1", blocks, running: false }));
    expect(html).not.toContain("Forwarded from project chat");
});

test("@core an old history tool call with a forwarded input still loads and renders", () => {
    const blocks = historyBlocks([{
        kind: "tool",
        id: "t1",
        tool: "start_thread",
        args: { title: "Crow fix", brief: "Do the work.", forwarded: "old words" },
    }]);
    expect(blocks).toMatchObject([{
        kind: "tools",
        calls: [{ tool: "start_thread", args: { forwarded: "old words" } }],
    }]);
    const html = renderToStaticMarkup(createElement(Transcript, { sessionId: "s1", blocks, running: false }));
    expect(html).toContain("start_thread");
});

test("@core the person's forwarded message and the coordinator's brief render as distinct text", () => {
    const blocks = historyBlocks([
        { kind: "user", id: "u1", text: "send it a message about 42", forwarded_from: "project_chat" },
        { kind: "user", id: "u2", text: "Please consider the number 42 and the gate.", brief: { descriptionPath: "/p/description.md" } },
    ]);
    const html = renderToStaticMarkup(createElement(Transcript, { sessionId: "s1", blocks, running: false }));
    expect(html).toContain("send it a message about 42");
    expect(html).toContain("Please consider the number 42 and the gate.");
    expect(html).toContain("Forwarded from project chat");
    // The brief collapses under the forwarded bubble but keeps its words in the DOM for find.
    expect(html).toContain("brief-card-line");
    expect(html).toContain("brief-card-find-text");
    expect(html).not.toContain("brief-card-text");
});

test("@core a message_thread message and the person's forwarded message render as distinct text", () => {
    const blocks = historyBlocks([
        { kind: "user", id: "u1", text: "send it a message about 42", forwarded_from: "project_chat" },
        { kind: "user", id: "u2", text: "Check the gate while you are there." },
    ]);
    const html = renderToStaticMarkup(createElement(Transcript, { sessionId: "s1", blocks, running: false }));
    expect(html).toContain("send it a message about 42");
    expect(html).toContain("Check the gate while you are there.");
    expect(html).toContain("Forwarded from project chat");
});

test("@core a forwarded message keeps its image attachments when reloaded", () => {
    const blocks = historyBlocks([{
        kind: "user",
        id: "u1",
        text: "Here is the crow.",
        forwarded_from: "project_chat",
        attachments: [{ id: "image-1", name: "crow.png" }],
    }]);
    const html = renderToStaticMarkup(createElement(Transcript, { sessionId: "s1", blocks, running: false }));
    expect(html).toContain("crow.png");
    expect(html).toContain("Forwarded from project chat");
});
