import { VOICE_MODELS, type VoiceModelStatus } from "./models.ts";

export const MAX_VOICE_AUDIO_SECONDS = 300;
// 16 kHz mono PCM16 is 32 KB/s, so five minutes is about 9.6 MB -> 12.8 MB of base64.
export const MAX_VOICE_AUDIO_BASE64_CHARS = 14_000_000;
export const MAX_VOICE_KEYTERMS = 100;
export const MAX_VOICE_KEYTERM_CHARS = 64;

export type VoiceTranscriptionFailure =
    | "unknown_model"
    | "model_missing"
    | "invalid_audio"
    | "audio_too_long"
    | "transcription_failed";

export type VoiceModelInstallFailure = "unknown_model" | "download_failed";

export interface VoiceModelInstallProgress {
    readonly file: string;
    readonly file_index: number;
    readonly file_count: number;
    readonly bytes_done: number;
    readonly bytes_total: number;
    readonly file_bytes_done: number;
    readonly file_bytes_total: number;
}

// Request payloads and answers for the host requests the extension serves.
export interface VoiceModelsAnswer {
    readonly models: readonly VoiceModelStatus[];
}

export interface VoiceInstallPayload {
    readonly model_id: string;
}

export type VoiceInstallAnswer =
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: VoiceModelInstallFailure };

export type VoiceInstallStatusPayload = VoiceInstallPayload;

export type VoiceInstallStatusAnswer =
    | { readonly state: "idle" }
    | { readonly state: "running"; readonly progress?: VoiceModelInstallProgress }
    | { readonly state: "installed"; readonly model: VoiceModelStatus }
    | { readonly state: "failed"; readonly reason: VoiceModelInstallFailure };

export interface VoiceTranscribePayload {
    readonly audio_base64: string;
    readonly model_id?: string;
    readonly keyterms?: readonly string[];
}

export type VoiceTranscribeStartAnswer =
    | { readonly ok: true; readonly job_id: string }
    | { readonly ok: false; readonly reason: VoiceTranscriptionFailure };

export interface VoiceTranscribeStatusPayload {
    readonly job_id: string;
}

export type VoiceTranscribeStatusAnswer =
    | { readonly state: "unknown" }
    | { readonly state: "running" }
    | { readonly state: "done"; readonly text: string }
    | { readonly state: "failed"; readonly reason: VoiceTranscriptionFailure };

export function isVoiceModelId(value: string): boolean {
    return VOICE_MODELS.some((model) => model.id === value);
}

export function isVoiceTranscriptionFailure(value: unknown): value is VoiceTranscriptionFailure {
    return value === "unknown_model" || value === "model_missing" || value === "invalid_audio"
        || value === "audio_too_long" || value === "transcription_failed";
}

export function isVoiceModelInstallFailure(value: unknown): value is VoiceModelInstallFailure {
    return value === "unknown_model" || value === "download_failed";
}

export function parseVoiceInstallPayload(value: unknown): VoiceInstallPayload | undefined {
    const record = asRecord(value);
    if (record === undefined || Object.keys(record).some((key) => key !== "model_id")
        || typeof record.model_id !== "string" || record.model_id.length === 0 || record.model_id.length > 128) return undefined;
    return { model_id: record.model_id };
}

export function parseVoiceInstallStatusPayload(value: unknown): VoiceInstallStatusPayload | undefined {
    return parseVoiceInstallPayload(value);
}

export function parseVoiceTranscribePayload(value: unknown): VoiceTranscribePayload | undefined {
    const record = asRecord(value);
    if (record === undefined) return undefined;
    if (Object.keys(record).some((key) => key !== "model_id" && key !== "audio_base64" && key !== "keyterms")) return undefined;
    const audio = record.audio_base64;
    if (typeof audio !== "string" || audio.length === 0 || audio.length > MAX_VOICE_AUDIO_BASE64_CHARS) return undefined;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(audio) || audio.length % 4 !== 0) return undefined;
    const modelId = record.model_id;
    if (modelId !== undefined && (typeof modelId !== "string" || !isVoiceModelId(modelId))) return undefined;
    let keyterms: readonly string[] | undefined;
    if (record.keyterms !== undefined) {
        const terms = record.keyterms;
        if (!Array.isArray(terms) || terms.length === 0 || terms.length > MAX_VOICE_KEYTERMS
            || !terms.every((term: unknown) => typeof term === "string" && term.length > 0 && term.length <= MAX_VOICE_KEYTERM_CHARS)) return undefined;
        keyterms = terms as readonly string[];
    }
    return {
        audio_base64: audio,
        ...(modelId === undefined ? {} : { model_id: modelId }),
        ...(keyterms === undefined ? {} : { keyterms }),
    };
}

export function parseVoiceTranscribeStatusPayload(value: unknown): VoiceTranscribeStatusPayload | undefined {
    const record = asRecord(value);
    if (record === undefined || Object.keys(record).some((key) => key !== "job_id")
        || typeof record.job_id !== "string" || record.job_id.length === 0 || record.job_id.length > 128) return undefined;
    return { job_id: record.job_id };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}
