import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_UPLOAD_IMAGE_BYTES, MAX_UPLOAD_IMAGES } from "../../../extensions/notes/limits.ts";
import { parseUploadManifest } from "../../../extensions/notes/upload-manifest.ts";
import { UploadStaging } from "../../../extensions/notes/upload-staging.ts";

const manifest = { name: "note.md", sourcePath: "note.md", textSize: 5, images: [{ path: "./art/a.png", name: "a.png", size: 3 }] };

test("validates the complete manifest before upload", () => {
    expect(parseUploadManifest(manifest).images).toEqual(manifest.images);
    expect(() => parseUploadManifest({ ...manifest, textSize: 1024 * 1024 + 1 })).toThrow();
    expect(() => parseUploadManifest({ ...manifest, images: [{ ...manifest.images[0], size: 10 * 1024 * 1024 + 1 }] })).toThrow();
    expect(() => parseUploadManifest({ ...manifest, images: [{ ...manifest.images[0], path: "../a.png" }] })).toThrow();
    expect(() => parseUploadManifest({ ...manifest, images: [{ ...manifest.images[0], name: "a.txt" }] })).toThrow();
    expect(parseUploadManifest({ ...manifest, images: [manifest.images[0], { ...manifest.images[0], path: "art/a.png" }] }).images).toHaveLength(2);
});

test("bounds image count and total bytes before creating staging", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-upload-limits-"));
    const staging = new UploadStaging(root);
    const images = Array.from({ length: MAX_UPLOAD_IMAGES }, (_, index) => ({ path: `i${index}.png`, name: `i${index}.png`, size: 0 }));
    const maximumBytes = Array.from({ length: 13 }, (_, index) => ({
        path: `i${index}.png`, name: `i${index}.png`, size: index === 12 ? 8 * 1024 * 1024 : 10 * 1024 * 1024,
    }));
    try {
        expect(parseUploadManifest({ ...manifest, images }).images).toHaveLength(MAX_UPLOAD_IMAGES);
        expect(maximumBytes.reduce((sum, image) => sum + image.size, 0)).toBe(MAX_UPLOAD_IMAGE_BYTES);
        expect(parseUploadManifest({ ...manifest, images: maximumBytes }).images).toHaveLength(13);
        expect(() => staging.start({ ...manifest, images: [...images, { path: "extra.png", name: "extra.png", size: 0 }] }))
            .toThrow("upload exceeds the 200 image limit");
        expect(() => staging.start({ ...manifest, images: maximumBytes.map((image, index) => index === 12 ? { ...image, size: image.size + 1 } : image) }))
            .toThrow("upload images exceed the 128 MiB limit");
        expect(existsSync(join(root, "image-staging"))).toBe(false);
    } finally {
        staging.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("rejects image paths with Markdown directory components", () => {
    expect(() => parseUploadManifest({ ...manifest, images: [{ path: "folder.MD/a.png", name: "a.png", size: 1 }] }))
        .toThrow("Markdown directory");
    expect(() => parseUploadManifest({ ...manifest, sourcePath: "folder.md/note.md", images: [{ path: "a.png", name: "a.png", size: 1 }] }))
        .toThrow("Markdown directory");
});

test("rejects portable collisions after resolving paths relative to Markdown", () => {
    const base = { ...manifest, sourcePath: "notes/note.md" };
    for (const [a, b] of [["A.png", "a.png"], ["é.png", "e\u0301.png"], ["a.png", "a.png/b.png"], ["a.png/b.png", "a.png"]]) {
        expect(() => parseUploadManifest({ ...base, images: [
            { path: a, name: "image.png", size: 3 },
            { path: b, name: "image.png", size: 3 },
        ] })).toThrow("duplicate upload path");
    }
    expect(parseUploadManifest({ ...base, images: [
        { path: "../art/a.png", name: "a.png", size: 3 },
        { path: "../art/./a.png", name: "a.png", size: 3 },
    ] }).images).toHaveLength(2);
    expect(() => parseUploadManifest({ ...base, images: [{ path: "../NOTES/NOTE.MD/x.png", name: "x.png", size: 3 }] })).toThrow("Markdown directory");
});
