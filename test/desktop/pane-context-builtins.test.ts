import { describe, expect, test } from "bun:test";

import { CONTEXT_ITEM_SIZE_LIMIT } from "../../src/attachments/file-limits.ts";
import { filePaneContext, PaneSnapshot } from "../../clients/ui/src/views/pane-context-snapshot.ts";

describe("built-in pane context", () => {
    test("counts UTF-8 bytes including the label and rejects overflow", () => {
        const exact = new PaneSnapshot("x");
        exact.add("é".repeat((CONTEXT_ITEM_SIZE_LIMIT - 2) / 2));
        exact.add("a");
        expect(exact.item().kind).toBe("text");
        expect(() => exact.add("a")).toThrow("too large");
    });

    test("attaches the selected saved file and refuses a dirty draft", () => {
        expect(filePaneContext("/crow/map.md", false)).toEqual({ kind: "file", path: "/crow/map.md" });
        expect(() => filePaneContext("/crow/map.md", true)).toThrow("Save this file");
    });
});
