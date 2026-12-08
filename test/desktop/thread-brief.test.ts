import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { briefBody, openableDescriptionPath } from "../../clients/ui/src/session/brief.ts";
import { BriefCard, BRIEF_HEADING } from "../../clients/ui/src/session/BriefCard.tsx";
import { entriesToBlocks, initialWatch, reduceWatch } from "../../clients/ui/src/session/transcript.ts";
import type { Block, UserBlock } from "../../clients/ui/src/session/model.ts";
import { Transcript } from "../../clients/ui/src/session/Transcript.tsx";
import { parseSessionLine, type SessionMessage } from "../../clients/ui/src/session/wire.ts";

const PATH = "/home/crow/projects/proj_1/description.md";
const TEXT = `Count from 1 to 10.\nProject description: ${PATH}`;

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

test("@core a history entry with a brief becomes a user block with the brief", () => {
    expect(historyBlocks([{ kind: "user", id: "u1", text: TEXT, brief: { descriptionPath: PATH } }]))
        .toMatchObject([{ kind: "user", text: TEXT, brief: { descriptionPath: PATH } }]);
});

test("@core an entry without a brief, or with a malformed one, has none", () => {
    for (const brief of [undefined, "path", {}, { descriptionPath: "" }, { descriptionPath: 3 }]) {
        const [block] = historyBlocks([{ kind: "user", id: "u1", text: TEXT, ...(brief === undefined ? {} : { brief }) }]);
        expect(block).toMatchObject({ kind: "user", text: TEXT });
        expect(block).not.toHaveProperty("brief");
    }
});

test("@core a live user prompt with a brief folds into a user block with the brief", () => {
    const attached = reduceWatch(initialWatch("a1"), line({ type: "attached" }));
    const watch = reduceWatch(attached, line({
        type: "user_prompt",
        content: TEXT,
        brief: { descriptionPath: PATH },
        seq: 2,
    }));
    expect(watch.live).toMatchObject([{ kind: "user", text: TEXT, brief: { descriptionPath: PATH } }]);
    const plain = reduceWatch(attached, line({ type: "user_prompt", content: "Hello", seq: 2 }));
    expect(plain.live[0]).not.toHaveProperty("brief");
});

test("the card text drops only the description line the host appended", () => {
    const brief = { descriptionPath: PATH };
    expect(briefBody(TEXT, brief)).toBe("Count from 1 to 10.");
    expect(briefBody(`Count.\n\nProject description: ${PATH}`, brief)).toBe("Count.");
    expect(briefBody(`Project description: ${PATH}`, brief)).toBe("");
    expect(briefBody("Count from 1 to 10.", brief)).toBe("Count from 1 to 10.");
    expect(briefBody(`Project description: ${PATH}\nMore.`, brief)).toBe(`Project description: ${PATH}\nMore.`);
});

test("@core the brief renders as a card with the heading, the text and a path chip", () => {
    const block: UserBlock = { kind: "user", key: "k", text: TEXT, brief: { descriptionPath: PATH } };
    const html = renderToStaticMarkup(createElement(BriefCard, { block, brief: block.brief! }));
    expect(html).toContain(BRIEF_HEADING);
    expect(html).toContain("Count from 1 to 10.");
    expect(html).not.toContain("Project description: /home");
    expect(html).toContain(`title="${PATH}"`);
    expect(html).toContain("Project description</span>");
});

test("@core the chip opens only a file named description.md", () => {
    expect(openableDescriptionPath({ descriptionPath: PATH })).toBe(PATH);
    const windows = "C:\\crow\\projects\\proj_1\\description.md";
    expect(openableDescriptionPath({ descriptionPath: windows })).toBe(windows);
    for (const descriptionPath of [
        "/Users/nash/.ssh/id_ed25519",
        "/home/crow/notes.md",
        "/home/crow/description.md.exe",
        "/home/crow/mydescription.md",
        "/home/crow/description.md/",
        "description.txt",
    ]) {
        expect(openableDescriptionPath({ descriptionPath })).toBeUndefined();
    }
});

test("@core a brief whose path is not the description file renders a card with no chip", () => {
    const other = "/home/crow/.ssh/id_ed25519";
    const block: UserBlock = { kind: "user", key: "k", text: `Count.\nProject description: ${other}`, brief: { descriptionPath: other } };
    const html = renderToStaticMarkup(createElement(BriefCard, { block, brief: block.brief! }));
    expect(html).toContain(BRIEF_HEADING);
    expect(html).toContain("Count.");
    expect(html).not.toContain("brief-card-chip");
    expect(html).not.toContain("Project description</span>");
    expect(html).not.toContain(`title="${other}"`);
});

test("@core a transcript shows a brief as a card and a coordinator steer as a bubble", () => {
    const blocks: readonly Block[] = [
        { kind: "user", key: "a", text: TEXT, brief: { descriptionPath: PATH } },
        { kind: "text", key: "b", text: "Done." },
        { kind: "user", key: "c", text: "Check the sails." },
    ];
    const html = renderToStaticMarkup(createElement(Transcript, { sessionId: "s1", blocks, running: false }));
    expect(html.match(/class="brief-card"/g)?.length).toBe(1);
    expect(html).toContain("Check the sails.");
    expect(html).toContain("user-bubble");
    expect(html).not.toContain("class=\"user-turn\"");
});

test("a message without a brief renders as before", () => {
    const blocks: readonly Block[] = [{ kind: "user", key: "a", text: "Hello" }];
    const html = renderToStaticMarkup(createElement(Transcript, { sessionId: "s1", blocks, running: false }));
    expect(html).toContain("class=\"user-turn\"");
    expect(html).not.toContain("brief-card");
});
