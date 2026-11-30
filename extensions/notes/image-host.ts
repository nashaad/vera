import { constants, lstatSync, mkdirSync, openSync, closeSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { imageFile, newImageId } from "./image-files.ts";
import { safeItemId } from "./image-validation.ts";
import { UploadStaging, stagedBytes } from "./upload-staging.ts";
import { resolveImagePath } from "./image-path.ts";
import { NotesStore } from "./store.ts";
import { ImageResults } from "./image-results.ts";
import type { ImageItem } from "./store.ts";

function object(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid request");
    return value as Record<string, unknown>;
}
function string(value: unknown): string {
    if (typeof value !== "string") throw new Error("invalid string");
    return value;
}
function revision(value: unknown): number {
    if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error("invalid revision");
    return value as number;
}

export class ImageHost {
    private readonly results: ImageResults;
    private readonly staging: UploadStaging;
    private readonly queues = new Map<string, { tail: Promise<void>; size: number }>();

    constructor(private readonly store: NotesStore, private readonly profile: string, results?: ImageResults) {
        this.results = results ?? new ImageResults(profile);
        this.staging = new UploadStaging(profile);
        try { this.staging.cleanStale(); } catch (error) { console.error("Notes staging cleanup failed:", error); }
    }

    start(value: unknown): unknown { return { uploadId: this.staging.start(object(value).manifest) }; }
    async image(value: unknown): Promise<unknown> {
        const input = object(value);
        await this.staging.image(string(input.uploadId), input.path, input.data);
        return { ok: true };
    }
    abort(value: unknown): unknown { this.staging.abort(string(object(value).uploadId)); return { ok: true }; }
    async upload(value: unknown): Promise<unknown> {
        const input = object(value);
        return await this.staging.finish(string(input.uploadId), async (upload) => {
            const text = string(input.text);
            if (Buffer.byteLength(text) !== upload.manifest.textSize) throw new Error("invalid text size");
            return await this.enqueue(upload, text);
        });
    }
    private async enqueue(upload: Parameters<Parameters<UploadStaging["finish"]>[1]>[0], text: string): Promise<unknown> {
        const manifest = upload.manifest;
        if (manifest.doc === undefined) return await this.uploadLocked(upload, text);
        let queue = this.queues.get(manifest.doc);
        if (queue === undefined) {
            if (this.queues.size >= 128) throw new Error("too many image uploads");
            queue = { tail: Promise.resolve(), size: 0 };
            this.queues.set(manifest.doc, queue);
        }
        if (queue.size >= 8) throw new Error("too many image uploads for note");
        queue.size++;
        const previous = queue.tail;
        let release!: () => void;
        queue.tail = new Promise<void>((resolve) => { release = resolve; });
        await previous;
        try { upload.checkCancelled(); return await this.uploadLocked(upload, text); }
        finally {
            release();
            queue.size--;
            if (queue.size === 0) this.queues.delete(manifest.doc);
        }
    }

    result(value: unknown): unknown { return this.results.read(value); }
    cleanupResults(): void { this.results.cleanup(); }
    dispose(): void { this.staging.dispose(); this.results.dispose(); }

    private async uploadLocked(upload: Parameters<Parameters<UploadStaging["finish"]>[1]>[0], text: string): Promise<unknown> {
        const manifest = upload.manifest;
        const moved: string[] = [];
        const links: { path: string; item: string }[] = [];
        const items: ImageItem[] = [];
        const hashes = new Map<string, ImageItem>();
        const normalizedHashes = new Map<string, string>();
        try {
            upload.checkCancelled();
            for (const image of manifest.images) {
                const file = upload.files.get(image.path);
                if (file === undefined) throw new Error("missing staged image");
                const bytes = stagedBytes(file);
                const mime = file.mime;
                const hash = file.hash;
                const normalized = resolveImagePath(manifest.sourcePath, image.path);
                const previousHash = normalizedHashes.get(normalized);
                if (previousHash !== undefined && previousHash !== hash) throw new Error("conflicting image paths");
                normalizedHashes.set(normalized, hash);
                let item = hashes.get(hash) ?? (manifest.doc === undefined ? undefined : this.store.imageItemByHash(manifest.doc, hash));
                if (item === undefined) {
                    mkdirSync(join(this.profile, "images"), { recursive: true, mode: 0o700 });
                    const id = newImageId();
                    const dest = imageFile(this.profile, id);
                    const fd = openSync(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
                    moved.push(dest);
                    try { writeFileSync(fd, bytes); } finally { closeSync(fd); }
                    item = { id, hash, mime, size: bytes.length };
                    items.push(item);
                }
                hashes.set(hash, item);
                links.push({ path: image.path, item: item.id });
            }
            upload.commit();
            return this.store.transaction(() => {
                if (manifest.doc === undefined) {
                    const note = this.store.createWithImages({ title: manifest.name.replace(/\.md$/i, ""), text, author: "user" }, links, manifest.sourcePath, items);
                    return this.results.pack({ note: { id: note.id } });
                }
                const result = this.store.saveWithImages({ id: manifest.doc, baseRev: manifest.baseRev!, text, author: "user" }, links, manifest.sourcePath, items);
                return this.results.pack({ note: { id: manifest.doc }, result });
            });
        } catch (error) {
            for (const file of moved) { try { unlinkSync(file); } catch {} }
            throw error;
        }
    }

    lookup(value: unknown): unknown {
        const input = object(value);
        const item = this.store.linkedImage(string(input.doc), string(input.path));
        if (item === undefined) throw new Error("image not found");
        return { id: item.id, mime: item.mime, size: item.size };
    }

    meta(value: unknown): unknown {
        const doc = string(object(value).doc);
        const note = this.store.read(doc);
        if (note === undefined) throw new Error("note not found");
        const name = this.store.sourcePath(doc) ?? `${note.title.replace(/[\\/\x00-\x1f\x7f]/g, "_") || "note"}.md`;
        return { name, title: note.title, rev: note.headRev, textSize: note.bytes };
    }

    links(value: unknown): unknown {
        const input = object(value);
        const doc = string(input.doc);
        const rev = revision(input.rev);
        const after = input.after === undefined ? "" : string(input.after);
        const items = this.store.exportLinks(doc, rev, after);
        return { items: items.slice(0, 100), ...(items.length > 100 ? { next: items[99]!.path } : {}) };
    }

    chunk(value: unknown): unknown {
        const input = object(value);
        const doc = string(input.doc);
        const rev = revision(input.rev);
        if (!Number.isSafeInteger(input.offset) || (input.offset as number) < 0) throw new Error("invalid offset");
        const note = this.store.read(doc);
        if (note === undefined) throw new Error("note not found");
        if (note.headRev !== rev) throw new Error("note revision changed");
        const bytes = Buffer.from(note.text, "utf8");
        const offset = input.offset as number;
        if (offset > bytes.length || (offset < bytes.length && (bytes[offset]! & 0xc0) === 0x80)) throw new Error("invalid offset");
        let end = Math.min(offset + 65536, bytes.length);
        while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
        return { data: bytes.subarray(offset, end).toString("base64"), next: end === bytes.length ? null : end };
    }

    cleanupOrphans(): void {
        const dir = join(this.profile, "images");
        let entries: string[];
        try { entries = readdirSync(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
        for (const id of entries) {
            if (!safeItemId(id)) continue;
            const path = imageFile(this.profile, id);
            try {
                const stat = lstatSync(path);
                if (stat.isFile() && !stat.isSymbolicLink() && stat.mtimeMs < Date.now() - 86400000 && !this.store.hasImageItem(id)) unlinkSync(path);
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        }
    }

    purge(): number { return this.purgeBatch().count; }

    purgeBatch(): { count: number; more: boolean } {
        const result = this.store.purgeDeletedImages();
        for (const id of result.items) {
            try { unlinkSync(imageFile(this.profile, id)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("Notes image cleanup failed:", error); }
        }
        return { count: result.count, more: result.more };
    }
}
