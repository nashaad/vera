import { extname } from "node:path";
import { MAX_IMAGE_PATH_BYTES } from "./limits.ts";

export { MAX_IMAGE_BYTES } from "./limits.ts";

const IMAGE_TYPES: Record<string, { readonly format: string; readonly mime: string }> = {
    ".png": { format: "png", mime: "image/png" },
    ".jpg": { format: "jpeg", mime: "image/jpeg" },
    ".jpeg": { format: "jpeg", mime: "image/jpeg" },
    ".gif": { format: "gif", mime: "image/gif" },
    ".webp": { format: "webp", mime: "image/webp" },
    ".svg": { format: "svg", mime: "image/svg+xml" },
};

export function safeImagePath(path: string): boolean {
    if (path.length === 0 || Buffer.byteLength(path) > MAX_IMAGE_PATH_BYTES || /[\x00-\x1f\x7f\\]/.test(path)) return false;
    if (path.startsWith("/") || /^[a-z]:/i.test(path)) return false;
    const parts = path.split("/");
    if (parts[0] === ".") parts.shift();
    return parts.length > 0 && parts.every((part) => part !== "" && part !== "." && part !== "..");
}

export function imageMime(name: string): string {
    const type = IMAGE_TYPES[extname(name).toLowerCase()];
    if (type === undefined) throw new Error("unsupported image extension");
    return type.mime;
}

export async function validateImage(file: string | Buffer, name: string): Promise<string> {
    const type = IMAGE_TYPES[extname(name).toLowerCase()];
    if (type === undefined) throw new Error("unsupported image extension");
    let format: string | undefined;
    try {
        const { default: sharp } = await import("sharp");
        format = (await sharp(file, { limitInputPixels: 268402689 }).metadata()).format;
    } catch {
        throw new Error("invalid image content");
    }
    if (format !== type.format) throw new Error("image content does not match its extension");
    return type.mime;
}

export function safeItemId(id: string): boolean {
    return /^img_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id);
}
