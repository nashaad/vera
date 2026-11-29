import { describe, expect, test } from "bun:test";

import { CONTEXT_ITEM_SIZE_LIMIT } from "../../src/attachments/file-limits.ts";
import { conversationPaneSnapshot, hasConversationPaneMessages, subagentsPaneSnapshot } from "../../clients/ui/src/session/pane-snapshot.ts";
import type { Block } from "../../clients/ui/src/session/model.ts";

function message(kind: "user" | "text", text: string): Block {
    return { kind, key: text.slice(0, 10), text };
}

describe("pane context snapshots", () => {
    test("does not offer an empty conversation or subagents list", () => {
        const other: Block[] = [{ kind: "thought", key: "t", text: "secret", live: false }, { kind: "tools", key: "tools", active: false, calls: [] }];
        expect(hasConversationPaneMessages(other, [message("user", "")])).toBe(false);
        expect(hasConversationPaneMessages(other, [message("text", "ahoy")])).toBe(true);
        expect(subagentsPaneSnapshot([])).toBeUndefined();
    });

    test("selects newest complete loaded messages in chronological order", () => {
        const result = conversationPaneSnapshot("Crow", [message("user", "x".repeat(65500)), message("text", "earlier")], [message("user", "latest")]);
        expect(result?.label).toBe("last 2 loaded messages of Crow");
        expect(result?.text).toBe("Assistant:\nearlier\n\nUser:\nlatest");
    });

    test("counts UTF-8 bytes including the label", () => {
        const result = conversationPaneSnapshot("Crow", [], [message("user", "鸦".repeat(21000))]);
        expect(result).toBeDefined();
        expect(new TextEncoder().encode(result!.label + result!.text).length).toBeLessThanOrEqual(CONTEXT_ITEM_SIZE_LIMIT);
        expect(() => conversationPaneSnapshot("Crow", [], [message("user", "鸦".repeat(22000))])).toThrow("too large");
    });

    test("does not include reasoning or tool output", () => {
        const blocks: Block[] = [message("user", "hello"), { kind: "thought", key: "t", text: "secret", live: false }, { kind: "tools", key: "tools", active: false, calls: [] }, message("text", "ahoy")];
        expect(conversationPaneSnapshot("Crow", blocks, [])?.text).toBe("User:\nhello\n\nAssistant:\nahoy");
    });

    test("includes file references present in a shown message", () => {
        const text = "hello\n\nAttached files:\n- \"notes.txt\"";
        expect(conversationPaneSnapshot("Crow", [message("user", text)], [])?.text).toBe(`User:\n${text}`);
    });

    test("fails rather than truncating a huge newest message", () => {
        expect(() => conversationPaneSnapshot("Crow", [message("user", "small"), message("text", "x".repeat(CONTEXT_ITEM_SIZE_LIMIT))], [])).toThrow("most recent message");
    });

    test("keeps the shown list intact or fails on overflow", () => {
        expect(subagentsPaneSnapshot(["Active: Crow (Working)", "Done: Gull (Done)"])?.text).toBe("Active: Crow (Working)\nDone: Gull (Done)");
        expect(() => subagentsPaneSnapshot(["鸦".repeat(22000)])).toThrow("shown subagents list");
    });
});
