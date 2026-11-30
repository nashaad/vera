import { constants } from "node:fs";
import { open } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import type { TaskReport } from "./tasks/serve.ts";
import { ANNEX_FILE_SAVE_MAX_BYTES, type AnnexFileSaveTask, type AnnexFileSaveTaskReply } from "./annex-file-save/task-protocol.ts";

const TIMEOUT_MS = 55_000;

export async function transferAnnexFile(task: AnnexFileSaveTask, report: TaskReport): Promise<AnnexFileSaveTaskReply> {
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
                ...(host === "localhost" ? { lookup: (_hostname, _options, callback) => callback(null, "127.0.0.1", 4) } : {}),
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
            if (!Number.isSafeInteger(expected) || expected > ANNEX_FILE_SAVE_MAX_BYTES) {
                response.destroy();
                throw new Error("Transfer exceeds size limit");
            }
        }
        let bytes = 0;
        try {
            for await (const data of response) {
                if (controller.signal.aborted) throw new Error("Transfer cancelled");
                const chunk = data as Buffer;
                if (bytes + chunk.length > ANNEX_FILE_SAVE_MAX_BYTES) throw new Error("Transfer exceeds size limit");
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
