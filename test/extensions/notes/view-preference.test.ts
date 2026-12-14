import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readNotesView, writeNotesView } from "../../../extensions/notes/view-preference.ts";

test("the Notes view is one tree until another is chosen, and the choice is kept", () => {
    const path = mkdtempSync(join(tmpdir(), "notes-view-preference-"));
    try {
        expect(readNotesView(path)).toBe("tree");
        writeNotesView(path, "split");
        expect(readNotesView(path)).toBe("split");
        writeFileSync(join(path, "view-preference"), "grid");
        expect(readNotesView(path)).toBe("tree");
    } finally {
        rmSync(path, { recursive: true, force: true });
    }
});
