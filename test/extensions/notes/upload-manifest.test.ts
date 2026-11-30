import { expect, test } from "bun:test";
import { parseUploadManifest } from "../../../extensions/notes/upload-manifest.ts";

const manifest = { name: "note.md", sourcePath: "note.md", textSize: 5, images: [{ path: "./art/a.png", name: "a.png", size: 3 }] };

test("validates the complete manifest before upload", () => {
    expect(parseUploadManifest(manifest).images).toEqual(manifest.images);
    expect(() => parseUploadManifest({ ...manifest, textSize: 1024 * 1024 + 1 })).toThrow();
    expect(() => parseUploadManifest({ ...manifest, images: [{ ...manifest.images[0], size: 10 * 1024 * 1024 + 1 }] })).toThrow();
    expect(() => parseUploadManifest({ ...manifest, images: [{ ...manifest.images[0], path: "../a.png" }] })).toThrow();
    expect(() => parseUploadManifest({ ...manifest, images: [{ ...manifest.images[0], name: "a.txt" }] })).toThrow();
    expect(parseUploadManifest({ ...manifest, images: [manifest.images[0], { ...manifest.images[0], path: "art/a.png" }] }).images).toHaveLength(2);
});
