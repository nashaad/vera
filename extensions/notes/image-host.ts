import { NotesRefusal } from "./store/refusal.ts";
import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { imageFile } from "./image-files.ts";
import { safeItemId } from "./image-validation.ts";
import { NotesStore } from "./store.ts";
import { ExportSnapshots } from "./export-snapshots.ts";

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

export class ImageHost {
    private readonly exports = new ExportSnapshots();

    constructor(private readonly store: NotesStore, private readonly profile: string) {}

    dispose(): void { this.exports.dispose(); }

    lookup(value: unknown): unknown {
        const input = object(value);
        const item = this.store.linkedImage(string(input.doc), string(input.path));
        if (item === undefined) throw new NotesRefusal("image not found", 404);
        return { id: item.id, mime: item.mime, size: item.size };
    }

    meta(value: unknown): unknown {
        const input = object(value);
        const doc = string(input.doc);
        return this.store.transaction(() => {
            const note = this.store.read(doc);
            if (note === undefined) throw new NotesRefusal("note not found", 404);
            return { title: note.title, rev: note.headRev, ...this.exports.start(doc, note.headRev, note.text) };
        });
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

    purgeBatch(): { count: number; more: boolean } {
        const result = this.store.purgeDeletedImages();
        for (const id of result.items) {
            try { unlinkSync(imageFile(this.profile, id)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("Notes image cleanup failed:", error); }
        }
        return { count: result.count, more: result.more };
    }
}
