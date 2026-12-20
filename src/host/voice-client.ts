import { randomUUID } from "node:crypto";

import { connectHost } from "./connection.ts";
import { VOICE_MODELS, type VoiceModelStatus } from "../transcription/models.ts";
import type {
    VoiceModelInstallResponse,
    VoiceModelsRequest,
    VoiceTranscribeRequest,
    VoiceTranscribeResponse,
} from "../transcription/protocol.ts";

export class VoiceHostUnavailableError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "VoiceHostUnavailableError";
    }
}

// Reads the local voice models and whether each is installed.
export async function voiceModelsThroughHost(
    socketPath: string,
    responseTimeoutMs = 10_000,
): Promise<readonly VoiceModelStatus[]> {
    const request: VoiceModelsRequest = { type: "voice_models", request_id: randomUUID() };
    const connection = await connectHost({ socketPath });
    try {
        await connection.send(request);
        const response = asRecord(await connection.receiveWithin(responseTimeoutMs, "Host voice model list deadline exceeded"));
        const models = response !== undefined && response.type === "voice_models_result" && response.request_id === request.request_id
            ? parseVoiceModels(response.models)
            : undefined;
        if (models === undefined) throw new VoiceHostUnavailableError("Host returned an invalid voice model list");
        return models;
    } finally {
        connection.close();
    }
}

// Downloads one model into the Vera home. The call may run for minutes.
export async function installVoiceModelThroughHost(
    socketPath: string,
    modelId: string,
    options: { readonly signal?: AbortSignal } = {},
): Promise<VoiceModelInstallResponse> {
    const requestId = randomUUID();
    const connection = await connectHost({ socketPath, ...(options.signal === undefined ? {} : { signal: options.signal }) });
    try {
        await connection.send({ type: "voice_model_install", request_id: requestId, model_id: modelId });
        const response = asRecord(await connection.receive());
        if (response?.type !== "voice_model_install_result" || response.request_id !== requestId) {
            throw new VoiceHostUnavailableError("Host returned an invalid voice model install result");
        }
        if (response.ok === true) {
            const model = parseVoiceModelStatus(response.model);
            return model === undefined
                ? { type: "voice_model_install_result", request_id: requestId, ok: false, reason: "download_failed" }
                : { type: "voice_model_install_result", request_id: requestId, ok: true, model };
        }
        return {
            type: "voice_model_install_result",
            request_id: requestId,
            ok: false,
            reason: response.reason === "unknown_model" ? "unknown_model" : "download_failed",
        };
    } finally {
        connection.close();
    }
}

// Transcribes one WAV recording on this machine through the host's local model.
export async function transcribeVoiceThroughHost(
    socketPath: string,
    input: { readonly modelId: string; readonly audio: Uint8Array; readonly keyterms?: readonly string[] },
    options: { readonly signal?: AbortSignal } = {},
): Promise<VoiceTranscribeResponse> {
    const request: VoiceTranscribeRequest = {
        type: "voice_transcribe",
        request_id: randomUUID(),
        model_id: input.modelId,
        audio_base64: Buffer.from(input.audio.buffer, input.audio.byteOffset, input.audio.byteLength).toString("base64"),
        ...(input.keyterms === undefined ? {} : { keyterms: input.keyterms }),
    };
    const connection = await connectHost({ socketPath, ...(options.signal === undefined ? {} : { signal: options.signal }) });
    try {
        await connection.send(request);
        const response = asRecord(await connection.receive());
        if (response?.type !== "voice_transcribe_result" || response.request_id !== request.request_id) {
            throw new VoiceHostUnavailableError("Host returned an invalid voice transcription result");
        }
        if (response.ok === true && typeof response.text === "string") {
            return { type: "voice_transcribe_result", request_id: request.request_id, ok: true, text: response.text };
        }
        return {
            type: "voice_transcribe_result",
            request_id: request.request_id,
            ok: false,
            reason: isFailureReason(response.reason) ? response.reason : "transcription_failed",
        };
    } finally {
        connection.close();
    }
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

function isFailureReason(value: unknown): value is "unknown_model" | "model_missing" | "invalid_audio" | "audio_too_long" | "transcription_failed" {
    return value === "unknown_model" || value === "model_missing" || value === "invalid_audio"
        || value === "audio_too_long" || value === "transcription_failed";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}
