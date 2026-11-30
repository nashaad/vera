import { posix } from "node:path";

export function sourcePathValid(path: string): boolean {
    return path.length > 0 && Buffer.byteLength(path) <= 4096
        && !/[\x00-\x1f\x7f\\]/.test(path) && !path.startsWith("/") && !/^[a-z]:/i.test(path)
        && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export function resolveImagePath(sourcePath: string, reference: string): string {
    if (!sourcePathValid(sourcePath) || reference.length === 0 || Buffer.byteLength(reference) > 4096) throw new Error("invalid image path");
    let decoded: string;
    try {
        decoded = decodeURIComponent(reference.split(/[?#]/, 1)[0]!);
    } catch {
        throw new Error("invalid image path");
    }
    if (/[\x00-\x1f\x7f\\]/.test(decoded) || decoded.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(decoded)) throw new Error("invalid image path");
    const resolved = posix.normalize(posix.join(posix.dirname(sourcePath), decoded));
    if (!sourcePathValid(resolved)) throw new Error("image path escapes folder");
    return resolved;
}
