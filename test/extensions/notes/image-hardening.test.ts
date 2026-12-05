import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageFile } from "../../../extensions/notes/image-files.ts";
import { safeItemId } from "../../../extensions/notes/image-validation.ts";
import { DELETED_RETENTION_MS, NotesStore } from "../../../extensions/notes/store.ts";
import { seedLegacyImages } from "./legacy-images.ts";

test("purge bounds image items and retains the document until drained", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-purge-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const items = Array.from({ length: 101 }, (_, i) => ({ id: `img_0${String(i).padStart(25, "0")}`, bytes: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><title>${i}</title></svg>`), mime: "image/svg+xml", paths: [] }));
        const note = store.create({ title: "Crow", text: "x", author: "user" });
        seedLegacyImages(root, note.id, items);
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

test("image file paths require a safe image identifier", () => {
    const root = join(tmpdir(), "notes-image-paths");
    for (const id of ["img_00000000000000000000000000", "img_7ZZZZZZZZZZZZZZZZZZZZZZZZZ"]) {
        expect(safeItemId(id)).toBe(true);
        expect(imageFile(root, id)).toBe(join(root, "images", id));
    }
    for (const id of ["", "../other", "img_../../other", "img_80000000000000000000000000", "img_0000000000000000000000000I", "img_00000000000000000000000000/other", "img_00000000000000000000000000\n"]) {
        expect(safeItemId(id)).toBe(false);
        expect(() => imageFile(root, id)).toThrow("invalid image identifier");
    }
});
