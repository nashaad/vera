import { createHash } from "node:crypto";
import { open, stat as statPath, type FileHandle } from "node:fs/promises";

const DEFAULT_PAGE_BYTES = 64 * 1024;
const MAX_PAGE_BYTES = 256 * 1024;
const MAX_PAGE_RECORDS = 100;
const MAX_HEADER_BYTES = 16 * 1024;

export interface ReverseRecordAnchor {
    readonly offset: number;
    readonly length: number;
    readonly id: string;
}

export interface ReverseSessionCursor {
    readonly position: number;
    readonly before: number;
    readonly device: number;
    readonly inode: number;
    readonly observedSize: number;
    readonly anchor: ReverseRecordAnchor;
    readonly skip?: "tail" | "oversized";
}

export interface ReverseSessionRecord {
    readonly offset: number;
    readonly record: Record<string, unknown>;
}

export interface ReverseSessionPage {
    readonly kind: "page";
    readonly records: readonly ReverseSessionRecord[];
    readonly oversized: readonly { readonly offset: number }[];
    readonly next?: ReverseSessionCursor;
}

export type ReverseSessionResult = ReverseSessionPage | { readonly kind: "restart_from_latest" };

function identity(record: Record<string, unknown>, bytes: Buffer): string {
    return typeof record.id === "string" && record.id.length > 0
        ? `id:${record.id}`
        : `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function parseRecord(bytes: Buffer): Record<string, unknown> | undefined {
    try {
        const value: unknown = JSON.parse(bytes.toString("utf8"));
        return value !== null && typeof value === "object" && !Array.isArray(value)
            ? value as Record<string, unknown> : undefined;
    } catch {
        return undefined;
    }
}

async function readAt(file: FileHandle, offset: number, length: number): Promise<Buffer> {
    const bytes = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
        const part = await file.read(bytes, read, length - read, offset + read);
        if (part.bytesRead === 0) return bytes.subarray(0, read);
        read += part.bytesRead;
    }
    return bytes;
}

async function headerAnchor(file: FileHandle, size: number): Promise<ReverseRecordAnchor | undefined> {
    const bytes = await readAt(file, 0, Math.min(size, MAX_HEADER_BYTES));
    const end = bytes.indexOf(10);
    if (end >= 0) {
        const line = bytes.subarray(0, end);
        const record = parseRecord(line);
        if (record === undefined || record.type !== "session" || typeof record.id !== "string") return undefined;
        return { offset: 0, length: end, id: identity(record, line) };
    }
    const match = /^\{"type":"session","version":\d+,"id":("(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")(?=,|})/.exec(bytes.toString("utf8"));
    if (match === null) return undefined;
    const id: unknown = JSON.parse(match[1]!);
    if (typeof id !== "string" || id.length === 0) return undefined;
    return { offset: 0, length: Buffer.byteLength(match[0]), id: `header:${id}` };
}

async function validAnchor(file: FileHandle, cursor: ReverseSessionCursor): Promise<boolean> {
    const anchor = cursor.anchor;
    if (anchor === undefined || anchor === null || typeof anchor !== "object" || typeof anchor.id !== "string"
        || !Number.isSafeInteger(anchor.offset) || !Number.isSafeInteger(anchor.length)
        || anchor.offset < 0 || anchor.length < 1 || anchor.length > MAX_PAGE_BYTES
        || cursor.position !== anchor.offset || anchor.offset + anchor.length >= cursor.observedSize) return false;
    if (anchor.id.startsWith("header:")) {
        if (anchor.offset !== 0 || anchor.length > MAX_HEADER_BYTES) return false;
        const current = await headerAnchor(file, cursor.observedSize);
        return current !== undefined && current.length === anchor.length && current.id === anchor.id;
    }
    const bytes = await readAt(file, anchor.offset, anchor.length + 1);
    if (bytes.length !== anchor.length + 1 || bytes[anchor.length] !== 10) return false;
    const line = bytes.subarray(0, anchor.length);
    const record = parseRecord(line);
    return record !== undefined && identity(record, line) === anchor.id;
}

export async function beginSessionReverseSnapshot(path: string): Promise<ReverseSessionCursor> {
    const file = await open(path, "r");
    try {
        const stat = await file.stat();
        const anchor = await headerAnchor(file, stat.size);
        if (anchor === undefined) throw new Error("Session header is unavailable or its ID does not fit in the bounded header prefix");
        const tail = await readAt(file, stat.size - 1, 1);
        const after = await statPath(path);
        if (after.dev !== stat.dev || after.ino !== stat.ino || after.size < stat.size) {
            throw new Error("Session changed while taking a reverse snapshot");
        }
        return {
            position: anchor.offset, before: stat.size, device: stat.dev, inode: stat.ino,
            observedSize: stat.size, anchor, ...(tail[0] === 10 ? {} : { skip: "tail" as const }),
        };
    } finally {
        await file.close();
    }
}

export async function readSessionReversePage(
    path: string,
    cursor?: ReverseSessionCursor,
    pageBytes = DEFAULT_PAGE_BYTES,
    maxRecords = MAX_PAGE_RECORDS,
): Promise<ReverseSessionResult> {
    if (!Number.isSafeInteger(pageBytes) || pageBytes < 1 || pageBytes > MAX_PAGE_BYTES) {
        throw new RangeError("Invalid session page byte limit");
    }
    if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > MAX_PAGE_RECORDS) {
        throw new RangeError("Invalid session page record limit");
    }
    const file = await open(path, "r").catch((error: NodeJS.ErrnoException) => {
        if (cursor !== undefined && error.code === "ENOENT") return undefined;
        throw error;
    });
    if (file === undefined) return { kind: "restart_from_latest" };
    try {
        const stat = await file.stat();
        if (cursor !== undefined && (
            cursor.device !== stat.dev || cursor.inode !== stat.ino
            || !Number.isSafeInteger(cursor.observedSize) || cursor.observedSize < 0 || stat.size < cursor.observedSize
            || !Number.isSafeInteger(cursor.before) || cursor.before < 0 || cursor.before > cursor.observedSize
            || (cursor.skip !== undefined && cursor.skip !== "tail" && cursor.skip !== "oversized")
            || !await validAnchor(file, cursor)
        )) return { kind: "restart_from_latest" };

        const before = cursor?.before ?? stat.size;
        if (before === 0) return { kind: "page", records: [], oversized: [] };
        const start = Math.max(0, before - pageBytes);
        const bytes = await readAt(file, start, before - start);
        if (bytes.length !== before - start) return { kind: "restart_from_latest" };
        const records: ReverseSessionRecord[] = [];
        const oversized: { offset: number }[] = [];
        let anchor = cursor?.anchor;
        let end = bytes.length;
        let skip = cursor?.skip;
        if (cursor === undefined && bytes[end - 1] !== 10) skip = "tail";
        if (skip !== undefined) {
            const newline = bytes.lastIndexOf(10, end - 1);
            if (newline < 0) {
                end = 0;
            } else {
                end = newline + 1;
                skip = undefined;
            }
        }
        while (end > 0 && skip === undefined) {
            if (bytes[end - 1] !== 10) return { kind: "restart_from_latest" };
            const previous = bytes.lastIndexOf(10, end - 2);
            const startsOnBoundary = previous < 0 && start > 0
                && (await readAt(file, start - 1, 1))[0] === 10;
            if (previous < 0 && start > 0 && !startsOnBoundary) {
                if (records.length === 0 && end === bytes.length) {
                    oversized.push({ offset: start });
                    skip = "oversized";
                    end = 0;
                }
                break;
            }
            const lineStart = previous + 1;
            const line = bytes.subarray(lineStart, end - 1);
            const record = parseRecord(line);
            if (record !== undefined) {
                const offset = start + lineStart;
                records.push({ offset, record });
                anchor = { offset, length: line.length, id: identity(record, line) };
            }
            end = lineStart;
            if (records.length >= maxRecords) break;
        }
        const nextBefore = start + end;
        const after = await statPath(path).catch(() => undefined);
        if (after === undefined || after.dev !== stat.dev || after.ino !== stat.ino || after.size < stat.size
            || (cursor !== undefined && !await validAnchor(file, cursor))) {
            return { kind: "restart_from_latest" };
        }
        if (nextBefore === 0) return { kind: "page", records, oversized };
        anchor ??= await headerAnchor(file, stat.size);
        if (anchor === undefined) throw new Error("Session header is unavailable or its ID does not fit in the bounded header prefix");
        return {
            kind: "page", records, oversized,
            next: {
                position: anchor.offset, before: nextBefore, device: stat.dev, inode: stat.ino,
                observedSize: stat.size, anchor, ...(skip === undefined ? {} : { skip }),
            },
        };
    } finally {
        await file.close();
    }
}
