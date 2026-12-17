import type { Database } from "bun:sqlite";
import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { ARC_IMAGE_RETENTION_MS, arcImageExtension, arcImageReferences } from "./images.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const OPEN_PURGE_LIMIT = 50;
const UPLOAD_PURGE_LIMIT = 20;
const TEMP_FILE_PATTERN = /^\.[0-9a-f]{64}\.(?:png|jpg|webp|gif)\.[0-9a-f-]{36}\.tmp$/;

// Only current text counts. Body history, events and comments do not keep an image in use.
const textSources = [
    { table: "tasks", column: "body", owner: "'task:' || id" },
    { table: "projects", column: "brief", owner: "'project:' || number" },
    { table: "epics", column: "brief", owner: "'epic:' || number" },
];

export interface ArcImagePurge {
    readonly deleted: number;
    readonly more: boolean;
}

export const taskOwner = (id: number): string => `task:${id}`;
export const projectOwner = (number: number): string => `project:${number}`;
export const epicOwner = (number: number): string => `epic:${number}`;

// Call in the same transaction as every write to tasks.body, projects.brief or epics.brief.
export function syncImageRefs(db: Database, owner: string, text: string, now: string): void {
    const next = text.includes("arc-image:") ? arcImageReferences(text) : [];
    const current = db.query<{ name: string }, [string]>("SELECT name FROM image_refs WHERE owner = ?").all(owner).map(row => row.name);
    const nextNames = new Set(next);
    const currentNames = new Set(current);
    const removed = current.filter(name => !nextNames.has(name));
    const added = next.filter(name => !currentNames.has(name));
    if (removed.length === 0 && added.length === 0) return;
    for (const name of removed) db.query("DELETE FROM image_refs WHERE owner = ? AND name = ?").run(owner, name);
    for (const name of added) {
        db.query("INSERT INTO image_refs (owner, name) VALUES (?, ?)").run(owner, name);
        setUnusedSince(db, name, null);
    }
    for (const name of removed) {
        if (!isReferenced(db, name)) setUnusedSince(db, name, now);
    }
}

// For bulk writes. Rescans every text source and reconciles images in one pass.
export function rebuildImageRefs(db: Database, now: string): void {
    db.exec("DELETE FROM image_refs");
    const insert = db.query("INSERT OR IGNORE INTO image_refs (owner, name) VALUES (?, ?)");
    for (const source of textSources) {
        const rows = db.query<{ owner: string; text: string }, []>(
            `SELECT ${source.owner} AS owner, ${source.column} AS text FROM ${source.table} WHERE instr(${source.column}, 'arc-image:') > 0`,
        ).all();
        for (const row of rows) {
            for (const name of arcImageReferences(row.text)) insert.run(row.owner, name);
        }
    }
    db.query("UPDATE images SET unused_since = ? WHERE unused_since IS NULL AND name NOT IN (SELECT name FROM image_refs)").run(now);
    db.exec(`INSERT INTO images (name, unused_since) SELECT name, NULL FROM image_refs WHERE true GROUP BY name
        ON CONFLICT(name) DO UPDATE SET unused_since = NULL`);
}

// Registers a file that was just written. An unreferenced upload starts the 30 day clock again.
export function recordArcImageUpload(db: Database, directory: string, name: string, now: string): ArcImagePurge {
    registerUploadedImage(db, name, now);
    return purgeUnusedImages(db, directory, now, UPLOAD_PURGE_LIMIT);
}

// Run once when the store opens. Files written before this change, or copied in by hand, are registered here.
export function maintainImagesAtOpen(db: Database, directory: string, now: string): ArcImagePurge {
    registerUnknownImages(db, directory, now);
    return purgeUnusedImages(db, directory, now, OPEN_PURGE_LIMIT);
}

export function purgeUnusedImages(db: Database, directory: string, now: string, limit: number): ArcImagePurge {
    const cutoff = new Date(Date.parse(now) - ARC_IMAGE_RETENTION_MS).toISOString();
    const candidates = db.query<{ name: string }, [string, number]>(
        "SELECT name FROM images WHERE unused_since IS NOT NULL AND unused_since < ? ORDER BY unused_since, name LIMIT ?",
    ).all(cutoff, limit + 1);
    const batch = candidates.slice(0, limit);
    const deleted = db.transaction(() => batch.filter(candidate => purgeOne(db, directory, candidate.name, now)).length).immediate();
    return { deleted, more: candidates.length > limit };
}

export function registerUnknownImages(db: Database, directory: string, now: string): void {
    const known = new Set(db.query<{ name: string }, []>("SELECT name FROM images").all().map(row => row.name));
    const unknown: string[] = [];
    for (const entry of listDirectory(directory)) {
        if (arcImageExtension(entry) !== undefined) {
            if (!known.has(entry)) unknown.push(entry);
        } else if (isStaleTempFile(directory, entry, now)) {
            removeFile(join(directory, entry));
        }
    }
    if (unknown.length === 0) return;
    db.transaction(() => {
        for (const name of unknown) registerUploadedImage(db, name, now);
    }).immediate();
}

function purgeOne(db: Database, directory: string, name: string, now: string): boolean {
    if (isReferenced(db, name)) {
        setUnusedSince(db, name, null);
        return false;
    }
    if (arcImageExtension(name) !== undefined && !removeFile(join(directory, name))) {
        // A file that cannot be removed waits another retention period, so it does not hold up the rest.
        setUnusedSince(db, name, now);
        return false;
    }
    db.query("DELETE FROM images WHERE name = ?").run(name);
    return true;
}

function registerUploadedImage(db: Database, name: string, now: string): void {
    setUnusedSince(db, name, isReferenced(db, name) ? null : now);
}

function setUnusedSince(db: Database, name: string, unusedSince: string | null): void {
    db.query(`INSERT INTO images (name, unused_since) VALUES (?, ?)
        ON CONFLICT(name) DO UPDATE SET unused_since = excluded.unused_since`).run(name, unusedSince);
}

function isReferenced(db: Database, name: string): boolean {
    return db.query("SELECT 1 FROM image_refs WHERE name = ? LIMIT 1").get(name) !== null;
}

function listDirectory(directory: string): string[] {
    try {
        return readdirSync(directory);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
    }
}

function isStaleTempFile(directory: string, entry: string, now: string): boolean {
    if (!TEMP_FILE_PATTERN.test(entry)) return false;
    try {
        return statSync(join(directory, entry)).mtimeMs < Date.parse(now) - DAY_MS;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
    }
}

// True when the file is gone, including when it was already missing.
function removeFile(path: string): boolean {
    try {
        unlinkSync(path);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
}
