import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const LEGACY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aYkAAAAASUVORK5CYII=", "base64");

export interface LegacyImage {
    id: string;
    bytes: Uint8Array;
    mime: string;
    paths: string[];
    unlinkedAt?: number;
}

export function seedLegacyImages(root: string, doc: string, images: LegacyImage[], sourcePath?: string): void {
    const db = new Database(join(root, "notes.db"));
    try {
        db.exec("PRAGMA foreign_keys = ON");
        mkdirSync(join(root, "images"), { recursive: true });
        db.transaction(() => {
            for (const image of images) {
                const hash = createHash("sha256").update(image.bytes).digest("hex");
                db.query("INSERT INTO image_items (id, doc, hash, mime, size, unlinked_at) VALUES (?, ?, ?, ?, ?, ?)")
                    .run(image.id, doc, hash, image.mime, image.bytes.length, image.unlinkedAt ?? null);
                for (const path of image.paths) {
                    db.query("INSERT INTO links (doc, path, item, unlinked_at) VALUES (?, ?, ?, ?)")
                        .run(doc, path, image.id, image.unlinkedAt ?? null);
                }
                writeFileSync(join(root, "images", image.id), image.bytes);
            }
            db.query("UPDATE documents SET source_path = ?, image_version = ? WHERE id = ?")
                .run(sourcePath ?? null, images.some(image => image.paths.length > 0 && image.unlinkedAt === undefined) ? 1 : 0, doc);
        })();
    } finally {
        db.close();
    }
}
