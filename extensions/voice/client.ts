import { requestExtensionThroughHost } from "../../src/host/extension-request-client.ts";
import type { JsonValue } from "../../src/sdk/json.ts";
import { VOICE_MODELS, type VoiceModelStatus } from "./models.ts";
import {
    isVoiceModelInstallFailure,
    isVoiceTranscriptionFailure,
    type VoiceTranscriptionFailure,
} from "./protocol.ts";
import { VOICE_EXTENSION_ID, VOICE_REQUESTS } from "./request-names.ts";

export class VoiceHostUnavailableError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "VoiceHostUnavailableError";
    }
}

export type VoiceModelInstallOutcome =
    | { readonly ok: true; readonly model: VoiceModelStatus }
    | { readonly ok: false; readonly reason: "unknown_model" | "download_failed" };

export interface VoiceInstallProgress {
    readonly percent: number;
    readonly bytesDone: number;
    readonly bytesTotal: number;
    readonly file: string;
}

export type VoiceTranscribeOutcome =
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly reason: VoiceTranscriptionFailure };

// Long work runs in the extension; these calls poll its short requests so no
// one request outlives the host's extension-request timeout.
const REQUEST_TIMEOUT_MS = 15_000;
const TRANSCRIBE_START_TIMEOUT_MS = 30_000;
const INSTALL_POLL_MS = 400;
const TRANSCRIBE_POLL_MS = 150;
const TRANSCRIBE_WAIT_MS = 330_000;

// Reads the local voice models and whether each is installed.
export async function voiceModelsThroughHost(
    socketPath: string,
    responseTimeoutMs = 10_000,
): Promise<readonly VoiceModelStatus[]> {
    const value = await requestExtensionThroughHost(
        socketPath,
        VOICE_EXTENSION_ID,
        VOICE_REQUESTS.models,
        null,
        AbortSignal.timeout(responseTimeoutMs),
    );
    const models = asRecord(value)?.models;
    const parsed = parseVoiceModels(models);
    if (parsed === undefined) throw new VoiceHostUnavailableError("The voice extension returned an invalid voice model list");
    return parsed;
}

// Starts a model download in the extension and waits for it to finish.
export async function installVoiceModelThroughHost(
    socketPath: string,
    modelId: string,
    options: { readonly signal?: AbortSignal; readonly onProgress?: (progress: VoiceInstallProgress) => void } = {},
): Promise<VoiceModelInstallOutcome> {
    const signal = options.signal;
    const started = asRecord(await request(socketPath, VOICE_REQUESTS.install, { model_id: modelId }, signal, REQUEST_TIMEOUT_MS));
    if (started?.ok === false) {
        return { ok: false, reason: isVoiceModelInstallFailure(started.reason) ? started.reason : "download_failed" };
    }
    if (started?.ok !== true) throw new VoiceHostUnavailableError("The voice extension returned an invalid install result");
    for (;;) {
        signal?.throwIfAborted();
        const status = asRecord(await request(socketPath, VOICE_REQUESTS.installStatus, { model_id: modelId }, signal, REQUEST_TIMEOUT_MS));
        if (status?.state === "installed") {
            const model = parseVoiceModelStatus(status.model);
            if (model === undefined) throw new VoiceHostUnavailableError("The voice extension returned an invalid voice model");
            return { ok: true, model };
        }
        if (status?.state === "running") {
            const progress = parseInstallProgress(status.progress);
            if (progress !== undefined) options.onProgress?.(progress);
        }
        if (status?.state === "failed") {
            return { ok: false, reason: isVoiceModelInstallFailure(status.reason) ? status.reason : "download_failed" };
        }
        if (status?.state !== "idle" && status?.state !== "running") {
            throw new VoiceHostUnavailableError("The voice extension returned an invalid install status");
        }
        await delay(INSTALL_POLL_MS, signal);
    }
}

// Transcribes one WAV recording through the extension and its short-lived worker.
export async function transcribeVoiceThroughHost(
    socketPath: string,
    input: { readonly modelId?: string; readonly audio: Uint8Array; readonly keyterms?: readonly string[] },
    options: { readonly signal?: AbortSignal } = {},
): Promise<VoiceTranscribeOutcome> {
    const signal = options.signal;
    const payload: Record<string, JsonValue> = {
        audio_base64: Buffer.from(input.audio.buffer, input.audio.byteOffset, input.audio.byteLength).toString("base64"),
        ...(input.modelId === undefined ? {} : { model_id: input.modelId }),
        ...(input.keyterms === undefined ? {} : { keyterms: [...input.keyterms] }),
    };
    const started = asRecord(await request(socketPath, VOICE_REQUESTS.transcribe, payload, signal, TRANSCRIBE_START_TIMEOUT_MS));
    if (started?.ok === false) {
        return {
            ok: false,
            reason: isVoiceTranscriptionFailure(started.reason) ? started.reason : "transcription_failed",
        };
    }
    if (started?.ok !== true || typeof started.job_id !== "string") {
        throw new VoiceHostUnavailableError("The voice extension returned an invalid transcription result");
    }
    const deadline = Date.now() + TRANSCRIBE_WAIT_MS;
    const jobId = started.job_id;
    for (;;) {
        signal?.throwIfAborted();
        if (Date.now() > deadline) return { ok: false, reason: "transcription_failed" };
        const status = asRecord(await request(socketPath, VOICE_REQUESTS.transcribeStatus, { job_id: jobId }, signal, REQUEST_TIMEOUT_MS));
        if (status?.state === "done" && typeof status.text === "string") return { ok: true, text: status.text };
        if (status?.state === "failed") {
            return {
                ok: false,
                reason: isVoiceTranscriptionFailure(status.reason) ? status.reason : "transcription_failed",
            };
        }
        if (status?.state !== "running") return { ok: false, reason: "transcription_failed" };
        await delay(TRANSCRIBE_POLL_MS, signal);
    }
}

function request(socketPath: string, name: string, payload: JsonValue, signal: AbortSignal | undefined, timeoutMs: number): Promise<JsonValue> {
    const timeout = AbortSignal.timeout(timeoutMs);
    return requestExtensionThroughHost(
        socketPath,
        VOICE_EXTENSION_ID,
        name,
        payload,
        signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
    );
}

function delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason instanceof Error ? signal.reason : new Error("Cancelled"));
            return;
        }
        const onAbort = (): void => {
            clearTimeout(timer);
            reject(signal?.reason instanceof Error ? signal.reason : new Error("Cancelled"));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function parseInstallProgress(value: unknown): VoiceInstallProgress | undefined {
    const record = asRecord(value);
    if (record === undefined || typeof record.file !== "string"
        || typeof record.bytes_done !== "number" || !Number.isFinite(record.bytes_done) || record.bytes_done < 0
        || typeof record.bytes_total !== "number" || !Number.isFinite(record.bytes_total) || record.bytes_total < 0) return undefined;
    const percent = record.bytes_total > 0 ? Math.max(0, Math.min(100, Math.floor((record.bytes_done / record.bytes_total) * 100))) : 0;
    return {
        percent,
        bytesDone: Math.floor(record.bytes_done),
        bytesTotal: Math.floor(record.bytes_total),
        file: record.file,
    };
}

function parseVoiceModels(value: unknown): readonly VoiceModelStatus[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const models: VoiceModelStatus[] = [];
    for (const candidate of value) {
        const status = parseVoiceModelStatus(candidate);
        if (status === undefined) return undefined;
        models.push(status);
    }
    return models;
}

function parseVoiceModelStatus(value: unknown): VoiceModelStatus | undefined {
    const record = asRecord(value);
    if (record === undefined || typeof record.id !== "string" || typeof record.label !== "string"
        || typeof record.summary !== "string" || typeof record.license !== "string"
        || typeof record.installed !== "boolean"
        || !Number.isSafeInteger(record.bytes_total) || (record.bytes_total as number) < 0
        || !Number.isSafeInteger(record.bytes_installed) || (record.bytes_installed as number) < 0
        || !Array.isArray(record.languages) || !record.languages.every((lang) => typeof lang === "string")
        || !VOICE_MODELS.some((model) => model.id === record.id)) {
        return undefined;
    }
    return {
        id: record.id,
        label: record.label,
        summary: record.summary,
        license: record.license,
        languages: record.languages as readonly string[],
        installed: record.installed,
        bytes_total: record.bytes_total as number,
        bytes_installed: record.bytes_installed as number,
    };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}
