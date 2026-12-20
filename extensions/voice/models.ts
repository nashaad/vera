import { statSync } from "node:fs";
import { join } from "node:path";

import { voiceModelDirectoryIn } from "./paths.ts";

// Local, free voice-transcription models Vera downloads on demand. The model
// runs entirely in this process's machine: no account and no cloud call.
export interface VoiceModelFile {
    readonly path: string;
    readonly bytes: number;
    // Absent for plain (non-LFS) files, where the byte count is the check.
    readonly sha256?: string;
}

export interface VoiceModelDefinition {
    readonly id: string;
    readonly label: string;
    readonly summary: string;
    readonly license: string;
    readonly source: string;
    readonly engine: "nemo_transducer";
    readonly languages: readonly string[];
    readonly default: boolean;
    readonly files: readonly VoiceModelFile[];
}

export interface VoiceModelStatus {
    readonly id: string;
    readonly label: string;
    readonly summary: string;
    readonly languages: readonly string[];
    readonly license: string;
    readonly installed: boolean;
    readonly bytes_total: number;
    readonly bytes_installed: number;
}

const PARAKET_V3_ID = "parakeet-tdt-0.6b-v3-int8";
const PARAKET_V3_SOURCE = "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8";

export const VOICE_MODELS: readonly VoiceModelDefinition[] = [{
    id: PARAKET_V3_ID,
    label: "Parakeet TDT 0.6b v3",
    summary: "NVIDIA Parakeet TDT 0.6b v3 (int8). Best open accuracy for English and 24 other European languages.",
    license: "CC-BY-4.0",
    source: PARAKET_V3_SOURCE,
    engine: "nemo_transducer",
    languages: [
        "bg", "hr", "cs", "da", "nl", "en", "et", "fi", "fr", "de", "el", "hu", "it",
        "lv", "lt", "mt", "pl", "pt", "ro", "sk", "sl", "es", "sv", "ru", "uk",
    ],
    default: true,
    files: [
        {
            path: "encoder.int8.onnx",
            bytes: 653312901,
            sha256: "75746d7d8c3c386eb12e4a853f97bc821c577f2635aba078777ed3466c5dfd2f",
        },
        {
            path: "decoder.int8.onnx",
            bytes: 11845274,
            sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5",
        },
        {
            path: "joiner.int8.onnx",
            bytes: 6355277,
            sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98",
        },
        { path: "tokens.txt", bytes: 93939 },
        { path: "bpe.vocab", bytes: 117408 },
    ],
}];

export function defaultVoiceModelId(): string {
    return VOICE_MODELS.find((model) => model.default)?.id ?? VOICE_MODELS[0]!.id;
}

export function voiceModelDefinition(id: string): VoiceModelDefinition | undefined {
    return VOICE_MODELS.find((model) => model.id === id);
}

export function voiceModelsTotalBytes(model: VoiceModelDefinition): number {
    return model.files.reduce((total, file) => total + file.bytes, 0);
}

export function voiceModelFileUrl(model: VoiceModelDefinition, file: VoiceModelFile): string {
    return `${model.source}/resolve/main/${file.path}`;
}

export function voiceModelStatus(storageRoot: string, id: string): VoiceModelStatus | undefined {
    const model = voiceModelDefinition(id);
    if (model === undefined) return undefined;
    const directory = voiceModelDirectoryIn(storageRoot, id);
    let installedBytes = 0;
    for (const file of model.files) {
        const size = fileSize(join(directory, file.path));
        // A partial or truncated file does not count; the install starts over.
        if (size !== undefined) installedBytes += Math.min(size, file.bytes);
    }
    const totalBytes = voiceModelsTotalBytes(model);
    return {
        id: model.id,
        label: model.label,
        summary: model.summary,
        languages: model.languages,
        license: model.license,
        installed: model.files.every((file) => fileSize(join(directory, file.path)) === file.bytes),
        bytes_total: totalBytes,
        bytes_installed: installedBytes,
    };
}

export function voiceModelStatuses(storageRoot: string): readonly VoiceModelStatus[] {
    return VOICE_MODELS.map((model) => voiceModelStatus(storageRoot, model.id)!);
}

function fileSize(path: string): number | undefined {
    try {
        const stats = statSync(path);
        return stats.isFile() ? stats.size : undefined;
    } catch {
        return undefined;
    }
}
