import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ArcStoreError } from "./errors.ts";

export const ARC_IMAGE_DIRECTORY = "arc-images";
export const MAX_ARC_IMAGE_BYTES = 1024 * 1024;
export const MAX_ARC_GIF_BYTES = 500 * 1024;
// An image unused for this long is deleted by the purge; an upload restarts the clock.
export const ARC_IMAGE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export type ArcImageExtension = "png" | "jpg" | "webp" | "gif";
export interface ArcImageStored { readonly name: string; readonly mime: string; readonly size: number }
export interface ArcImageData { readonly name: string; readonly mime: string; readonly dataUrl: string }

const mimeByExtension: Record<ArcImageExtension, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const namePattern = /^[0-9a-f]{64}\.(png|jpg|webp|gif)$/;
const referencePattern = /!\[[^\]\n]*\]\(arc-image:([^)\s]+)\)/g;
const base64Pattern = /^[A-Za-z0-9+/]*={0,2}$/;
const MAX_BASE64_CHARS = 4 * Math.ceil(MAX_ARC_IMAGE_BYTES / 3);

export function arcImageExtension(name: string): ArcImageExtension | undefined {
    const match = namePattern.exec(name);
    return match ? match[1] as ArcImageExtension : undefined;
}

export function arcImageMime(name: string): string | undefined {
    const extension = arcImageExtension(name);
    return extension === undefined ? undefined : mimeByExtension[extension];
}

// Accepts only the names this store writes, so a name can never leave the image directory.
export function arcImageReferences(markdown: string): string[] {
    const names = new Set<string>();
    for (const match of markdown.matchAll(referencePattern)) {
        const name = match[1]!;
        if (arcImageExtension(name) !== undefined) names.add(name);
    }
    return [...names];
}

export function sniffArcImage(bytes: Uint8Array): ArcImageExtension | undefined {
    const at = (offset: number, text: string) => text.split("").every((char, index) => bytes[offset + index] === char.charCodeAt(0));
    if (bytes[0] === 0x89 && at(1, "PNG") && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "png";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
    if (at(0, "RIFF") && at(8, "WEBP")) return "webp";
    if (at(0, "GIF87a") || at(0, "GIF89a")) return "gif";
    return undefined;
}

export function decodeArcImageBase64(data: string): Uint8Array {
    if (data.length > MAX_BASE64_CHARS) throw new ArcStoreError("too_large", "Images must be 1 MiB or smaller.");
    if (data.length === 0 || data.length % 4 !== 0 || !base64Pattern.test(data)) {
        throw new ArcStoreError("invalid_request", "Image data must be base64.");
    }
    return new Uint8Array(Buffer.from(data, "base64"));
}

export function putArcImage(directory: string, bytes: Uint8Array): ArcImageStored {
    if (bytes.byteLength === 0) throw new ArcStoreError("invalid_request", "That image is empty.");
    const extension = sniffArcImage(bytes);
    if (extension === undefined) throw new ArcStoreError("invalid_request", "Use a PNG, JPEG, GIF or WebP image.");
    if (bytes.byteLength > MAX_ARC_IMAGE_BYTES) throw new ArcStoreError("too_large", "Images must be 1 MiB or smaller.");
    if (extension === "gif" && bytes.byteLength > MAX_ARC_GIF_BYTES) throw new ArcStoreError("too_large", "GIF images must be 500 KB or smaller.");
    const name = `${createHash("sha256").update(bytes).digest("hex")}.${extension}`;
    const target = join(directory, name);
    mkdirSync(directory, { recursive: true });
    if (!existsSync(target)) {
        const temp = join(directory, `.${name}.${randomUUID()}.tmp`);
        try {
            writeFileSync(temp, bytes, { flag: "wx" });
            renameSync(temp, target);
        } catch (error) {
            try { unlinkSync(temp); } catch {}
            throw error;
        }
    }
    return { name, mime: mimeByExtension[extension], size: bytes.byteLength };
}

export function getArcImage(directory: string, name: string): ArcImageData | null {
    const extension = arcImageExtension(name);
    if (extension === undefined) throw new ArcStoreError("invalid_request", "Invalid image name");
    const path = join(directory, name);
    let size: number;
    try {
        const stat = statSync(path);
        if (!stat.isFile()) return null;
        size = stat.size;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
    }
    if (size > MAX_ARC_IMAGE_BYTES) return null;
    const bytes = readFileSync(path);
    if (sniffArcImage(bytes) !== extension) return null;
    const mime = mimeByExtension[extension];
    return { name, mime, dataUrl: `data:${mime};base64,${bytes.toString("base64")}` };
}
