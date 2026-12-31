import { expect, test } from "bun:test";

import sharp from "sharp";

import {
    TUI_IMAGE_READ_LIMIT,
    TUI_THUMBNAIL_CACHE_COUNT,
    TuiImageLoader,
    type TuiImageSource,
} from "../../clients/tui/image-loader.ts";
import { tuiThumbnailRowHeight } from "../../clients/tui/image-thumbnail.ts";

async function source() {
    const png = await sharp({ create: { width: 640, height: 400, channels: 3, background: "#336699" } })
        .png()
        .toBuffer();
    const reads: string[] = [];
    let active = 0;
    let most = 0;
    const value: TuiImageSource = {
        supportsHostCapability: () => true,
        async readImageAttachment(id) {
            reads.push(id);
            most = Math.max(most, ++active);
            await Bun.sleep(5);
            active -= 1;
            return { mediaType: "image/png", dataBase64: png.toString("base64") };
        },
    };
    return { value, reads, most: () => most };
}

test("image reads queue behind the read limit and the cache stays bounded", async () => {
    const images = await source();
    const loader = new TuiImageLoader();
    const ids = Array.from({ length: TUI_THUMBNAIL_CACHE_COUNT * 10 }, (_, index) => `image-${index}`);
    const results = await Promise.all(ids.map((id) => loader.thumbnail(images.value, id, () => true)));

    expect(results.every((bytes) => bytes !== undefined)).toBe(true);
    expect(images.most()).toBe(TUI_IMAGE_READ_LIMIT);
    expect(loader.cacheSize().count).toBe(TUI_THUMBNAIL_CACHE_COUNT);
    expect((await sharp(results[0]!).metadata()).width).toBe(320);
}, 30_000);

test("one read serves every view of an image, and an unwanted image is not read", async () => {
    const images = await source();
    const loader = new TuiImageLoader();
    await Promise.all([
        loader.thumbnail(images.value, "same", () => true),
        loader.thumbnail(images.value, "same", () => true),
        loader.thumbnail(images.value, "gone", () => false),
    ]);
    await loader.thumbnail(images.value, "same", () => true);

    expect(images.reads).toEqual(["same"]);
});

test("a rejected read leaves no thumbnail and can be asked again", async () => {
    const loader = new TuiImageLoader();
    let reads = 0;
    const failing: TuiImageSource = {
        supportsHostCapability: () => true,
        async readImageAttachment() {
            reads += 1;
            throw new Error("missing_file");
        },
    };

    expect(await loader.thumbnail(failing, "x", () => true)).toBeUndefined();
    expect(await loader.thumbnail(failing, "x", () => true)).toBeUndefined();
    expect(reads).toBe(2);
});

test("thumbnails wrap to the width of the band", () => {
    expect(tuiThumbnailRowHeight(0, 80)).toBe(0);
    expect(tuiThumbnailRowHeight(2, 80)).toBe(5);
    expect(tuiThumbnailRowHeight(2, 20)).toBe(11);
});
