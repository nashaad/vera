// Local voice dictation: the desktop bridge hands the recording to the voice
// extension, which transcribes it with an on-device model. No cloud call is made.

export type VoiceFailureReason =
    | "unknown_model"
    | "model_missing"
    | "invalid_audio"
    | "audio_too_long"
    | "transcription_failed"
    | "unavailable";

export interface VoiceModelView {
    readonly id: string;
    readonly label: string;
    readonly summary: string;
    readonly languages: readonly string[];
    readonly license: string;
    readonly installed: boolean;
    readonly bytesTotal: number;
    readonly bytesInstalled: number;
}

export interface VoiceInstallProgress {
    readonly percent: number;
    readonly bytesDone: number;
    readonly bytesTotal: number;
    readonly file: string;
}

export type VoiceModelsResult =
    | { readonly ok: true; readonly models: readonly VoiceModelView[] }
    | { readonly ok: false; readonly reason: string };

export type VoiceModelInstallResult =
    | { readonly ok: true; readonly model: VoiceModelView }
    | { readonly ok: false; readonly reason: "unknown_model" | "download_failed" | "unavailable" };

export type VoiceTranscribeResult =
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly reason: VoiceFailureReason };
