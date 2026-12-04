import type { Database, Statement } from "bun:sqlite";
import { NotesRefusal } from "./store/refusal.ts";
import { MAX_NOTE_IMAGE_BYTES, MAX_NOTE_LINKED_PATHS } from "./limits.ts";
import { resolveImagePath } from "./image-path.ts";
import { imageReferences } from "./image-references.ts";
import { PortableFilePaths } from "./portable-paths.ts";

export interface ImageLink { readonly path: string; readonly item: string }

interface ImageStatements {
    validate?: Statement<ImageLink & { size: number }, [string]>;
    source?: Statement<{ source: string | null }, [string]>;
    active?: Statement<ImageLink, [string, number]>;
    bumpVersion?: Statement<null, [string, number]>;
    unlinkItems?: Statement<null, [number, string]>;
    relinkItems?: Statement<null, [string]>;
    unlinkPaths?: Statement<null, [number, string]>;
    upsertPath?: Statement<null, [string, string, string]>;
    relinkPath?: Statement<null, [string, string]>;
}

const statementsByDatabase = new WeakMap<Database, ImageStatements>();

function imageStatements(database: Database): ImageStatements {
    let statements = statementsByDatabase.get(database);
    if (statements === undefined) {
        statements = {};
        statementsByDatabase.set(database, statements);
    }
    return statements;
}

export function closeImageStatements(database: Database): void {
    const statements = statementsByDatabase.get(database);
    if (statements === undefined) return;
    statementsByDatabase.delete(database);
    for (const statement of Object.values(statements)) statement.finalize();
}

function validateLinks(database: Database, doc: string): void {
    const statements = imageStatements(database);
    const links = (statements.validate ??= database.prepare<ImageLink & { size: number }, [string]>(
        `SELECT l.path, l.item, i.size FROM links l JOIN image_items i ON i.doc = l.doc AND i.id = l.item
         WHERE l.doc = ? AND l.unlinked_at IS NULL`,
    )).iterate(doc);
    const source = (statements.source ??= database.prepare<{ source: string | null }, [string]>("SELECT source_path AS source FROM documents WHERE id = ?")).get(doc)?.source ?? "note.md";
    const paths = new Map<string, string>();
    const portablePaths = new PortableFilePaths();
    let bytes = 0;
    let count = 0;
    for (const link of links) {
        if (++count > MAX_NOTE_LINKED_PATHS) throw new NotesRefusal("note exceeds the 1,000 image link limit", 413);
        const path = resolveImagePath(source, link.path);
        const prior = paths.get(path);
        if (prior !== undefined) {
            if (prior !== link.item) throw new NotesRefusal("conflicting image paths", 409);
        } else {
            if (!portablePaths.add(path)) throw new NotesRefusal("duplicate upload path", 400);
            paths.set(path, link.item);
        }
        bytes += link.size;
        if (bytes > MAX_NOTE_IMAGE_BYTES) throw new NotesRefusal("note images exceed the 120 MiB limit", 413);
    }
}

function activeLinks(database: Database, doc: string): Map<string, string> {
    const statements = imageStatements(database);
    const rows = (statements.active ??= database.prepare<ImageLink, [string, number]>(
        "SELECT path, item FROM links WHERE doc = ? AND unlinked_at IS NULL LIMIT ?",
    )).all(doc, MAX_NOTE_LINKED_PATHS + 1);
    return new Map(rows.map(row => [row.path, row.item]));
}

function bumpIfChanged(database: Database, doc: string, previous: Map<string, string>): void {
    const current = activeLinks(database, doc);
    if (current.size === previous.size && [...current].every(([path, item]) => previous.get(path) === item)) return;
    const statements = imageStatements(database);
    const result = (statements.bumpVersion ??= database.prepare<null, [string, number]>(
        "UPDATE documents SET image_version = image_version + 1 WHERE id = ? AND image_version < ?",
    )).run(doc, Number.MAX_SAFE_INTEGER);
    if (result.changes !== 1) throw new NotesRefusal("note image version limit reached", 409);
}

function updateItemRetention(database: Database, doc: string, now: number): void {
    const statements = imageStatements(database);
    (statements.unlinkItems ??= database.prepare<null, [number, string]>(`UPDATE image_items SET unlinked_at = ? WHERE doc = ? AND unlinked_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM links WHERE links.doc = image_items.doc AND links.item = image_items.id AND links.unlinked_at IS NULL)`)).run(now, doc);
    (statements.relinkItems ??= database.prepare<null, [string]>(`UPDATE image_items SET unlinked_at = NULL WHERE doc = ? AND unlinked_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM links WHERE links.doc = image_items.doc AND links.item = image_items.id AND links.unlinked_at IS NULL)`)).run(doc);
}

export function replaceImageLinks(database: Database, doc: string, links: readonly ImageLink[], now: number): void {
    const previous = activeLinks(database, doc);
    const next = new Set(links.map(link => link.path));
    if (next.size !== links.length) throw new NotesRefusal("duplicate image path", 400);
    const statements = imageStatements(database);
    (statements.unlinkPaths ??= database.prepare<null, [number, string]>("UPDATE links SET unlinked_at = ? WHERE doc = ? AND unlinked_at IS NULL")).run(now, doc);
    const upsert = statements.upsertPath ??= database.prepare<null, [string, string, string]>(
        `INSERT INTO links (doc, path, item, unlinked_at) VALUES (?, ?, ?, NULL)
         ON CONFLICT (doc, path) DO UPDATE SET item = excluded.item, unlinked_at = NULL`,
    );
    for (const link of links) upsert.run(doc, link.path, link.item);
    validateLinks(database, doc);
    updateItemRetention(database, doc, now);
    bumpIfChanged(database, doc, previous);
}

export function syncImageLinks(database: Database, doc: string, text: string, now: number): void {
    const previous = activeLinks(database, doc);
    const references = imageReferences(text);
    const statements = imageStatements(database);
    (statements.unlinkPaths ??= database.prepare<null, [number, string]>("UPDATE links SET unlinked_at = ? WHERE doc = ? AND unlinked_at IS NULL")).run(now, doc);
    const relink = statements.relinkPath ??= database.prepare<null, [string, string]>("UPDATE links SET unlinked_at = NULL WHERE doc = ? AND path = ? AND unlinked_at IS NOT NULL");
    for (const path of references) relink.run(doc, path);
    validateLinks(database, doc);
    updateItemRetention(database, doc, now);
    bumpIfChanged(database, doc, previous);
}
