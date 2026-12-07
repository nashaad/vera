import type { ReasoningLevel } from "./catalog-shape.ts";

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

const OFF: ReasoningLevel = { id: "off", label: "Off", wire: "none" };
const MINIMAL: ReasoningLevel = { id: "minimal", label: "Minimal" };
const LOW: ReasoningLevel = { id: "low", label: "Low" };
const MEDIUM: ReasoningLevel = { id: "medium", label: "Medium" };
const HIGH: ReasoningLevel = { id: "high", label: "High" };
const XHIGH: ReasoningLevel = { id: "xhigh", label: "Extra high" };

const NONE_TO_HIGH = [OFF, LOW, MEDIUM, HIGH] as const;
const NONE_TO_XHIGH = [OFF, LOW, MEDIUM, HIGH, XHIGH] as const;

// Each row was probed with every effort value on the cheapest id of that
// generation. A generation absent here gets no effort picker.
const LEVELS_BY_GENERATION: Readonly<
    Record<string, readonly ReasoningLevel[]>
> = {
    "gpt-5": [MINIMAL, LOW, MEDIUM, HIGH],
    "gpt-5.1": NONE_TO_HIGH,
    "gpt-5.2": NONE_TO_XHIGH,
    "gpt-5.4": NONE_TO_XHIGH,
    "gpt-5.5": NONE_TO_XHIGH,
    "gpt-5.6": NONE_TO_XHIGH,
    "gpt-6": NONE_TO_XHIGH,
    o3: [LOW, MEDIUM, HIGH],
};

export function isOpenAIChatModelId(id: string): boolean {
    const lowered = id.toLowerCase();
    return !NON_CHAT_MARKERS.some((marker) => lowered.includes(marker));
}

export function openAIReasoningLevels(id: string): readonly ReasoningLevel[] {
    const base = id.toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, "");
    const generation = base.match(/^(gpt-\d+(?:\.\d+)?|o3)(?=$|[-.])/)?.[1];
    if (generation === undefined) return [];
    // A variant can change effort support independently of its generation.
    if (/(?:^|-)(?:pro|codex)(?:$|[-.])/.test(base.slice(generation.length))) {
        return [];
    }
    return LEVELS_BY_GENERATION[generation] ?? [];
}
