import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageFile } from "../../../extensions/notes/image-files.ts";

test("image identifiers are confined", async () => {
    const root = await mkdtemp(join(tmpdir(), "notes-image-files-"));
    try {
        expect(imageFile(root, "img_01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(join(root, "images", "img_01ARZ3NDEKTSV4RRFFQ69G5FAV"));
        expect(() => imageFile(root, "img_../../other")).toThrow();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
