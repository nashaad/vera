import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageFile } from "../../../extensions/notes/image-files.ts";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { MAX_GIF_BYTES, MAX_IMAGE_BYTES, MAX_NOTE_LINKED_PATHS } from "../../../extensions/notes/limits.ts";
import { DELETED_RETENTION_MS, NotesStore } from "../../../extensions/notes/store.ts";
import { LEGACY_PNG } from "./legacy-images.ts";

const GIF = Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(64, 1)]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([4, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(32, 2)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 3)]);

function withHost(run: (store: NotesStore, host: ImageHost, root: string) => void): void {
    const root = mkdtempSync(join(tmpdir(), "notes-image-upload-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    try {
        run(store, host, root);
    } finally {
        host.dispose();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
}

function upload(host: ImageHost, doc: string, bytes: Buffer): { path: string; mime: string; size: number } {
    return host.upload({ doc, data: bytes.toString("base64") }) as { path: string; mime: string; size: number };
}

function refusal(action: () => unknown): { message: string; status: number } {
    try {
        action();
    } catch (error) {
        return { message: (error as Error).message, status: (error as { status: number }).status };
    }
    throw new Error("expected a refusal");
}

test("@core image upload stores the bytes, links them and reuses identical bytes", () => {
    withHost((store, host, root) => {
        const note = store.create({ title: "Pier", text: "", author: "user", now: 1 });
        const first = upload(host, note.id, LEGACY_PNG);
        expect(first.mime).toBe("image/png");
        expect(first.path).toMatch(/^pasted-\d{8}-\d{6}\.png$/);
        const item = store.linkedImage(note.id, first.path);
        expect(item?.size).toBe(LEGACY_PNG.length);
        expect(existsSync(imageFile(root, item!.id))).toBe(true);
        expect(readdirSync(join(root, "images"))).toEqual([item!.id]);
        const second = upload(host, note.id, LEGACY_PNG);
        expect(second.path).not.toBe(first.path);
        expect(second.path.endsWith("-2.png")).toBe(true);
        expect(store.linkedImage(note.id, second.path)?.id).toBe(item!.id);
        expect(readdirSync(join(root, "images"))).toEqual([item!.id]);
        expect(statSync(imageFile(root, item!.id)).size).toBe(LEGACY_PNG.length);
    });
});

test("@core image upload accepts PNG, JPEG, GIF and WebP by content", () => {
    withHost((store, host) => {
        const note = store.create({ title: "Gallery", text: "", author: "user", now: 1 });
        expect(upload(host, note.id, JPEG).mime).toBe("image/jpeg");
        expect(upload(host, note.id, GIF).mime).toBe("image/gif");
        expect(upload(host, note.id, WEBP).mime).toBe("image/webp");
    });
});

test("@core image upload refuses SVG, other types, empty bytes and oversize images", () => {
    withHost((store, host, root) => {
        const note = store.create({ title: "Refused", text: "", author: "user", now: 1 });
        const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>');
        expect(refusal(() => upload(host, note.id, svg))).toEqual({ message: "SVG images cannot be uploaded", status: 415 });
        expect(refusal(() => upload(host, note.id, Buffer.from("plain text, not an image")))).toEqual({ message: "unsupported image type", status: 415 });
        expect(refusal(() => upload(host, note.id, Buffer.alloc(0)))).toEqual({ message: "image is empty", status: 400 });
        const large = Buffer.concat([LEGACY_PNG, Buffer.alloc(MAX_IMAGE_BYTES)]);
        expect(refusal(() => upload(host, note.id, large))).toEqual({ message: "image exceeds the 1 MiB stored limit", status: 413 });
        const bigGif = Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(MAX_GIF_BYTES)]);
        expect(refusal(() => upload(host, note.id, bigGif))).toEqual({ message: "GIF images must be 500 KB or smaller", status: 413 });
        expect(existsSync(join(root, "images"))).toBe(false);
    });
});

test("@core image upload enforces the per-note link limit", () => {
    withHost((store, host) => {
        const note = store.create({ title: "Full", text: "", author: "user", now: 1 });
        const first = upload(host, note.id, LEGACY_PNG);
        const item = store.linkedImage(note.id, first.path)!;
        for (let i = 1; i < MAX_NOTE_LINKED_PATHS; i++) store.attachImage({ id: note.id, item, reused: true, ext: ".png" });
        expect(refusal(() => upload(host, note.id, LEGACY_PNG))).toEqual({ message: "note exceeds the 1,000 image link limit", status: 413 });
    });
});

test("@core image upload removes stored files when the note is purged", () => {
    withHost((store, host, root) => {
        const note = store.create({ title: "Doomed", text: "", author: "user", now: 1 });
        const uploaded = upload(host, note.id, LEGACY_PNG);
        const id = store.linkedImage(note.id, uploaded.path)!.id;
        const file = imageFile(root, id);
        expect(store.delete(note.id, 1)).toBe(true);
        expect(existsSync(file)).toBe(true);
        expect(host.purgeBatch().count).toBe(1);
        expect(existsSync(file)).toBe(false);
        expect(store.hasImageItem(id)).toBe(false);
        expect(DELETED_RETENTION_MS).toBeGreaterThan(0);
    });
});

test("@core moving a note between folders leaves its image links and file unchanged", () => {
    withHost((store, host, root) => {
        const note = store.create({ title: "Mover", text: "", author: "user", now: 1 });
        const uploaded = upload(host, note.id, LEGACY_PNG);
        const id = store.linkedImage(note.id, uploaded.path)!.id;
        const folder = (store.library({ action: "createFolder", folder: null, title: "Archive" }) as { id: string }).id;
        store.library({ action: "moveNote", id: note.id, folder });
        expect(store.linkedImage(note.id, uploaded.path)?.id).toBe(id);
        expect(existsSync(imageFile(root, id))).toBe(true);
        expect(readdirSync(join(root, "images"))).toEqual([id]);
    });
});
