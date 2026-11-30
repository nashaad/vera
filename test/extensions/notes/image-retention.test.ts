import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMAGE_RETENTION_MS, MAX_IMAGE_PATH_BYTES, MAX_NOTE_BYTES, MAX_NOTE_IMAGE_BYTES, MAX_NOTE_LINKED_PATHS, MAX_NOTE_ZIP_BYTES } from "../../../extensions/notes/limits.ts";
import { NotesStore, PURGE_BATCH_SIZE } from "../../../extensions/notes/store.ts";

function item(n: number, size = 1) {
    return { id: `img_${n}`, hash: n.toString(16).padStart(64, "0"), mime: "image/png", size };
}

test("maximum ZIP size stays below the transfer limit", () => {
    const maximum = MAX_NOTE_BYTES + MAX_NOTE_IMAGE_BYTES
        + MAX_NOTE_LINKED_PATHS * (92 + 2 * MAX_IMAGE_PATH_BYTES)
        + (92 + 2 * MAX_IMAGE_PATH_BYTES) + 22;
    expect(MAX_NOTE_ZIP_BYTES).toBe(maximum);
    expect(maximum).toBeLessThan(128 * 1024 * 1024);
});

test("quota counts retained distinct items and rolls back failures", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-quota-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const items = Array.from({ length: 500 }, (_, i) => item(i));
        const note = store.createWithImages({ title: "Crow", text: "", author: "user", now: 1 }, [], undefined, items);
        expect(store.imageItemByHash(note.id, items[0]!.hash)).toEqual(items[0]!);
        expect(() => store.saveWithImages({ id: note.id, baseRev: 1, text: "changed", author: "user", now: 2 }, [], undefined, [item(500)])).toThrow("note exceeds the 500 image item limit");
        expect(store.read(note.id)?.text).toBe("");
        expect(store.imageItem(note.id, item(500).id)).toBeUndefined();
        const full = store.createWithImages({ title: "Ship", text: "", author: "user", now: 2 }, [], undefined, [item(1000, MAX_NOTE_IMAGE_BYTES)]);
        expect(() => store.saveWithImages({ id: full.id, baseRev: 1, text: "", author: "user" }, [], undefined, [item(1001)])).toThrow("note images exceed the 120 MiB limit");
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("output quota counts each linked reference including aliases", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-output-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const image = item(1, MAX_NOTE_IMAGE_BYTES / 2);
        const links = ["a.png", "./a.png"].map(path => ({ path, item: image.id }));
        const note = store.createWithImages({ title: "Crow", text: "", author: "user" }, links, "folder/crow.md", [image]);
        expect(store.imageLinks(note.id)).toHaveLength(2);
        expect(() => store.saveWithImages({ id: note.id, baseRev: 1, text: "changed", author: "user" }, [...links, { path: "b.png", item: image.id }])).toThrow("note images exceed the 120 MiB limit");
        expect(store.read(note.id)?.headRev).toBe(1);
        expect(store.imageLinks(note.id)).toHaveLength(2);
        const different = item(4);
        expect(() => store.saveWithImages({ id: note.id, baseRev: 1, text: "", author: "user" }, [{ path: "a.png", item: image.id }, { path: "./a.png", item: different.id }], undefined, [different])).toThrow("conflicting image paths");
        expect(store.imageItem(note.id, different.id)).toBeUndefined();
        const large = item(2, MAX_NOTE_IMAGE_BYTES - 1);
        const small = item(3, 1);
        const exact = [{ path: "large.png", item: large.id }, { path: "small.png", item: small.id }];
        const other = store.createWithImages({ title: "Ship", text: "", author: "user" }, exact, undefined, [large, small]);
        expect(() => store.saveWithImages({ id: other.id, baseRev: 1, text: "", author: "user" }, [...exact, { path: "extra.png", item: small.id }])).toThrow("note images exceed the 120 MiB limit");
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("linked path quota rejects upload and restore atomically", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-link-quota-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const image = item(1);
        const links = Array.from({ length: 1001 }, (_, i) => ({ path: `image-${i}.png`, item: image.id }));
        const text = links.map(link => `![image](${link.path})`).join("\n");
        const note = store.createWithImages({ title: "Crow", text, author: "user", now: 1 }, links.slice(0, 1000), undefined, [image]);
        expect(store.imageLinks(note.id)).toHaveLength(1000);
        const alias = { path: "./image-0.png", item: image.id };
        expect(() => store.saveWithImages({ id: note.id, baseRev: 1, text, author: "user", now: 1 }, [...links.slice(0, 1000), alias])).toThrow("note exceeds the 1,000 image link limit");
        expect(store.imageLinks(note.id)).toHaveLength(1000);
        expect(() => store.saveWithImages({ id: note.id, baseRev: 1, text: "changed", author: "user", now: 2 }, links)).toThrow("note exceeds the 1,000 image link limit");
        expect(store.read(note.id)?.headRev).toBe(1);
        expect(store.imageLinks(note.id)).toHaveLength(1000);
        store.saveWithImages({ id: note.id, baseRev: 1, text, author: "user", now: 3 }, links.slice(1));
        store.save({ id: note.id, baseRev: 1, text: "empty", author: "user", now: 4 });
        expect(() => store.restore({ id: note.id, rev: 1, author: "user", now: 5 })).toThrow("note exceeds the 1,000 image link limit");
        expect(store.read(note.id)?.headRev).toBe(2);
        expect(store.read(note.id)?.text).toBe("empty");
        expect(store.imageLinks(note.id)).toEqual([]);
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("restore rejects portable collisions introduced in separate uploads", () => {
    const cases = [
        ["A.png", "a.png"],
        ["café.png", "cafe\u0301.png"],
        ["a.png", "a.png/b.png"],
    ];
    for (const [first, second] of cases) {
        const root = mkdtempSync(join(tmpdir(), "notes-retained-collision-"));
        const path = join(root, "notes.db");
        const store = NotesStore.open(path);
        const raw = new Database(path);
        try {
            const a = item(1), b = item(2);
            const text = `![first](${first})\n![second](${second})`;
            const note = store.createWithImages({ title: "Crow", text, author: "user", now: 1 }, [{ path: first!, item: a.id }], "crow.md", [a]);
            store.saveWithImages({ id: note.id, baseRev: 1, text, author: "user", now: 10 }, [{ path: second!, item: b.id }], undefined, [b]);
            expect(() => store.restore({ id: note.id, rev: 1, author: "user", now: 20 })).toThrow("duplicate upload path");
            expect(store.read(note.id)).toMatchObject({ headRev: 1, text });
            expect(store.imageLinks(note.id)).toEqual([{ path: second!, item: b.id }]);
            expect(raw.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, first!)).toEqual({ unlinked_at: 10 });
        } finally { raw.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
    }
});

test("restore relinks retained paths to their current items", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-history-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const a = item(1), b = item(2);
        const text = "![one](a.png) ![two](b.png)";
        const note = store.createWithImages({ title: "Crow", text, author: "user", now: 1 }, [{ path: "a.png", item: a.id }, { path: "b.png", item: a.id }], undefined, [a]);
        const rev = store.save({ id: note.id, baseRev: 1, text: "![one](a.png)", author: "user", now: 10 }).rev;
        expect(rev).toBe(2);
        expect(raw.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, "b.png")).toEqual({ unlinked_at: 10 });
        expect(raw.query("SELECT unlinked_at FROM image_items WHERE id = ?").get(a.id)).toEqual({ unlinked_at: null });
        expect(store.saveWithImages({ id: note.id, baseRev: 2, text: "![one](a.png)", author: "user", now: 20 }, [{ path: "a.png", item: b.id }], undefined, [b]).rev).toBe(2);
        expect(raw.query("SELECT unlinked_at FROM image_items WHERE id = ?").get(a.id)).toEqual({ unlinked_at: 20 });
        store.restore({ id: note.id, rev: 1, author: "user", now: 30 });
        expect(store.imageLinks(note.id)).toEqual([{ path: "a.png", item: b.id }, { path: "b.png", item: a.id }]);
        expect(raw.query("SELECT unlinked_at FROM image_items WHERE id = ?").get(a.id)).toEqual({ unlinked_at: null });
        expect(raw.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, "b.png")).toEqual({ unlinked_at: null });
        store.save({ id: note.id, baseRev: 3, text: "![one](a.png)", author: "user", now: 40 });
        expect(store.purgeDeletedImages(40 + IMAGE_RETENTION_MS - 1).items).toEqual([]);
        expect(store.purgeDeletedImages(40 + IMAGE_RETENTION_MS).items).toEqual([a.id]);
        store.restore({ id: note.id, rev: 1, author: "user", now: 50 + IMAGE_RETENTION_MS });
        expect(store.imageLinks(note.id)).toEqual([{ path: "a.png", item: b.id }]);
    } finally { raw.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("restoring a linked paragraph reactivates its retained image", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-paragraph-image-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const image = item(1);
        const text = "![Chart](map.png) ^chart\n\nSail north\n";
        const note = store.createWithImages(
            { title: "Crow", text, author: "person", now: 1 },
            [{ path: "map.png", item: image.id }], undefined, [image],
        );
        const reference = store.create({ title: "Route", text: "[[Crow#^chart]]", author: "person", now: 2 });
        expect(store.imageVersion(note.id)).toBe(1);
        store.save({ id: note.id, baseRev: 1, text: "Sail north\n", author: "person", now: 3 });
        expect(store.imageLinks(note.id)).toEqual([]);
        expect(store.imageVersion(note.id)).toBe(2);
        expect(store.resolveLink("Crow", "chart")).toMatchObject({ status: "deleted", rev: 2 });

        const restored = store.restoreBlock({ id: note.id, blockId: "chart", author: "person", now: 4 });
        expect(restored.rev).toBe(3);
        expect(store.imageLinks(note.id)).toEqual([{ path: "map.png", item: image.id }]);
        expect(store.imageVersion(note.id)).toBe(3);
        expect(store.resolveLink("Crow", "chart")).toMatchObject({ status: "resolved" });
        expect(store.backlinks(note.id).backlinks.map((backlink) => backlink.id)).toEqual([reference.id]);
    } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("purge pages expired path rows without removing a still-linked item", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-path-purge-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const image = item(1);
        const links = Array.from({ length: PURGE_BATCH_SIZE + 2 }, (_, i) => ({ path: `image-${i}.png`, item: image.id }));
        const note = store.createWithImages({ title: "Crow", text: "", author: "user", now: 1 }, links, undefined, [image]);
        store.save({ id: note.id, baseRev: 1, text: "![one](image-0.png)", author: "user", now: 10 });
        expect(store.purgeDeletedImages(10 + IMAGE_RETENTION_MS - 1).more).toBe(false);
        const first = store.purgeDeletedImages(10 + IMAGE_RETENTION_MS);
        expect(first.items).toEqual([]);
        expect(first.more).toBe(true);
        expect(raw.query<{ count: number }, [string]>("SELECT count(*) AS count FROM links WHERE doc = ?").get(note.id)?.count).toBe(2);
        expect(store.purgeDeletedImages(10 + IMAGE_RETENTION_MS).more).toBe(false);
        expect(store.hasImageItem(image.id)).toBe(true);
        expect(store.imageLinks(note.id)).toEqual([links[0]!]);
    } finally { raw.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("purge pages retained items and soft-deleted notes", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-purge-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const items = Array.from({ length: PURGE_BATCH_SIZE + 1 }, (_, i) => item(i));
        const note = store.createWithImages({ title: "Crow", text: "", author: "user", now: 1 }, [], undefined, items);
        const first = store.purgeDeletedImages(1 + IMAGE_RETENTION_MS);
        expect(first.items).toHaveLength(PURGE_BATCH_SIZE);
        expect(first.more).toBe(true);
        const second = store.purgeDeletedImages(1 + IMAGE_RETENTION_MS);
        expect(second.items).toHaveLength(1);
        expect(second.more).toBe(false);
        store.delete(note.id, 5);
        expect(store.purgeDeletedImages(4 + IMAGE_RETENTION_MS).count).toBe(0);
        expect(store.purgeDeletedImages(5 + IMAGE_RETENTION_MS).count).toBe(1);
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
