import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { imageMime, safeImagePath, safeItemId, validateImage } from "../../../extensions/notes/image-validation.ts";

describe("note image validation", () => {
    test("accepts relative paths and rejects traversal and absolute paths", () => {
        for (const path of ["chart.png", "./images/chart.png", "images/a b.svg"]) expect(safeImagePath(path)).toBe(true);
        for (const path of ["", "../chart.png", "a/../chart.png", "/chart.png", "C:/chart.png", "a\\b.png", "a//b.png", "a/./b.png", "a\0b.png"]) expect(safeImagePath(path)).toBe(false);
        expect(safeItemId("img_01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(true);
        expect(safeItemId("img_../../secret")).toBe(false);
    });

    test("checks declared extension against actual image content", async () => {
        const root = await mkdtemp(join(tmpdir(), "notes-image-validation-"));
        try {
            const png = join(root, "image");
            await sharp({ create: { width: 1, height: 1, channels: 4, background: "red" } }).png().toFile(png);
            expect(await validateImage(png, "image.png")).toBe("image/png");
            await expect(validateImage(png, "image.jpg")).rejects.toThrow();
            await expect(validateImage(png, "image.txt")).rejects.toThrow();
            await writeFile(png, "not an image");
            await expect(validateImage(png, "image.png")).rejects.toThrow();
            expect(imageMime("chart.SVG")).toBe("image/svg+xml");
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});
