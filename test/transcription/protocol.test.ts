import { expect, test } from "bun:test";

import { parseHostRequest } from "../../src/host/protocol.ts";
import { MAX_VOICE_AUDIO_BASE64_CHARS, MAX_VOICE_KEYTERMS, MAX_VOICE_KEYTERM_CHARS } from "../../src/transcription/protocol.ts";
import { defaultVoiceModelId } from "../../src/transcription/models.ts";

const modelId = defaultVoiceModelId();

test("@core voice request parser accepts the three requests and refuses malformed ones", () => {
    expect(parseHostRequest(JSON.stringify({ type: "voice_models", request_id: "r1" })))
        .toEqual({ type: "voice_models", request_id: "r1" });
    expect(parseHostRequest(JSON.stringify({ type: "voice_models", request_id: "r1", extra: 1 }))).toBeUndefined();

    expect(parseHostRequest(JSON.stringify({ type: "voice_model_install", request_id: "r2", model_id: modelId })))
        .toEqual({ type: "voice_model_install", request_id: "r2", model_id: modelId });
    expect(parseHostRequest(JSON.stringify({ type: "voice_model_install", request_id: "r2", model_id: "unknown-model" }))).toBeUndefined();

    const transcribe = { type: "voice_transcribe" as const, request_id: "r3", model_id: modelId, audio_base64: "UklGRg==", keyterms: ["Vera", "sherpa"] };
    expect(parseHostRequest(JSON.stringify(transcribe))).toEqual(transcribe);
    expect(parseHostRequest(JSON.stringify({ ...transcribe, keyterms: undefined })))
        .toEqual({ type: "voice_transcribe", request_id: "r3", model_id: modelId, audio_base64: "UklGRg==" });

    for (const patch of [
        { model_id: "nope" },
        { request_id: "" },
        { audio_base64: "" },
        { audio_base64: "A".repeat(MAX_VOICE_AUDIO_BASE64_CHARS + 1) },
        { keyterms: Array.from({ length: MAX_VOICE_KEYTERMS + 1 }, () => "x") },
        { keyterms: ["x".repeat(MAX_VOICE_KEYTERM_CHARS + 1)] },
        { keyterms: [1] },
        { keyterms: "not-an-array" },
        { extra: true },
    ]) {
        expect(parseHostRequest(JSON.stringify({ ...transcribe, ...patch }))).toBeUndefined();
    }
});
