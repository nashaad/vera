import { posix } from "node:path";
import { NotesRefusal } from "./store/refusal.ts";
import { MAX_IMAGE_PATH_BYTES } from "./limits.ts";

export function sourcePathValid(path: string): boolean {
    return path.length > 0 && Buffer.byteLength(path) <= MAX_IMAGE_PATH_BYTES
        && !/[\x00-\x1f\x7f\\]/.test(path) && !path.startsWith("/") && !/^[a-z]:/i.test(path)
        && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export function resolveImagePath(sourcePath: string, reference: string): string {
    if (Buffer.byteLength(sourcePath) > MAX_IMAGE_PATH_BYTES || Buffer.byteLength(reference) > MAX_IMAGE_PATH_BYTES) {
        throw new NotesRefusal("file path exceeds the 1,024 byte limit", 413);
    }
    if (!sourcePathValid(sourcePath) || reference.length === 0) throw new NotesRefusal("invalid image path", 400);
    let decoded: string;
    try {
        decoded = decodeURIComponent(reference.split(/[?#]/, 1)[0]!);
    } catch {
        throw new NotesRefusal("invalid image path", 400);
    }
    if (/[\x00-\x1f\x7f\\]/.test(decoded) || decoded.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(decoded)) throw new NotesRefusal("invalid image path", 400);
    const resolved = posix.normalize(posix.join(posix.dirname(sourcePath), decoded));
    if (Buffer.byteLength(resolved) > MAX_IMAGE_PATH_BYTES) throw new NotesRefusal("file path exceeds the 1,024 byte limit", 413);
    if (!sourcePathValid(resolved)) throw new NotesRefusal("image path escapes folder", 400);
    if (resolved.split("/").slice(0, -1).some(part => part.normalize("NFC").toLowerCase().endsWith(".md"))) {
        throw new NotesRefusal("image path contains a Markdown directory", 400);
    }
    return resolved;
}
