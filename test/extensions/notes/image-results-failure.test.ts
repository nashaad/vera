import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { ImageResults } from "../../../extensions/notes/image-results.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("@core a partial result write failure rolls back the note and removes files", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-result-write-"));
    const store = NotesStore.open(join(root, "notes.db"));
    let attempted = false;
    const results = new ImageResults(root, (fd, json) => {
        attempted = true;
        writeFileSync(fd, json.slice(0, 4096));
        throw new Error("result write failed");
    });
    const pack = results.pack.bind(results);
    results.pack = (value) => pack({ value, padding: "z".repeat(1_000_000) });
    const host = new ImageHost(store, root, results);
    try {
        const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
        const note = store.create({ title: "Crow", text: "x", author: "user" });
        const current = "z".repeat(1_000_000);
        store.save({ id: note.id, baseRev: 1, text: current, author: "user" });
        const manifest = {
            name: "crow.md", sourcePath: "crow.md", textSize: 1,
            doc: note.id, baseRev: 2,
            images: [{ path: "a.png", name: "a.png", size: bytes.length }],
        };
        const { uploadId } = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId, path: "a.png", data: bytes.toString("base64") });
        await expect(host.upload({ uploadId, text: "x" }, "person")).rejects.toThrow("result write failed");
        expect(attempted).toBe(true);
        expect(store.read(note.id)?.text).toBe(current);
        expect(store.read(note.id)?.headRev).toBe(2);
        expect(readdirSync(join(root, "images"))).toEqual([]);
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
        const directory = readdirSync(join(root, "image-results"))[0]!;
        expect(readdirSync(join(root, "image-results", directory))).toEqual([]);
    } finally {
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
