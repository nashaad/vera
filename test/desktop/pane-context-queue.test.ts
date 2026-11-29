import { describe, expect, test } from "bun:test";
import { CONTEXT_ITEM_SIZE_LIMIT, CONTEXT_TOTAL_SIZE_LIMIT } from "../../src/attachments/file-limits.ts";
import { enqueuePaneContext, enqueuePaneContexts, enqueuePaneDraft, subscribePaneOffers, takePaneOffer } from "../../clients/ui/src/composer/pane-context.ts";

describe("pane context queue", () => {
    test("retains bursts in order until consumed", () => {
        const target = "session:queue-burst";
        let changes = 0;
        const unsubscribe = subscribePaneOffers(target, () => { changes += 1; });
        expect(enqueuePaneDraft(target, "first")).toBe(true);
        expect(enqueuePaneContext(target, { kind: "file", path: "/tmp/crow" })).toBe(true);
        expect(enqueuePaneDraft(target, "last")).toBe(true);
        unsubscribe();
        expect(changes).toBe(3);
        expect(takePaneOffer(target)).toEqual({ kind: "draft", text: "first" });
        expect(takePaneOffer(target)).toEqual({ kind: "context", items: [{ kind: "file", path: "/tmp/crow" }] });
        expect(takePaneOffer(target)).toEqual({ kind: "draft", text: "last" });
        expect(takePaneOffer(target)).toBeUndefined();
    });

    test("preserves groups between drafts and copies their items", () => {
        const target = "session:queue-group";
        const items = [{ kind: "text" as const, label: "Crow", text: "ahoy" }, { kind: "file" as const, path: "/crow" }];
        expect(enqueuePaneDraft(target, "first")).toBe(true);
        expect(enqueuePaneContexts(target, items)).toBe(true);
        items[0] = { kind: "text", label: "changed", text: "changed" };
        expect(enqueuePaneDraft(target, "last")).toBe(true);
        expect(takePaneOffer(target)).toEqual({ kind: "draft", text: "first" });
        expect(takePaneOffer(target)).toEqual({ kind: "context", items: [{ kind: "text", label: "Crow", text: "ahoy" }, { kind: "file", path: "/crow" }] });
        expect(takePaneOffer(target)).toEqual({ kind: "draft", text: "last" });
    });

    test("bounds item count even when grouped", () => {
        const target = "session:queue-count";
        expect(enqueuePaneContexts(target, Array.from({ length: 32 }, () => ({ kind: "file" as const, path: "/crow" })))).toBe(true);
        expect(enqueuePaneDraft(target, "last")).toBe(false);
        takePaneOffer(target);
    });

    test("@core refuses a multi-view batch without queuing part of it", () => {
        const target = "session:queue-atomic";
        expect(enqueuePaneContexts(target, [
            { kind: "text", label: "shown", text: "safe" },
            { kind: "text", label: "large", text: "x".repeat(CONTEXT_ITEM_SIZE_LIMIT) },
        ])).toBe(false);
        expect(takePaneOffer(target)).toBeUndefined();
    });

    test("rejects invalid targets and byte limits", () => {
        expect(enqueuePaneDraft("session:", "text")).toBe(false);
        expect(enqueuePaneDraft("other", "text")).toBe(false);
        expect(enqueuePaneDraft("session:queue-size", "é".repeat(CONTEXT_ITEM_SIZE_LIMIT / 2 + 1))).toBe(false);
        const target = "session:queue-size";
        const item = "a".repeat(CONTEXT_ITEM_SIZE_LIMIT);
        for (let i = 0; i < CONTEXT_TOTAL_SIZE_LIMIT / CONTEXT_ITEM_SIZE_LIMIT; i += 1) expect(enqueuePaneDraft(target, item)).toBe(true);
        expect(enqueuePaneDraft(target, "x")).toBe(false);
        for (let i = 0; i < CONTEXT_TOTAL_SIZE_LIMIT / CONTEXT_ITEM_SIZE_LIMIT; i += 1) takePaneOffer(target);
    });
});
