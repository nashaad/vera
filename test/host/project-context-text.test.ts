import { expect, test } from "bun:test";

import {
    PROJECT_CONTEXT_KEEP_BYTES,
    PROJECT_CONTEXT_MESSAGE_BYTES,
    capProjectContextText,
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
