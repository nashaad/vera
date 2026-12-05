import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("stored block aliases and deleted IDs remain resolvable", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-records-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const note = store.create({ title: "Chart", text: "Treasure ^live\n", author: "person" });
        const insert = raw.query("INSERT INTO block_ids (doc, id, kind, target, rev) VALUES (?, ?, ?, ?, ?)");
        insert.run(note.id, "old", "alias", "middle", 1);
        insert.run(note.id, "middle", "alias", "live", 1);
        insert.run(note.id, "ghost", "alias", "gone", null);
        insert.run(note.id, "gone", "deleted", null, null);
        insert.run(note.id, "cycle-a", "alias", "cycle-b", null);
        insert.run(note.id, "cycle-b", "alias", "cycle-a", null);

        expect(store.resolveLink("Chart", "old")).toMatchObject({ status: "resolved", blockId: "live" });
        expect(store.resolveLink("Chart", "ghost")).toMatchObject({ status: "deleted", blockId: "gone", rev: null });
        expect(store.resolveLink("Chart", "cycle-a")).toEqual({ status: "unresolved", reason: "missing" });
        expect(() => store.restoreBlock({ id: note.id, blockId: "gone", author: "person" }))
            .toThrow("deleted block not found");
    } finally {
        raw.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
