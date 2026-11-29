import { describe, expect, test } from "bun:test";

import { appendPaneContexts, paneBatchNotice, paneContextNotice, type PaneTextContext } from "../../clients/ui/src/composer/usePaneOffers.ts";
import { enqueuePaneContext, enqueuePaneDraft, takePaneOffer } from "../../clients/ui/src/composer/pane-context.ts";
import { validateAtomicFiles } from "../../clients/ui/src/composer/useFiles.ts";
import { CONTEXT_ITEM_SIZE_LIMIT, CONTEXT_TOTAL_SIZE_LIMIT, FILE_COUNT_LIMIT } from "../../src/attachments/file-limits.ts";

function context(id: string, label: string, text: string): PaneTextContext {
    return { id, label, text };
}

describe("composer pane context", () => {
    test("formats attached text in order without changing a draft with no context", () => {
        const items = [context("1", "Crow", "first\nline"), context("2", "Ship", "second")];
        expect(appendPaneContexts("draft", [])).toBe("draft");
        expect(appendPaneContexts("draft", items)).toBe("draft\n\nAttached context:\n\nCrow:\nfirst\nline\n\nShip:\nsecond");
        expect(appendPaneContexts("", items)).toBe("Attached context:\n\nCrow:\nfirst\nline\n\nShip:\nsecond");
        expect(appendPaneContexts("draft", items.filter((item) => item.id !== "1")))
            .toBe("draft\n\nAttached context:\n\nShip:\nsecond");
        expect(items).toHaveLength(2);
    });

    test("shares the eight attachment slots with files and images", () => {
        expect(FILE_COUNT_LIMIT).toBe(8);
        const items = [context("1", "Crow", "text")];
        expect(paneContextNotice({ label: "Ship", text: "text" }, items, 6)).toBeUndefined();
        expect(paneContextNotice({ label: "Ship", text: "text" }, items, 7))
            .toBe("A message can have up to 8 attachments.");
    });

    test("counts UTF-8 bytes in labels and text at the item boundary", () => {
        expect(CONTEXT_ITEM_SIZE_LIMIT).toBe(64 * 1024);
        expect(paneContextNotice({ label: "é", text: "x".repeat(CONTEXT_ITEM_SIZE_LIMIT - 2) }, [], 0)).toBeUndefined();
        expect(paneContextNotice({ label: "é", text: "x".repeat(CONTEXT_ITEM_SIZE_LIMIT - 1) }, [], 0))
            .toBe("This context item is too large to attach.");
    });

    test("counts existing labels and text against the total byte limit", () => {
        expect(CONTEXT_TOTAL_SIZE_LIMIT).toBe(256 * 1024);
        const items = Array.from({ length: 4 }, (_, index) => context(String(index), "é", "x".repeat(CONTEXT_ITEM_SIZE_LIMIT - 2)));
        const almostFull = [...items.slice(0, 3), context("3", "é", "x".repeat(CONTEXT_ITEM_SIZE_LIMIT - 3))];
        expect(paneContextNotice({ label: "", text: "x" }, almostFull, 0)).toBeUndefined();
        expect(paneContextNotice({ label: "", text: "é" }, almostFull, 0))
            .toBe("These context items are too large to attach together.");
        expect(paneContextNotice({ label: "", text: "x" }, items, 0))
            .toBe("These context items are too large to attach together.");
    });

    test("validates the whole mixed group against existing attachments and bytes", () => {
        const batch = [{ kind: "text" as const, label: "Crow", text: "ahoy" }, { kind: "file" as const, path: "/crow.txt" }];
        expect(paneBatchNotice(batch, [], 6)).toBeUndefined();
        expect(paneBatchNotice(batch, [], 7)).toBe("A message can have up to 8 attachments.");
        const existing = Array.from({ length: 4 }, (_, i) => context(String(i), "", "x".repeat(CONTEXT_ITEM_SIZE_LIMIT)));
        expect(paneBatchNotice(batch, existing, 0)).toBe("These context items are too large to attach together.");
        expect(paneBatchNotice([{ kind: "text", label: "é", text: "x".repeat(CONTEXT_ITEM_SIZE_LIMIT) }], [], 0)).toBe("This context item is too large to attach.");
    });

    test("validates every file before returning any attachments", async () => {
        const check = async (path: string) => path.endsWith("bad") ? { error: "refused" } : { kind: "file" as const };
        expect(await validateAtomicFiles(["/crow.txt", "/crow.png"], [], check)).toEqual({ files: ["/crow.txt"], images: ["/crow.png"] });
        expect(await validateAtomicFiles(["/crow.txt", "/bad"], [], check)).toEqual({ files: [], images: [], error: "bad: refused" });
        expect(await validateAtomicFiles(["/crow.txt", "/bad"], [], async () => { throw new Error("failed"); })).toEqual({ files: [], images: [], error: "Could not attach this file." });
    });

    test("keeps draft, file, and text offers in arrival order", () => {
        const target = "session:composer-pane-context-order";
        expect(enqueuePaneDraft(target, "draft")).toBe(true);
        expect(enqueuePaneContext(target, { kind: "file", path: "/crow.txt" })).toBe(true);
        expect(enqueuePaneContext(target, { kind: "text", label: "Crow", text: "ahoy" })).toBe(true);
        expect(takePaneOffer(target)).toEqual({ kind: "draft", text: "draft" });
        expect(takePaneOffer(target)).toEqual({ kind: "context", items: [{ kind: "file", path: "/crow.txt" }] });
        expect(takePaneOffer(target)).toEqual({ kind: "context", items: [{ kind: "text", label: "Crow", text: "ahoy" }] });
        expect(takePaneOffer(target)).toBeUndefined();
    });
});
