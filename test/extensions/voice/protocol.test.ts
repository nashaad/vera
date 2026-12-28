import { expect, test } from "bun:test";

import { defaultVoiceModelId } from "../../../extensions/voice/models.ts";
import {
    MAX_VOICE_AUDIO_BASE64_CHARS,
    MAX_VOICE_KEYTERMS,
    MAX_VOICE_KEYTERM_CHARS,
    parseVoiceInstallPayload,
    parseVoiceTranscribePayload,
    parseVoiceTranscribeStatusPayload,
} from "../../../extensions/voice/protocol.ts";

const modelId = defaultVoiceModelId();

test("@core voice request payloads accept valid payloads and refuse malformed ones", () => {
    expect(parseVoiceInstallPayload({ model_id: modelId })).toEqual({ model_id: modelId });
    for (const payload of [null, {}, { model_id: "" }, { model_id: 1 }, { model_id: modelId, extra: 1 }]) {
        expect(parseVoiceInstallPayload(payload)).toBeUndefined();
    }

    const transcribe = {
        model_id: modelId,
        audio_base64: "UklGRg==",
        keyterms: ["Vera", "sherpa"],
    };
    expect(parseVoiceTranscribePayload(transcribe)).toEqual(transcribe);
    expect(parseVoiceTranscribePayload({ audio_base64: "UklGRg==" })).toEqual({ audio_base64: "UklGRg==" });

    for (const patch of [
        { model_id: "nope" },
        { model_id: 1 },
        { audio_base64: "" },
        { audio_base64: "not base64!" },
        { audio_base64: "A".repeat(MAX_VOICE_AUDIO_BASE64_CHARS + 4) },
        { keyterms: Array.from({ length: MAX_VOICE_KEYTERMS + 1 }, () => "x") },
        { keyterms: ["x".repeat(MAX_VOICE_KEYTERM_CHARS + 1)] },
        { keyterms: [] },
        { keyterms: [1] },
        { keyterms: "not-an-array" },
        { extra: true },
    ]) {
        expect(parseVoiceTranscribePayload({ ...transcribe, ...patch })).toBeUndefined();
    }
    expect(parseVoiceTranscribePayload(null)).toBeUndefined();

    expect(parseVoiceTranscribeStatusPayload({ job_id: "job-1" })).toEqual({ job_id: "job-1" });
    for (const payload of [null, {}, { job_id: "" }, { job_id: 1 }, { job_id: "job-1", extra: 1 }]) {
        expect(parseVoiceTranscribeStatusPayload(payload)).toBeUndefined();
    }
});
