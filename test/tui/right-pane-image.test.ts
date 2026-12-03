import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing";
import { FrameBufferRenderable, ImageRenderable, type CliRenderer } from "@opentui/core";

import {
    fitTuiImagePreview,
    loadTuiImagePreview,
    terminalShowsImagePreview,
} from "../../clients/tui/main/right-pane-image.ts";

const ANIMATED_GIF = "R0lGODlhAgACAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgACAAAIBgABCAQQEAAh+QQACgAAACwAAAAAAgACAIEAAP8AAAAAAAAAAAAIBgABCAQQEAA7";

test("@core a right-pane image renders pixels as terminal cells", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-right-pane-image-"));
    const setup = await createTestRenderer({ width: 24, height: 8 });
    try {
        const path = join(root, "swatch.png");
        const pixels = Buffer.from([
            255, 0, 0, 255, 0, 255, 0, 255,
            0, 0, 255, 255, 255, 255, 255, 255,
        ]);
        await sharp(pixels, { raw: { width: 2, height: 2, channels: 4 } }).png().toFile(path);
        const preview = await loadTuiImagePreview(setup.renderer, path, 8, 4);
        expect(preview).toMatchObject({
            columns: 2,
            rows: 1,
            animated: false,
            mediaType: "image/png",
            sourceWidth: 2,
            sourceHeight: 2,
        });
        setup.renderer.root.add(preview.node);
        await setup.renderOnce();
        expect(setup.captureCharFrame().slice(0, 2)).toMatch(/^[\u2580-\u259f]{2}$/);
        const spans = setup.captureSpans().lines[0]?.spans ?? [];
        const rgba = (color: unknown): number[] => {
            const buffer = (color as { buffer: ArrayLike<number> }).buffer;
            return [buffer[0] ?? -1, buffer[1] ?? -1, buffer[2] ?? -1, buffer[3] ?? -1];
        };
        // Top cell: red over green. Bottom cell: blue over white.
        expect(rgba(spans[0]?.fg)).toEqual([255, 0, 0, 255]);
        expect(rgba(spans[0]?.bg)).toEqual([0, 255, 0, 255]);
        expect(rgba(spans[1]?.fg)).toEqual([0, 0, 255, 255]);
        expect(rgba(spans[1]?.bg)).toEqual([255, 255, 255, 255]);
        preview.node.destroyRecursively();
    } finally {
        setup.renderer.destroy();
        await rm(root, { recursive: true, force: true });
    }
});

test("a right-pane image keeps the first frame of an animated GIF", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-right-pane-image-"));
    const setup = await createTestRenderer({ width: 24, height: 8 });
    try {
        const path = join(root, "animated.gif");
        await writeFile(path, Buffer.from(ANIMATED_GIF, "base64"));
        const preview = await loadTuiImagePreview(setup.renderer, path, 8, 4);
        expect(preview.animated).toBe(true);
        expect(preview.mediaType).toBe("image/gif");
        expect(preview.columns).toBe(2);
        expect(preview.rows).toBe(1);
        preview.node.destroyRecursively();
    } finally {
        setup.renderer.destroy();
        await rm(root, { recursive: true, force: true });
    }
});

test("a graphics-capable terminal receives a bounded image", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-right-pane-graphics-"));
    const setup = await createTestRenderer({ width: 100, height: 40 });
    try {
        const path = join(root, "large.png");
        await sharp({ create: { width: 2000, height: 1000, channels: 4, background: "#aa44cc" } }).png().toFile(path);
        setRendererCapabilities(setup.renderer, { kitty_graphics: true, multiplexer: "none" });
        Object.defineProperty(setup.renderer, "resolution", { value: { width: 1000, height: 800 }, configurable: true });
        const preview = await loadTuiImagePreview(setup.renderer, path, 40, 20);
        expect(preview.node).toBeInstanceOf(ImageRenderable);
        const image = (preview.node as ImageRenderable).image;
        expect(image?.width).toBeLessThanOrEqual(400);
        expect(image?.height).toBeLessThanOrEqual(400);
        setup.renderer.root.add(preview.node);
        await setup.renderOnce();
        preview.node.destroyRecursively();
    } finally {
        setup.renderer.destroy();
        await rm(root, { recursive: true, force: true });
    }
});

test("a multiplexer uses the cell preview", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-right-pane-tmux-"));
    const setup = await createTestRenderer({ width: 24, height: 8 });
    try {
        const path = join(root, "swatch.png");
        await sharp({ create: { width: 10, height: 10, channels: 4, background: "#aa44cc" } }).png().toFile(path);
        setRendererCapabilities(setup.renderer, { kitty_graphics: true, multiplexer: "tmux", rgb: true });
        Object.defineProperty(setup.renderer, "resolution", { value: { width: 240, height: 160 }, configurable: true });
        const preview = await loadTuiImagePreview(setup.renderer, path, 8, 4);
        expect(preview.node).toBeInstanceOf(FrameBufferRenderable);
        preview.node.destroyRecursively();
    } finally {
        setup.renderer.destroy();
        await rm(root, { recursive: true, force: true });
    }
});

test("a right-pane image refuses a file the decoder cannot read", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-right-pane-image-"));
    const setup = await createTestRenderer({ width: 24, height: 8 });
    try {
        const path = join(root, "broken.png");
        await writeFile(path, "not an image");
        await expect(loadTuiImagePreview(setup.renderer, path, 8, 4))
            .rejects.toThrow("The image could not be read for this terminal.");
    } finally {
        setup.renderer.destroy();
        await rm(root, { recursive: true, force: true });
    }
});

for (const format of ["png", "jpeg"] as const) {
    test(`a right-pane image refuses a truncated ${format}`, async () => {
        const root = await mkdtemp(join(tmpdir(), "vera-right-pane-truncated-"));
        const setup = await createTestRenderer({ width: 24, height: 8 });
        try {
            const path = join(root, `broken.${format}`);
            const bytes = await sharp({
                create: { width: 20, height: 20, channels: 3, background: "#aabbcc" },
            }).toFormat(format).toBuffer();
            await writeFile(path, bytes.subarray(0, bytes.length - (format === "png" ? 12 : 2)));
            await expect(loadTuiImagePreview(setup.renderer, path, 8, 4)).rejects.toThrow();
        } finally {
            setup.renderer.destroy();
            await rm(root, { recursive: true, force: true });
        }
    });
}

test("a right-pane image refuses corrupted pixels with a valid container ending", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-right-pane-corrupt-"));
    const setup = await createTestRenderer({ width: 24, height: 8 });
    try {
        const path = join(root, "corrupt.png");
        const bytes = await sharp({
            create: { width: 20, height: 20, channels: 3, background: "#aabbcc" },
        }).png().toBuffer();
        const chunk = bytes.indexOf("IDAT");
        expect(chunk).toBeGreaterThan(0);
        bytes[chunk + 5] = (bytes[chunk + 5] ?? 0) ^ 0xff;
        await writeFile(path, bytes);
        await expect(loadTuiImagePreview(setup.renderer, path, 8, 4)).rejects.toThrow();
    } finally {
        setup.renderer.destroy();
        await rm(root, { recursive: true, force: true });
    }
});

test("an image preview fits inside the available cells without distortion", () => {
    expect(fitTuiImagePreview(100, 50, 20, 10)).toEqual({ width: 20, height: 10 });
    expect(fitTuiImagePreview(50, 100, 20, 10)).toEqual({ width: 10, height: 20 });
    expect(fitTuiImagePreview(4, 4, 2, 1)).toEqual({ width: 2, height: 2 });
    expect(() => fitTuiImagePreview(0, 4, 2, 1)).toThrow("must be positive");
});

test("the block preview supports every terminal width method with color", () => {
    expect(terminalShowsImagePreview({ capabilities: null } as unknown as CliRenderer)).toBe(true);
    for (const unicode of ["wcwidth", "unicode", "unicode-wide"]) {
        expect(terminalShowsImagePreview({
            capabilities: { unicode, rgb: false, ansi256: true },
        } as unknown as CliRenderer)).toBe(true);
    }
    expect(terminalShowsImagePreview({
        capabilities: { unicode: "unicode", rgb: false, ansi256: false },
    } as unknown as CliRenderer)).toBe(false);
});
