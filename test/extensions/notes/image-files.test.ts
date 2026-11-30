import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageFile, imageHash, newImageId } from "../../../extensions/notes/image-files.ts";

test("image identifiers are confined and hashing uses SHA-256", async () => {
    const root = await mkdtemp(join(tmpdir(), "notes-image-files-"));
    try {
        const file = join(root, "image");
        await writeFile(file, "abc");
        expect(await imageHash(file)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        expect(imageFile(root, newImageId())).toStartWith(join(root, "images", "img_"));
        expect(() => imageFile(root, "img_../../other")).toThrow();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
