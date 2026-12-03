import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SentImageCards } from "../../clients/ui/src/session/SentImageCards.tsx";
import { foldLive } from "../../clients/ui/src/session/live.ts";
import { entriesToBlocks } from "../../clients/ui/src/session/transcript.ts";
import { parseSessionLine } from "../../clients/ui/src/session/wire.ts";

test("@core sent image cards survive live and history parsing", () => {
    const attachments = [{ id: "image-1", name: "/treasure/crow.png" }, { id: "image-2" }];
    const live = parseSessionLine(JSON.stringify({ type: "user_prompt", content: "Look", attachments }));
    const history = parseSessionLine(JSON.stringify({ type: "history", entries: [{ kind: "user", text: "Look", attachments }] }));
    if (live?.type !== "user_prompt" || history?.type !== "history") throw new Error("missing prompt");
    const liveBlock = foldLive([], live)[0];
    const historyBlock = entriesToBlocks(history.entries)[0];
    expect(liveBlock?.kind === "user" && liveBlock.attachments).toEqual(attachments);
    expect(historyBlock?.kind === "user" && historyBlock.attachments).toEqual(attachments);
    const markup = renderToStaticMarkup(createElement(SentImageCards, { attachments }));
    expect(markup).toContain('title="crow.png"');
    expect(markup).toContain(">Image 1</span>");
    expect(markup).toContain(">Image 2</span>");
    expect(markup).not.toContain(">crow.png</span>");
    expect(markup).not.toContain("/treasure/");
    expect(markup).not.toContain("<img");
});

test("@core duplicate image references render separate cards", () => {
    const attachments = [{ id: "same", name: "crow.png" }, { id: "same", name: "crow.png" }];
    const history = parseSessionLine(JSON.stringify({ type: "history", entries: [{ kind: "user", text: "Crows", attachments }] }));
    if (history?.type !== "history") throw new Error("missing history");
    const block = entriesToBlocks(history.entries)[0];
    if (block?.kind !== "user") throw new Error("missing user block");
    expect(block.attachments).toEqual(attachments);
    const markup = renderToStaticMarkup(createElement(SentImageCards, { attachments: block.attachments ?? [] }));
    expect(markup).toContain(">Image 1</span>");
    expect(markup).toContain(">Image 2</span>");
    expect(markup.match(/class="sent-image-card"/g)).toHaveLength(2);
});

test("@core text-only and malformed attachment references remain readable", () => {
    const history = parseSessionLine(JSON.stringify({ type: "history", entries: [
        { kind: "user", text: "Ahoy" },
        { kind: "user", text: "Still readable", attachments: [{ id: 5 }, null] },
    ] }));
    if (history?.type !== "history") throw new Error("missing history");
    expect(entriesToBlocks(history.entries).map((block) => block.kind === "user" && block.text)).toEqual(["Ahoy", "Still readable"]);
    expect(renderToStaticMarkup(createElement(SentImageCards, { attachments: [] }))).toBe("");
});
