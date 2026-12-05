import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMAGE_RETENTION_MS, MAX_IMAGE_PATH_BYTES, MAX_NOTE_IMAGE_BYTES, MAX_NOTE_LINKED_PATHS } from "../../../extensions/notes/limits.ts";
import { NotesStore, PURGE_BATCH_SIZE } from "../../../extensions/notes/store.ts";
import { seedLegacyImages } from "./legacy-images.ts";

function item(n: number) {
    return { id: `img_0${String(n).padStart(25, "0")}`, bytes: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><title>${n}</title></svg>`), mime: "image/svg+xml", paths: [] as string[] };
}

function expectRefusal(action: () => unknown, message: string, status: number): void {
    let failure: unknown;
    try { action(); } catch (error) { failure = error; }
    expect(failure).toMatchObject({ message, status });
}

for (const fixture of [
    { name: "conflicting resolved image paths", first: "map.png", second: "./map.png", message: "conflicting image paths", status: 409 },
    { name: "portable image path collisions", first: "Map.png", second: "map.png", message: "duplicate upload path", status: 400 },
    { name: "an overlong image path", first: "map.png", second: `${"x".repeat(MAX_IMAGE_PATH_BYTES + 1)}.png`, message: "file path exceeds the 1,024 byte limit", status: 413 },
]) {
    test(`@core plain save rejects ${fixture.name} atomically`, () => {
        const root = mkdtempSync(join(tmpdir(), "notes-save-path-limit-"));
        const path = join(root, "notes.db");
        const store = NotesStore.open(path);
        const raw = new Database(path);
        try {
            const first = item(1), second = item(2);
            const text = `![first](${fixture.first})`;
            const note = store.create({ title: "Crow", text, author: "person", now: 1 });
            seedLegacyImages(root, note.id, [
                { ...first, paths: [fixture.first] },
                { ...second, paths: [fixture.second], unlinkedAt: 10 },
            ], "crow.md");
            expectRefusal(() => store.save({ id: note.id, baseRev: 1, text: `${text}\n![second](${fixture.second})`, author: "person", now: 20 }), fixture.message, fixture.status);
            expect(store.read(note.id)).toMatchObject({ headRev: 1, text });
            expect(store.headState(note.id).image_version).toBe(1);
            expect(store.history(note.id).revisions).toHaveLength(1);
            expect(store.linkedImage(note.id, fixture.first)?.id).toBe(first.id);
            expect(store.linkedImage(note.id, fixture.second)).toBeUndefined();
            expect(raw.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, fixture.second)).toEqual({ unlinked_at: 10 });
            expect(raw.query("SELECT unlinked_at FROM image_items WHERE id = ?").get(second.id)).toEqual({ unlinked_at: 10 });
        } finally { raw.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
    });
}

for (const fixture of [
    { name: "linked path count", max: MAX_NOTE_LINKED_PATHS, size: 1, message: "note exceeds the 1,000 image link limit" },
    { name: "linked image bytes", max: 12, size: MAX_NOTE_IMAGE_BYTES / 12, message: "note images exceed the 120 MiB limit" },
]) {
    test(`@core plain save accepts the ${fixture.name} limit and rejects one more atomically`, () => {
        const root = mkdtempSync(join(tmpdir(), "notes-save-image-quota-"));
        const path = join(root, "notes.db");
        const store = NotesStore.open(path);
        const raw = new Database(path);
        try {
            const image = item(1);
            const paths = Array.from({ length: fixture.max + 1 }, (_, index) => `image-${index}.png`);
            const references = paths.slice(0, fixture.max).map(imagePath => `![chart](${imagePath})`).join("\n");
            const note = store.create({ title: "Crow", text: references, author: "person", now: 1 });
            seedLegacyImages(root, note.id, [{ ...image, paths }]);
            raw.query("UPDATE image_items SET size = ? WHERE id = ?").run(fixture.size, image.id);
            raw.query("UPDATE links SET unlinked_at = 10 WHERE doc = ? AND path = ?").run(note.id, paths[fixture.max]!);
            const atLimit = `# Chart\n${references}`;
            expect(store.save({ id: note.id, baseRev: 1, text: atLimit, author: "person", now: 20 }).rev).toBe(2);
            expectRefusal(() => store.save({ id: note.id, baseRev: 2, text: `${atLimit}\n![extra](${paths[fixture.max]})`, author: "person", now: 30 }), fixture.message, 413);
            expect(store.read(note.id)).toMatchObject({ headRev: 2, text: atLimit });
            expect(store.headState(note.id).image_version).toBe(1);
            expect(store.history(note.id).revisions).toHaveLength(2);
            expect(store.linkedImage(note.id, paths[0]!)?.id).toBe(image.id);
            expect(store.linkedImage(note.id, paths[fixture.max]!)).toBeUndefined();
            expect(raw.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, paths[fixture.max]!)).toEqual({ unlinked_at: 10 });
            expect(raw.query("SELECT unlinked_at FROM image_items WHERE id = ?").get(image.id)).toEqual({ unlinked_at: null });
        } finally { raw.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
    });
}

test("linked path quota rejects restore atomically", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-link-quota-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const image = item(1);
        const paths = Array.from({ length: 1001 }, (_, i) => `image-${i}.png`);
        const text = paths.map(path => `![image](${path})`).join("\n");
        const note = store.create({ title: "Crow", text, author: "user", now: 1 });
        seedLegacyImages(root, note.id, [{ ...image, paths: paths.slice(0, 1000) }]);
        const raw = new Database(join(root, "notes.db"));
        try {
            raw.query("INSERT INTO links (doc, path, item, unlinked_at) VALUES (?, ?, ?, 1)").run(note.id, paths[1000]!, image.id);
        } finally { raw.close(); }
        store.save({ id: note.id, baseRev: 1, text: "empty", author: "user", now: 4 });
        expect(() => store.restore({ id: note.id, rev: 1, author: "user", now: 5 })).toThrow("note exceeds the 1,000 image link limit");
        expect(store.read(note.id)).toMatchObject({ headRev: 2, text: "empty" });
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
            const note = store.create({ title: "Crow", text, author: "user", now: 1 });
            seedLegacyImages(root, note.id, [{ ...a, paths: [first!], unlinkedAt: 10 }, { ...b, paths: [second!] }], "crow.md");
            expect(() => store.restore({ id: note.id, rev: 1, author: "user", now: 20 })).toThrow("duplicate upload path");
            expect(store.read(note.id)).toMatchObject({ headRev: 1, text });
            expect(store.linkedImage(note.id, second!)?.id).toBe(b.id);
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
        const note = store.create({ title: "Crow", text, author: "user", now: 1 });
        seedLegacyImages(root, note.id, [{ ...a, paths: ["a.png", "b.png"] }, { ...b, unlinkedAt: 1 }]);
        const rev = store.save({ id: note.id, baseRev: 1, text: "![one](a.png)", author: "user", now: 10 }).rev;
        expect(rev).toBe(2);
        expect(raw.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, "b.png")).toEqual({ unlinked_at: 10 });
        expect(raw.query("SELECT unlinked_at FROM image_items WHERE id = ?").get(a.id)).toEqual({ unlinked_at: null });
        raw.query("UPDATE links SET item = ? WHERE doc = ? AND path = 'a.png'").run(b.id, note.id);
        raw.query("UPDATE image_items SET unlinked_at = CASE id WHEN ? THEN 20 ELSE NULL END WHERE doc = ?").run(a.id, note.id);
        store.restore({ id: note.id, rev: 1, author: "user", now: 30 });
        expect(store.linkedImage(note.id, "a.png")?.id).toBe(b.id);
        expect(store.linkedImage(note.id, "b.png")?.id).toBe(a.id);
        expect(raw.query("SELECT unlinked_at FROM image_items WHERE id = ?").get(a.id)).toEqual({ unlinked_at: null });
        expect(raw.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, "b.png")).toEqual({ unlinked_at: null });
        store.save({ id: note.id, baseRev: 3, text: "![one](a.png)", author: "user", now: 40 });
        expect(store.purgeDeletedImages(40 + IMAGE_RETENTION_MS - 1).items).toEqual([]);
        expect(store.purgeDeletedImages(40 + IMAGE_RETENTION_MS).items).toEqual([a.id]);
        store.restore({ id: note.id, rev: 1, author: "user", now: 50 + IMAGE_RETENTION_MS });
        expect(store.linkedImage(note.id, "a.png")?.id).toBe(b.id);
        expect(store.linkedImage(note.id, "b.png")).toBeUndefined();
    } finally { raw.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("restoring a linked paragraph reactivates its retained image", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-paragraph-image-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const image = item(1);
        const text = "![Chart](map.png) ^chart\n\nSail north\n";
        const note = store.create({ title: "Crow", text, author: "person", now: 1 });
        seedLegacyImages(root, note.id, [{ ...image, paths: ["map.png"] }]);
        const reference = store.create({ title: "Route", text: "[[Crow#^chart]]", author: "person", now: 2 });
        expect(store.headState(note.id).image_version).toBe(1);
        store.save({ id: note.id, baseRev: 1, text: "Sail north\n", author: "person", now: 3 });
        expect(store.linkedImage(note.id, "map.png")).toBeUndefined();
        expect(store.headState(note.id).image_version).toBe(2);
        expect(store.resolveLink("Crow", "chart")).toMatchObject({ status: "deleted", rev: 2 });

        const restored = store.restoreBlock({ id: note.id, blockId: "chart", author: "person", now: 4 });
        expect(restored.rev).toBe(3);
        expect(store.linkedImage(note.id, "map.png")?.id).toBe(image.id);
        expect(store.headState(note.id).image_version).toBe(3);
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
        const note = store.create({ title: "Crow", text: "", author: "user", now: 1 });
        seedLegacyImages(root, note.id, [{ ...image, paths: links.map(link => link.path) }]);
        store.save({ id: note.id, baseRev: 1, text: "![one](image-0.png)", author: "user", now: 10 });
        expect(store.purgeDeletedImages(10 + IMAGE_RETENTION_MS - 1).more).toBe(false);
        const first = store.purgeDeletedImages(10 + IMAGE_RETENTION_MS);
        expect(first.items).toEqual([]);
        expect(first.more).toBe(true);
        expect(raw.query<{ count: number }, [string]>("SELECT count(*) AS count FROM links WHERE doc = ?").get(note.id)?.count).toBe(2);
        expect(store.purgeDeletedImages(10 + IMAGE_RETENTION_MS).more).toBe(false);
        expect(store.hasImageItem(image.id)).toBe(true);
        expect(store.linkedImage(note.id, links[0]!.path)?.id).toBe(image.id);
    } finally { raw.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("purge pages retained items and soft-deleted notes", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-purge-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const items = Array.from({ length: PURGE_BATCH_SIZE + 1 }, (_, i) => item(i));
        const note = store.create({ title: "Crow", text: "", author: "user", now: 1 });
        seedLegacyImages(root, note.id, items.map(image => ({ ...image, unlinkedAt: 1 })));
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
