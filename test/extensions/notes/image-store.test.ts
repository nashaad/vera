import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

describe("note image links", () => {
    test("retains item hashes and the imported source path", () => {
        const root = mkdtempSync(join(tmpdir(), "notes-image-items-"));
        const store = NotesStore.open(join(root, "notes.db"));
        try {
            const item = { id: "img_first", hash: "a".repeat(64), mime: "image/png", size: 42 };
            const note = store.createWithImages({ title: "Crow", text: "text", author: "user" }, [{ path: "a.png", item: item.id }], "folder/crow.md", [item]);
            store.rename(note.id, "Renamed");
            expect(store.sourcePath(note.id)).toBe("folder/crow.md");
            store.saveWithImages({ id: note.id, baseRev: 1, text: "text", author: "user" }, [], "other/crow.md");
            expect(store.sourcePath(note.id)).toBe("other/crow.md");
            expect(store.imageItemByHash(note.id, item.hash)).toEqual(item);
            expect(store.imageLinks(note.id)).toEqual([]);
        } finally {
            store.close();
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("creates and saves links atomically with text revisions", () => {
        const root = mkdtempSync(join(tmpdir(), "notes-image-store-"));
        const store = NotesStore.open(join(root, "notes.db"));
        try {
            const first = [{ path: "a.png", item: "img_first" }];
            const firstItem = { id: "img_first", hash: "a".repeat(64), mime: "image/png", size: 42 };
            const note = store.createWithImages({ title: "test", text: "text\n", author: "user" }, first, undefined, [firstItem]);
            expect(store.imageLinks(note.id)).toEqual(first);
            expect(store.saveWithImages({ id: note.id, baseRev: 1, text: "text\n", author: "user" }, first).rev).toBe(1);
            const second = [{ path: "a.png", item: "img_second" }];
            const secondItem = { id: "img_second", hash: "b".repeat(64), mime: "image/png", size: 43 };
            expect(store.saveWithImages({ id: note.id, baseRev: 1, text: "text\n", author: "user" }, second, undefined, [secondItem]).rev).toBe(2);
            expect(store.revision(note.id, 1)).toBe("text\n");
            expect(store.imageLinks(note.id)).toEqual(second);
            expect(() => store.saveWithImages({ id: note.id, baseRev: 2, text: "changed", author: "user" }, [second[0]!, second[0]!])).toThrow();
            expect(store.read(note.id)?.headRev).toBe(2);
            expect(store.read(note.id)?.text).toBe("text\n");
            expect(store.imageLinks(note.id)).toEqual(second);
        } finally {
            store.close();
            rmSync(root, { recursive: true, force: true });
        }
    });
});
