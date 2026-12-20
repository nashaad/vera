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

export interface VoiceModelsRequest {
    readonly type: "voice_models";
    readonly request_id: string;
}

export interface VoiceModelsResponse {
    readonly type: "voice_models_result";
    readonly request_id: string;
    readonly models: readonly VoiceModelStatus[];
}

export interface VoiceModelInstallRequest {
    readonly type: "voice_model_install";
    readonly request_id: string;
    readonly model_id: string;
}

export type VoiceModelInstallResponse =
    | {
        readonly type: "voice_model_install_result";
        readonly request_id: string;
        readonly ok: true;
        readonly model: VoiceModelStatus;
    }
    | {
        readonly type: "voice_model_install_result";
        readonly request_id: string;
        readonly ok: false;
        readonly reason: "unknown_model" | "download_failed";
    };

export interface VoiceTranscribeRequest {
    readonly type: "voice_transcribe";
    readonly request_id: string;
    readonly model_id: string;
    readonly audio_base64: string;
    readonly keyterms?: readonly string[];
}

export type VoiceTranscribeResponse =
    | {
        readonly type: "voice_transcribe_result";
        readonly request_id: string;
        readonly ok: true;
        readonly text: string;
    }
    | {
        readonly type: "voice_transcribe_result";
        readonly request_id: string;
        readonly ok: false;
        readonly reason: VoiceTranscriptionFailure;
    };

export type VoiceRequest = VoiceModelsRequest | VoiceModelInstallRequest | VoiceTranscribeRequest;
export type VoiceResponse = VoiceModelsResponse | VoiceModelInstallResponse | VoiceTranscribeResponse;

export function isVoiceModelId(value: string): boolean {
    return VOICE_MODELS.some((model) => model.id === value);
}
