import type { Database } from "bun:sqlite";
import { NotesRefusal } from "./store/refusal.ts";
import { MAX_NOTE_IMAGE_BYTES, MAX_NOTE_LINKED_PATHS } from "./limits.ts";

export interface AttachedItem { readonly id: string; readonly hash: string; readonly mime: string; readonly size: number }

// Adds a link for an uploaded image and returns the relative path to insert. The link is active at once,
// so the editor can show it before the next save; a save that leaves it out unlinks it.
export function attachImage(database: Database, input: { doc: string; item: AttachedItem; reused: boolean; now: number; ext: string }): string {
    const { doc, item, now } = input;
    const usage = database.query<{ count: number; bytes: number }, [string]>(
        `SELECT count(*) AS count, coalesce(sum(i.size), 0) AS bytes FROM links l
         JOIN image_items i ON i.doc = l.doc AND i.id = l.item WHERE l.doc = ? AND l.unlinked_at IS NULL`,
    ).get(doc) ?? { count: 0, bytes: 0 };
    if (usage.count + 1 > MAX_NOTE_LINKED_PATHS) throw new NotesRefusal("note exceeds the 1,000 image link limit", 413);
    if (usage.bytes + item.size > MAX_NOTE_IMAGE_BYTES) throw new NotesRefusal("note images exceed the 120 MiB limit", 413);
    if (input.reused) {
        database.query("UPDATE image_items SET unlinked_at = NULL WHERE doc = ? AND id = ?").run(doc, item.id);
    } else {
        database.query("INSERT INTO image_items (id, doc, hash, mime, size, unlinked_at) VALUES (?, ?, ?, ?, ?, NULL)")
            .run(item.id, doc, item.hash, item.mime, item.size);
    }
    const path = freePath(database, doc, pasteStem(now), input.ext);
    database.query("INSERT INTO links (doc, path, item, unlinked_at) VALUES (?, ?, ?, NULL)").run(doc, path, item.id);
    database.query("UPDATE documents SET image_version = image_version + 1 WHERE id = ? AND image_version < ?").run(doc, Number.MAX_SAFE_INTEGER);
    return path;
}

export function imageItemForHash(database: Database, doc: string, hash: string): AttachedItem | undefined {
    return database.query<AttachedItem, [string, string]>(
        "SELECT id, hash, mime, size FROM image_items WHERE doc = ? AND hash = ?",
    ).get(doc, hash) ?? undefined;
}

function pasteStem(now: number): string {
    const date = new Date(now);
    const pad = (value: number): string => String(value).padStart(2, "0");
    return `pasted-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function freePath(database: Database, doc: string, stem: string, ext: string): string {
    const taken = database.query<{ found: number }, [string, string]>("SELECT 1 AS found FROM links WHERE doc = ? AND path = ?");
    let path = `${stem}${ext}`;
    for (let n = 2; taken.get(doc, path) !== null; n++) path = `${stem}-${n}${ext}`;
    return path;
}
