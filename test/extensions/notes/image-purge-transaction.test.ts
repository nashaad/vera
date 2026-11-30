import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageFile } from "../../../extensions/notes/image-files.ts";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("image files are removed only after purge commits", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-purge-commit-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    const id = "img_01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const host = new ImageHost(store, root);
    try {
        const item = { id, hash: "a".repeat(64), mime: "image/png", size: 1 };
        store.createWithImages({ title: "Crow", text: "", author: "user", now: 1 }, [], undefined, [item]);
        mkdirSync(join(root, "images"), { recursive: true });
        const file = imageFile(root, id);
        writeFileSync(file, "x");
        raw.exec("CREATE TRIGGER reject_image_delete BEFORE DELETE ON image_items BEGIN SELECT RAISE(ABORT, 'blocked'); END");
        expect(() => host.purgeBatch()).toThrow("blocked");
        expect(existsSync(file)).toBe(true);
        expect(store.hasImageItem(id)).toBe(true);
        raw.exec("DROP TRIGGER reject_image_delete");
        host.purgeBatch();
        expect(existsSync(file)).toBe(false);
        expect(store.hasImageItem(id)).toBe(false);
    } finally { host.dispose(); raw.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
