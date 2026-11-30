import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("normalized aliases require identical bytes", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-alias-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const red = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
        const host = new ImageHost(store, root);
        const manifest = { name: "crow.md", sourcePath: "crow.md", textSize: 0, images: [{ path: "a.png", name: "a.png", size: red.length }, { path: "./a.png", name: "a.png", size: red.length }] };
        const run = async (other: Buffer) => {
            const { uploadId } = host.start({ manifest }) as { uploadId: string };
            await host.image({ uploadId, path: "a.png", data: red.toString("base64") });
            await host.image({ uploadId, path: "./a.png", data: other.toString("base64") });
            return await host.upload({ uploadId, text: "" }, "person") as { note: { id: string } };
        };
        const result = await run(red);
        expect(host.lookup({ doc: result.note.id, path: "a.png" })).toEqual(host.lookup({ doc: result.note.id, path: "./a.png" }));
        const changed = Buffer.from(red);
        changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
        await expect(run(changed)).rejects.toThrow();
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("export links are paged in path order", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-pages-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const item = { id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV", hash: "a".repeat(64), mime: "image/png", size: 1 };
        const links = Array.from({ length: 205 }, (_, n) => ({ path: `image-${String(n).padStart(3, "0")}.png`, item: item.id }));
        const note = store.createWithImages({ title: "Crow", text: "", author: "user" }, links, undefined, [item]);
        const host = new ImageHost(store, root);
        const { token } = host.meta({ doc: note.id }) as { token: string };
        const first = host.links({ doc: note.id, rev: 1, token }) as { items: unknown[]; next: string };
        const replacement = { id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAW", hash: "b".repeat(64), mime: "image/png", size: 1 };
        const updated = links.map((link, index) => index >= 100 ? { ...link, item: replacement.id } : link);
        expect(store.saveWithImages({ id: note.id, baseRev: 1, text: "", author: "user" }, updated, undefined, [replacement]).rev).toBe(1);
        const second = host.links({ doc: note.id, rev: 1, token, after: first.next }) as { items: { id: string }[]; next: string };
        const third = host.links({ doc: note.id, rev: 1, token, after: second.next }) as { items: unknown[]; next?: string };
        expect([first.items.length, second.items.length, third.items.length]).toEqual([100, 100, 5]);
        expect(second.items.every((entry) => entry.id === item.id)).toBe(true);
        const newer = host.meta({ doc: note.id }) as { token: string };
        const current = host.links({ doc: note.id, rev: 1, token: newer.token, after: first.next }) as { items: { id: string }[] };
        expect(current.items.every((entry) => entry.id === replacement.id)).toBe(true);
        expect(third.next).toBeUndefined();
        expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(1000000);
        expect(() => host.links({ doc: note.id, rev: 1, token: "wrong" })).toThrow("invalid note export");
        host.dispose();
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
