import { installVoiceModelThroughHost, transcribeVoiceThroughHost, voiceModelsThroughHost } from "../../../extensions/voice/client.ts";
import type { VoiceModelStatus } from "../../../extensions/voice/models.ts";
import type { VoiceFailureReason, VoiceInstallProgress, VoiceModelInstallResult, VoiceModelView, VoiceModelsResult, VoiceTranscribeResult } from "../../ui/src/protocol/voice.ts";

// 5 minutes of 16 kHz mono PCM16 is 10 MB; refuse anything clearly past the cap before sending it to the extension.
const MAX_VOICE_AUDIO_BYTES = 10_000_000;
const MAX_KEYTERMS = 100;
const MAX_KEYTERM_CHARS = 64;

export async function readVoiceModels(socketPath: string | undefined): Promise<VoiceModelsResult> {
    if (socketPath === undefined) return { ok: false, reason: "The host is not running." };
    try {
        const models = await voiceModelsThroughHost(socketPath);
        return { ok: true, models: models.map(toView) };
    } catch {
        return { ok: false, reason: "Could not read the voice models." };
    }
}

export async function installVoiceModelRequest(
    socketPath: string | undefined,
    modelId: string,
    onProgress?: (progress: VoiceInstallProgress) => void,
): Promise<VoiceModelInstallResult> {
    if (socketPath === undefined) return { ok: false, reason: "unavailable" };
    try {
        const result = await installVoiceModelThroughHost(socketPath, modelId, onProgress === undefined ? {} : { onProgress });
        return result.ok ? { ok: true, model: toView(result.model) } : { ok: false, reason: result.reason };
    } catch {
        return { ok: false, reason: "download_failed" };
    }
}

export async function transcribeVoiceInDesktop(
    socketPath: string | undefined,
    audio: Uint8Array,
    keyterms?: unknown,
): Promise<VoiceTranscribeResult> {
    if (socketPath === undefined) return { ok: false, reason: "unavailable" };
    if (audio.byteLength === 0 || audio.byteLength > MAX_VOICE_AUDIO_BYTES) {
        return { ok: false, reason: audio.byteLength > MAX_VOICE_AUDIO_BYTES ? "audio_too_long" : "invalid_audio" };
    }
    try {
        const terms = sanitizeKeyterms(keyterms);
        const result = await transcribeVoiceThroughHost(socketPath, {
            modelId: await installedModelId(socketPath),
            audio,
            ...(terms === undefined ? {} : { keyterms: terms }),
        });
        if (result.ok) return { ok: true, text: result.text };
        return { ok: false, reason: failureReason(result.reason) };
    } catch {
        return { ok: false, reason: "transcription_failed" };
    }
}

async function installedModelId(socketPath: string): Promise<string> {
    const models = await voiceModelsThroughHost(socketPath);
    return models.find((model) => model.installed)?.id ?? models[0]?.id ?? "";
}

function sanitizeKeyterms(value: unknown): readonly string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const terms = value
        .filter((term): term is string => typeof term === "string")
        .map((term) => term.trim().slice(0, MAX_KEYTERM_CHARS))
        .filter((term) => term.length > 0)
        .slice(0, MAX_KEYTERMS);
    return terms.length === 0 ? undefined : terms;
}

function failureReason(value: unknown): VoiceFailureReason {
    return value === "unknown_model" || value === "model_missing" || value === "invalid_audio"
        || value === "audio_too_long" || value === "transcription_failed"
        ? value
        : "transcription_failed";
}

function toView(status: VoiceModelStatus): VoiceModelView {
    return {
        id: status.id,
        label: status.label,
        summary: status.summary,
        languages: status.languages,
        license: status.license,
        installed: status.installed,
        bytesTotal: status.bytes_total,
        bytesInstalled: status.bytes_installed,
    };
}
