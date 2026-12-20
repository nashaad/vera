import { createHash } from "node:crypto";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { voiceModelDirectoryIn } from "../profile-paths.ts";
import {
    voiceModelDefinition,
    voiceModelFileUrl,
    voiceModelStatus,
    type VoiceModelDefinition,
    type VoiceModelFile,
    type VoiceModelStatus,
} from "./models.ts";

export type VoiceModelInstallProgress = {
    readonly file: string;
    readonly file_index: number;
    readonly file_count: number;
    readonly bytes_done: number;
    readonly bytes_total: number;
    readonly file_bytes_done: number;
    readonly file_bytes_total: number;
};

export class VoiceModelInstallError extends Error {
    constructor(readonly reason: "unknown_model" | "download_failed", message: string) {
        super(message);
        this.name = "VoiceModelInstallError";
    }
}

export interface InstallVoiceModelOptions {
    readonly home: string;
    readonly modelId: string;
    readonly signal?: AbortSignal;
    readonly onProgress?: (progress: VoiceModelInstallProgress) => void;
    // Retrieval seam for tests; defaults to global fetch.
    readonly fetch?: typeof fetch;
}

// Downloads every file of a model into the Vera home and checks its byte count
// and SHA-256 before the file takes its final name. A truncated file never
// counts as installed.
export async function installVoiceModel(options: InstallVoiceModelOptions): Promise<VoiceModelStatus> {
    const model = voiceModelDefinition(options.modelId);
    if (model === undefined) throw new VoiceModelInstallError("unknown_model", `Unknown voice model: ${options.modelId}`);
    const directory = voiceModelDirectoryIn(options.home, model.id);
    await mkdir(directory, { recursive: true });
    const totalBytes = model.files.reduce((total, file) => total + file.bytes, 0);
    let doneBytes = 0;
    for (const [index, file] of model.files.entries()) {
        options.signal?.throwIfAborted();
        const destination = join(directory, file.path);
        if (await hasExpectedSize(destination, file)) {
            doneBytes += file.bytes;
            options.onProgress?.({
                file: file.path,
                file_index: index,
                file_count: model.files.length,
                bytes_done: doneBytes,
                bytes_total: totalBytes,
                file_bytes_done: file.bytes,
                file_bytes_total: file.bytes,
            });
            continue;
        }
        await downloadFile(model, file, destination, {
            signal: options.signal,
            fetchImpl: options.fetch ?? fetch,
            onBytes: (fileBytesDone) => {
                options.onProgress?.({
                    file: file.path,
                    file_index: index,
                    file_count: model.files.length,
                    bytes_done: doneBytes + fileBytesDone,
                    bytes_total: totalBytes,
                    file_bytes_done: fileBytesDone,
                    file_bytes_total: file.bytes,
                });
            },
        });
        doneBytes += file.bytes;
    }
    return voiceModelStatus(options.home, model.id)!;
}

async function downloadFile(
    model: VoiceModelDefinition,
    file: VoiceModelFile,
    destination: string,
    options: {
        readonly signal?: AbortSignal;
        readonly fetchImpl: typeof fetch;
        readonly onBytes: (bytes: number) => void;
    },
): Promise<void> {
    const partial = `${destination}.part`;
    await rm(partial, { force: true }).catch(() => undefined);
    const hash = createHash("sha256");
    let written = 0;
    try {
        const response = await options.fetchImpl(voiceModelFileUrl(model, file), { signal: options.signal, redirect: "follow" });
        if (!response.ok || response.body === null) {
            throw new VoiceModelInstallError("download_failed", `${file.path}: download failed with status ${response.status}`);
        }
        const handle = await open(partial, "w");
        try {
            const reader = response.body.getReader();
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
                written += chunk.byteLength;
                if (written > file.bytes) {
                    await reader.cancel().catch(() => undefined);
                    throw new VoiceModelInstallError("download_failed", `${file.path}: more bytes than expected`);
                }
                hash.update(chunk);
                await handle.write(chunk);
                options.onBytes(written);
            }
        } finally {
            await handle.close();
        }
        if (written !== file.bytes) {
            throw new VoiceModelInstallError("download_failed", `${file.path}: incomplete download`);
        }
        if (file.sha256 !== undefined && hash.digest("hex") !== file.sha256) {
            throw new VoiceModelInstallError("download_failed", `${file.path}: checksum mismatch`);
        }
        await rename(partial, destination);
    } catch (error) {
        await rm(partial, { force: true }).catch(() => undefined);
        if (error instanceof VoiceModelInstallError) throw error;
        throw new VoiceModelInstallError("download_failed", `${file.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
}

async function hasExpectedSize(path: string, file: VoiceModelFile): Promise<boolean> {
    try {
        const stats = await stat(path);
        return stats.isFile() && stats.size === file.bytes;
    } catch {
        return false;
    }
}
