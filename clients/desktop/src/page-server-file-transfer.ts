import { constants } from "node:fs";
import { open } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import type { TaskReport } from "./tasks/serve.ts";
import { PAGE_SERVER_FILE_SAVE_MAX_BYTES, type PageServerFileSaveTask, type PageServerFileSaveTaskReply } from "./page-server-file-save/task-protocol.ts";

const TIMEOUT_MS = 55_000;

async function validZip(file: Awaited<ReturnType<typeof open>>, size: number): Promise<boolean> {
    const length = Math.min(size, 65_557);
    const tail = Buffer.alloc(length);
    const read = await file.read(tail, 0, length, size - length);
    if (read.bytesRead !== length) return false;
    for (let i = length - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) !== 0x06054b50 || i + 22 + tail.readUInt16LE(i + 20) !== length) continue;
        const disk = tail.readUInt16LE(i + 4);
        const directoryDisk = tail.readUInt16LE(i + 6);
        const diskEntries = tail.readUInt16LE(i + 8);
        const entries = tail.readUInt16LE(i + 10);
        const directorySize = tail.readUInt32LE(i + 12);
        const directoryOffset = tail.readUInt32LE(i + 16);
        if (disk !== 0 || directoryDisk !== 0 || diskEntries !== entries) return false;
        const eocdOffset = size - length + i;
        if (entries !== 0xffff && directorySize !== 0xffffffff && directoryOffset !== 0xffffffff) {
            return directoryOffset + directorySize <= eocdOffset;
        }
        if (eocdOffset < 20) return false;
        const locator = Buffer.alloc(20);
        if ((await file.read(locator, 0, 20, eocdOffset - 20)).bytesRead !== 20 || locator.readUInt32LE(0) !== 0x07064b50
            || locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) !== 1) return false;
        const offset = locator.readBigUInt64LE(8);
        if (offset > BigInt(Number.MAX_SAFE_INTEGER) || offset + 56n > BigInt(eocdOffset - 20)) return false;
        const record = Buffer.alloc(56);
        if ((await file.read(record, 0, 56, Number(offset))).bytesRead !== 56 || record.readUInt32LE(0) !== 0x06064b50
            || record.readBigUInt64LE(4) < 44n || offset + 12n + record.readBigUInt64LE(4) !== BigInt(eocdOffset - 20)
            || record.readUInt32LE(16) !== 0 || record.readUInt32LE(20) !== 0
            || record.readBigUInt64LE(24) !== record.readBigUInt64LE(32)) return false;
        return record.readBigUInt64LE(48) + record.readBigUInt64LE(40) <= offset;
    }
    return false;
}

export async function transferPageServerFile(task: PageServerFileSaveTask, report: TaskReport): Promise<PageServerFileSaveTaskReply> {
    const controller = new AbortController();
    report.onCancel(() => controller.abort());
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let file: Awaited<ReturnType<typeof open>> | undefined;
    try {
        const url = new URL(task.url);
        const host = url.hostname;
        const loopback = host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);
        if ((url.protocol !== "http:" && url.protocol !== "https:") || !loopback || url.username || url.password || !url.port || Number(url.port) < 1 || Number(url.port) > 65535) throw new Error("Invalid transfer URL");
        file = await open(task.temporaryPath, constants.O_RDWR | constants.O_NOFOLLOW);
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== 0) throw new Error("Invalid temporary file");
        const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
            const request = (url.protocol === "https:" ? https : http).get(url, {
                signal: controller.signal,
            }, resolve);
            request.on("error", reject);
        });
        if (response.statusCode !== 200) {
            response.destroy();
            throw new Error("Transfer request failed");
        }
        const length = response.headers["content-length"];
        let expected: number | undefined;
        if (length !== undefined) {
            if (!/^\d+$/.test(length)) {
                response.destroy();
                throw new Error("Invalid content length");
            }
            expected = Number(length);
            if (!Number.isSafeInteger(expected) || expected > PAGE_SERVER_FILE_SAVE_MAX_BYTES) {
                response.destroy();
                throw new Error("Transfer exceeds size limit");
            }
        }
        let bytes = 0;
        try {
            for await (const data of response) {
                if (controller.signal.aborted) throw new Error("Transfer cancelled");
                const chunk = data as Buffer;
                if (bytes + chunk.length > PAGE_SERVER_FILE_SAVE_MAX_BYTES) throw new Error("Transfer exceeds size limit");
                let offset = 0;
                while (offset < chunk.length) {
                    const result = await file.write(chunk, offset, chunk.length - offset, bytes + offset);
                    if (result.bytesWritten === 0) throw new Error("Transfer write failed");
                    offset += result.bytesWritten;
                }
                bytes += chunk.length;
            }
        } finally {
            response.destroy();
        }
        if (controller.signal.aborted) throw new Error("Transfer cancelled");
        if (expected !== undefined && expected !== bytes) throw new Error("Transfer length mismatch");
        if (response.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() === "application/zip" && !await validZip(file, bytes)) throw new Error("Invalid ZIP archive");
        await file.close();
        file = undefined;
        return { ok: true, bytes };
    } catch {
        return { ok: false, reason: controller.signal.aborted ? "Transfer cancelled or timed out" : "File transfer failed" };
    } finally {
        clearTimeout(timer);
        if (file !== undefined) await file.close().catch(() => {});
    }
}
