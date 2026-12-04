import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImageResults } from "../../../extensions/notes/image-results.ts";
import { DELETED_RETENTION_MS, NotesStore } from "../../../extensions/notes/store.ts";

test("purge bounds image items and retains the document until drained", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-purge-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const items = Array.from({ length: 101 }, (_, i) => ({ id: `item-${i}`, hash: `hash-${i}`, mime: "image/png", size: 1 }));
        const note = store.createWithImages({ title: "Crow", text: "x", author: "user" }, [], undefined, items);
        store.delete(note.id, 1);
        const now = DELETED_RETENTION_MS + 1;
        const first = store.purgeDeletedImages(now);
        expect(first.items).toHaveLength(50);
        expect(first.count).toBe(0);
        expect(first.more).toBe(true);
        expect(store.read(note.id, { includeDeleted: true })).toBeDefined();
        expect(store.purgeDeletedImages(now)).toMatchObject({ count: 0, more: true });
        const last = store.purgeDeletedImages(now);
        expect(last.items).toHaveLength(1);
        expect(last.count).toBe(1);
        expect(last.more).toBe(false);
        expect(store.read(note.id, { includeDeleted: true })).toBeUndefined();
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("large results page from disk and reject invalid cursors", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-results-"));
    const results = new ImageResults(root);
    try {
        const value = { note: { id: "crow" }, result: { text: "😀".repeat(300000) } };
        const packed = results.pack(value) as { resultToken: string; resultBytes: number };
        expect(packed.resultBytes).toBe(Buffer.byteLength(JSON.stringify(value)));
        expect(() => results.read({ token: "invalid", offset: 0 })).toThrow();
        expect(() => results.read({ token: packed.resultToken, offset: -1 })).toThrow();
        const parts: Buffer[] = [];
        let offset: number | null = 0;
        while (offset !== null) {
            const chunk = results.read({ token: packed.resultToken, offset });
            const data = Buffer.from(chunk.data, "base64");
            expect(data.length).toBeLessThanOrEqual(65536);
            parts.push(data);
            offset = chunk.next;
        }
        expect(JSON.parse(Buffer.concat(parts).toString())).toEqual(value);
        expect(() => results.read({ token: packed.resultToken, offset: 0 })).toThrow();
    } finally { results.dispose(); rmSync(root, { recursive: true, force: true }); }
});
