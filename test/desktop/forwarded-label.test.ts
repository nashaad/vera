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
