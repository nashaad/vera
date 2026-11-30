import { posix } from "node:path";
import { MAX_IMAGE_PATH_BYTES } from "./limits.ts";

export function sourcePathValid(path: string): boolean {
    return path.length > 0 && Buffer.byteLength(path) <= MAX_IMAGE_PATH_BYTES
        && !/[\x00-\x1f\x7f\\]/.test(path) && !path.startsWith("/") && !/^[a-z]:/i.test(path)
        && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export function resolveImagePath(sourcePath: string, reference: string): string {
    if (Buffer.byteLength(sourcePath) > MAX_IMAGE_PATH_BYTES || Buffer.byteLength(reference) > MAX_IMAGE_PATH_BYTES) {
        throw new Error("file path exceeds the 1,024 byte limit");
    }
    if (!sourcePathValid(sourcePath) || reference.length === 0) throw new Error("invalid image path");
    let decoded: string;
    try {
        decoded = decodeURIComponent(reference.split(/[?#]/, 1)[0]!);
    } catch {
        throw new Error("invalid image path");
    }
    if (/[\x00-\x1f\x7f\\]/.test(decoded) || decoded.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(decoded)) throw new Error("invalid image path");
    const resolved = posix.normalize(posix.join(posix.dirname(sourcePath), decoded));
    if (Buffer.byteLength(resolved) > MAX_IMAGE_PATH_BYTES) throw new Error("file path exceeds the 1,024 byte limit");
    if (!sourcePathValid(resolved)) throw new Error("image path escapes folder");
    if (resolved.split("/").slice(0, -1).some(part => part.normalize("NFC").toLowerCase().endsWith(".md"))) {
        throw new Error("image path contains a Markdown directory");
    }
    return resolved;
}
