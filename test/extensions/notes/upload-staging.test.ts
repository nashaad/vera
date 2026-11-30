import { expect, test } from "bun:test";
import { chmod, mkdtemp, readdir, rm, rename, symlink, writeFile, readFile, stat } from "node:fs/promises";
import { readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { UploadStaging, stagedBytes } from "../../../extensions/notes/upload-staging.ts";
import { parseUploadManifest } from "../../../extensions/notes/upload-manifest.ts";

test("stages valid bytes and cleans failed uploads", async () => {
    const root = await mkdtemp(join(tmpdir(), "notes-staging-"));
    try {
        const image = await sharp({ create: { width: 1, height: 1, channels: 4, background: "red" } }).png().toBuffer();
        const staging = new UploadStaging(root);
        await staging.cleanStale();
        const manifest = parseUploadManifest({ name: "note.md", sourcePath: "note.md", textSize: 0, images: [{ path: "a.png", name: "a.png", size: image.length }] });
        const id = await staging.start(manifest);
        await staging.image(id, "a.png", image.toString("base64"));
        await staging.abort(id);
        expect(await readdir(join(root, "image-staging"))).toEqual([]);
        const failed = await staging.start(manifest);
        await expect(staging.image(failed, "a.png", Buffer.alloc(image.length + 1).toString("base64"))).rejects.toThrow();
        expect(await readdir(join(root, "image-staging"))).toEqual([]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("rejects a staging root that is not private", async () => {
    const root = await mkdtemp(join(tmpdir(), "notes-staging-mode-"));
    const staging = new UploadStaging(root);
    try {
        const manifest = { name: "note.md", sourcePath: "note.md", textSize: 0, images: [] };
        const id = staging.start(manifest);
        expect((await stat(join(root, "image-staging"))).mode & 0o777).toBe(0o700);
        staging.abort(id);
        await chmod(join(root, "image-staging"), 0o755);
        expect(() => staging.start(manifest)).toThrow("not private");
    } finally { staging.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("abort during image validation removes staging after the operation settles", async () => {
    const root = await mkdtemp(join(tmpdir(), "notes-staging-abort-"));
    try {
        const bytes = await sharp({ create: { width: 100, height: 100, channels: 4, background: "red" } }).png().toBuffer();
        const staging = new UploadStaging(root);
        const id = staging.start({ name: "note.md", sourcePath: "note.md", textSize: 0, images: [{ path: "a.png", name: "a.png", size: bytes.length }] });
        const pending = staging.image(id, "a.png", bytes.toString("base64"));
        staging.abort(id);
        await expect(pending).rejects.toThrow("cancelled");
        expect(await readdir(join(root, "image-staging"))).toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
});

test("@core rejects a symlink staging root and replaced staged files or directories", async () => {
    const root = await mkdtemp(join(tmpdir(), "notes-staging-substitute-"));
    const outside = await mkdtemp(join(tmpdir(), "notes-staging-outside-"));
    try {
        await symlink(outside, join(root, "image-staging"));
        const staging = new UploadStaging(root);
        const bytes = await sharp({ create: { width: 1, height: 1, channels: 4, background: "red" } }).png().toBuffer();
        const manifest = { name: "note.md", sourcePath: "note.md", textSize: 0, images: [{ path: "a.png", name: "a.png", size: bytes.length }] };
        expect(() => staging.start(manifest)).toThrow("staging root");
        expect(await readdir(outside)).toEqual([]);
        await rm(join(root, "image-staging"));
        const id = staging.start(manifest);
        await staging.image(id, "a.png", bytes.toString("base64"));
        const base = join(root, "image-staging");
        const dir = join(base, (await readdir(base))[0]!);
        const file = join(dir, (await readdir(dir))[0]!);
        await rename(file, file + ".old");
        await writeFile(file, bytes);
        await expect(staging.finish(id, async (upload) => stagedBytes(upload.files.get("a.png")!))).rejects.toThrow("changed");
        const second = staging.start(manifest);
        await staging.image(second, "a.png", bytes.toString("base64"));
        const dir2 = join(base, (await readdir(base))[0]!);
        await rename(dir2, dir2 + ".old");
        await symlink(outside, dir2);
        await expect(staging.finish(second, async (upload) => stagedBytes(upload.files.get("a.png")!))).rejects.toThrow("changed");
        expect(await readdir(outside)).toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});

test("@core refuses a symlinked profile and generated name collisions", async () => {
    const root = await mkdtemp(join(tmpdir(), "notes-staging-collision-"));
    const alias = root + "-link";
    try {
        await symlink(root, alias);
        const bytes = await sharp({ create: { width: 1, height: 1, channels: 4, background: "red" } }).png().toBuffer();
        const manifest = { name: "note.md", sourcePath: "note.md", textSize: 0, images: [{ path: "a.png", name: "a.png", size: bytes.length }] };
        expect(() => new UploadStaging(alias).start(manifest)).toThrow("staging");
        for (const collision of [1, 2]) {
            let calls = 0;
            let existing = "";
            const staging = new UploadStaging(root, () => {
                calls++;
                const dir = join(root, "image-staging", readdirSync(join(root, "image-staging"))[0]!);
                const name = `file-${calls}`;
                if (calls === collision) {
                    existing = join(dir, name);
                    writeFileSync(existing, "untouched");
                }
                return name;
            });
            const id = staging.start(manifest);
            await expect(staging.image(id, "a.png", bytes.toString("base64"))).rejects.toThrow("already exists");
            expect(await readFile(existing, "utf8")).toBe("untouched");
            const directory = join(root, "image-staging", (await readdir(join(root, "image-staging")))[0]!);
            expect((await stat(directory)).mode & 0o777).toBe(0o700);
            expect(await readdir(directory)).toEqual([`file-${collision}`]);
            await rm(directory, { recursive: true, force: true });
        }
    } finally { await rm(alias, { force: true }); await rm(root, { recursive: true, force: true }); }
});

test("finish holds staging until completion and disposal clears idle uploads", async () => {
    const root = await mkdtemp(join(tmpdir(), "notes-staging-lock-"));
    try {
        const staging = new UploadStaging(root);
        const manifest = parseUploadManifest({ name: "note.md", sourcePath: "note.md", textSize: 0, images: [] });
        const id = await staging.start(manifest);
        let release!: () => void;
        const waiting = new Promise<void>((resolve) => { release = resolve; });
        const finish = staging.finish(id, async () => { await waiting; return 7; });
        staging.abort(id);
        const idle = await staging.start(manifest);
        await staging.dispose();
        await expect(staging.finish(idle, async () => 0)).rejects.toThrow("unknown upload");
        expect(await readdir(join(root, "image-staging"))).toHaveLength(1);
        release();
        await expect(finish).rejects.toThrow("cancelled");
        expect(await readdir(join(root, "image-staging"))).toEqual([]);
        expect(() => staging.start(manifest)).toThrow();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
