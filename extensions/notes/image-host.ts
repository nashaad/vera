import { NotesRefusal } from "./store/refusal.ts";
import { constants, lstatSync, mkdirSync, openSync, closeSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { imageFile, newImageId } from "./image-files.ts";
import { noteChanges } from "./changes.ts";
import { safeItemId } from "./image-validation.ts";
import { UploadStaging, stagedBytes } from "./upload-staging.ts";
import { parseUploadManifest, type UploadManifest } from "./upload-manifest.ts";
import { resolveImagePath } from "./image-path.ts";
import { NotesStore } from "./store.ts";
import { ImageResults } from "./image-results.ts";
import { ExportSnapshots, type ExportLink } from "./export-snapshots.ts";
import { MAX_IMAGE_PATH_BYTES, MAX_NOTE_LINKED_PATHS } from "./limits.ts";
import type { ImageItem } from "./store.ts";

function object(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new NotesRefusal("invalid request", 400);
    return value as Record<string, unknown>;
}
function string(value: unknown): string {
    if (typeof value !== "string") throw new NotesRefusal("invalid string", 400);
    return value;
}
function revision(value: unknown): number {
    if (!Number.isSafeInteger(value) || (value as number) < 1) throw new NotesRefusal("invalid revision", 400);
    return value as number;
}

function fallbackName(title: string): string {
    const safe = title.toWellFormed().replace(/[\\/\x00-\x1f\x7f]/g, "_");
    let name = "";
    let bytes = 0;
    for (const character of safe) {
        const size = Buffer.byteLength(character);
        if (bytes + size > MAX_IMAGE_PATH_BYTES - 3) break;
        name += character;
        bytes += size;
    }
    return `${name || "note"}.md`;
}

export class ImageHost {
    private readonly results: ImageResults;
    private readonly staging: UploadStaging;
    private readonly exports = new ExportSnapshots();
    private readonly queues = new Map<string, { tail: Promise<void>; size: number }>();

    constructor(private readonly store: NotesStore, private readonly profile: string, results?: ImageResults) {
        this.results = results ?? new ImageResults(profile);
        this.staging = new UploadStaging(profile);
    }

    cleanupStaging(): void { this.staging.cleanStale(); }

    start(value: unknown): unknown {
        const manifest = parseUploadManifest(object(value).manifest);
        this.checkUploadHead(manifest);
        return { uploadId: this.staging.start(manifest) };
    }

    private checkUploadHead(manifest: UploadManifest): void {
        if (manifest.doc !== undefined) this.store.checkUpload(manifest.doc, manifest.baseRev!);
    }
    async image(value: unknown): Promise<unknown> {
        const input = object(value);
        await this.staging.image(string(input.uploadId), input.path, input.data);
        return { ok: true };
    }
    abort(value: unknown): unknown { this.staging.abort(string(object(value).uploadId)); return { ok: true }; }
    async upload(value: unknown, author: string): Promise<unknown> {
        const input = object(value);
        return await this.staging.finish(string(input.uploadId), async (upload) => {
            const text = string(input.text);
            if (Buffer.byteLength(text) !== upload.manifest.textSize) throw new NotesRefusal("invalid text size", 400);
            return await this.enqueue(upload, text, author);
        });
    }
    private async enqueue(upload: Parameters<Parameters<UploadStaging["finish"]>[1]>[0], text: string, author: string): Promise<unknown> {
        const manifest = upload.manifest;
        if (manifest.doc === undefined) return await this.uploadLocked(upload, text, author);
        let queue = this.queues.get(manifest.doc);
        if (queue === undefined) {
            if (this.queues.size >= 128) throw new NotesRefusal("too many image uploads", 413);
            queue = { tail: Promise.resolve(), size: 0 };
            this.queues.set(manifest.doc, queue);
        }
        if (queue.size >= 8) throw new NotesRefusal("too many image uploads for note", 413);
        queue.size++;
        const previous = queue.tail;
        let release!: () => void;
        queue.tail = new Promise<void>((resolve) => { release = resolve; });
        await previous;
        try { upload.checkCancelled(); return await this.uploadLocked(upload, text, author); }
        finally {
            release();
            queue.size--;
            if (queue.size === 0) this.queues.delete(manifest.doc);
        }
    }

    result(value: unknown): unknown { return this.results.read(value); }
    cleanupResults(): void { this.results.cleanup(); }
    dispose(): void { this.exports.dispose(); this.staging.dispose(); this.results.dispose(); }

    private async uploadLocked(upload: Parameters<Parameters<UploadStaging["finish"]>[1]>[0], text: string, author: string): Promise<unknown> {
        const manifest = upload.manifest;
        const moved: string[] = [];
        const links: { path: string; item: string }[] = [];
        const items: ImageItem[] = [];
        const hashes = new Map<string, ImageItem>();
        const normalizedHashes = new Map<string, string>();
        try {
            return this.store.transaction(() => {
                upload.checkCancelled();
                this.checkUploadHead(manifest);
                const imported = this.store.prepareBlockImport(manifest.doc, text);
                for (const image of manifest.images) {
                    const file = upload.files.get(image.path);
                    if (file === undefined) throw new Error("missing staged image");
                    const bytes = stagedBytes(file);
                    const mime = file.mime;
                    const hash = file.hash;
                    const normalized = resolveImagePath(manifest.sourcePath, image.path);
                    const previousHash = normalizedHashes.get(normalized);
                    if (previousHash !== undefined && previousHash !== hash) throw new NotesRefusal("conflicting image paths", 400);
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
                if (manifest.doc === undefined) {
                    const note = this.store.createWithImages({ title: manifest.name.replace(/\.md$/i, ""), text: imported.text, author }, links, manifest.sourcePath, items, imported.metadata);
                    return this.results.pack({ note: { id: note.id }, ...(imported.warnings.length ? { warnings: imported.warnings } : {}) });
                }
                const result = this.store.saveWithImages({ id: manifest.doc, baseRev: manifest.baseRev!, text: imported.text, author }, links, manifest.sourcePath, items, imported.metadata);
                const savedText = this.store.read(manifest.doc)!.text;
                const patch = text === savedText ? null : noteChanges(text, savedText);
                return this.results.pack({ note: { id: manifest.doc }, result: { ...result, patch }, ...(imported.warnings.length ? { warnings: imported.warnings } : {}) });
            });
        } catch (error) {
            for (const file of moved) { try { unlinkSync(file); } catch {} }
            throw error;
        }
    }

    lookup(value: unknown): unknown {
        const input = object(value);
        const item = this.store.linkedImage(string(input.doc), string(input.path));
        if (item === undefined) throw new NotesRefusal("image not found", 404);
        return { id: item.id, mime: item.mime, size: item.size };
    }

    meta(value: unknown): unknown {
        const input = object(value);
        const doc = string(input.doc);
        if (input.frontmatter !== undefined && typeof input.frontmatter !== "boolean") throw new NotesRefusal("invalid export mode", 400);
        if (input.check_only !== undefined && typeof input.check_only !== "boolean") throw new NotesRefusal("invalid export mode", 400);
        return this.store.transaction(() => {
            const note = this.store.read(doc);
            if (note === undefined) throw new NotesRefusal("note not found", 404);
            if (input.check_only === true) {
                this.store.checkExport(doc);
                return { ready: true };
            }
            const name = this.store.sourcePath(doc) ?? fallbackName(note.title);
            const links: ExportLink[] = [];
            let after = "";
            while (true) {
                const page = this.store.exportLinks(doc, note.headRev, after);
                const items = page.slice(0, 100);
                if (links.length + items.length > MAX_NOTE_LINKED_PATHS || items.some((item) => Buffer.byteLength(item.path) > MAX_IMAGE_PATH_BYTES)) {
                    throw new NotesRefusal("invalid note export links", 413);
                }
                links.push(...items);
                if (page.length <= 100) break;
                after = items[items.length - 1]!.path;
            }
            const text = input.frontmatter === true ? this.store.exportText(doc) : note.text;
            return { name, title: note.title, rev: note.headRev, ...this.exports.start(doc, note.headRev, text, links) };
        });
    }

    links(value: unknown): unknown {
        const input = object(value);
        const doc = string(input.doc);
        const rev = revision(input.rev);
        const after = input.after === undefined ? "" : string(input.after);
        const token = string(input.token);
        if (this.store.head(doc) !== rev) {
            this.exports.close(token);
            throw new NotesRefusal("note revision changed", 409);
        }
        return this.exports.links(token, doc, rev, after);
    }

    chunk(value: unknown): unknown {
        const input = object(value);
        const doc = string(input.doc);
        const rev = revision(input.rev);
        if (!Number.isSafeInteger(input.offset) || (input.offset as number) < 0) throw new NotesRefusal("invalid offset", 400);
        const token = string(input.token);
        if (this.store.head(doc) !== rev) {
            this.exports.close(token);
            throw new NotesRefusal("note revision changed", 409);
        }
        return this.exports.chunk(token, doc, rev, input.offset as number);
    }

    closeExport(value: unknown): unknown {
        this.exports.close(string(object(value).token));
        return { ok: true };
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
