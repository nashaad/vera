import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMAGE_RETENTION_MS } from "../../../extensions/notes/limits.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { LEGACY_PNG, seedLegacyImages } from "./legacy-images.ts";

test("image version changes only for active mapping changes", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-image-version-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const db = new Database(path);
    try {
        const id = "img_01ARZ3NDEKTSV4RRFFQ69G5FAV";
        const text = "![map](map.png)";
        const note = store.create({ title: "Crow", text, author: "user", now: 1 });
        seedLegacyImages(root, note.id, [{ id, bytes: LEGACY_PNG, mime: "image/png", paths: ["map.png"] }]);
        expect(store.headState(note.id)).toEqual({ rev: 1, title: "Crow", image_version: 1, conflict_version: "0" });
        store.save({ id: note.id, baseRev: 1, text, author: "user", now: 2 });
        expect(store.headState(note.id).image_version).toBe(1);
        store.save({ id: note.id, baseRev: 1, text: "empty", author: "user", now: 4 });
        expect(store.headState(note.id).image_version).toBe(2);
        store.save({ id: note.id, baseRev: 2, text: "empty", author: "user", now: 5 });
        expect(store.headState(note.id).image_version).toBe(2);
        store.restore({ id: note.id, rev: 1, author: "user", now: 6 });
        expect(store.headState(note.id).image_version).toBe(3);
        store.restore({ id: note.id, rev: 1, author: "user", now: 7 });
        expect(store.headState(note.id).image_version).toBe(3);
        store.purgeDeletedImages(3 + IMAGE_RETENTION_MS);
        expect(store.headState(note.id).image_version).toBe(3);
        db.exec("CREATE TRIGGER fail_version BEFORE UPDATE OF image_version ON documents BEGIN SELECT RAISE(ABORT, 'blocked'); END");
        expect(() => store.save({ id: note.id, baseRev: 4, text: "empty", author: "user", now: 8 })).toThrow("blocked");
        expect(store.headState(note.id).image_version).toBe(3);
        expect(store.read(note.id)).toMatchObject({ headRev: 4, text });
        expect(store.linkedImage(note.id, "map.png")?.id).toBe(id);
    } finally { db.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
