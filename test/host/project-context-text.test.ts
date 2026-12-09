import { expect, test } from "bun:test";

import {
    PROJECT_CONTEXT_KEEP_BYTES,
    PROJECT_CONTEXT_MESSAGE_BYTES,
    capProjectContextText,
    projectContextBlockLimit,
    projectContextCutNote,
    projectContextMessageFits,
    projectContextMessageLimit,
    projectContextReplyHeader,
    projectContextReportText,
    projectContextSoftLine,
    projectContextTitle,
    projectContextTurnText,
} from "../../src/host/agent-registry/project-context-text.ts";

test("@core the project context wrapper and soft line use the approved wording", () => {
    expect(projectContextTurnText("Fix login", { person: "please look", reply: "found it" })).toBe(
        'Person in thread "Fix login":\nplease look\n\nThread "Fix login" replied:\nfound it',
    );
    expect(projectContextTurnText("Fix login", { person: null, reply: "found it" })).toBe(
        'Thread "Fix login" replied:\nfound it',
    );
    expect(projectContextSoftLine(1, "Fix login")).toBe(
        'Caught up with 1 new turn from thread "Fix login".',
    );
    expect(projectContextSoftLine(2, "Fix login")).toBe(
        'Caught up with 2 new turns from thread "Fix login".',
    );
});

test("project context report text names the thread, status and summary", () => {
    expect(projectContextReportText("Fix login", "needs_you", "Pick a token.")).toBe(
        'Thread "Fix login" reported needs_you:\nPick a token.',
    );
    expect(projectContextSoftLine(0, "Fix login", 1)).toBe(
        'Caught up with 1 new report from thread "Fix login".',
    );
    expect(projectContextSoftLine(2, "Fix login", 1)).toBe(
        'Caught up with 2 new turns and 1 new report from thread "Fix login".',
    );
    expect(projectContextSoftLine(0, "Fix login", 2)).toBe(
        'Caught up with 2 new reports from thread "Fix login".',
    );
});

test("project context titles are one line, quoted safely and fall back to the id", () => {
    expect(projectContextTitle('  A\n\n"quoted"   title  ', "thread-1")).toBe("A 'quoted' title");
    expect(projectContextTitle(undefined, "thread-1")).toBe("thread-1");
    expect(Array.from(projectContextTitle("x".repeat(200), "thread-1"))).toHaveLength(80);
});

test("@core a long project context message keeps its first and last 4096 bytes", () => {
    const text = "a".repeat(20_000);
    const capped = capProjectContextText(text, "Long thread");
    expect(capped.startsWith("a".repeat(PROJECT_CONTEXT_KEEP_BYTES))).toBe(true);
    expect(capped.endsWith("a".repeat(PROJECT_CONTEXT_KEEP_BYTES))).toBe(true);
    expect(capped).toContain(
        `[Cut 11808 bytes from the middle. The full message is in thread "Long thread".]`,
    );
    expect(Buffer.byteLength(text, "utf8") - 2 * PROJECT_CONTEXT_KEEP_BYTES).toBe(11_808);
    expect(capProjectContextText("short", "Long thread")).toBe("short");
});

test("@core project context fits accepts capped blocks and rejects oversized uncut blocks", () => {
    const title = "Thread";
    const replyHeader = `Thread "${title}" replied:\n`;
    const personHeader = `Person in thread "${title}":\n`;

    const cappedReply = projectContextTurnText(title, { person: null, reply: "z".repeat(20_000) });
    const cappedPerson = projectContextTurnText(title, { person: "y".repeat(20_000), reply: null });
    expect(Buffer.byteLength(cappedReply) - Buffer.byteLength(replyHeader)).toBe(8_270);
    expect(Buffer.byteLength(cappedPerson) - Buffer.byteLength(personHeader)).toBe(8_270);
    expect(projectContextMessageFits(cappedReply, title)).toBe(true);
    expect(projectContextMessageFits(cappedPerson, title)).toBe(true);

    const uncut = `${replyHeader}${"r".repeat(8_193)}`;
    expect(Buffer.byteLength(uncut) - Buffer.byteLength(replyHeader)).toBe(8_193);
    expect(Buffer.byteLength(uncut)).toBeLessThan(projectContextMessageLimit(title));
    expect(projectContextMessageFits(uncut, title)).toBe(false);

    const both = `${personHeader}${"p".repeat(8_000)}\n\n${replyHeader}${"r".repeat(8_500)}`;
    expect(Buffer.byteLength(both)).toBeLessThan(projectContextMessageLimit(title));
    expect(projectContextMessageFits(both, title)).toBe(false);

    const marker = `\n\n${projectContextReplyHeader(title)}\n`;
    const splitMatters = projectContextTurnText(title, {
        person: `before${marker}after`,
        reply: "z".repeat(20_000),
    });
    expect(projectContextMessageFits(splitMatters, title)).toBe(true);
});

test("@core project context fit rejects an oversized reply block with a cut note", () => {
    const title = "Thread";
    const replyHeader = `Thread "${title}" replied:\n`;
    const reply = `${"r".repeat(2_000)}${projectContextCutNote(20_000, title)}${"r".repeat(7_000)}`;
    const text = `${replyHeader}${reply}`;

    expect(Buffer.byteLength(reply)).toBeGreaterThan(projectContextBlockLimit(title));
    expect(Buffer.byteLength(text)).toBeLessThan(projectContextMessageLimit(title));
    expect(projectContextMessageFits(text, title)).toBe(false);
});

test("@core project context fit checks the person block beside a reply marker", () => {
    const title = "Thread";
    const personHeader = `Person in thread "${title}":\n`;
    const replyHeader = `Thread "${title}" replied:\n`;
    const text = `${personHeader}${"p".repeat(8_500)}\n\n${replyHeader}${"r".repeat(500)}`;

    expect(Buffer.byteLength(text)).toBeGreaterThan(PROJECT_CONTEXT_MESSAGE_BYTES);
    expect(Buffer.byteLength(text)).toBeLessThan(projectContextMessageLimit(title));
    expect(projectContextMessageFits(text, title)).toBe(false);
});

test("a project context cut lands on code point boundaries", () => {
    const text = "a" + "é".repeat(10_000);
    const capped = capProjectContextText(text, "Unicode");
    expect(capped).not.toContain("\uFFFD");
    const note = capped.match(/\[Cut (\d+) bytes from the middle\./);
    expect(note).not.toBeNull();
    const removed = Number(note![1]);
    expect(removed).toBeGreaterThan(0);
    expect(Buffer.byteLength(text, "utf8") - removed).toBeLessThanOrEqual(2 * PROJECT_CONTEXT_KEEP_BYTES + 3);
    expect(Buffer.byteLength(capped, "utf8")).toBeGreaterThan(PROJECT_CONTEXT_MESSAGE_BYTES);
});
