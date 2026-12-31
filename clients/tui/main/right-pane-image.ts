import { FrameBufferRenderable, ImageRenderable, RGBA, TextRenderable, type CliRenderer } from "@opentui/core";
import { constants } from "node:fs";
import { open } from "node:fs/promises";

import { IMAGE_ATTACHMENT_LIMITS } from "../../../src/attachments/image.ts";
import { inspectImageMetadataWithSharp } from "../../../src/attachments/sharp-image-inspector.ts";
import type { TuiRightPaneImage } from "../right-pane-state.ts";
import { setSidebarFocused } from "./agents-dials.ts";
import { clearSidebarEntryNodes } from "./chrome.ts";
import type { TuiRuntime } from "./runtime.ts";

export const TUI_IMAGE_PIXEL_LIMIT = 16_000_000;
const TUI_GRAPHICS_DIMENSION_LIMIT = 1200;
const imageLoads = new WeakMap<TuiRuntime, number>();
const imageResizeTimers = new WeakMap<TuiRuntime, ReturnType<typeof setTimeout>>();

export interface TuiImagePreview {
    readonly node: FrameBufferRenderable | ImageRenderable;
    readonly columns: number;
    readonly rows: number;
    readonly animated: boolean;
    readonly mediaType: string;
    readonly sourceWidth: number;
    readonly sourceHeight: number;
}

export interface TuiImageFit {
    readonly width: number;
    readonly height: number;
}

export function fitTuiImagePreview(
    sourceWidth: number,
    sourceHeight: number,
    maxColumns: number,
    maxRows: number,
): TuiImageFit {
    if (sourceWidth <= 0 || sourceHeight <= 0 || maxColumns <= 0 || maxRows <= 0) {
        throw new Error("Image dimensions and preview bounds must be positive.");
    }
    const maxWidth = Math.max(1, Math.floor(maxColumns));
    const maxHeight = Math.max(1, Math.floor(maxRows) * 2);
    let width = Math.min(sourceWidth, maxWidth);
    let height = Math.max(1, Math.round(sourceHeight * (width / sourceWidth)));
    if (height > maxHeight) {
        height = maxHeight;
        width = Math.max(1, Math.round(sourceWidth * (height / sourceHeight)));
    }
    return {
        width: Math.min(width, maxWidth),
        height: Math.min(height, maxHeight),
    };
}

export function terminalShowsImagePreview(renderer: CliRenderer): boolean {
    const capabilities = renderer.capabilities;
    if (capabilities === null) return true;
    if (capabilities.kitty_graphics && capabilities.multiplexer === "none" && renderer.resolution !== null) return true;
    return capabilities.rgb || capabilities.ansi256;
}

export async function loadTuiImagePreview(
    renderer: CliRenderer,
    path: string,
    maxColumns: number,
    maxRows: number,
): Promise<TuiImagePreview> {
    return renderTuiImagePreview(renderer, await readTuiImageBytes(path), maxColumns, maxRows);
}

export async function renderTuiImagePreview(
    renderer: CliRenderer,
    bytes: Buffer,
    maxColumns: number,
    maxRows: number,
): Promise<TuiImagePreview> {
    let metadata;
    try {
        metadata = await inspectImageMetadataWithSharp(bytes);
    } catch (error) {
        throw new Error("The image could not be read for this terminal.", { cause: error });
    }
    if (metadata.width * metadata.height > TUI_IMAGE_PIXEL_LIMIT) {
        throw new Error(`Image is ${metadata.width}x${metadata.height}; the preview limit is ${TUI_IMAGE_PIXEL_LIMIT} pixels.`);
    }
    const fit = fitTuiImagePreview(metadata.width, metadata.height, maxColumns, maxRows);
    const sharp = (await import("sharp")).default;
    const resolution = renderer.resolution;
    if (renderer.capabilities?.kitty_graphics === true
        && renderer.capabilities.multiplexer === "none"
        && resolution !== null && renderer.terminalWidth > 0 && renderer.terminalHeight > 0) {
        const pixelWidth = Math.max(1, Math.min(TUI_GRAPHICS_DIMENSION_LIMIT,
            Math.ceil(maxColumns * resolution.width / renderer.terminalWidth)));
        const pixelHeight = Math.max(1, Math.min(TUI_GRAPHICS_DIMENSION_LIMIT,
            Math.ceil(maxRows * resolution.height / renderer.terminalHeight)));
        const scaled = await sharp(bytes, {
            animated: false,
            pages: 1,
            failOn: "warning",
            limitInputPixels: TUI_IMAGE_PIXEL_LIMIT,
        })
            .rotate()
            .resize({ width: pixelWidth, height: pixelHeight, fit: "inside", withoutEnlargement: true })
            .png()
            .toBuffer();
        const node = new ImageRenderable(renderer, {
            source: scaled,
            width: fit.width,
            height: Math.max(1, Math.ceil(fit.height / 2)),
            fit: "fit",
            protocol: "kitty",
        });
        try {
            await node.loadPromise;
            if (node.loadError !== null && node.loadError !== undefined) throw node.loadError;
            return {
                node,
                columns: fit.width,
                rows: Math.max(1, Math.ceil(fit.height / 2)),
                animated: metadata.animated === true,
                mediaType: metadata.mediaType,
                sourceWidth: metadata.width,
                sourceHeight: metadata.height,
            };
        } catch (error) {
            node.destroy();
            throw new Error("The image could not be decoded for this terminal.", { cause: error });
        }
    }
    let decoded;
    try {
        decoded = await sharp(bytes, {
            animated: false,
            pages: 1,
            failOn: "warning",
            limitInputPixels: TUI_IMAGE_PIXEL_LIMIT,
        })
            .rotate()
            .resize({
                width: fit.width,
                height: fit.height,
                fit: "fill",
                kernel: "nearest",
                withoutEnlargement: true,
            })
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
    } catch (error) {
        if (metadata.animated === true && metadata.mediaType === "image/webp") {
            throw new Error("Animated WebP preview is not supported here.", { cause: error });
        }
        throw new Error("The image could not be decoded for this terminal.", { cause: error });
    }
    const { data, info } = decoded;
    if (info.channels !== 4 || info.width <= 0 || info.height <= 0
        || data.length !== info.width * info.height * 4) {
        throw new Error("The image decoder returned an unsupported pixel layout.");
    }
    const node = new FrameBufferRenderable(renderer, {
        width: info.width,
        height: Math.max(1, Math.ceil(info.height / 2)),
        respectAlpha: true,
    });
    node.frameBuffer.clear(RGBA.fromValues(0, 0, 0, 0));
    // The native binding accepts a typed array although its pointer declaration lists only numbers.
    const pixelData = new Uint8Array(data) as unknown as number;
    node.frameBuffer.drawSuperSampleBuffer(
        0,
        0,
        pixelData,
        data.length,
        "rgba8unorm",
        info.width * 4,
    );
    return {
        node,
        columns: info.width,
        rows: Math.max(1, Math.ceil(info.height / 2)),
        animated: metadata.animated === true,
        mediaType: metadata.mediaType,
        sourceWidth: metadata.width,
        sourceHeight: metadata.height,
    };
}

export async function showRightPaneImage(rt: TuiRuntime, tab: TuiRightPaneImage): Promise<void> {
    const generation = rt.rightPane.generation;
    const load = (imageLoads.get(rt) ?? 0) + 1;
    imageLoads.set(rt, load);
    const selected = () => !rt.shuttingDown
        && rt.rightPane.generation === generation
        && imageLoads.get(rt) === load
        && rt.rightPane.selectedId === tab.id;
    rt.sidebar.setComposer?.(undefined);
    rt.sidebar.setDocumentFocused(rt.rightPane.documentFocused);
    clearSidebarEntryNodes(rt);
    rt.rightPaneDocumentNode?.destroyRecursively();
    rt.rightPaneDocumentNode = undefined;
    rt.sidebar.clear();
    setSidebarFocused(rt, false);
    if (!rt.sidebar.isShown()) rt.sidebar.open();
    if (!terminalShowsImagePreview(rt.renderer)) {
        tab.unavailable = "This terminal cannot show an image preview.";
        showImageFallback(rt, tab);
        return;
    }
    const bounds = rt.sidebar.bounds();
    const maxColumns = Math.max(1, Math.min(rt.sidebar.width() - 2, 200));
    const maxRows = Math.max(1, Math.min(bounds.height > 0 ? bounds.height - 1 : rt.renderer.terminalHeight - 8, 100));
    try {
        const preview = await loadTuiImagePreview(rt.renderer, tab.path, maxColumns, maxRows);
        if (!selected()) {
            preview.node.destroyRecursively();
            return;
        }
        tab.unavailable = undefined;
        rt.rightPaneDocumentNode = preview.node;
        const blocks = preview.animated
            ? [
                {
                    node: new TextRenderable(rt.renderer, {
                        content: `${preview.mediaType.slice("image/".length).toUpperCase()} animated, showing the first frame`,
                        fg: rt.theme.muted,
                        height: 1,
                    }),
                    speaker: "notice",
                },
                { node: preview.node, speaker: "document" },
            ]
            : [{ node: preview.node, speaker: "document" }];
        rt.sidebar.replaceRendered(blocks);
        rt.renderer.requestRender();
    } catch (error) {
        if (!selected()) return;
        tab.unavailable = (error instanceof Error ? error.message : String(error)).slice(0, 512);
        showImageFallback(rt, tab);
    }
}

export function scheduleRightPaneImageResize(rt: TuiRuntime): void {
    const timer = imageResizeTimers.get(rt);
    if (timer !== undefined) clearTimeout(timer);
    const selected = rt.rightPane.selected;
    if (rt.shuttingDown || selected?.kind !== "image" || !rt.sidebar.isShown()) return;
    imageResizeTimers.set(rt, setTimeout(() => {
        imageResizeTimers.delete(rt);
        if (!rt.shuttingDown && rt.rightPane.selected === selected && rt.sidebar.isShown()) {
            void showRightPaneImage(rt, selected);
        }
    }, 120));
}

function showImageFallback(rt: TuiRuntime, tab: TuiRightPaneImage): void {
    rt.sidebar.setComposer?.(undefined);
    rt.rightPaneDocumentNode?.destroyRecursively();
    rt.rightPaneDocumentNode = undefined;
    clearSidebarEntryNodes(rt);
    rt.sidebar.clear();
    setSidebarFocused(rt, false);
    if (!rt.sidebar.isShown()) rt.sidebar.open();
    rt.sidebar.append(
        "Unavailable",
        `${tab.unavailable ?? "The image could not be shown."}\nOpen this file in an image viewer:\n${tab.path}`,
        "notice",
    );
    rt.renderer.requestRender();
}

async function readTuiImageBytes(path: string): Promise<Buffer> {
    let file;
    try {
        file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    } catch (error) {
        throw new Error(`Cannot open image ${path}. Check that it exists and is readable.`, { cause: error });
    }
    try {
        const stat = await file.stat();
        if (!stat.isFile()) throw new Error(`Cannot open ${path}: choose a regular image file.`);
        if (stat.size > IMAGE_ATTACHMENT_LIMITS.maxBytes) {
            throw new Error(`Image ${path} exceeds the ${IMAGE_ATTACHMENT_LIMITS.maxBytes}-byte limit. Choose a smaller file.`);
        }
        const buffer = Buffer.allocUnsafe(Math.min(IMAGE_ATTACHMENT_LIMITS.maxBytes + 1, Math.max(1, stat.size + 1)));
        let size = 0;
        while (size < buffer.length) {
            const result = await file.read(buffer, size, buffer.length - size, null);
            if (result.bytesRead === 0) break;
            size += result.bytesRead;
        }
        if (size === buffer.length) {
            const extra = Buffer.allocUnsafe(1);
            const result = await file.read(extra, 0, 1, null);
            if (size > IMAGE_ATTACHMENT_LIMITS.maxBytes || result.bytesRead !== 0) {
                throw new Error(`Image ${path} changed or exceeds the ${IMAGE_ATTACHMENT_LIMITS.maxBytes}-byte limit. Try again or choose a smaller file.`);
            }
        }
        return buffer.subarray(0, size);
    } finally {
        await file.close();
    }
}
