import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { PROJECT_CHAT_FORWARDED_SOURCE } from "../../src/model/forwarded-source.ts";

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

test("@core a forwarded person message opens the thread and the brief collapses under it", () => {
    const blocks: readonly Block[] = [
        { kind: "user", key: "a", text: "Check the north sail.", forwardedFrom: PROJECT_CHAT_FORWARDED_SOURCE },
        { kind: "user", key: "b", text: TEXT, brief: { descriptionPath: PATH } },
    ];
    const html = renderToStaticMarkup(createElement(Transcript, { sessionId: "s1", blocks, running: false }));
    expect(html).toContain("user-bubble");
    expect(html).toContain("Forwarded from project chat");
    expect(html).toContain("Check the north sail.");
    expect(html).toContain("brief-card-line");
    expect(html).toContain("Brief from coordinator");
    expect(html).not.toContain("brief-card-text");
    expect(html).toContain("brief-card-find-text");
    expect(html).toContain("Count from 1 to 10.");
    expect(html).not.toContain("class=\"user-turn\"");
    expect(html.indexOf("user-bubble")).toBeLessThan(html.indexOf("brief-card-line"));
});

test("@core a forward sent later does not collapse an opening brief", () => {
    const blocks: readonly Block[] = [
        { kind: "user", key: "a", text: TEXT, brief: { descriptionPath: PATH } },
        { kind: "user", key: "b", text: "Check the sails.", forwardedFrom: PROJECT_CHAT_FORWARDED_SOURCE },
    ];
    const html = renderToStaticMarkup(createElement(Transcript, { sessionId: "s1", blocks, running: false }));
    expect(html).toContain("brief-card-text");
    expect(html).not.toContain("brief-card-line");
});

test("@core an older history page that carries the forward collapses the brief", () => {
    const brief = { kind: "user", id: "u2", text: TEXT, brief: { descriptionPath: PATH } };
    const forward = { kind: "user", id: "u1", text: "Check the north sail.", forwarded_from: PROJECT_CHAT_FORWARDED_SOURCE };
    const render = (items: readonly Block[]): string => renderToStaticMarkup(
        createElement(Transcript, { sessionId: "s1", blocks: items, running: false }),
    );

    let watch = reduceWatch(initialWatch("s1"), line({ type: "attached" }));
    watch = reduceWatch(watch, line({ type: "history", entries: [brief], page: { hasMore: true, olderBefore: "u0" } }));
    expect(render([...watch.history, ...watch.live])).toContain("brief-card-text");

    watch = reduceWatch(watch, line({ type: "history_page", request_id: "p1", entries: [forward], page: { hasMore: false } }));
    const html = render([...watch.history, ...watch.live]);
    expect(html).toContain("Forwarded from project chat");
    expect(html).toContain("brief-card-line");
    expect(html).not.toContain("brief-card-text");
    expect(html.indexOf("user-bubble")).toBeLessThan(html.indexOf("brief-card-line"));
});

test("@core a thread with no forwarded person message keeps the full brief card", () => {
    const blocks: readonly Block[] = [
        { kind: "user", key: "b", text: TEXT, brief: { descriptionPath: PATH } },
        { kind: "text", key: "c", text: "Done." },
    ];
    const html = renderToStaticMarkup(createElement(Transcript, { sessionId: "s1", blocks, running: false }));
    expect(html).toContain("brief-card");
    expect(html).toContain("brief-card-text");
    expect(html).not.toContain("brief-card-line");
});

test("@core a collapsed brief expands on click and collapses again", async () => {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, Event: window.Event,
        MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const node = window.document.createElement("div");
    window.document.body.append(node);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(node as unknown as HTMLElement);
    const block: UserBlock = { kind: "user", key: "k", text: TEXT, brief: { descriptionPath: PATH } };
    const click = async (selector: string): Promise<void> => {
        await act(async () => {
            (node.querySelector(selector) as unknown as HTMLElement).click();
        });
    };
    try {
        await act(async () => {
            root.render(createElement(BriefCard, { block, brief: block.brief!, collapsed: true }));
        });
        expect(node.querySelector(".brief-card-line")?.textContent).toBe("Brief from coordinator");
        expect(node.querySelector(".brief-card-text")).toBeNull();

        await click(".brief-card-line");
        expect(node.querySelector(".brief-card-text")?.textContent).toBe("Count from 1 to 10.");
        expect(node.querySelector(".brief-card-heading-toggle")).not.toBeNull();

        await click(".brief-card-heading-toggle");
        expect(node.querySelector(".brief-card-text")).toBeNull();
        expect(node.querySelector(".brief-card-line")).not.toBeNull();
    } finally {
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
