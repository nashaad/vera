import { describe, expect, test } from "bun:test";

import {
    isOpenAIChatModelId,
    openAIReasoningLevels,
} from "../../src/model/openai-models.ts";

function levelIds(id: string): readonly string[] {
    return openAIReasoningLevels(id).map((level) => level.id);
}

describe("OpenAI chat model filter", () => {
    const markerCases: readonly (readonly [string, string, string])[] = [
        ["tts", "tts-1", "gpt-4o"],
        ["whisper", "whisper-1", "gpt-4o"],
        ["embedding", "text-embedding-3-small", "gpt-4o"],
        ["moderation", "omni-moderation-latest", "gpt-4o"],
        ["image", "gpt-image-2", "gpt-4o"],
        ["realtime", "gpt-realtime", "gpt-4o"],
        ["audio", "gpt-audio", "gpt-4o"],
        ["live", "gpt-live-1", "gpt-4o"],
        ["transcribe", "gpt-4o-transcribe", "gpt-4o-mini"],
        ["dall-e", "dall-e-3", "gpt-4o"],
        ["sora", "sora-2", "gpt-4o"],
        ["babbage", "babbage-002", "gpt-4o"],
        ["davinci", "davinci-002", "gpt-4o"],
        ["instruct", "gpt-3.5-turbo-instruct", "gpt-3.5-turbo"],
        ["search-api", "gpt-5-search-api", "gpt-5"],
        ["search-preview", "gpt-4o-search-preview", "gpt-4o"],
    ];

    test.each(markerCases)("the %s marker drops its family and keeps chat ids", (marker, drop, keep) => {
        expect(isOpenAIChatModelId(drop)).toBe(false);
        expect(isOpenAIChatModelId(keep)).toBe(true);
        expect(drop.includes(marker)).toBe(true);
    });

    const liveIds = [
        "chat-latest",
        "gpt-4.1",
        "gpt-4.1-2025-04-14",
        "gpt-4.1-mini",
        "gpt-4.1-mini-2025-04-14",
        "gpt-4o",
        "gpt-4o-2024-08-06",
        "gpt-4o-2024-11-20",
        "gpt-4o-mini",
        "gpt-4o-mini-2024-07-18",
        "gpt-4o-mini-transcribe",
        "gpt-4o-mini-transcribe-2025-03-20",
        "gpt-4o-mini-transcribe-2025-12-15",
        "gpt-4o-mini-tts",
        "gpt-4o-mini-tts-2025-03-20",
        "gpt-4o-mini-tts-2025-12-15",
        "gpt-4o-transcribe",
        "gpt-4o-transcribe-diarize",
        "gpt-5",
        "gpt-5-2025-08-07",
        "gpt-5-mini",
        "gpt-5-mini-2025-08-07",
        "gpt-5-nano",
        "gpt-5-nano-2025-08-07",
        "gpt-5-pro",
        "gpt-5-pro-2025-10-06",
        "gpt-5-search-api",
        "gpt-5-search-api-2025-10-14",
        "gpt-5.1",
        "gpt-5.1-2025-11-13",
        "gpt-5.2",
        "gpt-5.2-2025-12-11",
        "gpt-5.2-pro",
        "gpt-5.2-pro-2025-12-11",
        "gpt-5.3-codex",
        "gpt-5.4",
        "gpt-5.4-2026-03-05",
        "gpt-5.4-mini",
        "gpt-5.4-mini-2026-03-17",
        "gpt-5.4-nano",
        "gpt-5.4-nano-2026-03-17",
        "gpt-5.4-pro",
        "gpt-5.4-pro-2026-03-05",
        "gpt-5.5",
        "gpt-5.5-2026-04-23",
        "gpt-5.5-pro",
        "gpt-5.5-pro-2026-04-23",
        "gpt-5.6-luna",
        "gpt-5.6-sol",
        "gpt-5.6-terra",
        "gpt-6-astra",
        "gpt-6-astra-healthcare",
        "gpt-6-luna",
        "gpt-6-sol",
        "gpt-6.1-sol",
        "gpt-6.1-sol-healthcare",
        "gpt-6.1-terra",
        "gpt-6.2-astra",
        "gpt-6.2-astra-healthcare",
        "gpt-6.2-sol",
        "gpt-6.2-sol-healthcare",
        "gpt-audio",
        "gpt-audio-1.5",
        "gpt-audio-2025-08-28",
        "gpt-audio-mini",
        "gpt-audio-mini-2025-12-15",
        "gpt-image-2",
        "gpt-image-2-2026-04-21",
        "gpt-image-2.5-flare",
        "gpt-image-2.5-flare-2026-09-08",
        "gpt-image-2.5-sunburst",
        "gpt-image-2.5-sunburst-2026-09-08",
        "gpt-image-2.6-flare",
        "gpt-image-2.6-sunburst",
        "gpt-live-1",
        "gpt-live-1.1",
        "gpt-live-transcribe",
        "gpt-realtime",
        "gpt-realtime-1.5",
        "gpt-realtime-2",
        "gpt-realtime-2.1",
        "gpt-realtime-2.1-mini",
        "gpt-realtime-2025-08-28",
        "gpt-realtime-mini",
        "gpt-realtime-mini-2025-12-15",
        "gpt-realtime-translate",
        "gpt-realtime-whisper",
        "gpt-transcribe",
        "o3",
        "o3-2025-04-16",
        "omni-moderation-2024-09-26",
        "omni-moderation-latest",
        "text-embedding-3-large",
        "text-embedding-3-small",
        "text-embedding-ada-002",
        "tts-1",
        "tts-1-1106",
        "tts-1-hd",
        "tts-1-hd-1106",
        "whisper-1",
    ] as const;

    test("the live listing keeps exactly 53 chat models", () => {
        const kept = liveIds.filter(isOpenAIChatModelId);

        expect(liveIds).toHaveLength(100);
        expect(kept).toHaveLength(53);
        expect(kept.slice(0, 10)).toEqual([
            "chat-latest",
            "gpt-4.1",
            "gpt-4.1-2025-04-14",
            "gpt-4.1-mini",
            "gpt-4.1-mini-2025-04-14",
            "gpt-4o",
            "gpt-4o-2024-08-06",
            "gpt-4o-2024-11-20",
            "gpt-4o-mini",
            "gpt-4o-mini-2024-07-18",
        ]);
        expect(kept.slice(-2)).toEqual(["o3", "o3-2025-04-16"]);
        expect(kept).toContain("gpt-6.2-sol-healthcare");
        expect(kept).not.toContain("gpt-5-search-api");
        expect(kept).not.toContain("gpt-image-2");
    });
});

describe("OpenAI reasoning levels", () => {
    test("the gpt-5 base generation starts at minimal", () => {
        expect(levelIds("gpt-5")).toEqual(["minimal", "low", "medium", "high"]);
        expect(levelIds("gpt-5-mini")).toEqual(["minimal", "low", "medium", "high"]);
        expect(levelIds("gpt-5-nano")).toEqual(["minimal", "low", "medium", "high"]);
    });

    test("gpt-5.1 offers none through high", () => {
        expect(levelIds("gpt-5.1")).toEqual(["off", "low", "medium", "high"]);
    });

    test("gpt-5.2 offers none through extra high", () => {
        expect(levelIds("gpt-5.2")).toEqual(["off", "low", "medium", "high", "xhigh"]);
    });

    test("gpt-5.4 offers none through extra high", () => {
        expect(levelIds("gpt-5.4-nano")).toEqual(["off", "low", "medium", "high", "xhigh"]);
        expect(levelIds("gpt-5.4-mini")).toEqual(["off", "low", "medium", "high", "xhigh"]);
    });

    test("gpt-5.5 offers none through extra high", () => {
        expect(levelIds("gpt-5.5")).toEqual(["off", "low", "medium", "high", "xhigh"]);
    });

    test("gpt-5.6 offers none through extra high", () => {
        expect(levelIds("gpt-5.6-luna")).toEqual(["off", "low", "medium", "high", "xhigh"]);
    });

    test("the gpt-6 generation offers none through extra high", () => {
        expect(levelIds("gpt-6-luna")).toEqual(["off", "low", "medium", "high", "xhigh"]);
    });

    test("o3 offers low through high", () => {
        expect(levelIds("o3")).toEqual(["low", "medium", "high"]);
    });

    test("pro and codex variants offer no levels", () => {
        expect(levelIds("gpt-5-pro")).toEqual([]);
        expect(levelIds("gpt-5.2-pro")).toEqual([]);
        expect(levelIds("gpt-5.4-pro")).toEqual([]);
        expect(levelIds("gpt-5.5-pro")).toEqual([]);
        expect(levelIds("gpt-5.3-codex")).toEqual([]);
    });

    test("dated ids use the levels of their base id", () => {
        expect(levelIds("gpt-5-nano-2025-08-07"))
            .toEqual(levelIds("gpt-5-nano"));
        expect(levelIds("gpt-5.1-2025-11-13"))
            .toEqual(levelIds("gpt-5.1"));
        expect(levelIds("gpt-5.4-2026-03-05"))
            .toEqual(levelIds("gpt-5.4"));
        expect(levelIds("gpt-5.2-pro-2025-12-11")).toEqual([]);
    });

    test("generations without a probe get no levels", () => {
        expect(levelIds("gpt-4.1")).toEqual([]);
        expect(levelIds("gpt-4o")).toEqual([]);
        expect(levelIds("chat-latest")).toEqual([]);
        expect(levelIds("gpt-5.3")).toEqual([]);
        expect(levelIds("gpt-6.1-sol")).toEqual([]);
        expect(levelIds("gpt-6.2-astra")).toEqual([]);
    });

    test("off is sent as none and minimal is sent as itself", () => {
        const off = openAIReasoningLevels("gpt-5.4-nano")
            .find((level) => level.id === "off");
        expect(off?.wire).toBe("none");
        const minimal = openAIReasoningLevels("gpt-5-nano")
            .find((level) => level.id === "minimal");
        expect(minimal?.wire).toBeUndefined();
    });
});
