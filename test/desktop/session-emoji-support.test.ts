import { expect, test } from "bun:test";
import { detectEmojiSupport, emojiForTone, supportedEmojiEntries, supportedEnteredEmoji, type EmojiEntry } from "../../clients/ui/src/session/session-emoji-support.ts";

test("emoji support filters unsupported versions and combinations", () => {
    const entries: EmojiEntry[] = [
        { label: "thumbs up", emoji: "👍", version: 1, group: 1, order: 1, skins: [
            { emoji: "👍🏻", version: 1, tone: 1 },
            { emoji: "👍🏼", version: 1, tone: 2 },
            { emoji: "🧑🏻‍✈️", version: 1, tone: 3 },
            { emoji: "👍🏿", version: 18, tone: 5 },
        ] },
        { label: "joined crow", emoji: "🐦‍⬛", version: 4, group: 3, order: 2 },
        { label: "joined sailor", emoji: "🧑‍✈️", version: 4, group: 0, order: 3 },
        { label: "sign", emoji: "♀️", version: 4, group: 8, order: 4 },
        { label: "distorted face", emoji: "🫪", version: 17, group: 0, order: 5 },
        { label: "cracking face", emoji: "🫫", version: 18, group: 0, order: 6 },
        { label: "flag", emoji: "🇨🇶", version: 1, group: 9, order: 7 },
        { label: "subdivision flag", emoji: "\u{1f3f4}\u{e0067}\u{e0062}\u{e007f}", version: 1, group: 9, order: 8 },
    ];
    const checks: string[] = [];
    const combinations: string[] = [];
    const unsupported = new Set(["🫪", "🫫", "🛸"]);
    const uncombined = new Set(["👍🏼", "🧑🏻‍✈️", "🧑‍✈️", "🇨🇶", entries[7]!.emoji]);
    const support = detectEmojiSupport(entries, (emoji) => {
        checks.push(emoji);
        return !unsupported.has(emoji);
    }, (emoji) => {
        combinations.push(emoji);
        return !uncombined.has(emoji);
    });

    expect([...support.versions]).toEqual([1, 4]);
    expect(checks).toEqual(["👍", "🐦‍⬛", "🫪", "🫫"]);
    expect(combinations).toEqual(["👍🏻", "👍🏼", "🧑🏻‍✈️", "🐦‍⬛", "🧑‍✈️", "🇨🇶", entries[7]!.emoji]);
    expect(supportedEmojiEntries(entries, support).map((entry) => entry.label)).toEqual([
        "thumbs up", "joined crow", "sign",
    ]);
    expect(emojiForTone(entries[0]!, 1, support)).toBe("👍🏻");
    expect(emojiForTone(entries[0]!, 2, support)).toBe("👍");
    expect(emojiForTone(entries[0]!, 3, support)).toBe("👍");
    expect(emojiForTone(entries[0]!, 5, support)).toBe("👍");
    expect(supportedEnteredEmoji("👍🏻", entries, support)).toBe(true);
    expect(supportedEnteredEmoji("👍🏿", entries, support)).toBe(false);
    expect(supportedEnteredEmoji("👍🏼", entries, support)).toBe(false);
    expect(supportedEnteredEmoji("🧑🏻‍✈️", entries, support)).toBe(false);
    expect(supportedEnteredEmoji("🧑‍✈️", entries, support)).toBe(false);
    expect(supportedEnteredEmoji("🫫", entries, support)).toBe(false);
    expect(supportedEnteredEmoji("🇨🇶", entries, support)).toBe(false);
    expect(supportedEnteredEmoji(entries[7]!.emoji, entries, support)).toBe(false);
    expect(supportedEnteredEmoji("🛸", entries, support)).toBe(false);
});
