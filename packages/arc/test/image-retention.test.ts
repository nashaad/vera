import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maintainArcImagesAtOpen, openArcStore, putArcImage } from "../src/index.ts";
import { ARC_IMAGE_RETENTION_MS } from "../src/images.ts";
import { purgeUnusedImages } from "../src/image-refs.ts";
import { contextOf } from "../src/internal.ts";

const dirs: string[] = [];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
    const root = mkdtempSync(join(tmpdir(), "arc-retention-"));
    dirs.push(root);
    const file = join(root, "arc.db");
    const imageDirectory = join(root, "arc-images");
    return { file, imageDirectory, open: () => openArcStore({ path: file, account: "nash", place: "mbp" }) };
}

function imageBytes(seed: number): Uint8Array {
    const bytes = new Uint8Array(64).fill(seed);
    bytes.set(PNG);
    return bytes;
}

function laterThanRetention(): string {
    return new Date(Date.now() + ARC_IMAGE_RETENTION_MS + 60_000).toISOString();
}

test("an image referenced by a task body survives a purge after retention", () => {
    const { file, imageDirectory, open } = setup();
    const store = open();
    const image = putArcImage(imageDirectory, imageBytes(1));
    const task = store.createTask({ title: "Map", body: `![](arc-image:${image.name})` });
    const db = contextOf(store).db;
    const result = purgeUnusedImages(db, imageDirectory, laterThanRetention(), 50);
    expect(result).toEqual({ deleted: 0, more: false });
    expect(existsSync(join(imageDirectory, image.name))).toBe(true);
    store.close();
    expect(task.id).toBeTruthy();
});

test("an image unlinked from a task is deleted only after retention", () => {
    const { imageDirectory, open } = setup();
    const store = open();
    const image = putArcImage(imageDirectory, imageBytes(2));
    const task = store.createTask({ title: "Map", body: `![](arc-image:${image.name})` });
    store.updateTask(task.id, { body: "text only" });
    const db = contextOf(store).db;
    expect(purgeUnusedImages(db, imageDirectory, new Date().toISOString(), 50).deleted).toBe(0);
    expect(existsSync(join(imageDirectory, image.name))).toBe(true);
    expect(purgeUnusedImages(db, imageDirectory, laterThanRetention(), 50).deleted).toBe(1);
    expect(existsSync(join(imageDirectory, image.name))).toBe(false);
    store.close();
});

test("an image shared by two tasks stays while either references it", () => {
    const { imageDirectory, open } = setup();
    const store = open();
    const image = putArcImage(imageDirectory, imageBytes(3));
    const first = store.createTask({ title: "A", body: `![](arc-image:${image.name})` });
    store.createTask({ title: "B", body: `![](arc-image:${image.name})` });
    store.updateTask(first.id, { body: "gone" });
    expect(purgeUnusedImages(contextOf(store).db, imageDirectory, laterThanRetention(), 50).deleted).toBe(0);
    expect(existsSync(join(imageDirectory, image.name))).toBe(true);
    store.close();
});

test("a project brief reference keeps an image, and removing it starts the clock", () => {
    const { imageDirectory, open } = setup();
    const store = open();
    const image = putArcImage(imageDirectory, imageBytes(4));
    const project = store.createProject({ name: "Crew", brief: `![](arc-image:${image.name})` });
    const db = contextOf(store).db;
    expect(purgeUnusedImages(db, imageDirectory, laterThanRetention(), 50).deleted).toBe(0);
    store.updateProject(project.key, { brief: "plain" });
    expect(purgeUnusedImages(db, imageDirectory, laterThanRetention(), 50).deleted).toBe(1);
    store.close();
});

test("references and unused clocks persist across reopen", () => {
    const { file, imageDirectory, open } = setup();
    let store = open();
    const image = putArcImage(imageDirectory, imageBytes(5));
    const task = store.createTask({ title: "Map", body: `![](arc-image:${image.name})` });
    store.close();
    store = open();
    store.updateTask(task.id, { body: "plain" });
    store.close();
    const raw = new Database(file, { readonly: true });
    const row = raw.query<{ unused_since: string | null }, [string]>("SELECT unused_since FROM images WHERE name = ?").get(image.name);
    raw.close();
    expect(row?.unused_since).toBeString();
});

test("migrating a version 9 store backfills references and clocks from current text", () => {
    const { file, imageDirectory, open } = setup();
    let store = open();
    const kept = putArcImage(imageDirectory, imageBytes(6));
    const dropped = putArcImage(imageDirectory, imageBytes(7));
    store.createTask({ title: "Map", body: `![](arc-image:${kept.name})` });
    store.createProject({ name: "Crew", brief: `![](arc-image:${kept.name})` });
    store.close();
    const raw = new Database(file);
    raw.exec("DROP TABLE health_marks; DROP TABLE health_report; DROP TABLE image_refs; DROP TABLE images; PRAGMA user_version = 9");
    raw.close();
    store = open();
    maintainArcImagesAtOpen(store, imageDirectory);
    const db = contextOf(store).db;
    const refs = db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM image_refs").get();
    expect(refs?.n).toBe(2);
    expect(purgeUnusedImages(db, imageDirectory, laterThanRetention(), 50).deleted).toBe(1);
    expect(existsSync(join(imageDirectory, kept.name))).toBe(true);
    expect(existsSync(join(imageDirectory, dropped.name))).toBe(false);
    store.close();
});

test("an image file that cannot be removed waits another retention period and does not block the rest", () => {
    const { imageDirectory, open } = setup();
    const store = open();
    const db = contextOf(store).db;
    const kept = putArcImage(imageDirectory, imageBytes(7));
    const removable = putArcImage(imageDirectory, imageBytes(8));
    // A directory under an image name cannot be unlinked, standing in for a file the user cannot delete.
    rmSync(join(imageDirectory, kept.name));
    mkdirSync(join(imageDirectory, kept.name));
    maintainArcImagesAtOpen(store, imageDirectory);
    const later = laterThanRetention();
    expect(purgeUnusedImages(db, imageDirectory, later, 50)).toEqual({ deleted: 1, more: false });
    expect(existsSync(join(imageDirectory, removable.name))).toBe(false);
    expect(existsSync(join(imageDirectory, kept.name))).toBe(true);
    const row = db.query<{ unused_since: string }, [string]>("SELECT unused_since FROM images WHERE name = ?").get(kept.name);
    expect(row?.unused_since).toBe(later);
    expect(purgeUnusedImages(db, imageDirectory, later, 50)).toEqual({ deleted: 0, more: false });
    store.close();
});
