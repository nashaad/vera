import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

function marker(store: NotesStore): number {
    return store.library({ action: "marker" }) as number;
}

test("library marker moves for writes made on another connection and not for reads", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-marker-"));
    const file = join(dir, "notes.db");
    const reader = NotesStore.open(file);
    const writer = NotesStore.open(file);
    try {
        const start = marker(reader);
        expect(marker(reader)).toBe(start);
        writer.create({ title: "Shared", text: "Seen by the other window.", author: "person" });
        const afterCreate = marker(reader);
        expect(afterCreate).toBeGreaterThan(start);
        reader.discover({});
        reader.library({ action: "entries", offset: 0 });
        expect(marker(reader)).toBe(afterCreate);
        const folder = writer.library({ action: "createFolder", title: "Plans" }) as { id: string };
        const note = writer.create({ title: "Moved", text: "Body.", author: "person" });
        writer.library({ action: "moveNote", id: note.id, folder: folder.id });
        const afterMove = marker(reader);
        expect(afterMove).toBeGreaterThan(afterCreate);
        writer.library({ action: "renameFolder", folder: folder.id, title: "Renamed" });
        expect(marker(reader)).toBeGreaterThan(afterMove);
    } finally {
        writer.close();
        reader.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("tree entries follow the saved sort and keep title order for relevance", async () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-tree-sort-"));
    const file = join(dir, "notes.db");
    const store = NotesStore.open(file);
    try {
        const titles = ["bravo", "charlie", "alpha"];
        // Distinct updated_at values: notes created in one millisecond tie and order by id.
        for (const title of titles) {
            store.create({ title, text: title, author: "person" });
            await Bun.sleep(3);
        }
        const titlesOf = () =>
            (store.library({ action: "entries", offset: 0 }) as { title: string }[]).map((row) => row.title);
        expect(titlesOf()).toEqual(["alpha", "bravo", "charlie"]);
        store.discover({ saveSort: "modifiedDesc" });
        expect(titlesOf()).toEqual(["alpha", "charlie", "bravo"]);
        store.discover({ saveSort: "createdAsc" });
        expect(titlesOf()).toEqual(["bravo", "charlie", "alpha"]);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("discover under a modified sort uses the modified index", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-plan-"));
    const file = join(dir, "notes.db");
    const store = NotesStore.open(file);
    try {
        store.create({ title: "One", text: "One.", author: "person" });
        const db = new Database(file, { readonly: true });
        try {
            const plan = db
                .query<{ detail: string }, []>(
                    "EXPLAIN QUERY PLAN SELECT d.id FROM documents d WHERE d.deleted_at IS NULL ORDER BY d.updated_at DESC,d.id DESC LIMIT 50",
                )
                .all()
                .map((row) => row.detail)
                .join("\n");
            expect(plan).toContain("documents_active_updated");
            expect(plan).not.toContain("USE TEMP B-TREE");
        } finally {
            db.close();
        }
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
