import { expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { LEGACY_PNG, seedLegacyImages } from "./legacy-images.ts";

test("@core orphan cleanup removes only old unreferenced regular image files", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-orphan-cleanup-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    try {
        host.cleanupOrphans();
        const note = store.create({ title: "Crow", text: "map", author: "user" });
        const id = (n: number) => `img_0${String(n).padStart(25, "0")}`;
        seedLegacyImages(root, note.id, [{ id: id(1), bytes: LEGACY_PNG, mime: "image/png", paths: ["map.png"] }]);
        const images = join(root, "images");
        const path = (name: string) => join(images, name);
        writeFileSync(path(id(2)), "orphan");
        writeFileSync(path(id(3)), "recent");
        writeFileSync(path("not-an-image-id"), "ignored");
        mkdirSync(path(id(4)));
        symlinkSync(path(id(2)), path(id(5)));
        const old = new Date(Date.now() - 2 * 86400000);
        for (const name of [id(1), id(2), "not-an-image-id"]) utimesSync(path(name), old, old);

        host.cleanupOrphans();
        expect(existsSync(path(id(1)))).toBe(true);
        expect(existsSync(path(id(2)))).toBe(false);
        expect(existsSync(path(id(3)))).toBe(true);
        expect(lstatSync(path(id(4))).isDirectory()).toBe(true);
        expect(lstatSync(path(id(5))).isSymbolicLink()).toBe(true);
        expect(existsSync(path("not-an-image-id"))).toBe(true);
        expect(host.lookup({ doc: note.id, path: "map.png" })).toEqual({ id: id(1), mime: "image/png", size: LEGACY_PNG.length });
    } finally {
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
