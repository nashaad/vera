export const VOICE_EXTENSION_ID = "vera.voice";

export const VOICE_REQUESTS = {
    models: "models",
    install: "install",
    installStatus: "install-status",
    transcribe: "transcribe",
    transcribeStatus: "transcribe-status",
} as const;

export type VoiceRequestName = (typeof VOICE_REQUESTS)[keyof typeof VOICE_REQUESTS];
