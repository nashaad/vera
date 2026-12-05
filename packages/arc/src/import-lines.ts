import { closeSync, openSync, readSync } from "node:fs";
import { ArcStoreError } from "./errors.ts";

const CHUNK_BYTES = 1 << 16;

function openSource(path: string): number {
    try {
        return openSync(path, "r");
    } catch (error) {
        if (["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new ArcStoreError("invalid_request", `Cannot read Arc source: ${path}`);
        throw error;
    }
}

export function readHead(path: string, length: number): string {
    const fd = openSource(path);
    try {
        const buffer = Buffer.alloc(length);
        const read = readSync(fd, buffer, 0, length, 0);
        return buffer.toString("utf8", 0, read);
    } finally {
        closeSync(fd);
    }
}

export function forEachLine(path: string, visit: (line: string, index: number) => void): void {
    const fd = openSource(path);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
    let pending = "";
    let index = 0;
    try {
        for (;;) {
            const read = readSync(fd, chunk, 0, chunk.length, null);
            if (read === 0) break;
            pending += decodeUtf8(decoder, chunk.subarray(0, read), true);
            let start = 0;
            let end = pending.indexOf("\n", start);
            while (end !== -1) {
                visit(pending.slice(start, end), index++);
                start = end + 1;
                end = pending.indexOf("\n", start);
            }
            pending = pending.slice(start);
        }
        pending += decodeUtf8(decoder, undefined, false);
        if (pending !== "") visit(pending, index);
    } finally {
        closeSync(fd);
    }
}

function decodeUtf8(decoder: TextDecoder, bytes: Buffer | undefined, stream: boolean): string {
    try {
        return bytes === undefined ? decoder.decode() : decoder.decode(bytes, { stream });
    } catch {
        throw new ArcStoreError("invalid_request", "Arc export is not valid UTF-8");
    }
}
