import type { ModelDetails } from "./model-details.ts";

// The /v1/models listing includes families served by other endpoints. These
// markers are the ones the Responses API answers with a wrong-model error.
const NON_CHAT_MARKERS = [
    "tts",
    "whisper",
    "embedding",
    "moderation",
    "image",
    "realtime",
    "audio",
    "live",
    "transcribe",
    "dall-e",
    "sora",
    "babbage",
    "davinci",
    "instruct",
    "search-api",
    "search-preview",
] as const;

// Ids models.dev knows are judged by what it records; the markers only guess at unknown ids.
export function isOpenAIChatModelId(id: string, known?: ModelDetails): boolean {
    if (known !== undefined) {
        return known.tool_call !== false
            && (known.output_modalities === undefined || known.output_modalities.includes("text"));
    }
    const lowered = id.toLowerCase();
    return !NON_CHAT_MARKERS.some((marker) => lowered.includes(marker));
}
