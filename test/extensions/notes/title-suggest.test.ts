import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore, SUGGEST_TITLES_LIMIT } from "../../../extensions/notes/store.ts";

function withStore(run: (store: NotesStore) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "notes-suggest-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        run(store);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

test("title suggestions match title prefixes, ignore case, and skip deleted notes", () => {
    withStore((store) => {
        const lantern = store.create({ title: "Lantern", text: "a", author: "person", now: 1 });
        const lamp = store.create({ title: "lamp", text: "b", author: "person", now: 2 });
        store.create({ title: "Old Lantern", text: "c", author: "person", now: 3 });
        const gone = store.create({ title: "Lark", text: "d", author: "person", now: 4 });
        store.delete(gone.id);
        expect(store.suggestTitles("lan")).toEqual([{ id: lantern.id, title: "Lantern" }]);
        expect(store.suggestTitles("ant")).toEqual([]);
        expect(store.suggestTitles("LA").map((note) => note.id)).toEqual([lamp.id, lantern.id]);
        expect(store.suggestTitles("lar")).toEqual([]);
        expect(store.suggestTitles("old").map((note) => note.title)).toEqual(["Old Lantern"]);
        expect(store.suggestTitles("lantern")).toEqual([{ id: lantern.id, title: "Lantern" }]);
    });
});

test("title suggestions return at most 20 notes", () => {
    withStore((store) => {
        for (let index = 0; index < 25; index += 1) {
            store.create({ title: `Note ${String(index).padStart(2, "0")}`, text: "x", author: "person", now: index + 1 });
        }
        const found = store.suggestTitles("note");
        expect(found).toHaveLength(SUGGEST_TITLES_LIMIT);
        expect(found[0]?.title).toBe("Note 00");
        expect(store.suggestTitles("note", 500)).toHaveLength(SUGGEST_TITLES_LIMIT);
    });
});

test("backlink total counts linking notes on the first page only", () => {
    withStore((store) => {
        const target = store.create({ title: "Target", text: "x", author: "person", now: 1 });
        store.create({ title: "Two Links", text: "[[Target]]\n[[Target]]", author: "person", now: 2 });
        store.create({ title: "One Link", text: "[[Target]]", author: "person", now: 3 });
        const first = store.backlinks(target.id, { limit: 1 });
        expect(first.total).toBe(2);
        expect(store.backlinks(target.id, { limit: 1, cursor: first.nextCursor! }).total).toBeNull();
    });
});
