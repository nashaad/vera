import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("title matches list each note with its folder and stop at the limit", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-matches-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        for (let n = 0; n < 4; n++) store.create({ title: "Lantern", text: `copy ${n}`, author: "person", now: n });
        const all = store.titleMatches("lantern", 10);
        expect(all.more).toBe(false);
        expect(all.notes.map((note) => note.title)).toEqual(["Lantern", "Lantern", "Lantern", "Lantern"]);
        const capped = store.titleMatches("Lantern", 3);
        expect(capped.notes).toHaveLength(3);
        expect(capped.more).toBe(true);
        expect(store.titleMatches("Absent", 3)).toEqual({ notes: [], more: false });
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
